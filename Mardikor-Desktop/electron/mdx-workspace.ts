import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { TrustStatus } from "../shared/mdx-trust";
import type { ToolInfo } from "../shared/mdx-web";
import { identity } from "./mdx-trust";

export function checkWorkspace(grant: TrustStatus) {
  if (
    grant.level !== 4 ||
    !grant.directory ||
    grant.protected ||
    identity(grant.root).key !== grant.key ||
    fs.realpathSync.native(grant.root) !== grant.root ||
    !fs.lstatSync(grant.root).isDirectory()
  )
    throw Error("需要当前工作区的 L4 授权");
  return grant.root;
}
export function workspaceFile(root: string, file: string) {
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.split(path.sep)[0] === ".." ||
    fs.realpathSync.native(resolved) !== resolved ||
    !fs.lstatSync(resolved).isFile()
  )
    throw Error("文件超出工作区 · " + file);
  return resolved;
}
export const pipeline = [
  "remarkPlugins",
  "rehypePlugins",
  "recmaPlugins",
] as const;
export type Stage = (typeof pipeline)[number];
export type PluginConfig = Record<
  Stage,
  (string | [string, Record<string, unknown>])[]
>;
export const packageName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w.-]+)*$/;
export function inspectWorkspace(root: string) {
  const p = path.join(root, "package.json");
  let text = "{}";
  if (fs.existsSync(p)) {
    const file = workspaceFile(root, p);
    if (fs.statSync(file).size > 2 * 1024 * 1024)
      throw Error("package.json 超出限制");
    text = fs.readFileSync(file, "utf8");
  }
  const pkg = JSON.parse(text);
  const config = {} as PluginConfig;
  const plugins: string[] = [];
  for (const stage of pipeline) {
    const items: unknown = pkg.mardikor?.[stage] ?? [];
    if (!Array.isArray(items) || items.length > 64)
      throw Error("无效插件列表 · " + stage);
    config[stage] = items.map((item) => {
      const spec = Array.isArray(item) ? item[0] : item;
      if (
        typeof spec !== "string" ||
        (!packageName.test(spec) && !spec.startsWith("./")) ||
        /(?:^|\/)\.\.(?:\/|$)|[\\:?#]/.test(spec) ||
        (Array.isArray(item) &&
          (item.length !== 2 ||
            typeof item[1] !== "object" ||
            !item[1] ||
            Array.isArray(item[1])))
      )
        throw Error("无效插件声明 · " + stage);
      if (spec.startsWith("./")) workspaceFile(root, spec);
      plugins.push(stage + " · " + spec);
      return item;
    });
  }
  const scripts: ToolInfo["scripts"] = [];
  for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
    if (!/^[a-zA-Z0-9][\w:-]{0,79}$/.test(name) || typeof cmd !== "string")
      continue;
    const command = ["pre" + name, name, "post" + name]
      .filter((s) => typeof pkg.scripts[s] === "string")
      .map((s) => s + " → " + pkg.scripts[s])
      .join("\n");
    scripts.push({ name, command });
  }
  const info: ToolInfo = {
    root,
    plugins,
    scripts,
    manifest: createHash("sha256").update(text).digest("hex"),
  };
  return {
    info,
    config,
    dependencies: Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
    }).slice(0, 500),
  };
}
export function serverCommand(
  info: ToolInfo,
  script: string,
  port: number,
  manifest: string,
) {
  const selected = info.scripts.find((s) => s.name === script);
  if (
    !selected ||
    info.manifest !== manifest ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  )
    throw Error("请复核 package.json 脚本和开发端口");
  return { script: selected.name, address: "http://127.0.0.1:" + port };
}
export function devAllowed(url: string, address: string) {
  try {
    const u = new URL(url);
    return (
      !u.username &&
      !u.password &&
      (u.origin === address || u.origin === address.replace(/^http:/, "ws:"))
    );
  } catch {
    return false;
  }
}
