import { compileSync } from "@mdx-js/mdx";
import gfm from "remark-gfm";
import frontmatter from "remark-frontmatter";
import { parse } from "acorn";
import { transform } from "sucrase";
import { mdxBuiltins, modulePath, type MdxModule } from "../../shared/mdx-runtime";
import { relativeReference, resolveReference } from "../../shared/references";
import { headingAnchorAllocator } from "../../shared/mdk-anchors";
import { t } from "../../shared/i18n";

type HtmlNode = {
  type: string;
  tagName?: string;
  name?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
  attributes?: { name?: string; value?: unknown }[];
  position?: { start: { line: number } };
};
function plain(n: HtmlNode): string {
  return n.value ?? n.children?.map(plain).join("") ?? "";
}

// Compilation only produces text. The compiler has neither a module loader nor a file system.
export function compileMdxModule(
  entry: string,
  name: string,
  source: string,
  packaged: boolean,
  files?:Set<string>,
): MdxModule {
  const images = new Map<string, string>(),
    links = new Map<string, string>(),
    imports = new Map<string, string>();
  const blocks: MdxModule["blocks"] = [];
  const anchor = headingAnchorAllocator();
  const annotate = (node: HtmlNode) => {
    const tag = node.tagName ?? node.name;
    if (node.properties && node.position) {
      node.properties["data-mdx-line"] = node.position.start.line;
      if (/^h[1-6]$/.test(tag ?? "")) node.properties.id = anchor(plain(node));
    }
    const child = node.children?.[0];
    if (node.tagName === "pre" && node.properties && child?.tagName === "code") {
      const classes = child.properties?.className;
      const language = Array.isArray(classes)
        ? classes.find((c) => typeof c === "string" && c.startsWith("language-"))?.slice(9)
        : undefined;
      node.properties["data-mdx-block"] = blocks.length;
      blocks.push({ language: language ?? "", text: plain(child) });
    }
    if (tag === "img" || tag === "a") {
      const attr = tag === "img" ? "src" : "href";
      const url = node.properties?.[attr] ?? node.attributes?.find((a) => a.name === attr)?.value;
      if (typeof url === "string") {
        const ref = resolveReference(name, url, tag === "img");
        if (ref.kind === "local" && !ref.path.startsWith("state/")) {
          if (tag === "img") images.set(url, ref.path);
          else if (!url.startsWith("#"))
            links.set(
              url,
              ref.path === name && ref.suffix.startsWith("#")
                ? ref.suffix
                : relativeReference(entry, ref.path) + ref.suffix,
            );
        }
      }
    }
    node.children?.forEach(annotate);
  };
  const input = source.replace(/^\uFEFF/, "");
  const jsx = /\.mdx$/i.test(name)
    ? String(
        compileSync(
          { value: input, path: name },
          {
            remarkPlugins: [gfm, frontmatter],
            remarkRehypeOptions: {
              footnoteLabel: t("脚注"),
              footnoteLabelProperties: {},
              footnoteBackLabel: (note, ref) =>
                t("返回脚注引用") + " " + (note + 1) + (ref > 1 ? "-" + ref : ""),
            },
            rehypePlugins: [() => annotate],
            jsx: true,
            format: "mdx",
          },
        ),
      )
    : input;
  const js = transform(jsx, {
    transforms: [
      ...(/\.tsx?$/.test(name) ? ["typescript" as const] : []),
      ...(!name.endsWith(".ts") ? ["jsx" as const] : []),
    ],
    jsxRuntime: "automatic",
    production: true,
    filePath: name,
  }).code;
  const tree = parse(js, { ecmaVersion: "latest", sourceType: "module" });
  for (const stmt of tree.body) {
    if (!("source" in stmt) || !stmt.source) continue;
    const spec = String(stmt.source.value);
    if (mdxBuiltins.has(spec)) continue;
    imports.set(spec, modulePath(name, spec, packaged, files && (p=>files.has(p))));
  }
  // No dynamic imports, implicit disk resolution, or import.meta fallback.
  const pending: unknown[] = [tree];
  while (pending.length) {
    const n = pending.pop();
    if (!n || typeof n !== "object") continue;
    if ("type" in n && (n.type === "ImportExpression" || n.type === "MetaProperty"))
      throw new Error(t("沙箱不支持动态导入或 import.meta。"));
    for (const v of Object.values(n)) if (v && typeof v === "object") pending.push(v);
  }
  const code = transform(js, { transforms: ["imports"], production: true }).code;
  return { name, code, blocks, imports: [...imports], images: [...images], links: [...links] };
}
