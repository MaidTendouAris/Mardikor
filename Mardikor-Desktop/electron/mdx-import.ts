import fs from "node:fs";
import { analyzeModule,rewriteImports } from "../shared/mdx-graph";
import { assetPath } from "../shared/workspace";
import { assetTypes } from "../shared/mdx-runtime";
import {resolveLocalMarkdownPath} from "./markdown-file";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { parseMdx, mdxTarget, rewriteMdxPaths, mdxLimits } from "../shared/mdx";
import type { SaveSnapshot } from "../shared/mdk";
import { resolveReference } from "../shared/references";
import { insertionFormat } from "../shared/resources";
import { validatePath } from "../shared/schema";
import { t } from "../shared/i18n";
import {
  markdownEntry,
  readMarkdownFile,
  readMdxDependency,
  readMarkdownResourceBytes,
} from "./markdown-file";
import { createMdkMarkdownParser } from "../shared/markdown-parser";
import type { MarkdownExtensionEnv } from "../shared/markdown-extensions";
import { markdownFeatures } from "../shared/markdown-features";
import { markdownLinkTokens, rewriteResourceLinks } from "./resource-references";

export class MdxNavigationRequired extends Error {
  constructor(
    public file: string,
    public targets: string[],
  ) {
    super(t("链接指向尚未纳入的本地文稿") + "\n" + targets.join("\n"));
  }
}

const parser = createMdkMarkdownParser(false);
parser.validateLink = () => true;
parser.normalizeLink = (url) => url;
type Link = { imported: boolean; media: boolean; url: string; line?: number };

export function collectMdx(
  file: string,
  occupied: Iterable<string>,
  draft?: SaveSnapshot,
  lossy = false,
  sourceOnly = false,
  navigation: readonly string[] = [],
  features: readonly string[] = [markdownFeatures.footnotes],
) {
  const entry = markdownEntry(file);
  const exists=(p:string)=>{try{return fs.lstatSync(resolveLocalMarkdownPath(file,p)).isFile()}catch{return false}};
  const edits = new Map(
    [...(draft?.texts ?? []), ...(draft?.text ? [draft.text] : [])].map((item) => [item.path, item]),
  );
  const documents = new Map<string, string>(),
    resources = new Map<string, Buffer>();
  const mapping = new Map<string, string>();
  const report: string[] = [];
  const reserve = new Set([...occupied].map((name) => name.normalize("NFC").toLowerCase()));
  const fingerprint = createHash("sha256");
  const allocate = (name: string, target: string) => {
    if (mapping.has(name)) return;
    target = target.normalize("NFC");
    validatePath(target);
    let destination = target;
    const ext = path.posix.extname(target);
    for (let i = 2; reserve.has(destination.toLowerCase()); i++)
      destination = target.slice(0, target.length - ext.length) + "-" + i + ext;
    reserve.add(destination.toLowerCase());
    mapping.set(name, destination);
    report.push(name + " → " + destination);
  };
  const queue = new Set([entry]);
  const approved = new Set(navigation);
  const referenced = new Set<string>();
  const links = new Map<string, Link[]>();
  let frontmatter: string | undefined;
  let bytes = 0;
  for (const name of queue) {
    if (queue.size > 10000) throw new Error("mdk.limit.exceeded");
    const mdx = /\.mdx$/i.test(name);
    const current = name === entry ? readMarkdownFile(file, name) : readMdxDependency(file, name);
    const edit = edits.get(name);
    const expected = name === entry ? draft?.revision : edit?.revision;
    if (expected && current.revision !== expected)
      throw new Error(name + " · " + t("磁盘 Markdown 已被其他进程修改，未覆盖文件。"));
    if (current.encoding !== "UTF-8") throw new Error(t("无法以 Markdown 文本读取：{0}", name));
    const value = edit?.content ?? current.content;
    bytes += Buffer.byteLength(value);
    if (bytes > 256 * 1024 * 1024) throw new Error("mdk.limit.exceeded");
    fingerprint.update(name).update(current.revision).update(value);
    if(assetTypes.test(name)){
      allocate(name,assetPath(path.posix.basename(name)));
      const graph=analyzeModule(name,value,false,exists);
      if(graph.dynamic)throw Error("无法确定模块导入路径 · "+name);
      for(const ref of graph.links)if(ref.target)queue.add(ref.target);
      documents.set(name,value);
      links.set(name,[]);
      continue;
    }
    allocate(name, "markdown/" + name.replace(/\.(?:mdx?|markdown)$/i, mdx ? ".mdx" : ".md"));
    if (sourceOnly) {
      documents.set(name, value);
      continue;
    }
    const refs: Link[] = [];
    if (mdx) {
      if (Buffer.byteLength(value) > mdxLimits.bytes)
        throw new Error(name + " · " + t("MDX 展开超过 8 MiB。"));
      const parsed = parseMdx(name, value,false,exists);
      const graph=analyzeModule(name,value,false,exists);
      const importsAssets=graph.links.some(ref=>ref.target&&assetTypes.test(ref.target));
      for(const ref of graph.links)if(ref.target)queue.add(ref.target);
      if (
        !parsed.tree ||
        parsed.issues.some((item) => (!lossy&&!importsAssets) || item.code !== "app.mardikor.mdx.unsupported")
      )
        throw new Error(name + " · " + parsed.issues.map((issue) => issue.message).join("\n"));
      if (name === entry) frontmatter = parsed.tree.children?.find((n) => n.type === "yaml")?.value;
      for (const ref of parsed.references) refs.push({ ...ref, line: ref.location.line });
    } else {
      const env: MarkdownExtensionEnv = { markdownFeatures: features, allReviewBranches: true };
      const tokens = parser.parse(value, env);
      for (const ref of [
        ...markdownLinkTokens(tokens),
        ...markdownLinkTokens(env.unrenderedNotes ?? []),
      ])
        refs.push({ imported: false, media: ref.media, url: ref.url });
    }
    links.set(name, refs);
    documents.set(name, value);
    for (const ref of refs) {
      if (ref.imported) {
        queue.add(mdxTarget(name,ref.url,false,exists));
        continue;
      }
      const target = resolveReference(name, ref.url, ref.media);
      if (target.kind === "unsafe") throw new Error(target.message);
      if (target.kind !== "local" || resources.has(target.path)) continue;
      if (target.path.startsWith("state/")) throw new Error(t("禁止访问该引用：{0}", ref.url));
      if (/\.(?:mdx?|markdown)$/i.test(target.path)) {
        // A link alone never authorizes reading the linked manuscript.
        referenced.add(target.path);
        if (approved.has(target.path)) queue.add(target.path);
        continue;
      }
      const kind = insertionFormat(target.path)?.kind;
      if (!kind) throw new Error(t("禁止访问该引用：{0}", ref.url));
      const data = readMarkdownResourceBytes(file, target.path);
      bytes += data.length;
      if (bytes > 256 * 1024 * 1024) throw new Error("mdk.limit.exceeded");
      fingerprint.update(target.path).update(data);
      allocate(target.path, "resources/" + kind + "/" + path.posix.basename(target.path));
      resources.set(target.path, data);
    }
  }
  const pending = [...referenced].filter((name) => !mapping.has(name));
  if (pending.length) throw new MdxNavigationRequired(file, pending);
  const files = new Map<string, string | Buffer>();
  for (const [name, value] of documents) {
    if (sourceOnly) {
      files.set(mapping.get(name)!, value);
      continue;
    }
    const map = (p: string) => mapping.get(p);
    const rewritten = assetTypes.test(name)?rewriteImports(name,value,map,exists,false):/\.mdx$/i.test(name)
      ? rewriteImports(name,rewriteMdxPaths(name,value,map,undefined,true,true,exists),map,exists,false)
      : rewriteResourceLinks(parser, name, value, map, mapping.get(name)!, features);
    if (rewritten !== value)
      report.push(
        name +
          " · " +
          links
            .get(name)!
            .map((ref) => [ref.line, ref.url].filter(Boolean).join(" "))
            .join(", "),
      );
    files.set(mapping.get(name)!, rewritten);
  }
  for (const [name, data] of resources) files.set(mapping.get(name)!, data);
  return {
    entry: mapping.get(entry)!,
    files,
    frontmatter,
    report,
    fingerprint: fingerprint.digest("hex"),
  };
}

export function mappedMetadata(input: string) {
  const doc = parseDocument(input, { schema: "core", uniqueKeys: true, customTags: [] });
  if (doc.errors.length || doc.warnings.length) throw new Error("YAML");
  const data = doc.toJS({ maxAliasCount: 0 });
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("YAML");
  const result: Record<string, string | string[]> = {};
  for (const key of ["title", "description"]) {
    if (typeof data[key] === "string" && data[key].trim()) result[key] = data[key];
  }
  const authors = Array.isArray(data.author) ? data.author : [data.author];
  if (authors.length && authors.every((value: unknown) => typeof value === "string" && !!value.trim()))
    result.creators = authors;
  return result;
}
