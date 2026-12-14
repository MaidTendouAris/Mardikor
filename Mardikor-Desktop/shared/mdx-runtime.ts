import { resolveReference } from "./references";
import { t } from "./i18n";

export const mdxFrameUrl = "mdx-view://runtime/index.html";
export const mdxLimits = { bytes: 8 * 1024 * 1024, calls: 64, depth: 8 };
// These are desktop sandbox budgets. They never relax static publication/format limits.
export const sandboxRanges = {
  timeout: [5, 60],
  depth: [1, mdxLimits.depth],
  modules: [1, mdxLimits.calls + 1],
  images: [1, 128],
  nodes: [100, 40000],
} as const;
export const sandboxDefaults = {
  interactive: false,
  timeout: 15,
  styles: true,
  svg: true,
  mermaid: true,
  depth: mdxLimits.depth,
  modules: mdxLimits.calls + 1,
  images: 128,
  nodes: 40000,
};
export type SandboxSettings = typeof sandboxDefaults;
export function validSandbox(value: unknown): value is SandboxSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const config = value as SandboxSettings;
  return (
    Object.keys(value).length === Object.keys(sandboxDefaults).length &&
    [config.interactive, config.styles, config.svg, config.mermaid].every(
      (v) => typeof v === "boolean",
    ) &&
    (Object.keys(sandboxRanges) as (keyof typeof sandboxRanges)[]).every(
      (key) => {
        const [min, max] = sandboxRanges[key];
        return (
          Number.isInteger(config[key]) &&
          config[key] >= min &&
          config[key] <= max
        );
      },
    )
  );
}

export const mdxBuiltins = new Set([
  "react",
  "react/jsx-runtime",
  "@theme/Tabs",
  "@theme/TabItem",
]);
export function isMdxPreviewHint(issue: { status?: string; code: string }) {
  return (
    issue.status === "unverified" &&
    issue.code === "app.mardikor.mdx.unsupported"
  );
}

export const moduleTypes = /\.(?:mdx|[jt]sx?|mjs)$/;
export const assetTypes = /\.(?:[jt]sx?|mjs|css|json|wasm)$/;
export const aliases = new Map([
  ["@components", "mdx/components"],
  ["@lib", "mdx/lib"],
  ["@styles", "mdx/styles"],
  ["@parts", "markdown/parts"],
]);
export function allowedMdxModule(
  name: string,
  packaged: boolean,
  legacy = true,
) {
  return (
    moduleTypes.test(name) &&
    !/^state\//i.test(name) &&
    (!packaged ||
      (name.endsWith(".mdx")
        ? name.startsWith("markdown/")
        : /^mdx\/(?:components|lib|vendor)\//.test(name) ||
          (legacy && /^(?:markdown|resources)\//.test(name))))
  );
}
export type Exists = (name: string) => boolean;
export function modulePath(
  name: string,
  spec: string,
  packaged: boolean,
  exists?: Exists,
  assets = false,
  legacy = true,
) {
  const alias = aliases.get(spec.split("/")[0]);
  if (!alias && !/^\.{1,2}\//.test(spec) && !/^(?:[./\\]|[\w-]+:)/.test(spec))
    throw new Error(t("未支持的外部模块导入：{0}", spec));
  const ref = alias
    ? resolveReference("root", alias + "/" + spec.split("/").slice(1).join("/"))
    : resolveReference(name, spec);
  const invalid = () => Error(t("文稿引用超出允许范围或无效：{0}", spec));
  if (
    (!alias && !/^\.{1,2}\//.test(spec)) ||
    ref.kind !== "local" ||
    ref.suffix ||
    (alias && !ref.path.startsWith(alias + "/")) ||
    /^state(?:\/|$)/i.test(ref.path) ||
    spec.split("/").some((p) => p.includes("%") && /^(?:\.|%2e){1,2}$/i.test(p))
  )
    throw invalid();
  const allowed = (p: string) =>
    allowedMdxModule(p, packaged, legacy) ||
    (assets &&
      assetTypes.test(p) &&
      (!packaged ||
        p.startsWith("mdx/") ||
        (legacy && /^(?:markdown|resources)\//.test(p))));
  if (allowed(ref.path)) return ref.path;
  if (!/\.[^/]+$/.test(ref.path)) {
    for (const ext of [".tsx", ".ts", ".jsx", ".js", ".mdx"]) {
      const p = ref.path + ext;
      if (
        allowed(p) &&
        (exists ? exists(p) : alias === "markdown/parts" && ext === ".mdx")
      )
        return p;
    }
  }
  throw invalid();
}
export interface MdxModule {
  name: string;
  code: string;
  imports: [string, string][];
  images: [string, string][];
  links: [string, string][];
  blocks: {
    language: string;
    text: string;
    diagram?: { url: string; alt: string; width: number; height: number };
  }[];
}
export interface MdxBundle {
  modules: MdxModule[];
  images: [string, string][];
}
export interface RenderNode {
  id: number;
  tag: string;
  text?: string;
  attrs: Record<string, string | boolean | number>;
  style?: Record<string, string>;
  children: RenderNode[];
}
export interface MdxJump {
  query?: string;
  occurrence?: number;
  line?: number;
  heading?: number;
  fragment?: string;
  path?: string;
}
