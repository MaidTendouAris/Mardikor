import { createServer } from "node:http";
import { lookup } from "node:dns/promises";
import { connect, isIP, type Socket } from "node:net";
import ipaddr from "ipaddr.js";

export function publicIP(text: string) {
  try {
    const address = ipaddr.process(text);
    return (
      address.range() === "unicast" &&
      (address.kind() === "ipv4" ||
        address.match(ipaddr.parse("2000::") as never, 3))
    );
  } catch {
    return false;
  }
}
export function networkAllowed(raw: string, hosts: string[]) {
  try {
    const url = new URL(raw);
    const host = url.hostname;
    return (
      /^(https|wss):$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !isIP(host) &&
      /^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host) &&
      !/(^|\.)(localhost|local|internal|home|lan|onion|invalid|test)$/.test(
        host,
      ) &&
      (hosts.includes("*") || hosts.includes(host))
    );
  } catch {
    return false;
  }
}
// Chromium never resolves approved destinations itself. Pin each tunnel to the exact checked IP.
export async function networkProxy(hosts: string[]) {
  const sockets = new Set<Socket>();
  let closed = false;
  const server = createServer((_, res) => {
    res.writeHead(403);
    res.end();
  });
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  server.on("connection", track);
  server.on("connect", async (req, client, head) => {
    const match = /^([a-z0-9.-]+):443$/i.exec(req.url ?? "");
    if (!match || !networkAllowed("https://" + match[1], hosts)) {
      client.destroy();
      return;
    }
    client.on("error", () => client.destroy());
    try {
      const addresses = await lookup(match[1], { all: true, verbatim: true });
      if (
        closed ||
        client.destroyed ||
        !addresses.length ||
        addresses.some((a) => !publicIP(a.address))
      ) {
        client.destroy();
        return;
      }
      const remote = connect({ host: addresses[0].address, port: 443 });
      track(remote);
      client.once("close", () => remote.destroy());
      remote.on("error", () => client.destroy());
      remote.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) remote.write(head);
        client.pipe(remote).pipe(client);
      });
    } catch {
      client.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("无法创建网络隔离代理");
  return {
    rules: "127.0.0.1:" + address.port,
    close() {
      closed = true;
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
