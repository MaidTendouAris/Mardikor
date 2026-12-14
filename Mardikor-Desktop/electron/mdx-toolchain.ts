import { BrowserWindow, session } from "electron";
import {
  fork,
  spawn,
  spawnSync,
  execFile,
  type ChildProcess,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { connect } from "node:net";
import {
  checkWorkspace,
  devAllowed,
  inspectWorkspace,
  serverCommand,
} from "./mdx-workspace";
import type { TrustStatus } from "../shared/mdx-trust";
import type { ToolStatus } from "../shared/mdx-web";
import type { BuildInput } from "./mdx-bundler";
import { resolveUnpackedEsbuildBinary } from "./esbuild-binary";

const windows = process.platform === "win32";
const system = (file: string) =>
  path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", file);
function childSettings(root: string) {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "ComSpec",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "LANG",
  ])
    if (process.env[k]) env[k] = process.env[k];
  return { cwd: root, env, windowsHide: true, detached: !windows };
}
function terminate(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  if (windows) {
    const end = spawnSync(
      system("taskkill.exe"),
      ["/T", "/F", "/PID", String(child.pid)],
      { windowsHide: true, timeout: 2500, stdio: "ignore" },
    );
    if (end.status !== 0) child.kill();
  } else
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
}
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(350, () => finish(false));
    socket.once("error", () => finish(false));
    socket.once("connect", () => finish(true));
  });
}
// Measure only the child process trees we started. On Windows the CPU counter is cumulative.
function sample(
  ids: number[],
  update: (memory: number, cpu: number, seconds?: number) => void,
) {
  if (!ids.length) return;
  const script =
    "$p=Get-CimInstance Win32_Process; $ids=@(" +
    ids.join(",") +
    '); do { $count=$ids.Count; $ids+=@($p | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | Select-Object -ExpandProperty ProcessId) } while ($ids.Count -gt $count); $b=0; $t=0; foreach ($i in $p) {if ($i.ProcessId -in $ids) {$b+=$i.WorkingSetSize; $t+=$i.UserModeTime+$i.KernelModeTime}}; Write-Output "$b $t"';
  if (windows)
    execFile(
      system("WindowsPowerShell\\v1.0\\powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 4000, windowsHide: true },
      (error, out) => {
        if (error) return;
        const [b, t] = out.trim().split(/\s+/).map(Number);
        if (Number.isFinite(t)) update(b / 1048576, 0, t / 1e7);
      },
    );
  else
    execFile(
      "/bin/ps",
      ["-axo", "pgid=,rss=,%cpu="],
      { timeout: 3000 },
      (error, out) => {
        if (error) return;
        let rss = 0,
          cpu = 0;
        for (const line of out.trim().split("\n")) {
          const [pgid, mem, pct] = line.trim().split(/\s+/).map(Number);
          if (ids.includes(pgid)) {
            rss += mem;
            cpu += pct;
          }
        }
        update(rss / 1024, cpu);
      },
    );
}
export class LocalTools {
  private logs: string[] = [];
  private build?: ChildProcess;
  private server?: ChildProcess;
  private view?: BrowserWindow;
  private auditFile: string;
  private address?: string;
  private closed = false;
  private step = 0;
  private memory = 0;
  private cpu = 0;
  private last?: { at: number; seconds: number };
  private watch: NodeJS.Timeout;
  constructor(
    private owner: BrowserWindow,
    readonly grant: TrustStatus,
    userData: string,
  ) {
    checkWorkspace(grant);
    this.auditFile = path.join(userData, "mdx-build.jsonl");
    this.watch = setInterval(() => {
      const ids = () =>
        [this.build?.pid, this.server?.pid].filter((id): id is number => !!id);
      const active = ids();
      if (!active.length) {
        this.memory = this.cpu = 0;
        this.last = undefined;
        return;
      }
      sample(active, (memory, cpu, seconds) => {
        if (this.closed || ids().join(",") !== active.join(",")) return;
        if (seconds !== undefined) {
          const at = Date.now();
          if (this.last)
            cpu =
              (1e5 * (seconds - this.last.seconds)) /
              Math.max(1, at - this.last.at);
          this.last = { at, seconds };
        }
        this.memory = Math.ceil(memory);
        this.cpu = Math.round(Math.max(0, cpu));
        if (this.memory > grant.memory) {
          this.stop();
          this.log("进程内存超出预算，已终止");
        }
      });
    }, 4500);
  }
  private log(text: string) {
    this.logs.push(text.slice(-1200));
    this.logs = this.logs.slice(-50);
  }
  private record(event: string, pid?: number, detail?: string) {
    const time = new Date().toISOString();
    const line = JSON.stringify({
      time,
      root: this.grant.root,
      event,
      pid,
      detail,
    });
    this.log(
      [time.slice(11, 19), event, pid, detail].filter(Boolean).join(" "),
    );
    try {
      if (
        fs.existsSync(this.auditFile) &&
        fs.statSync(this.auditFile).size > 4 * 1024 * 1024
      )
        fs.renameSync(this.auditFile, this.auditFile + ".old");
      fs.appendFileSync(this.auditFile, line + "\n", { mode: 0o600 });
    } catch {
      this.log("无法写入构建审计日志");
      if (event === "准备构建" || event === "准备服务")
        throw Error("无法写入构建审计日志");
    }
  }
  private track(child: ChildProcess, name: string) {
    this.record(name, child.pid);
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (chunk) => this.log(String(chunk).trim()));
    child.once("error", (e) => this.log(e.message));
    child.once("close", (code, signal) => {
      this.record("退出", child.pid, String(signal ?? code));
      if (this.server === child) {
        this.server = undefined;
        this.stopServer();
      }
      if (this.build === child) this.build = undefined;
    });
  }
  status(info = false): ToolStatus {
    return {
      logs: this.logs,
      server: this.server?.pid,
      building: this.build?.pid,
      memory: this.memory,
      cpu: this.cpu,
      address: this.address,
      audit: this.auditFile,
      info: info
        ? inspectWorkspace(checkWorkspace(this.grant)).info
        : undefined,
    };
  }
  async compile(input: BuildInput, manifest: string) {
    const root = checkWorkspace(this.grant);
    const { info } = inspectWorkspace(root);
    if (this.closed || input.packaged || manifest !== info.manifest)
      throw Error("请重新检查工作区配置");
    this.cancelBuild();
    this.record(
      "准备构建",
      undefined,
      JSON.stringify([input.entry, manifest, ...info.plugins]),
    );
    const settings = childSettings(root);
    const esbuildBinary = resolveUnpackedEsbuildBinary();
    const child = (this.build = fork(
      path.join(__dirname, "mdx-local-worker.cjs"),
      [],
      {
        ...settings,
        env: {
          ...settings.env,
          ...(esbuildBinary ? { ESBUILD_BINARY_PATH: esbuildBinary } : {}),
          ELECTRON_RUN_AS_NODE: "1",
        },
        serialization: "advanced",
        silent: true,
        execArgv: ["--max-old-space-size=" + this.grant.memory],
      },
    ));
    this.track(child, "本地 MDX 构建");
    const timer = setTimeout(() => {
      if (this.build === child) this.cancelBuild();
    }, this.grant.timeout * 1000);
    try {
      return await new Promise<Map<string, Uint8Array>>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", () => reject(Error("本地构建已退出或超时")));
        child.once(
          "message",
          (result: { files?: Map<string, Uint8Array>; error?: string }) => {
            if (this.build !== child || !(result.files instanceof Map))
              return reject(Error(result.error || "构建没有产生结果"));
            this.record("构建完成", child.pid);
            resolve(result.files);
          },
        );
        child.send({ input, manifest }, (err) => {
          if (err) reject(err);
        });
      });
    } finally {
      clearTimeout(timer);
      if (this.build === child) {
        this.build = undefined;
        terminate(child);
      }
    }
  }
  cancelBuild() {
    if (this.build) {
      this.record("中止构建", this.build.pid);
      const child = this.build;
      this.build = undefined;
      terminate(child);
    }
  }
  async start(script: string, port: number, manifest: string) {
    const root = checkWorkspace(this.grant);
    const ticket = ++this.step;
    if (this.closed || this.server) throw Error("请先停止当前服务");
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw Error("端口无效");
    const command = () =>
      serverCommand(
        inspectWorkspace(checkWorkspace(this.grant)).info,
        script,
        port,
        manifest,
      );
    command();
    if (await listening(port)) throw Error("开发端口已占用");
    if (this.closed || ticket !== this.step) throw Error("启动已取消");
    const { address } = command();
    this.record(
      "准备服务",
      undefined,
      "npm run " + script + " · " + manifest + " · " + address,
    );
    const settings = childSettings(root);
    const server = (this.server = spawn(
      windows ? system("cmd.exe") : "npm",
      windows ? ["/d", "/s", "/c", "npm run " + script] : ["run", script],
      {
        ...settings,
        env: {
          ...settings.env,
          HOST: "127.0.0.1",
          PORT: String(port),
          BROWSER: "none",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    ));
    this.track(server, "npm run " + script);
    const until = Date.now() + this.grant.timeout * 1000;
    try {
      while (!(await listening(port))) {
        if (this.server !== server || this.closed)
          throw Error("开发服务未启动");
        if (Date.now() > until) throw Error("等待开发服务超时，请核对端口");
        await new Promise((r) => setTimeout(r, 250));
      }
      if (this.server !== server || this.closed) throw Error("服务已停止");
      const ses = session.fromPartition("mdx-dev-" + randomUUID(), {
        cache: false,
      });
      ses.webRequest.onBeforeRequest((d, cb) =>
        cb({ cancel: !devAllowed(d.url, address) }),
      );
      ses.setPermissionCheckHandler(() => false);
      ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
      ses.setDevicePermissionHandler(() => false);
      ses.on("will-download", (e) => e.preventDefault());
      const view = (this.view = new BrowserWindow({
        parent: this.owner,
        title: "MDX · " + address,
        show: !process.env.MARDIKOR_HEADLESS,
        autoHideMenuBar: true,
        webPreferences: {
          session: ses,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
          disableDialogs: true,
          devTools: false,
          disableBlinkFeatures:
            "FileSystemAccess,WebBluetooth,WebUSB,WebSerial,HID",
        },
      }));
      view.setMenu(null);
      view.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-frame-navigate", (e) => {
        if (!devAllowed(e.url, address)) e.preventDefault();
      });
      view.webContents.on("will-attach-webview", (e) => e.preventDefault());
      view.on("closed", () => {
        void ses.closeAllConnections().catch(() => {});
        void ses.clearData().catch(() => {});
        if (this.view === view) {
          this.view = undefined;
          this.stopServer();
        }
      });
      await ses.setProxy({ mode: "direct" });
      await view.loadURL(address);
      if (this.view === view) this.address = address;
    } catch (err) {
      if (this.server === server) this.stopServer();
      throw err;
    }
  }
  stopServer() {
    this.step++;
    const server = this.server,
      view = this.view;
    this.server = undefined;
    this.address = undefined;
    this.view = undefined;
    view?.destroy();
    if (server) {
      this.record("停止服务", server.pid);
      terminate(server);
    }
  }
  stop() {
    this.stopServer();
    this.cancelBuild();
  }
  dispose() {
    this.closed = true;
    clearInterval(this.watch);
    this.stop();
  }
}
