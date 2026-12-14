import type { TableLayouts, TableLayoutUpdate } from "./table-layout";
import type { ReviewChoice } from "./markdown-features";
import type {
  EntryContent,
  EntryPositionUpdate,
  MdkEntry,
  MdkProject,
  ProjectDeletionReferences,
  MdkSettings,
  MdkSummary,
  ResourceFile,
  ResourceKind,
  TextFileContent,
  ValidationReport,
  SaveSnapshot,
  ExportPlan,
  DeliverySelection,
  ReadingUnit,
  ResourceInsertion,
  ResourceInsertionResult,
} from "./mdk";
import type { NativeDocumentDrag, NativeDocumentDrop, PackagedResourceDrag } from "./resources";
import type { DocumentPosition } from "./document-position";
import type { AppLocale } from "./i18n";
import type {
  PublicationConfiguration,
  PublicationFormat,
  PublicationInfo,
  PublicationPlan,
  PublicationPresetEdit,
  PublicationResult,
} from "./publication";

export interface MdkCommands {
  selectMdxRoot:(file:string)=>Promise<MdkProject|null>;
  convertMdx:(path:string,options:import("./mdk").MdxConversion,output?:string)=>{report:string[];fingerprint:string;pending?:string[]};
  publicationInfo: (path: string) => Promise<PublicationInfo>;
  packFont: (path: string, revision: string) => Promise<{ path: string; revision: string } | null>;
  readFont: (path: string, internalPath: string) => string;
  configurePublication: (
    path: string,
    configuration: PublicationConfiguration,
    revision: string,
    format?: PublicationFormat,
  ) => PublicationInfo | Promise<PublicationInfo>;
  saveMdkPublication: (path: string, edits: PublicationPresetEdit[], revision: string) => {
    ids: (string | undefined)[];
    revision: string;
  };
  saveMarkdownCopy: (source: string, output: string, content: string, cleanManuscript?: string) => Promise<void>;
  planPublication: (
    path: string,
    format: PublicationFormat,
    presetId?: string,
    reviewChoice?: ReviewChoice,
    draft?:SaveSnapshot,
  ) => Promise<PublicationPlan>;
  previewPdf: (path: string, fingerprint: string, presetId?: string, reviewChoice?: ReviewChoice,draft?:SaveSnapshot) => Promise<void>;
  exportPublication: (
    path: string,
    output: string,
    format: PublicationFormat,
    fingerprint: string,
    presetId?: string,
    reviewChoice?: ReviewChoice,
    draft?:SaveSnapshot,
  ) => Promise<PublicationResult>;
  create: (path: string, mode: string) => MdkProject;
  addPublicationPreset: (
    path: string,
    format: PublicationFormat,
    revision: string,
  ) => { id: string; revision: string };
  open: (path: string) => MdkProject;
  readEntry: (path: string, id: string) => EntryContent;
  saveEntry: (path: string, id: string, markdown: string) => EntryContent;
  addEntry: (path: string, filename: string, afterId?: string, acknowledgedRevision?:string, action?: "include" | "move") => MdkProject;
  addGroup: (path: string, title: string, parentId?: string) => MdkProject;
  indexFile: (path: string, internalPath: string) => MdkProject;
  inspectDeletion: (file: string, paths: string[], revision: string) => ProjectDeletionReferences;
  deleteProjectFiles: (file: string, paths: string[], revision: string) => MdkProject;
  deleteEntry: (path: string, id: string) => MdkProject;
  renameEntry: (path: string, id: string, filename: string) => MdkProject;
  reorderEntries: (path: string, updates: EntryPositionUpdate[]) => MdkProject;
  splitEntry: (path: string, id: string) => MdkProject;
  importMarkdown: (file: string, revision: string) => Promise<{ project: MdkProject; entries: MdkEntry[] } | null>;
  importResource: (
    path: string,
    source: string,
    kind: ResourceKind,
  ) => ResourceFile;
  createResourceFolder: (
    file: string,
    parent: string,
    name: string,
    revision: string,
  ) => MdkProject;
  renameResource: (
    file: string,
    source: string,
    name: string,
    revision: string,
  ) => MdkProject;
  deleteResource: (
    file: string,
    source: string,
    revision: string,
  ) => MdkProject;
  importResourcesTo: (
    file: string,
    folder: string,
    mode: "files" | "folders",
    revision: string,
  ) => Promise<{ project: MdkProject; count: number } | null>;
  extractResources: (
    file: string,
    paths: string[],
    revision: string,
  ) => Promise<{ path: string; count: number } | null>;
  extractProjectFiles: MdkCommands["extractResources"];
  insertResources: (
    path: string,
    source: string | PackagedResourceDrag,
    insertion: ResourceInsertion,
  ) => ResourceInsertionResult | Promise<ResourceInsertionResult>;
  mdxChanges:(file:string,revision:string,action:"plan"|"upgrade"|"backup"|"move"|"folder"|"create",source:string,target:string)=>{project:MdkProject;moves:Record<string,string>};
  readMdxModule: (file:string,name:string)=>string;
  listMdxFragments: (file:string,name:string)=>string[];
  readText: (path: string, internalPath: string) => TextFileContent;
  readDocuments: (
    path: string,
    internalPaths: string[],
  ) => Pick<TextFileContent, "path" | "content">[];
  saveText: (
    path: string,
    internalPath: string,
    content: string,
  ) => TextFileContent;
  updateSettings: (path: string, settings: MdkSettings) => MdkProject;
  export: (
    path: string,
    output: string,
    confirmedRevision?: string,
    selection?: DeliverySelection,
    draft?:SaveSnapshot,
  ) => MdkSummary;
  exportPlan: (path: string, selection?: DeliverySelection,draft?:SaveSnapshot) => ExportPlan;
  saveSnapshot: (path: string, snapshot: SaveSnapshot) => MdkProject;
  inspectMdxCopy: (file: string, output: string, name: string, content: string) => string[];
  copyDraft: (path: string, output: string, snapshot: SaveSnapshot) => void;
  readingUnits: (path: string) => ReadingUnit[];
  validate: (path: string,draft?:SaveSnapshot) => ValidationReport;
  readMode: (path: string) => string;
  readResource: (path: string, internalPath: string) => string;
  setMode: (path: string, mode: string) => MdkProject;
  checkPackDirectory: (directory: string) => void;
  pack: (directory: string, output: string) => MdkSummary;
  unpack: (path: string, directory: string) => MdkSummary;
}

export interface RecentProject {
  path: string;
  title: string;
  mode: string;
  updatedAt: string;
}
export interface DocumentTarget {
  path: string;
  fragment?: string;
  line?: number;
  column?: number;
}
export const appThemes = ["light", "dark", "warm", "system"] as const;
export type AppTheme = (typeof appThemes)[number];
export type ResolvedAppTheme = Exclude<AppTheme, "system">;

export interface Preferences {
  autosave: boolean;
  autosaveInterval: number;
  directorySyncThreshold: number;
  resumePromptSeconds?: number;
  mdxSandbox?: import("./mdx-runtime").SandboxSettings;
  externalOpenView?: "preview" | "source" | "write";
  autoCheckUpdates?: boolean;
  backgroundPrelaunch?: boolean;
  startAtLogin?: boolean;
  followOutline?: boolean;
  appTheme?: AppTheme;
  pageLength?: number;
  showPageMarkers?: boolean;
  allowTableHorizontalScroll?: boolean;
  shortcuts?: import("./shortcuts").ShortcutOverrides;
  language?: import("./i18n").LanguagePreference;
}
export const defaultResumePromptSeconds = 60;
export const maxResumePromptSeconds = 86400;

export const defaultPageLength = 8000;
export const minPageLength = 2000;
export const maxPageLength = 24000;
export type DialogKind =
  | "open-file"
  | "open-project"
  | "save-project"
  | "save-markdown"
  | "save-mdx"
  | "save-text"
  | "save-pdf"
  | "save-epub"
  | "save-mdke"
  | "resource"
  | "directory";
export type EditAction =
  "cut" | "copy" | "paste" | "paste-text" | "select-all" | "copy-text";
export interface WindowStartup {
  locale: AppLocale;
  hasDocument: boolean;
  prewarming: boolean;
  windowsPrelaunch: boolean;
  windowsLoginStart: boolean;
}

export interface DesktopApi {
  mdxTools(request:import("./mdx-web").ToolRequest):Promise<import("./mdx-web").ToolStatus>;
  mdxWeb(request:import("./mdx-web").WebRequest):Promise<import("./mdx-web").WebResult>;
  mdxTrust(request:import("./mdx-trust").TrustRequest):Promise<import("./mdx-trust").TrustResponse>;
  onMdxReset(callback:()=>void):()=>void;
  inspectEnvelope(file: string): Promise<import("./envelopes").EnvelopeInfo>;
  envelope(file: string, action: import("./envelopes").EnvelopeAction): Promise<
    import("./envelopes").EnvelopeReport | import("./envelopes").AccessChangeResult | { overlap: true } | undefined
  >;
  lockEnvelope(file: string): Promise<void>;
  cancelEnvelope(): Promise<void>;
  cancelArchive(): Promise<void>;
  onArchiveProgress(callback: (progress: import("./archive-operation").ArchiveProgress | null) => void): () => void;
  convertMarkdown(): Promise<boolean>;
  update(
    action: import("./updates").UpdateAction,
  ): Promise<import("./updates").UpdateStatus>;
  onUpdate(
    callback: (status: import("./updates").UpdateStatus) => void,
  ): () => void;
  onSaveForUpdate(callback: () => Promise<boolean>): () => void;
  edit(action: EditAction, text?: string): Promise<void>;
  pickDocumentResources(): Promise<{ token: string; names: string[] } | null>;
  pasteDocumentImage(
    bytes: Uint8Array,
    mime: string,
  ): Promise<{ token: string; names: string[] }>;
  invoke<K extends keyof MdkCommands>(
    command: K,
    ...args: Parameters<MdkCommands[K]>
  ): Promise<Awaited<ReturnType<MdkCommands[K]>>>;
  dialog(kind: DialogKind, defaultPath?: string): Promise<string | null>;
  recent(): Promise<RecentProject[]>;
  tableLayouts(file: string, change?: TableLayoutUpdate): Promise<TableLayouts>;
  documentPosition(file: string): Promise<DocumentPosition | undefined>;
  trackDocumentPosition(file: string, position: DocumentPosition): void;
  startup(): Promise<WindowStartup>;
  prewarmReady(): void;
  systemFonts(): Promise<import("./fonts").SystemFont[]>;
  preferences(value?: Preferences): Promise<Preferences>;
  readingPreferences(
    change?: import("./reading").ReadingChange,
  ): Promise<import("./reading").ReadingPreferences>;
  onReadingPreferencesChanged(
    callback: (value: import("./reading").ReadingPreferences) => void,
  ): () => void;
  onPreferencesChanged(
    callback: (preferences: Preferences) => void,
  ): () => void;
  window(
    action: "minimize" | "maximize" | "close" | "isMaximized",
  ): Promise<boolean>;
  onOpenProject(
    callback: (path: string, fragment?: string, target?: DocumentTarget) => void,
  ): () => void;
  setDirty(dirty: boolean): void;
  onWindowMaximized(callback: (maximized: boolean) => void): () => void;
  onSaveBeforeClose(callback: () => Promise<boolean>): () => void;
  openExternal(url: string): Promise<void>;
  openDocumentWindow(target: DocumentTarget): Promise<void>;
  openMarkdownLink(href: string): Promise<void>;
  chooseMarkdownReference(): Promise<{ href: string; name: string } | null>;
  openLocalMedia(file: string): Promise<void>;
  openMedia(project: string, path: string, kind: import("./media-viewer").AttachmentViewerKind, playback?: import("./playback").PlaybackSnapshot): Promise<void>;
  preparePlayback(project: string, path: string, kind: import("./media-viewer").PlaybackKind): Promise<string>;
  releasePlayback(url: string): Promise<void>;
  playbackTracks(url: string): Promise<import("./media-viewer").MediaTrackList>;
  playbackSubtitle(url: string, index: number): Promise<string>;
  playbackAudioTrack(url: string, index: number, current: string): Promise<string>;
  videoFrame(url: string, action: import("./media-viewer").VideoFrameAction, frame: import("./media-viewer").VideoFrame): Promise<void>;
  revealFile(path: string): Promise<void>;
  renameArchive(name: string, revision: string, mode: string): Promise<string>;
  recovery(
    path: string,
    value?: SaveSnapshot | null,
  ): Promise<SaveSnapshot | null>;
  onDocumentDrop(callback: (drop: NativeDocumentDrop) => void): () => void;
  onDocumentDrag(callback: (point: NativeDocumentDrag | null) => void): () => void;
  onProjectChanged(
    callback: (file: string, revision: string | null) => void,
  ): () => void;
  onPublicationProgress(
    callback: (
      file: string,
      stage: import("./publication").PublicationStage,
    ) => void,
  ): () => void;
}

declare global {
  interface Window {
    mardikor?: DesktopApi;
  }
}
