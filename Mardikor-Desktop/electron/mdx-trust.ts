import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  safeGrant,
  type Grant,
  type TrustRecord,
  type TrustStatus,
} from "../shared/mdx-trust";

export type Identity = Pick<
  TrustStatus,
  | "root"
  | "key"
  | "digest"
  | "protected"
  | "directory"
  | "modules"
  | "packages"
  | "requirements"
>;
export function identity(
  file: string,
  projectId?: string,
  digest = "",
  encrypted = false,
): Identity {
  const root = fs.realpathSync.native(path.resolve(file));
  const normalized = process.platform === "win32" ? root.toLowerCase() : root;
  const key = createHash("sha256")
    .update(JSON.stringify([projectId ?? null, normalized, encrypted]))
    .digest("hex");
  return {
    key,
    root,
    digest,
    directory: !projectId,
    protected: encrypted,
    modules: [],
    packages: [],
    requirements: [],
  };
}
export function normalizeGrant(input: Grant, directory: boolean): Grant {
  const { level, timeout, memory } = input;
  if (
    ![1, 2, 3, 4].includes(level) ||
    (level === 4 && !directory) ||
    !Number.isInteger(timeout) ||
    timeout < 3 ||
    timeout > 180 ||
    !Number.isInteger(memory) ||
    memory < 128 ||
    memory > 4096 ||
    !Array.isArray(input.hosts) ||
    input.hosts.length > 64
  )
    throw Error("授权范围或资源预算无效");
  const hosts = [
    ...new Set(
      input.hosts.map((s) => {
        const host = s.trim().toLowerCase();
        if (
          host !== "*" &&
          !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
            host,
          )
        )
          throw Error("请输入 HTTPS 域名 · " + s);
        return host;
      }),
    ),
  ];
  return {
    level,
    timeout,
    memory,
    storage: level >= 3 && input.storage === true,
    hosts: level >= 3 ? hosts : [],
    device: level >= 3 && input.device === true,
  };
}
export class MdxTrust {
  private file: string;
  private remembered = new Map<string, TrustRecord>();
  private sessions = new Map<string, TrustRecord>();
  private changes = new Map<string, Grant["level"]>();
  constructor(directory: string) {
    this.file = path.join(directory, "trust-store.json");
    try {
      const items: TrustRecord[] = JSON.parse(
        fs.readFileSync(this.file, "utf8"),
      );
      for (const v of items)
        if (
          typeof v.root === "string" &&
          typeof v.digest === "string" &&
          typeof v.key === "string" &&
          v.remember === true
        )
          this.remembered.set(v.key, { ...v, ...normalizeGrant(v, true) });
    } catch {
      this.remembered.clear();
    }
  }
  private persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + "." + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify([...this.remembered.values()]), {
      flag: "wx",
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }
  list() {
    return [...this.remembered.values(), ...this.sessions.values()];
  }
  release(owner: string) {
    this.sessions.delete(owner);
  }
  revoke(key: string) {
    for (const [id, r] of this.sessions)
      if (r.key === key) this.sessions.delete(id);
    if (this.remembered.delete(key)) this.persist();
    this.changes.delete(key);
  }
  status(owner: string, i: Identity): TrustStatus {
    const session = this.sessions.get(owner);
    const record =
      session?.key === i.key
        ? session
        : !i.protected
          ? this.remembered.get(i.key)
          : undefined;
    if (record && record.digest !== i.digest) {
      this.revoke(i.key);
      this.changes.set(i.key, record.level);
    } else if (record)
      return { ...record, ...i, ...normalizeGrant(record, i.directory) };
    return {
      ...safeGrant,
      ...i,
      remember: false,
      changed: this.changes.get(i.key),
    };
  }
  grant(owner: string, i: Identity, input: Grant, remember: boolean) {
    const grant = normalizeGrant(input, i.directory);
    if (grant.level === 1) {
      this.revoke(i.key);
      return this.status(owner, i);
    }
    const record: TrustRecord = {
      ...grant,
      storage: grant.storage && !i.protected,
      key: i.key,
      root: i.root,
      digest: i.digest,
      remember: remember === true && !i.protected,
    };
    this.revoke(i.key);
    if (record.remember) {
      this.remembered.set(i.key, record);
      this.persist();
    } else this.sessions.set(owner, record);
    return this.status(owner, i);
  }
  refresh(owner: string, before: Identity, after: Identity) {
    const prior = this.status(owner, before);
    if (
      prior.level === 1 ||
      prior.key !== after.key ||
      before.digest === after.digest
    )
      return;
    const record = prior.remember
      ? this.remembered.get(prior.key)
      : this.sessions.get(owner);
    if (record && record.digest === before.digest) {
      record.digest = after.digest;
      if (record.remember) this.persist();
    }
  }
}
