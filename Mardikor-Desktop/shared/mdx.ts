import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfmToMarkdown } from "mdast-util-gfm";
import type { Root } from "mdast";
import type { Position } from "unist";
import type { Program } from "estree";
import { headingAnchorAllocator } from "./mdk-anchors";
import { relativeReference, resolveReference } from "./references";
import { sourceLocation } from "./diagnostic-location";
import type { SourceLocation, ValidationIssue } from "./mdk";
import { mdxBuiltins, mdxLimits, modulePath } from "./mdx-runtime";
import { t } from "./i18n";

const reader = unified()
  .use(remarkParse)
  .use(remarkMdx)
  .use(remarkGfm)
  .use(remarkFrontmatter, ["yaml"])
  .freeze();
export { mdxLimits };
const encoder = new TextEncoder();
const byteLength = (s: string) => encoder.encode(s).length;
const moduleTabs = "@theme/Tabs",
  moduleItem = "@theme/TabItem";
type Attribute = {
  type: string;
  name?: string;
  position: Position;
  value: string | null | { data?: { estree?: Program } };
};
type Ast = {
  type: string;
  name?: string;
  position: Position;
  value?: string;
  children?: Ast[];
  data?: { estree?: Program };
  attributes?: Attribute[];
  url?: string;
  title?: string;
  lang?: string;
  meta?: string;
  alt?: string;
  depth?: number;
  identifier?: string;
  label?: string;
  checked?: boolean;
  ordered?: boolean;
  start?: number;
  align?: (string | null)[];
};
export interface MdxNode {
  type: string;
  children?: MdxNode[];
  value?: string;
  url?: string;
  title?: string;
  lang?: string;
  meta?: string;
  alt?: string;
  depth?: number;
  anchor?: string;
  identifier?: string;
  label?: string;
  checked?: boolean;
  ordered?: boolean;
  start?: number;
  align?: (string | null)[];
  selected?: boolean;
  block?: boolean;
  location?: SourceLocation;
  instance?: number;
}
export interface MdxReference {
  url: string;
  media: boolean;
  imported: boolean;
  start: number;
  end: number;
  location: SourceLocation;
}
export interface MdxResult {
  nodes: MdxNode[];
  issues: ValidationIssue[];
  frontmatter?: string;
  dependencies: string[];
  bytes: number;
  calls: number;
}
export interface MdxEdit {
  start: number;
  end: number;
  text: string;
}
export type MdxAction =
  "tabs" | "details" | "include" | "add" | "rename" | "default" | "remove" | "earlier" | "later";
const offset = (node: { position: Position }) => node.position.start.offset!;
const end = (node: { position: Position }) => node.position.end.offset!;
const comment = (n: Ast) =>
  (n.type === "mdxFlowExpression" || n.type === "mdxTextExpression") &&
  n.data?.estree?.body.length === 0;
const meaningful = (n: Ast) => !comment(n) && (n.type !== "text" || !!n.value?.trim());
const plain = (n: MdxNode): string =>
  n.type === "break"
    ? " "
    : n.type.startsWith("mdx") && !n.children
      ? ""
      : (n.alt ?? n.value ?? (n.children ?? []).map(plain).join(""));
const text = (value: string): MdxNode => ({ type: "text", value });
const para = (children: MdxNode[]): MdxNode => ({ type: "paragraph", children });
function visit(node: Ast, run: (n: Ast) => void) {
  run(node);
  for (const child of node.children ?? []) visit(child, run);
}
function attrs(node: Ast, strings: string[], flags: string[]) {
  const out = new Map<string, string | boolean>();
  for (const attr of node.attributes ?? []) {
    const name = attr.name;
    if (attr.type !== "mdxJsxAttribute" || !name || out.has(name)) return;
    let value: unknown = attr.value ?? true;
    if (attr.value && typeof attr.value === "object") {
      const expr = attr.value.data?.estree?.body[0];
      if (expr?.type !== "ExpressionStatement" || expr.expression.type !== "Literal") return;
      value = expr.expression.value;
    }
    if (typeof value === "string" && strings.includes(name) && value.trim()) out.set(name, value);
    else if (typeof value === "boolean" && flags.includes(name)) out.set(name, value);
    else return;
  }
  return out;
}

export function parseMdx(path: string, source: string, packaged = false, exists?:(name:string)=>boolean) {
  const input = source.replace(/^\uFEFF/, "");
  const lines = input.split(/\r\n?|\n/);
  const issues: ValidationIssue[] = [];
  const bindings = new Map<string, string>();
  const runtimeImports = new Map<string, SourceLocation>();
  const imports = new Set<string>();
  const references: MdxReference[] = [];
  const headings = new Map<number, string>();
  const names = new Set<string>();
  const definitions = new Map<string, Ast>();
  const locatePoint = (line: number, column: number, endColumn?: number) => {
    const bom = line === 1 && source.startsWith("\uFEFF") ? 1 : 0;
    return sourceLocation(
      path,
      (bom ? "\uFEFF" : "") + (lines[line - 1] ?? ""),
      line,
      column + bom,
      endColumn === undefined ? undefined : endColumn + bom,
    );
  };
  const locate = (n: Ast) => {
    const { start, end } = n.position;
    return locatePoint(start.line, start.column, end.line === start.line ? end.column : undefined);
  };
  const problem = (location: SourceLocation, message: string, unsupported = false) => {
    issues.push({
      path,
      scope: "content",
      severity: "error",
      status: unsupported ? "unverified" : "fail",
      code: unsupported ? "app.mardikor.mdx.unsupported" : "app.mardikor.mdx.invalid",
      message: unsupported
        ? t("{0} 静态预览与导出不执行动态代码，可切换「沙箱交互运行」预览。", message)
        : message,
      location,
    });
  };
  let tree: Ast | undefined;
  const allocate = headingAnchorAllocator();
  try {
    tree = reader.parse(input) as unknown as Ast;
    visit(tree, (n) => {
      if (n.type === "heading") {
        let dynamic = false;
        visit(n, (child) => {
          if (
            child.type.startsWith("mdx") &&
            !comment(child) &&
            !(child.type === "mdxJsxTextElement" && child.name == null)
          )
            dynamic = true;
        });
        if (!dynamic) headings.set(offset(n), allocate(plain(n)));
      }
      if (n.type === "definition" && n.identifier && !definitions.has(n.identifier))
        definitions.set(n.identifier, n);
      if (n.url !== undefined)
        references.push({
          url: n.url,
          media: n.type === "image",
          imported: false,
          start: offset(n),
          end: end(n),
          location: locate(n),
        });
      if (n.type !== "mdxjsEsm") return;
      for (const stmt of n.data?.estree?.body ?? []) {
        const start = stmt.loc?.start;
        const at = start ? locatePoint(start.line, start.column + 1) : locate(n);
        const url = "source" in stmt && stmt.source ? String(stmt.source.value) : undefined;
        let target: string | undefined;
        if (url !== undefined && !mdxBuiltins.has(url)) {
          try {
            target = modulePath(path, url, packaged, exists, true);
          } catch (error) {
            problem(at, (error as Error).message);
            continue;
          }
        }
        if (stmt.type !== "ImportDeclaration") {
          if (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") {
            const declaration = stmt.declaration;
            if (declaration && "id" in declaration && declaration.id) names.add(declaration.id.name);
            if (declaration?.type === "VariableDeclaration")
              for (const binding of declaration.declarations)
                if (binding.id.type === "Identifier") names.add(binding.id.name);
          }
          if (target) runtimeImports.set(target, at);
          problem(at, t("JavaScript 导出声明。"), true);
          continue;
        }
        const spec = stmt.specifiers[0];
        if (url === undefined) continue;
        let duplicate = false;
        for (const x of stmt.specifiers) {
          const name = x.local.name;
          if (imports.has(name)) {
            duplicate = true;
            problem(at, t("重复的导入名称：{0}", name));
          }
          names.add(name);
          imports.add(name);
        }
        if (duplicate) continue;
        if (
          stmt.specifiers.length !== 1 ||
          spec?.type !== "ImportDefaultSpecifier" ||
          !/^[A-Z_$]/.test(spec.local.name) ||
          stmt.attributes?.length ||
          !(target?.endsWith(".mdx") || url === moduleTabs || url === moduleItem)
        ) {
          if (target) runtimeImports.set(target, at);
          problem(at, t("交互模块导入：{0}。", url), true);
          continue;
        }
        if (target) {
          const range = stmt.source.range!;
          const point = stmt.source.loc!.start;
          references.push({
            url,
            media: false,
            imported: true,
            start: range[0],
            end: range[1],
            location: locatePoint(point.line, point.column + 1),
          });
        }
        bindings.set(spec.local.name, url);
      }
    });
  } catch (error) {
    const e = error as { line?: number; column?: number; message: string };
    const line = e.line ?? 1;
    issues.push({
      path,
      scope: "content",
      severity: "error",
      code: "app.mardikor.mdx.syntax",
      status: "fail",
      location: locatePoint(line, e.column ?? 1, (e.column ?? 1) + 1),
      message: e.message,
    });
    tree = undefined;
  }
  return {
    path,
    input,
    bytes: byteLength(source),
    tree,
    bindings,
    runtimeImports,
    names,
    issues,
    references,
    headings,
    definitions,
    locate,
  };
}

export function mdxHeadings(path: string, source: string) {
  const parsed = parseMdx(path, source);
  const stack: number[] = [];
  const headings: import("./markdown").MarkdownHeading[] = [];
  if (parsed.tree)
    visit(parsed.tree, (node) => {
      if (node.type !== "heading") return;
      const level = node.depth!;
      while (stack.length && stack.at(-1)! >= level) stack.pop();
      headings.push({
        index: headings.length,
        level,
        depth: stack.length,
        title: plain(node),
        line: node.position.start.line,
        anchor: parsed.headings.get(offset(node)),
      });
      stack.push(level);
    });
  return headings;
}

type Parsed = ReturnType<typeof parseMdx>;
export function mdxTarget(file: string, url: string, packaged: boolean, exists?:(name:string)=>boolean) {
  if (url.split("/").some((part) => /^(?:%2e|\.)(?:%2e|\.)?$/i.test(part) && part.includes("%")))
    throw new Error(t("文稿引用超出允许范围或无效：{0}", url));
  const result = {kind:"local",path:modulePath(file,url,packaged,exists),suffix:""};
  if (
    result.kind !== "local" ||
    result.suffix ||
    !result.path.endsWith(".mdx") ||
    (packaged && !result.path.startsWith("markdown/")) ||
    result.path.startsWith("state/")
  )
    throw new Error(t("文稿引用超出允许范围或无效：{0}", url));
  return result.path;
}

function groupInfo(node: Ast, doc: Parsed) {
  const group = attrs(node, ["defaultValue"], []);
  const children = (node.children ?? []).filter(meaningful);
  if (!group || !children.length) return;
  const items: { node: Ast; value: string; label: string; selected: boolean }[] = [];
  const values = new Set<string>();
  for (const child of children) {
    if (doc.bindings.get(child.name ?? "") !== moduleItem) return;
    const attributes = attrs(child, ["value", "label"], ["default"]);
    const value = attributes?.get("value");
    if (typeof value !== "string" || values.has(value)) return;
    values.add(value);
    items.push({
      node: child,
      value,
      label: String(attributes?.get("label") ?? value),
      selected: attributes?.get("default") === true,
    });
  }
  const defaults = items.filter((i) => i.selected);
  const initial = String(group.get("defaultValue") ?? defaults[0]?.value ?? items[0].value);
  if (defaults.length > 1 || !values.has(initial)) return;
  return { items, initial };
}

export interface TabRange extends Position {
  items: Position[];
}

export function mdxTabRanges(doc: Parsed) {
  const ranges: TabRange[] = [];
  if (doc.tree)
    visit(doc.tree, (node) => {
      if (doc.bindings.get(node.name ?? "") !== moduleTabs) return;
      const info = groupInfo(node, doc);
      ranges.push({ ...node.position, items: info?.items.map((item) => item.node.position) ?? [] });
    });
  return ranges;
}

// Only plain data crosses the process boundary. Never pass ESTree, JSX props or HTML to the renderer.
export function expandMdx(
  entry: string,
  read: (path: string) => string | undefined,
  packaged = true,
  cached = new Map<string, Parsed>(),
  exists?:(name:string)=>boolean,
): MdxResult {
  const result: MdxResult = { nodes: [], issues: [], dependencies: [], bytes: 0, calls: 0 };
  const dependencies = new Set<string>();
  const stack: string[] = [];
  let instance = 0;
  function expand(path: string, at?: SourceLocation): MdxNode[] {
    const fail = (message: string, code: string, status: "fail" | "unverified" = "fail") => {
      const chain = [...stack, path].join(" → ");
      result.issues.push({
        severity: "error",
        status,
        scope: "content",
        code,
        path: at?.path ?? path,
        location: at,
        message: message + " · " + chain,
      });
      return [{ type: "problem", block: true, value: message, location: at }] as MdxNode[];
    };
    dependencies.add(path);
    if (stack.includes(path)) return fail(t("文稿循环引用"), "app.mardikor.mdx.cycle");
    if (stack.length > mdxLimits.depth || (stack.length && ++result.calls > mdxLimits.calls))
      return fail(t("MDX 嵌套超过 8 层或展开超过 64 次。"), "mdk.limit.exceeded", "unverified");
    let parsed = cached.get(path);
    const source = parsed?.input ?? read(path);
    if (source === undefined) return fail(t("引用文稿缺失或无法读取。"), "mdk.content.missing");
    result.bytes += parsed?.bytes ?? byteLength(source);
    if (result.bytes > mdxLimits.bytes)
      return fail(t("MDX 展开超过 8 MiB。"), "mdk.limit.exceeded", "unverified");
    if (!parsed) {
      parsed = parseMdx(path, source, packaged, exists);
      cached.set(path, parsed);
    }
    const doc = parsed;
    result.issues.push(...doc.issues);
    if (!doc.tree)
      return [
        { type: "problem", block: true, value: doc.issues[0].message, location: doc.issues[0].location },
      ];
    stack.push(path);
    const id = instance++;
    const children = (node: Ast): MdxNode[] => (node.children ?? []).flatMap(convert);
    function convert(n: Ast): MdxNode[] {
      const location = doc.locate(n);
      const problem = (message: string, unsupported = true) => {
        result.issues.push({
          path,
          severity: "error",
          scope: "content",
          status: unsupported ? "unverified" : "fail",
          code: unsupported ? "app.mardikor.mdx.unsupported" : "app.mardikor.mdx.invalid",
          message: unsupported
            ? t("{0} 静态预览与导出不执行动态代码，可切换「沙箱交互运行」预览。", message)
            : message,
          location,
        });
        return [
          {
            type: "problem",
            location,
            block: n.type === "mdxFlowExpression" || n.type === "mdxJsxFlowElement" || n.type === "html",
            value: doc.input.slice(offset(n), end(n)),
          },
        ];
      };
      if (n.type === "yaml") {
        if (id === 0) result.frontmatter = n.value;
        return [];
      }
      if (
        n.type === "mdxjsEsm" &&
        doc.issues.some(
          (i) =>
            i.location && i.location.line >= location.line && i.location.line <= n.position.end.line,
        )
      )
        return [{ type: "problem", location, block: true, value: doc.input.slice(offset(n), end(n)) }];
      if (n.type === "mdxjsEsm" || n.type === "definition" || comment(n)) return [];
      if (n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement") {
        if (n.name == null) return children(n);
        const binding = doc.bindings.get(n.name);
        if (binding === moduleTabs) {
          const group = groupInfo(n, doc);
          if (!group)
            return [
              ...problem(t("标签组属性不受支持，或标签值与默认项无效。"), false),
              ...(n.children ?? []).flatMap(children),
            ];
          return [
            {
              type: "tabs",
              location,
              children: group.items.map((item) => ({
                type: "tab",
                label: item.label,
                value: item.value,
                selected: item.value === group.initial,
                location: doc.locate(item.node),
                children: children(item.node),
              })),
            },
          ];
        }
        if (n.name === "summary")
          return problem(t("摘要只能作为折叠区的首个子项，且只能出现一次。"), false);
        if (n.name === "details") {
          const options = attrs(n, [], ["open"]);
          const blocks = (n.children ?? []).filter(meaningful);
          const first = blocks[0];
          const head =
            first?.type === "paragraph" && first.children?.length === 1 ? first.children[0] : first;
          const summary = head?.name === "summary" ? head : undefined;
          if (
            blocks
              .slice(summary ? 1 : 0)
              .some(
                (b) =>
                  b.name === "summary" ||
                  (b.type === "paragraph" && b.children?.some((c) => c.name === "summary")),
              )
          )
            return problem(t("摘要只能作为折叠区的首个子项，且只能出现一次。"), false);
          if (!options || summary?.attributes?.length)
            return problem(t("静态折叠区仅支持固定的 open 属性。"));
          const label = summary ? children(summary) : [text(t("详情"))];
          return [
            {
              type: "details",
              location,
              selected: !!options.get("open"),
              children: [
                { type: "summary", children: label },
                ...blocks.slice(summary ? 1 : 0).flatMap(convert),
              ],
            },
          ];
        }
        if (
          binding &&
          binding !== moduleItem &&
          !n.attributes?.length &&
          !n.children?.length &&
          n.type === "mdxJsxFlowElement"
        ) {
          let target: string;
          try {
            target = mdxTarget(path, binding, packaged, exists);
          } catch (error) {
            return problem((error as Error).message, false);
          }
          return [{ type: "include", location, value: target, children: expand(target, location) }];
        }
        return problem(t("静态预览无法展开组件：{0}。", n.name));
      }
      if (n.type.startsWith("mdx") || n.type === "html") return problem(t("JavaScript 表达式。"));
      const ref =
        n.type === "linkReference" || n.type === "imageReference"
          ? doc.definitions.get(n.identifier!)
          : n;
      if (!ref) return problem(t("引用定义不存在。"), false);
      const { value, lang, meta, alt, depth, checked, ordered, start, align } = n;
      const out: MdxNode = {
        type: n.type === "footnoteReference" ? n.type : n.type.replace(/Reference$/, ""),
        value,
        lang,
        meta,
        alt,
        depth,
        checked,
        ordered,
        start,
        align,
        location,
        instance: id,
        title: ref.title,
      };
      if (n.type === "heading") {
        out.anchor = doc.headings.get(offset(n));
      }
      if (n.identifier && n.type.startsWith("footnote"))
        out.label = out.identifier = "m" + id + "-" + n.identifier;
      if (ref.url !== undefined) {
        const target = resolveReference(path, ref.url, n.type.startsWith("image"));
        if (target.kind === "unsafe" || (target.kind === "local" && target.path.startsWith("state/")))
          return problem(t("禁止访问该引用：{0}", ref.url), false);
        out.url =
          target.kind === "local" ? relativeReference(entry, target.path) + target.suffix : target.url;
        if (target.kind === "local" && target.path === path && target.suffix.startsWith("#"))
          out.url = target.suffix;
      }
      if (n.children) out.children = children(n);
      return [out];
    }
    const output = children(doc.tree);
    stack.pop();
    return output;
  }
  result.nodes = expand(entry);
  result.dependencies = [...dependencies];
  return result;
}

// Produce Markdown from the static tree. Reserve headings in output order before resolving self links.
export function staticMdx(
  result: MdxResult,
  options: { lossy?: boolean; compatible?: boolean; footnotes?: boolean } = {},
) {
  if (
    result.issues.length &&
    (!options.lossy || result.issues.some((i) => i.code !== "app.mardikor.mdx.unsupported"))
  )
    throw new Error(
      result.issues.map((i) => i.path + ":" + (i.location?.line ?? 1) + " " + i.message).join("\n"),
    );
  const assign = headingAnchorAllocator(),
    anchors = new Map<string, string>();
  let depth = 0;
  const links: MdxNode[] = [];
  function project(nodes: MdxNode[], inside = false): MdxNode[] {
    return nodes.flatMap((node): MdxNode[] => {
      const { children = [], type } = node;
      const title = (nodes: MdxNode[]) => para([{ type: "strong", children: nodes }]);
      if (type === "problem")
        return node.block
          ? [title([text(t("源码占位"))]), { type: "code", lang: "mdx", value: node.value }]
          : [{ type: "inlineCode", value: t("源码占位") + " " + node.value?.replace(/\r\n?|\n/g, " ") }];
      if (type === "include") return project(children, inside);
      if (type === "details")
        return [title(project(children[0].children ?? [], true)), ...project(children.slice(1), true)];
      if (type === "tabs") {
        const level = depth + 1;
        const previous = depth;
        const output = children.flatMap((tab) => {
          const label = [text(tab.label!)];
          const asHeading = options.compatible && !inside && level <= 6;
          if (asHeading) assign(tab.label!);
          return [
            asHeading ? { type: "heading", depth: level, children: label } : title(label),
            ...project(tab.children ?? [], true),
          ];
        });
        depth = previous;
        return output;
      }
      if (type === "heading") {
        if (!inside) depth = node.depth!;
        anchors.set(node.instance + ":" + node.anchor, assign(plain(node)));
      }
      if (options.footnotes === false) {
        if (type === "footnoteReference") return [text("[" + node.identifier + "]")];
        if (type === "footnoteDefinition")
          return [title([text("[" + node.identifier + "]")]), ...project(children, true)];
      }
      const out = { ...node };
      if (out.url?.startsWith("#")) links.push(out);
      if (node.children) out.children = project(children, true);
      return [out];
    });
  }
  const root = { type: "root", children: project(result.nodes) };
  for (const link of links) {
    let fragment: string;
    try {
      fragment = decodeURIComponent(link.url!.slice(1));
    } catch {
      throw new Error(t("链接片段编码无效。"));
    }
    const anchor = anchors.get(link.instance + ":" + fragment);
    if (anchor) link.url = "#" + encodeURIComponent(anchor);
  }
  const markdown = toMarkdown(root as Root, {
    extensions: [gfmToMarkdown()],
    bullet: "-",
    emphasis: "*",
    fences: true,
    // Preserve literal punctuation when the destination also enables Markdown-only extensions.
    unsafe: options.compatible
      ? ["$", "=", "{", "}", "!"].map((character) => ({ character, inConstruct: "phrasing" as const }))
      : [],
    resourceLink: true,
  });
  return { markdown, anchors };
}

export function applyMdxEdits(value: string, edits: MdxEdit[]) {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), value);
}

export function rewriteMdxPaths(
  file: string,
  source: string,
  map: (path: string) => string | undefined,
  fragment?: (path: string, hash: string) => string | undefined,
  lossy = false,
  skipImports=false,
  exists?:(p:string)=>boolean,
) {
  const doc = parseMdx(file, source,false,exists);
  if (!skipImports && doc.issues.some((i) => !lossy || i.code !== "app.mardikor.mdx.unsupported") || !doc.tree)
    throw new Error(t("无法安全改写 MDX 引用：{0}", file));
  visit(doc.tree, (n) => {
    if (!lossy && (n.type === "mdxTextExpression" || n.type === "mdxFlowExpression") && !comment(n))
      throw new Error(t("动态表达式可能引用该路径：{0}", file));
  });
  const dest = map(file) ?? file;
  const edits: MdxEdit[] = [];
  for (const ref of doc.references) {
    if(skipImports&&ref.imported)continue;
    const target = resolveReference(file, ref.url, ref.media);
    if (target.kind !== "local") continue;
    const next = map(target.path) ?? target.path;
    let suffix = target.suffix;
    if (fragment && suffix.startsWith("#")) {
      const replaced = fragment(target.path, decodeURIComponent(suffix.slice(1)));
      if (replaced) suffix = "#" + encodeURIComponent(replaced);
    }
    if (next === target.path && file === dest && suffix === target.suffix) continue;
    const original = resolveReference(dest, ref.url, ref.media);
    if (original.kind === "local" && original.path === next && original.suffix === suffix) continue;
    let url =
      relativeReference(dest, next)
        .replaceAll("(", "%28")
        .replaceAll(")", "%29")
        .replaceAll("'", "%27") + suffix;
    if (ref.imported && !url.startsWith("../")) url = "./" + url;
    if (!ref.imported && ref.url.startsWith("#") && dest === next) url = suffix;
    if (ref.url === url) continue;
    if (ref.imported) edits.push({ start: ref.start, end: ref.end, text: JSON.stringify(url) });
    else {
      const raw = doc.input.slice(ref.start, ref.end);
      const i = raw.lastIndexOf(ref.url);
      if (i < 0 || !ref.url || raw.indexOf(ref.url) !== i)
        throw new Error(t("引用位置不明确：{0}", ref.url));
      edits.push({ start: ref.start + i, end: ref.start + i + ref.url.length, text: url });
    }
  }
  if (!edits.length) return source;
  const value = applyMdxEdits(doc.input, edits);
  const check = parseMdx(dest, value,false,exists);
  if (
    !skipImports && check.issues.some((i) => !lossy || i.code !== "app.mardikor.mdx.unsupported") ||
    check.references.length !== doc.references.length ||
    check.references.some((ref, i) => {
      if(skipImports&&ref.imported)return false;
      const was = resolveReference(file, doc.references[i].url);
      const now = resolveReference(dest, ref.url);
      return was.kind === "local" && (now.kind !== "local" || now.path !== (map(was.path) ?? was.path));
    })
  )
    throw new Error(t("MDX 路径改写验证失败。"));
  return (source.startsWith("\uFEFF") ? "\uFEFF" : "") + value;
}

// All ranges are offsets in the BOM-free Monaco buffer. No full-document printer is used.
export function mdxEdits(
  path: string,
  source: string,
  cursor: number,
  action: MdxAction,
  value = "",
  insertAfterBlock = false,
): MdxEdit[] {
  const doc = parseMdx(path, source);
  const invalid = () => new Error(t("无法安全修改此处。请检查语法、绑定和静态属性，或直接编辑源码。"));
  if (
    !doc.tree ||
    doc.issues.some((issue) => issue.status === "fail") ||
    cursor < 0 ||
    cursor > doc.input.length
  )
    throw invalid();
  const nl = source.includes("\r\n") ? "\r\n" : "\n";
  const edits: MdxEdit[] = [];
  const insert = (pos: number, text: string) =>
    edits.push({ start: pos, end: pos, text: text.replaceAll("\n", nl) });
  const imports: string[] = [];
  function bind(url: string, base: string) {
    for (const [name, module] of doc.bindings) if (module === url) return name;
    let name = base;
    for (let i = 2; doc.names.has(name); i++) name = base + i;
    doc.names.add(name);
    imports.push("import " + name + " from " + JSON.stringify(url));
    return name;
  }
  const item = (tag: string, key: string, label: string) =>
    "<" + tag + ' value="' + key + '" label="' + label + '">\n\n' + t("内容") + "\n\n</" + tag + ">";
  if (action === "tabs" || action === "details" || action === "include") {
    const blocks = doc.tree.children ?? [];
    let boundary = 0;
    for (const block of blocks) {
      if (block.type !== "yaml" && block.type !== "mdxjsEsm") break;
      boundary = end(block);
    }
    if (insertAfterBlock) {
      cursor = Math.max(cursor, boundary);
      const containing = blocks.find((n) => offset(n) < cursor && cursor < end(n));
      if (containing) cursor = end(containing);
    }
    if (cursor < boundary || blocks.some((n) => offset(n) < cursor && cursor < end(n))) throw invalid();
    let body: string;
    if (action === "tabs") {
      const tabs = bind(moduleTabs, "Tabs"),
        tab = bind(moduleItem, "TabItem");
      body =
        "<" +
        tabs +
        ' defaultValue="one">\n' +
        item(tab, "one", t("选项一")) +
        "\n" +
        item(tab, "two", t("选项二")) +
        "\n</" +
        tabs +
        ">";
    } else if (action === "include") {
      if (!/^\.{1,2}\//.test(value) || mdxTarget(path, value, false) === path) throw invalid();
      body = "<" + bind(value, "Part") + " />";
    } else body = "<details>\n<summary>" + t("详情") + "</summary>\n\n" + t("内容") + "\n\n</details>";
    const prefix = imports.length ? imports.join("\n") + "\n\n" : "";
    if (prefix && cursor !== boundary) insert(boundary, (boundary ? "\n\n" : "") + prefix);
    insert(cursor, (cursor ? "\n\n" : "") + (cursor === boundary ? prefix : "") + body + "\n\n");
  } else {
    const groups: Ast[] = [];
    visit(doc.tree, (n) => {
      if (doc.bindings.get(n.name ?? "") === moduleTabs && offset(n) <= cursor && cursor <= end(n))
        groups.push(n);
    });
    const group = groups.at(-1);
    const info = group && groupInfo(group, doc);
    if (!group || !info) throw invalid();
    const selected = info.items.find((i) => offset(i.node) <= cursor && cursor <= end(i.node));
    const set = (n: Ast, name: string, v?: string) => {
      const attr = n.attributes?.find((a) => a.name === name);
      const replacement =
        v === undefined
          ? ""
          : name +
            '="' +
            v.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;") +
            '"';
      if (attr) edits.push({ start: offset(attr), end: end(attr), text: replacement });
      else if (v !== undefined) insert(offset(n) + 1 + n.name!.length, " " + replacement);
    };
    if (action === "add") {
      let i = info.items.length + 1;
      while (info.items.some((a) => a.value === "tab" + i)) i++;
      const last = info.items.at(-1)!.node;
      insert(end(last), "\n" + item(last.name!, "tab" + i, t("选项") + i));
    } else if (!selected) throw invalid();
    else if (action === "remove") {
      if (info.items.length === 1) throw invalid();
      edits.push({ start: offset(selected.node), end: end(selected.node), text: "" });
      if (selected.value === info.initial) {
        set(group, "defaultValue", info.items.find((i) => i !== selected)!.value);
        for (const it of info.items) if (it !== selected) set(it.node, "default");
      }
    } else if (action === "earlier" || action === "later") {
      const other = info.items[info.items.indexOf(selected) + (action === "earlier" ? -1 : 1)];
      if (!other) throw invalid();
      for (const [a, b] of [
        [selected.node, other.node],
        [other.node, selected.node],
      ])
        edits.push({ start: offset(a), end: end(a), text: doc.input.slice(offset(b), end(b)) });
    } else if (action === "rename") {
      if (!value.trim() || /[\r\n]/.test(value)) throw invalid();
      set(selected.node, "label", value);
    } else {
      set(group, "defaultValue", selected.value);
      for (const it of info.items) set(it.node, "default");
    }
  }
  const candidate = parseMdx(path, applyMdxEdits(doc.input, edits));
  if (candidate.issues.some((issue) => issue.status === "fail") || !candidate.tree) throw invalid();
  return edits;
}
