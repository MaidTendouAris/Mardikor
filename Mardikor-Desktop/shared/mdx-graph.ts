import { parse } from "@babel/parser";
import postcss from "postcss";
import { parseMdx, applyMdxEdits } from "./mdx";
import { aliases, modulePath, type Exists } from "./mdx-runtime";
import { relativeReference } from "./references";

export interface ModuleLink {
  spec: string;
  start: number;
  end: number;
  line: number;
  target?: string;
}
export function analyzeModule(
  file: string,
  source: string,
  packaged: boolean,
  exists: Exists,
) {
  const links: ModuleLink[] = [];
  const media: string[] = [];
  const symbols: { name: string; line: number }[] = [];
  let dynamic = false;
  const unresolved: string[] = [];
  const bom = Number(source.startsWith("\uFEFF"));
  const input = source.slice(bom);
  function add(spec: string, start: number, end: number, line: number) {
    let target: string | undefined;
    if (/^(?:\.{1,2}\/|@(?:components|parts|lib|styles)\/)/.test(spec)) {
      try {
        target = modulePath(file, spec, packaged, exists, true);
      } catch {
        unresolved.push(spec);
      }
    }
    links.push({ spec, start: start + bom, end: end + bom, line, target });
  }
  // Both MDX ESTree ranges and Babel positions are UTF-16 offsets in the original input.
  function walk(node: any) {
    if (!node || typeof node !== "object") return;
    const kind = node.type;
    if (kind?.startsWith?.("Export")) {
      const d = node.declaration;
      const names = [
        d?.id,
        ...(d?.declarations ?? []).map((v: any) => v.id),
        ...(node.specifiers ?? []).map((v: any) => v.exported),
      ].filter(Boolean);
      for (const n of names)
        if (n.name) symbols.push({ name: n.name, line: n.loc.start.line });
      if (kind === "ExportDefaultDeclaration" && !names.length)
        symbols.push({ name: "default", line: node.loc.start.line });
    }
    const lazy =
      kind === "ImportExpression" ||
      (kind === "CallExpression" && node.callee?.type === "Import");
    if (
      kind === "ImportDeclaration" ||
      kind === "ExportNamedDeclaration" ||
      kind === "ExportAllDeclaration" ||
      lazy
    ) {
      const s = node.source ?? node.arguments?.[0];
      if (typeof s?.value === "string")
        add(
          s.value,
          s.range?.[0] ?? s.start,
          s.range?.[1] ?? s.end,
          s.loc.start.line,
        );
      else if (lazy) dynamic = true;
    }
    for (const [key, v] of Object.entries(node))
      if (
        !["loc", "position", "tokens", "comments", "range"].includes(key) &&
        v &&
        typeof v === "object"
      )
        walk(v);
  }
  if (/\.mdx$/i.test(file)) {
    const parsed = parseMdx(file, source, packaged, exists);
    if (!parsed.tree) throw Error(file + " · " + parsed.issues[0]?.message);
    for (const ref of parsed.references) if (ref.media) media.push(ref.url);
    walk(parsed.tree);
  } else if (file.endsWith(".css")) {
    const tree = postcss.parse(input, { from: undefined });
    tree.walkAtRules("import", (rule) => {
      const match = /^(?:url\(\s*)?(["'])([^"']+)\1/.exec(rule.params);
      if (!match) {
        dynamic = true;
        return;
      }
      const start =
        rule.source!.start!.offset +
        1 +
        rule.name.length +
        (rule.raws.afterName ?? "").length +
        match[0].indexOf(match[1]);
      add(
        match[2],
        start,
        start + match[2].length + 2,
        rule.source!.start!.line,
      );
    });
    tree.walkDecls((rule) => {
      for (const m of rule.value.matchAll(
        /url\(\s*["']?([^"'()\s]+)["']?\s*\)/g,
      ))
        media.push(m[1]);
    });
    tree.walkRules((rule) => {
      symbols.push({ name: rule.selector, line: rule.source!.start!.line });
    });
  } else if (/\.(?:[jt]sx?|mjs)$/.test(file)) {
    walk(
      parse(input, {
        sourceType: "module",
        plugins: [
          ...(/\.tsx?$/.test(file) ? ["typescript" as const] : []),
          ...(!file.endsWith(".ts") ? ["jsx" as const] : []),
        ],
        createImportExpressions: true,
      }).program,
    );
  }
  return { links, symbols, dynamic, unresolved, media };
}
export function rewriteImports(
  file: string,
  source: string,
  rename: (p: string) => string | undefined,
  exists: Exists,
  packaged = true,
) {
  const graph = analyzeModule(file, source, packaged, exists);
  const dest = rename(file) ?? file;
  if (graph.dynamic || (file !== dest && graph.unresolved.length))
    throw Error(file + " · 导入路径无法静态确定，请先修复。");
  return applyMdxEdits(
    source,
    graph.links.flatMap(({ target, spec, start, end }) => {
      if (!target) return [];
      const next = rename(target) ?? target;
      if (target === next && file === dest) return [];
      const alias = spec.split("/")[0],
        base = aliases.get(alias);
      let url = relativeReference(dest, next);
      if (!url.startsWith("../")) url = "./" + url;
      if (base && next.startsWith(base + "/"))
        url = alias + "/" + relativeReference(base + "/index", next);
      if (modulePath(dest, url, true, undefined, true) !== next)
        throw Error(file + " · " + spec);
      return url === spec ? [] : [{ start, end, text: JSON.stringify(url) }];
    }),
  );
}
