import type { Plugin, Loader } from "esbuild";
import { ensureEsbuildBinary } from "./esbuild-binary";
import { packageName, workspaceFile, type Stage } from "./mdx-workspace";
import type { PluggableList } from "unified";
export type LocalPlugins = Record<Stage, PluggableList> & { root: string };
import { compile } from "@mdx-js/mdx";
import gfm from "remark-gfm";
import frontmatter from "remark-frontmatter";
import math from "remark-math";
import katex from "rehype-katex";
import highlight from "rehype-highlight";
import directive from "remark-directive";
import { compile as tailwind } from "tailwindcss";
import { parse } from "smol-toml";
import { modulePath } from "../shared/mdx-runtime";
import { checkDeclaration } from "../shared/mdx-trust";
import { resolveReference } from "../shared/references";
import { validatePath } from "../shared/schema";
export interface BuildInput {
  entry: string;
  files: Map<string, Uint8Array>;
  packaged: boolean;
  legacy: boolean;
  theme?: string;
}
const decoder = new TextDecoder("utf-8", { fatal: true });
const runtime = ["react", "react-dom", "react-dom/client", "react/jsx-runtime"];
const loaders: Record<string, Loader> = {
  ts: "ts",
  tsx: "tsx",
  jsx: "jsx",
  js: "jsx",
  mjs: "js",
  css: "css",
  json: "json",
  wasm: "binary",
  png: "dataurl",
  svg: "dataurl",
  jpg: "dataurl",
  jpeg: "dataurl",
  gif: "dataurl",
  avif: "dataurl",
  webp: "dataurl",
  woff2: "dataurl",
  woff: "dataurl",
};
const mediaTypes: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};
// Construct SVG React elements from XML text in the isolated page. XML is never compiled as JavaScript.
const svgModule = `import React from "react";
const element = new DOMParser().parseFromString(xml,"image/svg+xml").documentElement;
function render(node,props){
 if(node.nodeType===3)return node.textContent;
 if(node.nodeType!==1||["script","foreignObject"].includes(node.localName))return null;
 const attrs={};
 for (const a of node.attributes){
   if(/^on/i.test(a.name)||/^javascript:/i.test(a.value.trim()))continue;
   if(a.name==="style"){const style={};for(const k of node.style)style[k.replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=node.style.getPropertyValue(k);attrs.style=style;continue}
   const key=a.name==="class"?"className":/^(data-|aria-)/.test(a.name)?a.name:a.name.replace(/[-:]([a-z])/g,(_,c)=>c.toUpperCase());
   attrs[key]=a.value;
 }
 return React.createElement(node.localName,{...attrs,...props},...Array.from(node.childNodes,n=>render(n,{})));
}
export default function SVG(props){return render(element,props)}`;
const builtin =
  'import React from "react";export function Tabs({children,defaultValue}){const a=React.Children.toArray(children).filter(React.isValidElement);const initial=()=>{if(defaultValue!==undefined){const idx=a.findIndex(e=>e.props?.value===defaultValue);if(idx>=0)return idx;}const def=a.findIndex(e=>e.props?.default);return def>=0?def:0;};const [i,set]=React.useState(initial);return <section style={{border:"1px solid #d0d7de",borderRadius:8,margin:"1em 0",overflow:"hidden"}}><div role="tablist" style={{display:"flex",gap:4,borderBottom:"1px solid #d0d7de",padding:"6px 8px",background:"#f6f8fa"}}>{a.map((e,j)=><button key={j} type="button" role="tab" aria-selected={i===j} onClick={()=>set(j)} style={{border:0,borderBottom:i===j?"2px solid #2563eb":"2px solid transparent",background:"transparent",padding:"4px 10px",fontWeight:i===j?600:400,color:i===j?"#2563eb":"inherit",cursor:"pointer"}}>{e.props.label||e.props.value}</button>)}</div><div role="tabpanel" style={{padding:"12px 16px"}}>{a[i]}</div></section>}export const TabItem=({children})=>children;';
export async function bundleWeb(input: BuildInput, local?: LocalPlugins) {
  const { entry, files, packaged, legacy } = input;
  if (local && packaged) throw Error("归档不能使用本地工具链");
  const source = (name: string) => decoder.decode(files.get(name));
  const config = parse(source("mdx/mdx.config.toml")) as Record<
    string,
    unknown
  >;
  checkDeclaration(config);
  const mapName = config.import_map ?? "mdx/import-map.json";
  if (
    mapName !== "mdx/import-map.json" ||
    (config.jsx_runtime && config.jsx_runtime !== "react")
  )
    throw Error("不支持的 import map 或 JSX 运行时");
  const map = JSON.parse(source(mapName) || "{}").imports ?? {};
  const plugins = config.plugins as Record<string, unknown> | undefined;
  const styles = config.global_styles ?? [];
  if (
    !Array.isArray(styles) ||
    styles.some((p) => typeof p !== "string" || !/^mdx\/.+\.css$/.test(p))
  )
    throw Error("global_styles 无效");
  const provider = config.provider_components;
  if (
    provider &&
    (typeof provider !== "string" ||
      !/^mdx\/components\/.+\.[jt]sx$/.test(provider))
  )
    throw Error("provider_components 无效");
  if (
    !files.has(entry) ||
    !entry.endsWith(".mdx") ||
    (packaged && !entry.startsWith("markdown/"))
  )
    throw Error("入口无效");
  const root = [entry, ...styles, ...(provider ? [provider as string] : [])];
  for (const key of root) {
    validatePath(key);
    if (!files.has(key)) throw Error("缺失 · " + key);
  }
  const virtual: Plugin = {
    name: "memory-only",
    setup(api) {
      api.onResolve({ filter: /.*/ }, (args) => {
        const spec = args.path;
        if (args.kind === "entry-point")
          return { path: "main", namespace: "boot" };
        if (
          runtime.includes(spec) ||
          spec === "@theme/Tabs" ||
          spec === "@theme/TabItem"
        )
          return { path: spec, namespace: "runtime" };
        if (local && args.namespace === "file") return;
        let name: string;
        if (args.namespace === "boot" && root.includes(spec)) name = spec;
        else if (Object.hasOwn(map, spec)) {
          const target = map[spec];
          if (typeof target !== "string" || !target.startsWith("./vendor/"))
            throw Error("离线依赖路径无效 · " + spec);
          const ref = resolveReference("mdx/import-map.json", target);
          if (
            ref.kind !== "local" ||
            ref.suffix ||
            !ref.path.startsWith("mdx/vendor/")
          )
            throw Error("依赖越界 · " + spec);
          name = ref.path;
        } else if (
          local &&
          packageName.test(spec) &&
          !/^@(components|styles|lib|parts)\//.test(spec) &&
          !spec.split("/").includes("..") &&
          args.kind !== "url-token"
        ) {
          return api.resolve(spec, {
            kind: args.kind,
            resolveDir: local.root,
            namespace: "file",
          });
        } else if (
          args.kind === "url-token" ||
          /\.(?:png|jpe?g|gif|avif|svg(?:\?react)?|webp|woff2?)$/.test(spec)
        ) {
          const ref = resolveReference(args.importer, spec);
          if (
            ref.kind !== "local" ||
            (ref.suffix &&
              !(ref.path.endsWith(".svg") && ref.suffix === "?react")) ||
            /^state\//i.test(ref.path) ||
            (packaged && !ref.path.startsWith("resources/"))
          )
            throw Error("资源越界");
          name = ref.path;
          if (ref.suffix === "?react" && files.has(name))
            return { path: name, namespace: "svg-component" };
        } else
          name = modulePath(
            args.importer,
            spec,
            packaged,
            (p) => files.has(p),
            true,
            legacy,
          );
        if (!files.has(name)) throw Error("未打包的依赖 · " + name);
        return { path: name, namespace: "project" };
      });
      if (local)
        api.onLoad({ filter: /.*/, namespace: "file" }, ({ path }) => {
          workspaceFile(local.root, path);
          return undefined;
        });
      api.onLoad({ filter: /.*/, namespace: "svg-component" }, ({ path }) => ({
        contents: "const xml=" + JSON.stringify(source(path)) + ";" + svgModule,
        loader: "js",
      }));
      api.onLoad({ filter: /.*/, namespace: "runtime" }, ({ path }) =>
        path.startsWith("@theme/")
          ? {
              contents: builtin + "export default " + path.split("/")[1],
              loader: "jsx",
            }
          : {
              contents:
                "module.exports=globalThis.__runtime[" +
                JSON.stringify(path) +
                "]",
              loader: "js",
            },
      );
      api.onLoad({ filter: /.*/, namespace: "boot" }, () => ({
        loader: "jsx",
        contents: [
          'import {createRoot} from "react-dom/client";',
          ...styles.map((p) => "import " + JSON.stringify(p) + ";"),
          provider
            ? "import components from " + JSON.stringify(provider) + ";"
            : "const components={};",
          "import Page from " + JSON.stringify(entry) + ";",
          'createRoot(document.getElementById("root"),{onUncaughtError:()=>{document.documentElement.dataset.failed="true"}}).render(<Page components={components}/>);',
          'requestAnimationFrame(()=>requestAnimationFrame(()=>{document.documentElement.dataset.ready="true"}))',
        ].join("\n"),
      }));
      api.onLoad({ filter: /.*/, namespace: "project" }, async ({ path }) => {
        if (path.endsWith(".mdx")) {
          const inlineMedia = () => (tree: import("mdast").Root) => {
            const inlineUrl = (url: string) => {
              const ref = resolveReference(path, url, true);
              if (
                ref.kind === "local" &&
                files.has(ref.path) &&
                (!packaged || ref.path.startsWith("resources/"))
              ) {
                const mime = mediaTypes[ref.path.split(".").pop()!.toLowerCase()];
                if (mime)
                  return (
                    "data:" +
                    mime +
                    ";base64," +
                    Buffer.from(files.get(ref.path)!).toString("base64")
                  );
              }
              return undefined;
            };
            function visit(node: any) {
              if (node.type === "image" || node.type === "definition") {
                const next = inlineUrl(node.url);
                if (next) node.url = next;
              } else if (
                (node.type === "mdxJsxFlowElement" ||
                  node.type === "mdxJsxTextElement") &&
                node.name === "img" &&
                Array.isArray(node.attributes)
              ) {
                for (const attr of node.attributes) {
                  if (
                    attr?.type === "mdxJsxAttribute" &&
                    attr.name === "src" &&
                    typeof attr.value === "string"
                  ) {
                    const next = inlineUrl(attr.value);
                    if (next) attr.value = next;
                  }
                }
              }
              if (Array.isArray(node.children)) node.children.forEach(visit);
            }
            visit(tree);
          };
          const value = String(
            await compile(
              { value: source(path), path },
              {
                format: "mdx",
                remarkPlugins: [
                  frontmatter,
                  gfm,
                  inlineMedia,
                  ...(plugins?.math === true ? [math] : []),
                  ...(plugins?.directive === true ? [directive] : []),
                  ...(local?.remarkPlugins ?? []),
                ],
                rehypePlugins: [
                  ...(plugins?.math === true ? [katex] : []),
                  ...(plugins?.code_highlight ? [highlight] : []),
                  ...(local?.rehypePlugins ?? []),
                ],
                recmaPlugins: local?.recmaPlugins,
              },
            ),
          );
          return { loader: "js", contents: value };
        }
        const loader = path.endsWith(".module.css")
          ? "local-css"
          : loaders[path.split(".").pop()!];
        if (!loader) throw Error("未知模块类型 · " + path);
        if (
          loader === "css" &&
          input.theme &&
          /@import\s+["']tailwindcss["']/.test(source(path))
        ) {
          const engine = await tailwind(input.theme + "\n@tailwind utilities;");
          const candidates = new Set<string>();
          for (const p of files.keys())
            if (/\.(?:mdx|[jt]sx?)$/.test(p))
              for (const c of source(p).match(/[\w!:./-]+/g) ?? [])
                candidates.add(c);
          return {
            loader,
            contents: source(path).replace(
              /@import\s+["']tailwindcss["'];?/g,
              () => engine.build([...candidates]),
            ),
          };
        }
        return { loader, contents: files.get(path)! };
      });
    },
  };
  ensureEsbuildBinary();
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: ["main"],
    outdir: "out",
    write: false,
    bundle: true,
    format: "esm",
    splitting: true,
    jsx: "automatic",
    platform: "browser",
    target: "es2022",
    logLevel: "silent",
    plugins: [virtual],
    legalComments: "inline",
  });
  return new Map(
    result.outputFiles.map((f) => [f.path.split(/[\\/]/).pop()!, f.contents]),
  );
}
