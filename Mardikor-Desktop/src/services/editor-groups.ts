import type { MdkProject, SaveSnapshot, SourceLocation } from "../../shared/mdk";
import type { DocumentPosition } from "../../shared/document-position";
import { isMdxManuscript, isManuscript, isStandaloneFile } from "../../shared/workspace";
import { canEditVisually } from "./document-size";
import type { DocumentPages } from "./document-pages";

export type EditorTab = "source" | "write" | "preview" | "reader" | "settings";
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
  mdxFragment?:string;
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
