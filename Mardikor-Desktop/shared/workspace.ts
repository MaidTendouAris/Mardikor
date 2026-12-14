import type { MdkProject } from "./mdk";
import { t } from "./i18n";
import { controlFiles } from "./mdk-v2";
import { isFixedResourceFolder } from "./resources";

export function canDeleteProjectPath(path: string) {
  return !!path && !controlFiles.includes(path) && !isFixedResourceFolder(path);
}

export const mdxFeature = "mdk.mdx@2";
export const isMdxFeature = (token: unknown) =>
  token === mdxFeature || token === "mdk.mdx@1";
export function mdxEnabled(
  project?: Pick<MdkProject, "mode" | "format" | "features"> | null,
) {
  return (
    project?.format === "mdx" ||
    (project?.mode === "00" && !!project.features?.required.some(isMdxFeature))
  );
}
export const legacyModule = /^(?:markdown|resources)\/.+\.(?:[jt]sx?|mjs|css)$/;
export const mdxFolders = [
  "mdx",
  "mdx/components",
  "mdx/lib",
  "mdx/styles",
  "mdx/vendor",
];
export function assetPath(name: string, parent = "mdx") {
  if (["import-map.json", "mdx.config.toml"].includes(name))
    return "mdx/" + name;
  const folder = /\.[jt]sx$/.test(name)
    ? "components"
    : name.endsWith(".css")
      ? "styles"
      : /\.(?:[jt]s|json)$/.test(name)
        ? "lib"
        : /\.(?:mjs|wasm)$/.test(name)
          ? "vendor"
          : "";
  if (!folder) throw Error("不支持的 MDX 模块类型 · " + name);
  const base = "mdx/" + folder;
  return (
    (parent === base ||
    parent.startsWith(base + "/") ||
    (/^mdx\/vendor(?:\/|$)/.test(parent) &&
      /\.(?:m?js|css|json|wasm)$/.test(name)) ||
    (/^mdx\/components(?:\/|$)/.test(parent) && name.endsWith(".module.css"))
      ? parent
      : base) +
    "/" +
    name
  );
}
export const validAsset = (name: string) =>
  /^mdx\/(?:(?:mdx\.config\.toml|import-map\.json)|components\/.+\.(?:[jt]sx|module\.css)|lib\/.+\.(?:[jt]s|mjs|json)|styles\/.+\.css|vendor\/.+\.(?:m?js|css|json|wasm))$/.test(
    name,
  );
export const isMdxFile = (file: string) => /\.mdx$/i.test(file);
export const isStandaloneManuscript = (file: string) => /\.mdx?$/i.test(file);
export const isMdxManuscript = (
  project:
    | (Pick<MdkProject, "format" | "features"> &
        Partial<Pick<MdkProject, "mode">>)
    | null,
  file: string,
) =>
  project?.format === "mdx"
    ? isMdxFile(file)
    : project?.mode === "00" &&
      !!project?.features?.required.some(isMdxFeature) &&
      file.startsWith("markdown/") &&
      file.endsWith(".mdx");
export const isMarkdownFile = (file: string) => /\.md$/i.test(file);
export const isMdkFile = (file: string) => /\.(mdk|mdke)$/i.test(file);
export const isSupportedDocument = (file: string) =>
  /\.(mdk|mdke|mdx?)$/i.test(file);
export const isStandaloneFile = (project: Pick<MdkProject, "format"> | null) =>
  project?.format === "mdx" ||
  project?.format === "markdown" ||
  project?.format === "text";
export function isManuscript(
  project:
    | (Pick<MdkProject, "format" | "features"> &
        Partial<Pick<MdkProject, "mode">>)
    | null,
  file: string,
) {
  return (
    isMdxManuscript(project, file) ||
    (project?.format === "markdown"
      ? isMarkdownFile(file)
      : file.startsWith("markdown/") && file.endsWith(".md"))
  );
}

export function numberedManuscriptName(name: string, index: number) {
  const stem = name.replace(/(?:（[1-9]\d*）| \([1-9]\d*\))$/, "") || name;
  return t("{0}（{1}）", stem, index);
}

export function nextManuscriptName(files: MdkProject["files"]) {
  const paths = new Set(files.map(({ path }) => path));
  const base = t("新建文档");
  let name = base;
  for (let index = 1; paths.has(`markdown/${name}.md`); index++)
    name = numberedManuscriptName(base, index);
  return name;
}
