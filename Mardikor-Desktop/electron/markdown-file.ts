import { t } from "../shared/i18n";
import fs from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { defaultSettings } from "../shared/defaults";
import { containsControl, validatePath } from "../shared/schema";
import { createMarkdownParser } from "../shared/markdown-parser";
import {analyzeModule} from "../shared/mdx-graph";
import {assetTypes,allowedMdxModule} from "../shared/mdx-runtime";
import { resolveReference, relativeReference } from "../shared/references";
import { expandMdx, mdxLimits, parseMdx } from "../shared/mdx";
import { isStandaloneManuscript as isMarkdownFile, isMdxFile, isMdkFile } from "../shared/workspace";
import { countDocumentCharacters } from "../shared/document-position";
import { readSourceBytes, sourceEncodingWarning } from "./source-text";
import { insertionFormats } from "../shared/resources";
import { imageMarkdown, markdownDestination } from "../shared/markdown-editing";
import type {
  MdkProject,
  SaveSnapshot,
  ResourceInsertion,
  ResourceInsertionResult,
  ResourceFile,
} from "../shared/mdk";
import { checkMedia, detectMediaType, assertPassiveSvg, fontDataUrl } from "./media";
import { loadInsertionAssets, type InsertionSource } from "./insertion-assets";
import { isFontFile } from "../shared/fonts";

const limit = 64 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const legacyDecoder = new TextDecoder("gb18030", { fatal: true });
const parser = createMarkdownParser();
const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

const executable =
  /\.(?:exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|mst|scr|cpl|lnk|url|website|reg|appref-ms|application|appx|msix|jar|command|sh|desktop|appimage|scf|pif|sct|inf|chm|msc|dll)$/i;

export function resolveMarkdownLink(file: string, href: string) {
  if (!href || href.length > 8192 || containsControl(href))
    throw new Error(t("文件链接无效。"));
  const raw = href.split(/[?#]/, 1)[0];
  const fragment = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
  let destination: string;
  try {
    if (/^file:\/\//i.test(raw)) {
      const url = new URL(raw);
      if (url.hostname) throw new Error();
      destination = fileURLToPath(url);
    } else destination = decodeURIComponent(raw);
  } catch {
    throw new Error(t("文件链接的路径或百分号编码无效。"));
  }
  const localPath = (value: string) => {
    const withoutDrive =
      process.platform === "win32" ? value.replace(/^[a-z]:[\\/]/i, "") : value;
    return (
      !containsControl(value) &&
      !/^[\\/]{2}/.test(value) &&
      !withoutDrive.includes(":")
    );
  };
  if (!destination || !localPath(destination))
    throw new Error(t("仅支持本地文件链接。"));
  const target = path.resolve(path.dirname(file), destination);
  if (!localPath(target)) throw new Error(t("仅支持本地文件链接。"));
  let actual: string;
  try {
    actual = fs.realpathSync(target);
    if (!fs.statSync(actual).isFile()) throw new Error();
  } catch {
    throw new Error(t("找不到链接文件：{0}", destination));
  }
  if (
    !localPath(actual) ||
    [target, actual].some((value) =>
      executable.test(value.trimEnd().replace(/\.+$/, "")),
    )
  )
    throw new Error(t("此链接的文件类型不支持直接打开。"));
  return { path: actual, fragment };
}

export function markdownFileReference(source: string, target: string) {
  const relative = path.relative(path.dirname(source), target);
  if (path.isAbsolute(relative))
    throw new Error(t("无法为另一个磁盘上的文稿生成相对路径。"));
  const href = relative.split(path.sep).map(encodeURIComponent).join("/");
  if (!isMarkdownFile(target) || !isMarkdownFile(resolveMarkdownLink(source, href).path))
    throw new Error(t("请选择 Markdown 文件。"));
  return { href, name: path.parse(target).name };
}
export function decodeMarkdownSource(bytes: Buffer) {
  let content: string;
  let encoding: "UTF-8" | "GB18030" = "UTF-8";
  const invalidEncoding = t(
    "无法按 UTF-8 或 GB18030 读取此 Markdown，请转换为 UTF-8 文本后重新打开。",
  );
  try {
    content = decoder.decode(bytes);
  } catch {
    if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])))
      throw new Error(invalidEncoding);
    try {
      content = legacyDecoder.decode(bytes);
      encoding = "GB18030";
    } catch {
      throw new Error(invalidEncoding);
    }
  }
  if (content.includes("\0")) throw new Error(invalidEncoding);
  return { content, encoding };
}
export function canOpenSourceFile(file: string) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || info.size > limit) return false;
    const fd = fs.openSync(file, "r");
    try {
      const prefix = Buffer.alloc(Math.min(info.size, 65536));
      const size = fs.readSync(fd, prefix, 0, prefix.length, 0);
      return !!readSourceBytes(prefix.subarray(0, size), file, info.size > size);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function read(file: string, allowText = false) {
  if (!isMarkdownFile(file) && !allowText)
    throw new Error(t("单 Markdown 工程须使用 .md 扩展名。"));
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1)
    throw new Error(t("请选择普通 Markdown 文件，不支持链接文件。"));
  if (info.size > limit) throw new Error(t("文本文件超过 64 MiB。"));
  const bytes = fs.readFileSync(file);
  const source = allowText ? readSourceBytes(bytes, file) : decodeMarkdownSource(bytes);
  if (!source) throw new Error(t("无法作为文本打开此文件。"));
  return { ...source, revision: digest(bytes) };
}
export interface MdxRoot {
  file: string;
  directory: string;
}
const grants = new AsyncLocalStorage<MdxRoot | undefined>();
export const withMdxRoot = <T,>(root: MdxRoot | undefined, run: () => T) => grants.run(root, run);
export function markdownEntry(file: string) {
  const root = grants.getStore();
  if (!root || root.file !== path.resolve(file) || !isMdxFile(file)) return path.basename(file);
  const name = path.relative(root.directory, root.file).split(path.sep).join("/");
  validatePath(name);
  if (resolveLocalMarkdownPath(file, name) !== root.file) throw new Error(t("文件链接无效。"));
  return name;
}
export function grantMdxRoot(file: string, directory: string): MdxRoot {
  file = path.resolve(file);
  if (!isMdxFile(file) || !fs.lstatSync(directory).isDirectory()) throw new Error(t("文件链接无效。"));
  const root = { file, directory: fs.realpathSync(directory) };
  withMdxRoot(root, () => markdownEntry(file));
  return root;
}
export function resolveLocalMarkdownPath(file: string, relative: string) {
  validatePath(relative);
  const grant = grants.getStore();
  const root =
    grant?.file === path.resolve(file)
      ? grant.directory
      : fs.realpathSync(path.dirname(path.resolve(file)));
  if (fs.realpathSync(root) !== root) throw new Error(t("不支持跨目录链接资源。"));
  const target = path.join(root, ...relative.split("/"));
  let current = root;
  for (const part of relative.split("/")) {
    current = path.join(current, part);
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink())
      throw new Error(t("不支持跨目录链接资源。"));
  }
  return target;
}
function write(file: string, content: string, revision?: string) {
  if (
    typeof content !== "string" ||
    content.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(content) ||
    Buffer.byteLength(content) > limit
  )
    throw new Error(t("Markdown 内容无效或超过 64 MiB。"));
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    const fd = fs.openSync(
      temporary,
      "wx",
      revision ? fs.statSync(file).mode : 0o666,
    );
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (revision && read(file, true).revision !== revision)
      throw new Error(t("磁盘 Markdown 已被其他进程修改，未覆盖文件。"));
    if (revision) fs.renameSync(temporary, file);
    else {
      fs.linkSync(temporary, file);
      fs.unlinkSync(temporary);
    }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
export function openMarkdownFile(file: string): MdkProject {
  const { content, encoding, revision } = read(file, true),
    name = markdownEntry(file);
  const markdown = isMarkdownFile(file);
  const files: MdkProject["files"] = [
    {
      path: name,
      kind: markdown ? "markdown" : "other",
      is_text: true,
      bytes: fs.statSync(file).size,
    },
  ];
  const seen = new Set([name]);
  const visit = (tokens: ReturnType<typeof parser.parse>) => {
    for (const token of tokens) {
      const url =
        token.type === "image"
          ? token.attrGet("src")
          : token.type === "link_open"
            ? token.attrGet("href")
            : null;
      if (url) {
        const target = resolveReference(name, url, token.type === "image");
        if (
          target.kind === "local" &&
          !seen.has(target.path) &&
          Object.hasOwn(insertionFormats, path.extname(target.path).slice(1).toLowerCase())
        ) {
          seen.add(target.path);
          try {
            const info = fs.statSync(resolveLocalMarkdownPath(file, target.path));
            if (info.isFile())
              files.push({
                path: target.path,
                kind: "resource",
                bytes: info.size,
                is_text: false,
              });
          } catch {
            /* Missing resources remain references in the document. */
          }
        }
      }
      if (token.children) visit(token.children);
    }
  };
  // The source editor can open files much larger than the preview limit.
  // Resource reads resolve relative paths independently of this optional list.
  if (
    markdown &&
    !isMdxFile(file) &&
    content.length <= 2_000_000 &&
    (content.includes("[") || content.includes("<"))
  )
    visit(parser.parse(content, {}));
  const settings = defaultSettings();
  const sourceRevisions: Record<string, string> = Object.create(null);
  const documentCharacters: Record<string, number> = {};
  if (markdown) documentCharacters[name] = countDocumentCharacters(content);
  const mdx = isMdxFile(file);
  const exists=(p:string)=>{try{return fs.lstatSync(resolveLocalMarkdownPath(file,p)).isFile()}catch{return false}};
  if(mdx&&encoding==="UTF-8"){
    const pending=new Map([[name,content]]);
    let bytes=Buffer.byteLength(content);
    for(const [module,source] of pending){
      if(bytes>mdxLimits.bytes)break;
      try{
        for(const {target} of analyzeModule(module,source,false,exists).links){
          if(!target||seen.has(target)||pending.size>mdxLimits.calls||target.endsWith(".wasm"))continue;
          try{
            const disk=resolveLocalMarkdownPath(file,target);
            if(fs.statSync(disk).size+bytes>mdxLimits.bytes)continue;
            const child=readMdxDependency(file,target);
            seen.add(target);
            sourceRevisions[target]=child.revision;
            if (isMdxFile(target))
              documentCharacters[target] = countDocumentCharacters(child.content);
            const length=Buffer.byteLength(child.content);
            bytes+=length;
            files.push({path:target,bytes:length,kind:target.endsWith(".mdx")?"markdown":"other",is_text:true,readonly:child.encoding!=="UTF-8"});
            if(child.encoding==="UTF-8")pending.set(target,child.content);
          }catch{/* Missing dependencies stay visible in diagnostics. */}
        }
      }catch{/* Keep malformed drafts editable. */}
    }
  }
  const preview =
    mdx && encoding === "UTF-8"
      ? expandMdx(
          name,
          (relative) => {
            if (relative === name) return content;
            try {
              const child = readMarkdownFile(file, relative);
              if (!seen.has(relative)) {
                seen.add(relative);
                sourceRevisions[relative] = child.revision;
                if (isMdxFile(relative))
                  documentCharacters[relative] = countDocumentCharacters(child.content);
                files.push({
                  path: relative,
                  bytes: Buffer.byteLength(child.content),
                  kind: "markdown",
                  is_text: true,
                  readonly: child.encoding !== "UTF-8",
                });
              }
              return child.encoding === "UTF-8" ? child.content : undefined;
            } catch {
              return undefined;
            }
          },
          false,undefined,exists,
        )
      : undefined;
  return {
    ...(mdx && { sourceRevisions }),
    ...(markdown && { documentCharacters }),
    format: mdx ? "mdx" : markdown ? "markdown" : "text",
    encoding,
    mode: "00",
    revision,
    contents: {
      schema_version: 1,
      entries: [{ id: "markdown-file", path: name, position: "1" }],
    },
    settings,
    files,
    issues: preview?.issues.map(item => item.status === "unverified" ? { ...item, severity: "warning" as const } : item) ?? [],
    settings_readonly: true,
    readonly: encoding !== "UTF-8" || (fs.statSync(file).mode & 0o222) === 0,
  };
}
export function createMarkdownFile(file: string) {
  if (!isMarkdownFile(file)) throw new Error(t("单 Markdown 工程须使用 .md 扩展名。"));
  write(file, "");
  return openMarkdownFile(file);
}
export function readMdxModule(file:string,name:string) {
  if(!isMdxFile(file)||!allowedMdxModule(name,false))throw new Error(t("禁止访问该引用：{0}",name));
  const target=resolveLocalMarkdownPath(file,name);
  if(fs.realpathSync.native(target)!==target || fs.statSync(target).size>mdxLimits.bytes)
    throw new Error(t("禁止访问该引用：{0}",name));
  const item=read(target,true);
  if(item.encoding!=="UTF-8")throw new Error(sourceEncodingWarning(item.encoding));
  return item.content;
}
export function listMdxFragments(file:string,name:string) {
  if(!isMdxFile(file)||!name.endsWith(".mdx"))return [];
  const dir=path.dirname(resolveLocalMarkdownPath(file,name));
  const prefix=name.slice(0,name.lastIndexOf("/")+1);
  return fs.readdirSync(dir,{withFileTypes:true}).filter(item=>item.isFile()&&item.name.endsWith(".mdx"))
    .slice(0,512).map(item=>prefix+item.name).filter(p=>p!==name);
}
export function readMdxDependency(file: string, internalPath: string) {
  if (
    !isMdxFile(file) ||
    (!/\.(?:mdx?|markdown)$/i.test(internalPath)&&!assetTypes.test(internalPath)) ||
    /^state\//i.test(internalPath)
  )
    throw new Error(t("工程中没有文件：{0}", internalPath));
  const target = resolveLocalMarkdownPath(file, internalPath);
  if (
    !fs.readdirSync(path.dirname(target)).includes(path.basename(target)) ||
    fs.realpathSync.native(target) !== target
  )
    throw new Error(t("工程中没有文件：{0}", internalPath));
  return { path: internalPath, ...read(target, true) };
}

export function readMarkdownFile(file: string, internalPath: string) {
  if (isMdxFile(file) && (internalPath.endsWith(".mdx")||assetTypes.test(internalPath)) && internalPath !== markdownEntry(file))
    return readMdxDependency(file, internalPath);
  if (internalPath !== markdownEntry(file)) throw new Error(t("单 Markdown 模式仅编辑当前 .md 文件。"));
  return { path: internalPath, ...read(file, true) };
}
export function saveMarkdownSnapshot(file: string, snapshot: SaveSnapshot) {
  const current = read(file, true);
  if (!snapshot || snapshot.revision !== current.revision)
    throw new Error(t("磁盘 Markdown 已被其他进程修改，未覆盖文件。"));
  if (
    snapshot.settings !== undefined ||
    snapshot.positions !== undefined ||
    snapshot.outline !== undefined
  )
    throw new Error(t("单 Markdown 工程没有 TOML 设置或文稿编排。"));
  const texts = [...(snapshot.text ? [snapshot.text] : []), ...(snapshot.texts ?? [])];
  if (isMdxFile(file)) {
    const entry = markdownEntry(file);
    const requested = new Set<string>();
    const associated=texts.some(item=>assetTypes.test(item.path))?openMarkdownFile(file).sourceRevisions:undefined;
    const changes = texts.map((item) => {
      if (assetTypes.test(item.path)&&!Object.hasOwn(associated??{},item.path))throw Error("仅允许保存已关联的模块");
      if (requested.has(item.path)) throw new Error(t("草稿无效。"));
      requested.add(item.path);
      const baseline = readMarkdownFile(file, item.path);
      if (baseline.encoding !== "UTF-8") throw new Error(sourceEncodingWarning(baseline.encoding));
      if (
        (item.path === entry ? current.revision : item.revision) !== baseline.revision &&
        baseline.content !== item.content
      )
        throw new Error(item.path + " · " + t("磁盘 Markdown 已被其他进程修改，未覆盖文件。"));
      if (
        typeof item.content !== "string" ||
        item.content.includes("\0") ||
        /[\uD800-\uDFFF]/u.test(item.content) ||
        Buffer.byteLength(item.content) > limit
      )
        throw new Error(t("Markdown 内容无效或超过 64 MiB。"));
      return { ...item, baseline };
    });
    // A failed partial save must leave the entry's base revision available for a retry.
    changes.sort((a, b) => Number(a.path === entry) - Number(b.path === entry));
    for (const [index, item] of changes.entries()) {
      try {
        if (item.content !== item.baseline.content)
          write(resolveLocalMarkdownPath(file, item.path), item.content, item.baseline.revision);
      } catch (error) {
        throw new Error(
          t(
            "已保存 {0}，失败 {1}，待保存 {2}",
            changes
              .slice(0, index)
              .map((x) => x.path)
              .join(", ") || "—",
            item.path,
            changes
              .slice(index + 1)
              .map((x) => x.path)
              .join(", ") || "—",
          ) +
            " · " +
            String(error),
        );
      }
    }
    const loaded = openMarkdownFile(file);
    for (const item of changes)
      if (item.path !== entry) loaded.sourceRevisions![item.path] = digest(Buffer.from(item.content));
    return loaded;
  }
  if (texts.length > 1) throw new Error(t("单 Markdown 工程只能保存当前文件。"));
  if (texts.length) {
    if (texts[0].path !== path.basename(file))
      throw new Error(t("不能修改单 Markdown 工程以外的文件。"));
    if (current.encoding !== "UTF-8") throw new Error(sourceEncodingWarning(current.encoding));
    if (texts[0].content !== current.content) write(file, texts[0].content, current.revision);
  }
  return openMarkdownFile(file);
}
// The destination is approved for writing this file only. Compare paths without
// probing siblings of the selected output or inheriting the original root grant.
export function inspectMdxCopy(file: string, output: string, name: string, content: string) {
  if (!isMdxFile(file) || !isMdxFile(output)) throw new Error(t("草稿无效。"));
  const source = resolveLocalMarkdownPath(file, name);
  if (Buffer.byteLength(content) > mdxLimits.bytes) return [t("MDX 展开超过 8 MiB。")];
  const parsed = parseMdx(name, content);
  const report = parsed.issues.map((issue) => issue.message);
  for (const ref of parsed.references) {
    if (/^[?#]/.test(ref.url)) continue;
    const before = resolveReference(name, ref.url, ref.media);
    const after = resolveReference(path.basename(output), ref.url, ref.media);
    if (after.kind === "external") continue;
    const label = name + ":" + ref.location.line + " · " + ref.url;
    if (after.kind === "unsafe") report.push(label + " · " + after.message);
    else if (before.kind !== "local" || path.dirname(source) !== path.dirname(output)) {
      report.push(label + " → " + path.join(path.dirname(output), after.path));
    }
  }
  return report;
}

export function copyMarkdownDraft(file: string, output: string, snapshot: SaveSnapshot) {
  const texts = [...(snapshot.text ? [snapshot.text] : []), ...(snapshot.texts ?? [])];
  if (isMdxFile(file)) {
    if (texts.length !== 1 || !isMdxFile(output)) throw new Error(t("草稿无效。"));
    readMarkdownFile(file, texts[0].path);
    write(output, texts[0].content);
    return;
  }
  if (
    (isMarkdownFile(file) ? !isMarkdownFile(output) || isMdxFile(output) : isMdkFile(output)) ||
    texts.length !== 1 ||
    texts[0].path !== path.basename(file)
  )
    throw new Error(t("请选择 .md 输出路径，并提供当前文稿的草稿。"));
  write(output, texts[0].content);
}
export function readMarkdownResourceBytes(file: string, relative: string) {
  const target = resolveLocalMarkdownPath(file, relative),
    info = fs.statSync(target);
  if (!info.isFile() || (isMdxFile(file) && info.nlink !== 1) || info.size > limit)
    throw new Error(t("资源无效或超过 64 MiB。"));
  return fs.readFileSync(target);
}
export function readMarkdownResource(file: string, relative: string) {
  const bytes = readMarkdownResourceBytes(file, relative);
  checkMedia(relative, bytes);
  const mime = detectMediaType(bytes);
  if (
    !mime ||
    !(
      mime.startsWith("image/") ||
      mime.startsWith("audio/") ||
      mime.startsWith("video/")
    )
  )
    throw new Error(t("此资源不支持直接预览。"));
  if (mime === "image/svg+xml") assertPassiveSvg(bytes);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

export function readMarkdownFont(file: string, relative: string) {
  if (!relative.startsWith("resources/")) throw new Error(t("字体路径无效。"));
  return fontDataUrl(relative, readMarkdownResourceBytes(file, relative));
}

export function listMarkdownFonts(file: string): string[] {
  const directory = "resources/font";
  try {
    return fs.readdirSync(resolveLocalMarkdownPath(file, directory), { withFileTypes: true })
      .filter((entry) => entry.isFile() && isFontFile(entry.name))
      .map((entry) => `${directory}/${entry.name}`)
      .sort();
  } catch {
    return [];
  }
}

export function packMarkdownFont(file: string, name: string, bytes: Buffer, revision: string) {
  if (read(file).revision !== revision)
    throw new Error(t("工程版本已变化，请重新导入字体。"));
  const relative = `resources/font/${name}`;
  const target = resolveLocalMarkdownPath(file, relative);
  if (fs.statSync(target, { throwIfNoEntry: false })?.size === bytes.length &&
    fs.readFileSync(target).equals(bytes)) return { path: relative, revision };
  return publishMarkdownResources(file, [{ name, kind: "font", bytes }], ([resource]) => ({
    path: resource.path, revision,
  }));
}
export function insertMarkdownResources(
  file: string,
  sources: InsertionSource[],
  insertion: ResourceInsertion,
): ResourceInsertionResult {
  const current = read(file);
  if (insertion?.revision !== current.revision)
    throw new Error(t("工程版本已变化，请重新插入。"));
  if (
    (isMdxFile(file)?!isMdxFile(insertion.text?.path):insertion.text?.path !== path.basename(file)) ||
    typeof insertion.text?.content !== "string" ||
    typeof insertion.marker !== "string" ||
    !/^[A-Za-z0-9]{24,100}$/.test(insertion.marker) ||
    insertion.text.content.split(insertion.marker).length !== 2
  )
    throw new Error(t("资源插入位置无效。"));
  if (
    insertion.settings !== undefined ||
    insertion.positions !== undefined ||
    insertion.outline !== undefined ||
    insertion.texts?.length
  )
    throw new Error(t("单 Markdown 工程只能修改当前文件。"));
  if(isMdxFile(file)){
    const original=readMarkdownFile(file,insertion.text.path);
    if(original.encoding!=="UTF-8" || (insertion.text.path!==markdownEntry(file)&&original.revision!==insertion.text.revision))
      throw new Error(t("工程版本已变化，请重新插入。"));
  }
  const assets = loadInsertionAssets(sources);
  return publishMarkdownResources(file, assets, (resources) => {
    const markdown = resources
      .map((resource, index) => {
        const url = isMdxFile(file)?relativeReference(insertion.text.path,resource.path):resource.path.split("/").map(encodeURIComponent).join("/");
        return resource.kind === "image"
          ? imageMarkdown(url, assets[index].name)
          : "[" +
              assets[index].name.replace(/[\\[\]]/g, (c) => "\\" + c) +
              "](" +
              markdownDestination(url) +
              ")";
      })
      .join("\n\n");
    const content = insertion.text.content.replace(insertion.marker, () => markdown);
    const project = saveMarkdownSnapshot(file, {
      revision: current.revision,
      text: { ...insertion.text, content },
    });
    return { project, content, resources };
  });
}

function publishMarkdownResources<T>(
  file: string,
  assets: { name: string; kind: ResourceFile["kind"]; bytes: Buffer }[],
  finish: (resources: ResourceFile[]) => T,
) {
  const published: string[] = [], directories: string[] = [];
  const resources: ResourceFile[] = [];
  try {
    for (const asset of assets) {
      const directory = "resources/" + asset.kind;
      const suffix = path.extname(asset.name),
        stem = asset.name.slice(0, asset.name.length - suffix.length);
      let relative = directory + "/" + asset.name,
        n = 2;
      while (
        fs.existsSync(resolveLocalMarkdownPath(file, relative)) ||
        resources.some((r) => r.path === relative)
      )
        relative = directory + "/" + stem + "-" + n++ + suffix;
      const target = resolveLocalMarkdownPath(file, relative);
      for (const part of ["resources", directory]) {
        const folder = resolveLocalMarkdownPath(file, part);
        if (!fs.existsSync(folder)) {
          fs.mkdirSync(folder);
          directories.push(folder);
        }
      }
      const fd = fs.openSync(target, "wx");
      published.push(target);
      try {
        fs.writeFileSync(fd, asset.bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      resources.push({
        path: relative,
        kind: asset.kind,
        bytes: asset.bytes.length,
      });
    }
    return finish(resources);
  } catch (error) {
    for (const target of published.reverse()) fs.unlinkSync(target);
    for (const directory of directories.reverse()) fs.rmdirSync(directory);
    throw error;
  }
}
