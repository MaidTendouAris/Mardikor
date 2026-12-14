import fs from "node:fs";
import path from "node:path";
import { analyzeModule } from "../shared/mdx-graph";
import { assetTypes } from "../shared/mdx-runtime";
import { resolveReference } from "../shared/references";
import { validatePath } from "../shared/schema";
import type { BuildInput } from "./mdx-bundler";
import { mdxArchive } from "./mdk";
import { resolveLocalMarkdownPath } from "./markdown-file";
import type { TrustStatus } from "../shared/mdx-trust";

export function webSources(
  file: string,
  revision: string,
  entry: string,
  buffers: [string, string][],
  grant: TrustStatus,
): BuildInput {
  const files = new Map<string, Uint8Array>();
  const edits = new Map(buffers);
  let bytes = 0;
  function add(name: string, size: number, read: () => Buffer) {
    validatePath(name);
    if (/^state\//i.test(name)) throw Error("禁止访问 state");
    const source = edits.get(name);
    bytes += source !== undefined ? Buffer.byteLength(source) : size;
    if (bytes > grant.memory * 1024 * 1024) throw Error("打包内容超出内存预算");
    files.set(name, source !== undefined ? Buffer.from(source) : read());
  }
  if (!grant.directory) {
    const archive = mdxArchive(file, revision);
    if (
      archive.current.digest !== grant.digest ||
      archive.current.key !== grant.key
    )
      throw Error("请重新授权");
    for (const e of archive.assets.values())
      add(e.entryName, e.header.size, () =>
        e.getData(grant.memory * 1024 * 1024),
      );
    for (const e of archive.resources)
      if (
        e.header.size <= 8 * 1024 * 1024 &&
        bytes + e.header.size < grant.memory * 1024 * 1024
      )
        add(e.entryName, e.header.size, () => e.getData());
    return { entry, files, packaged: true, legacy: archive.legacy };
  }
  if (!grant.modules.includes(entry)) throw Error("未关联的入口");
  const resolve = (p: string) => {
    const target = resolveLocalMarkdownPath(file, p);
    const stat = fs.lstatSync(target);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      fs.realpathSync.native(target) !== target ||
      path.relative(grant.root, target).startsWith("..")
    )
      throw Error("文件越界");
    return { target, size: stat.size };
  };
  const exists = (p: string) => {
    try {
      return !!resolve(p);
    } catch {
      return false;
    }
  };
  const queue = new Set([entry]);
  for (const name of ["mdx/mdx.config.toml", "mdx/import-map.json"])
    if (exists(name)) queue.add(name);
  for (const name of queue) {
    const { target, size } = resolve(name);
    add(name, size, () => fs.readFileSync(target));
    if (/\.(?:wasm|png|jpe?g|gif|avif|svg|webp|woff2?)$/.test(name)) continue;
    const source = Buffer.from(files.get(name)!).toString("utf8");
    if (name === "mdx/import-map.json") {
      for (const value of Object.values(JSON.parse(source).imports ?? {}))
        if (
          typeof value === "string" &&
          value.startsWith("./vendor/") &&
          assetTypes.test(value)
        )
          queue.add("mdx/" + value.slice(2));
    }
    if (name === "mdx/mdx.config.toml") {
      const config = parse(source);
      for (const p of [
        config.provider_components,
        ...(Array.isArray(config.global_styles) ? config.global_styles : []),
      ])
        if (typeof p === "string" && p.startsWith("mdx/") && assetTypes.test(p))
          queue.add(p);
    }
    const { links, media } = analyzeModule(name, source, false, exists);
    for (const ref of links) {
      if (ref.target) queue.add(ref.target);
      else media.push(ref.spec);
    }
    for (const url of media) {
      const ref = resolveReference(name, url, true);
      if (
        ref.kind === "local" &&
        /\.(?:png|jpe?g|gif|avif|svg|webp|woff2?)$/.test(ref.path) &&
        exists(ref.path)
      )
        queue.add(ref.path);
    }
  }
  return { entry, files, packaged: false, legacy: false };
}
import { parse } from "smol-toml";
