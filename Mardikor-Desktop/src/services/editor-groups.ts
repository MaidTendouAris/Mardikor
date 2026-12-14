import { CONTENTS_MARKDOWN_PATH, type MdkProject, type SaveSnapshot, type SourceLocation } from "../../shared/mdk";
import type { DocumentPosition } from "../../shared/document-position";
import { mdxEnabled,legacyModule,isMdxManuscript, isManuscript, isStandaloneFile, isStandaloneManuscript } from "../../shared/workspace";
import { canEditVisually } from "./document-size";
import type { DocumentPages } from "./document-pages";

export type EditorTab = "source" | "write" | "preview" | "reader" | "settings";
export type DocumentLink =
  | { view: "preview"; fragment?: string }
  | { view: "source"; location?: SourceLocation; split: boolean };

// An archive-relative path must never fall through to a file on the host.
export function documentDestination(project: MdkProject | null, current: string, target: string) {
  if (!project || !isStandaloneManuscript(target)) return;
  if (isStandaloneFile(project)) return current === target ? "pane" : "window";
  if ((target === CONTENTS_MARKDOWN_PATH || isManuscript(project, target)) &&
      project.files.some(file => file.path === target && file.is_text))
    return "pane";
}
export function supportsReadingMode(project: MdkProject | null) {
  return (
    !!project &&
    !isStandaloneFile(project) &&
    (project.projectId !== undefined ||
      project.mode === "01" ||
      project.mode === "02")
  );
}
export function editorFileKind(project: MdkProject | null, path: string) {
  const file = project?.files.find((item) => item.path === path);
  if (file?.kind === "directory") return;
  if (file && !file.is_text) return "media";
  if (isMdxManuscript(project, path)) return "mdx";
  if(file?.is_text&&mdxEnabled(project)&&(project?.format==="mdx"||path.startsWith("mdx/")||legacyModule.test(path))){
    if(/\.[jt]sx$/.test(path))return "mdx-component";
    if(/\.(?:[jt]s|mjs)$/.test(path))return "mdx-script";
    if(path.endsWith(".css"))return "mdx-style";
    if(/\.(?:toml|json)$/.test(path))return "mdx-config";
  }
  if (file?.is_text) return isManuscript(project, path) ? "markdown" : "text";
  if (
    project &&
    !isStandaloneFile(project) &&
    ["settings.toml", "publication.toml"].includes(path)
  )
    return "text";
}
export function editorView(
  kind: ReturnType<typeof editorFileKind>,
  requested: EditorTab,
  text = "",
  standalone = false,
  readingAvailable = false,
): EditorTab {
  if (requested === "settings" && !standalone) return "settings";
  if (kind === "media") return "preview";
  if (kind === "mdx") return requested === "reader" && readingAvailable ? "reader" : requested === "preview" ? "preview" : "source";
  if (kind !== "markdown") return "source";
  if (requested === "write" && !canEditVisually(text)) return "preview";
  if (requested === "settings" && standalone) return "source";
  if (requested === "reader" && !readingAvailable) return "preview";
  return requested;
}
export interface TextBuffer {
  path: string;
  content: string;
  saved: string;
  revision?: string;
  encoding?: string;
  pagination?: DocumentPages;
}
export interface EditorGroupState {
  id: string;
  path: string;
  tab: EditorTab;
  entryId?: string;
  keepVisual?: boolean;
  mdxSplit?:boolean;
  linkFragment?: string;
  revision: number;
  zoom: number;
  cursor: { line: number; column: number };
  visualCursor?: NonNullable<DocumentPosition["visual"]> & { page: number; characters: number };
  readingPosition?: DocumentPosition;
  resume?: DocumentPosition;
  activeHeading: number;
  outlinePath?: string;
  diagnostic?: SourceLocation;
  reveal?: { path: string; line: number; column?: number; key: number };
  heading?: { path: string; index: number; key: number };
}
export function newEditorGroup(path = ""): EditorGroupState {
  return {
    id: crypto.randomUUID(),
    path,
    tab: "source",
    revision: 0,
    zoom: 100,
    cursor: { line: 1, column: 1 },
    activeHeading: -1,
  };
}
export function textSnapshot(
  buffers: TextBuffer[],
): Pick<SaveSnapshot, "text" | "texts"> {
  const texts = buffers
    .filter((b) => b.content !== b.saved && (!b.encoding || b.encoding === "UTF-8"))
    .map(({ path, content, revision }) => ({ path, content, ...(revision && { revision }) }));
  return texts.length === 1
    ? { text: texts[0] }
    : texts.length
      ? { texts }
      : {};
}
