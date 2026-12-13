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
    (Object.keys(sandboxRanges) as (keyof typeof sandboxRanges)[]).every((key) => {
      const [min, max] = sandboxRanges[key];
      return Number.isInteger(config[key]) && config[key] >= min && config[key] <= max;
    })
  );
}

export const mdxBuiltins = new Set(["react", "react/jsx-runtime", "@theme/Tabs", "@theme/TabItem"]);
export function isMdxPreviewHint(issue: { status?: string; code: string }) {
  return issue.status === "unverified" && issue.code === "app.mardikor.mdx.unsupported";
}

export const moduleTypes = /\.(?:mdx|[jt]sx?)$/;
export function allowedMdxModule(name: string, packaged: boolean) {
  return (
    moduleTypes.test(name) &&
    !name.startsWith("state/") &&
    (!packaged ||
      (name.endsWith(".mdx") ? name.startsWith("markdown/") : /^(?:markdown|resources)\//.test(name)))
  );
}
export function modulePath(name: string, spec: string, packaged: boolean) {
  if (!/^\.{1,2}\//.test(spec) && !/^(?:[./\\]|[\w-]+:)/.test(spec))
    throw new Error(t("未支持的外部模块导入：{0}", spec));
  const ref = resolveReference(name, spec);
  if (
    !/^\.{1,2}\//.test(spec) ||
    ref.kind !== "local" ||
    ref.suffix ||
    !allowedMdxModule(ref.path, packaged) ||
    spec.split("/").some((p) => p.includes("%") && /^(?:\.|%2e){1,2}$/i.test(p))
  )
    throw new Error(t("文稿引用超出允许范围或无效：{0}", spec));
  return ref.path;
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
