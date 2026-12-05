import type { MdkProject } from "./mdk";
import { t } from "./i18n";

export const isMarkdownFile = (file: string) => /\.md$/i.test(file);
export const isMdkFile = (file: string) => /\.(mdk|mdke)$/i.test(file);
export const isSupportedDocument = (file: string) => /\.(mdk|mdke|md)$/i.test(file);
export const isStandaloneFile = (project: Pick<MdkProject, "format"> | null) =>
  project?.format === "markdown" || project?.format === "text";
export function isManuscript(project: Pick<MdkProject, "format"> | null, file: string) {
  return (
    isMarkdownFile(file) &&
    (project?.format === "markdown" || file.startsWith("markdown/"))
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
