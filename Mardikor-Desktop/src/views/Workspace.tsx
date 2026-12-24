import {useMdxTrust} from "../components/MdxPermissions";
import {useMdxSymbols} from "../services/mdx-symbols";
import {mdxEnabled,isMdxFeature,assetPath} from "../../shared/workspace";
import { appLocale, t } from "../../shared/i18n";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  lazy,
  Suspense,
  type ComponentProps,
} from "react";
import {
  FileCode2,
  FilePlus2,
  FileUp,
  FolderPlus,
  ListChecks,
  FolderSearch,
  GripVertical,
  Minus,
  PencilLine,
  Plus,
  Save,
  Search,
  Send,
  Columns2,
  ListTree,
  LockKeyhole,
  ArrowLeft,
  Files,
  Trash2,
  X,
} from "lucide-react";
import { inspectManifest } from "../../shared/mdk-v2";
import { displayArchivePath } from "../../shared/schema";
import { allMarkdownFeatures, supportsMarkdownFeature } from "../../shared/markdown-features";
import { parse, stringify } from "smol-toml";
import { HeadingOutline } from "../components/HeadingOutline";
import {
  findHeadings,
  type SearchHit,
  type SearchResults,
} from "../services/document-find";
import { Select } from "../components/Select";
import { Delivery } from "./Delivery";
import type { PublicationHandle } from "../components/PublicationExport";
import { navigateTabs } from "../services/tab-navigation";
import type { AccessChangeResult } from "../../shared/envelopes";
import { fieldLocation, currentLocation } from "../../shared/diagnostic-location";
import { sourceIssue } from "../../shared/source-diagnostics";
import type { ValidationIssue, SaveSnapshot } from "../../shared/mdk";
import { EditorGroup, type EditorGroupHandle } from "../components/EditorGroup";
import { SplitHandle } from "../components/SplitHandle";
import { EditorDialog } from "../components/EditorMenu";
import type { SourceModelPool } from "../components/SourceEditor";
import {
  isFixedResourceFolder,
  isResourcePath,
  resourceRoot,
  type NativeDocumentDrop,
} from "../../shared/resources";
import { ProjectTree, type TreeAction } from "../components/ProjectTree";
import { desktop } from "../services/desktop";
import {
  adjustOutlineNode,
  changedOutlineNodes,
  moveOutline,
  moveOutlineNode,
  recoverOutline,
} from "../../shared/tree";
import { comparePosition } from "../../shared/outline";
import { MAX_OUTLINE_DEPTH } from "../../shared/mdk-v2";
import {
  markdownHeadings,
  moveMarkdownSection,
  splitMarkdownByHeading,
  requiresSourceMode,
  type MarkdownHeading,
  type SectionSide,
} from "../../shared/markdown";
import { defaultSettings } from "../../shared/defaults";
import { canDeleteProjectPath, isManuscript, isStandaloneFile, nextManuscriptName } from "../../shared/workspace";
import {
  editorFileKind,
  editorView,
  newEditorGroup,
  supportsReadingMode,
  textSnapshot,
  type DocumentLink,
  type EditorGroupState,
  type EditorTab as Tab,
  type TextBuffer as Buffer,
} from "../services/editor-groups";
import {
  CONTENTS_MARKDOWN_PATH,
  type MdkEntry,
  type MdkProject,
  type MdkSettings,
  type ProjectFile,
} from "../../shared/mdk";
import {
  defaultPageLength,
  defaultResumePromptSeconds,
  type Preferences,
  type ResolvedAppTheme,
} from "../../shared/desktop";
import type { Ask, Notify } from "../App";
import type { ReadingChange, ReadingPreferences } from "../../shared/reading";
import { countDocumentCharacters, type DocumentPosition } from "../../shared/document-position";
import { CurrentMessage, IssueMessage, SourceIssueMessage } from "../components/MessageCenter";
import { fallbackFontFamily, fallbackFontUrl, systemFontName } from "../../shared/fonts";
import { previewTextLimit } from "../services/document-size";
import { replacePages, type DocumentPages } from "../services/document-pages";
import { useMarkdownHeadings } from "../services/markdown-tasks";
import {
  shortcuts,
  shortcutKey,
  shortcutFromEvent,
  isVisualShortcut,
  isExtensionShortcut,
  shortcutLabel,
} from "../../shared/shortcuts";

export interface WorkspaceHandle {
  flush: () => Promise<boolean>;
  changeAccess: (save: (snapshot: SaveSnapshot) => Promise<AccessChangeResult>) => Promise<boolean>;
  showEditor: () => void;
}
const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;
const emptyEntries: MdkEntry[] = [];
const emptyFiles: ProjectFile[] = [];
type ProjectTreeHandlers = Pick<
  ComponentProps<typeof ProjectTree>,
  "onOpen" | "onMove" | "onAction" | "onExtractSelection" | "onDeleteSelection"
>;
const sourceOnly = requiresSourceMode;
const [saveShortcut, splitShortcut] = shortcuts;
const ConflictDiff = lazy(async () => {
  if (document.documentElement.lang === "zh-CN")
    await import("monaco-editor/nls/lang/zh-cn.js");
  const module = await import("../components/SourceEditor");
  return { default: module.ConflictDiff };
});

export const Workspace = forwardRef<
  WorkspaceHandle,
  {
    file: string;
    initialProject?: MdkProject;
    initialView?: Tab;
    initialFragment?: string;
    initialTarget?: import("../../shared/desktop").DocumentTarget;
    visible: boolean;
    showEditor: () => void;
    preferences: Preferences;
    reading: ReadingPreferences;
    changeReading: (change: ReadingChange) => Promise<ReadingPreferences>;
    shortcutsEnabled: boolean;
    theme: ResolvedAppTheme;
    ask: Ask;
    notify: Notify;
    onDirty: (dirty: boolean) => void;
    onManageAccess: (isProtected: boolean) => void;
    onPackDistribution: () => void;
    onRename: (path: string) => void;
  }
>(function Workspace(
  {
    file,
    initialProject,
    initialView = "preview",
    initialFragment, initialTarget,
    visible,
    showEditor,
    preferences,
    reading,
    changeReading,
    shortcutsEnabled,
    theme,
    ask,
    notify,
    onDirty,
    onManageAccess,
    onPackDistribution,
    onRename,
  },
  ref,
) {
  const [draftReady, setDraftReady] = useState(false);
  const [project, setProjectState] = useState<MdkProject | null>(null);
  const projectRef = useRef(project);
  const savedOutline = useRef<MdkEntry[]>([]);
  const [directoryDraft, setDirectoryDraftState] = useState<MdkEntry[]>();
  const directoryRef = useRef(directoryDraft);
  function setDirectoryDraft(entries?: MdkEntry[]) {
    directoryRef.current = entries;
    setDirectoryDraftState(entries);
  }
  function displayProject(loaded: MdkProject) {
    projectRef.current = loaded;
    setProjectState(loaded);
  }
  function setProject(loaded: MdkProject, entries = directoryRef.current) {
    savedOutline.current = loaded.contents.entries;
    displayProject(entries ? { ...loaded, contents: { ...loaded.contents, entries } } : loaded);
  }
  const standalone = isStandaloneFile(project);
  const mdxControl=useMdxTrust(file,mdxEnabled(project),project?.revision);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const publicationRef = useRef<PublicationHandle>(null);
  const [publicationDirty, setPublicationDirty] = useState(false);
  const [publicationBusy, setPublicationBusy] = useState(false);
  const treeFiles=useMemo(()=>{
    if(!project)return emptyFiles;
    if(project.mode==="01"||project.mode==="02")
      return project.files.filter(item=>item.path!=="mdx"&&!item.path.startsWith("mdx/"));
    return project.files;
  },[project]);
  const issueFiles = useMemo(() => new Set(project?.files.filter((entry) => entry.kind !== "directory").map((entry) => entry.path)), [project]);
  const deliveryButton = useRef<HTMLButtonElement>(null);
  const closeDelivery = () => {
    setDeliveryOpen(false);
    requestAnimationFrame(() => deliveryButton.current?.focus());
  };
  const [treeView, setTreeView] = useState<"outline" | "files">("outline");
  const [settings, setSettings] = useState<MdkSettings>(defaultSettings);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const directoryDirty = !!directoryDraft;
  const liveDirectorySync = useMemo(() => (project?.files.filter(
    ({ path, kind }) => kind !== "directory" && isManuscript(project,path),
  ).length ?? 0) <= preferences.directorySyncThreshold, [project?.files, preferences.directorySyncThreshold]);
  const [operation, setOperation] = useState<"work" | null>(null);
  const busy = operation === "work" || publicationBusy;
  const [query, setQuery] = useState("");
  const [fileSelection, setFileSelection] = useState<Set<string>>();
  useEffect(() => setFileSelection(undefined), [file]);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [lastSaved, setLastSaved] = useState("");
  const failedDirectorySave = useRef<MdkEntry[]>(undefined);
  const settingsRef = useRef({ value: settings, dirty: settingsDirty });
  settingsRef.current = { value: settings, dirty: settingsDirty };
  const [diskChange, setDiskChange] = useState<{ revision: string | null }>();
  const lastAutoReload = useRef<typeof diskChange>(undefined);
  const [comparison, setComparison] = useState<{
    path: string;
    local: string;
    disk: string;
    truncated: boolean;
  }>();
  const [cliInfo, setCliInfo] = useState(false);
  const [loadedFontPath, setLoadedFontPath] = useState("");
  const [failedSource, setFailedSource] = useState({ path: "", attempt: 0 });
  const [buffers, setBuffers] = useState<Record<string, Buffer>>({});
  const buffersRef = useRef(buffers);
  const contentVersions = useRef(new Map<string, number>());
  buffersRef.current = buffers;
  const [groups, setGroups] = useState<EditorGroupState[]>(() => [
    newEditorGroup(),
  ]);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const [activeId, setActiveId] = useState(groups[0].id);
  const [mdxDiagnostics, setMdxDiagnostics] = useState<ValidationIssue[]>();
  const [findStates, setFindStates] = useState<
    Record<
      string,
      {
        results?: SearchResults;
        hit?: SearchHit;
      }
    >
  >({});
  const activeGroup = groups.find((g) => g.id === activeId) ?? groups[0];
  const activePath = activeGroup.path,
    tab = activeGroup.tab,
    zoom = activeGroup.zoom,
    cursor = activeGroup.cursor,
    activeHeading = activeGroup.activeHeading;
  const buffer = buffers[activePath] ?? null;
  const groupEditors = useRef<Record<string, EditorGroupHandle | null>>({});
  const [modelPool] = useState<SourceModelPool>(() => ({
    id: crypto.randomUUID(),
    models: new Map(),
  }));
  useEffect(
    () => () => {
      modelPool.models.forEach((model) => model.dispose());
      modelPool.models.clear();
    },
    [modelPool],
  );
  const [sidebarRatio, setSidebarRatio] = useState(0.5);
  const pageLength = preferences.pageLength ?? defaultPageLength;
  const saveKey = shortcutLabel(shortcutKey(saveShortcut, preferences.shortcuts));
  const splitKey = shortcutLabel(shortcutKey(splitShortcut, preferences.shortcuts));
  const sidebarSections = useRef<HTMLDivElement>(null);
  const [groupRatio, setGroupRatio] = useState(0.5);
  const groupContainer = useRef<HTMLDivElement>(null);
  const scrollProgress = useRef(0);
  const fileProgress = useRef(new Map<string, number>());
  const lastManuscript = useRef<DocumentPosition>(undefined);
  const [resumePosition, setResumePosition] = useState<DocumentPosition>();
  useEffect(() => {
    let live = true;
    setResumePosition(undefined);
    if (file) void desktop().documentPosition(file).then((position) => {
      if (live) setResumePosition(position);
    }).catch(() => {});
    return () => { live = false; };
  }, [file]);
  const resumeSeconds = preferences.resumePromptSeconds ?? defaultResumePromptSeconds;
  useEffect(() => {
    if (!resumePosition || !resumeSeconds) return;
    const timer = setTimeout(() => setResumePosition(undefined), resumeSeconds * 1000);
    return () => clearTimeout(timer);
  }, [resumePosition, resumeSeconds]);
  function trackPosition() {
    const loaded = projectRef.current;
    if (!file || !loaded) return;
    const group = groupsRef.current.find(({ id }) => id === activeId);
    if (!group?.path) return;
    let position = group.tab === "reader" ? group.readingPosition : undefined;
    const view = group.tab === "settings" ? "preview" : group.tab;
    if (!position && isManuscript(loaded, group.path)) {
      const visual = group.visualCursor;
      position = {
        path: group.path, entryId: group.entryId, view,
        scroll: fileProgress.current.get(group.path) ?? 0,
        ...(view === "source" && { cursor: group.cursor }),
        ...(view === "write" && visual && { visual: { start: visual.start, offset: visual.offset } }),
      };
    }
    if (position) lastManuscript.current = position;
    const fallback = lastManuscript.current ??
      loaded.contents.entries.find((entry) => !!entry.path);
    if (!fallback) return;
    const current = visible && !deliveryOpen && position
      ? position
      : { path: fallback.path, view: "preview" as const, scroll: fileProgress.current.get(fallback.path) ?? 0 };
    desktop().trackDocumentPosition(file, current);
  }
  useEffect(trackPosition, [file, activeId, activeGroup, visible, deliveryOpen, project]);
  function syncScroll(origin: string, ratio: number) {
    const source = groupsRef.current.find((g) => g.id === origin);
    if (!source) return;
    scrollProgress.current = Math.max(0, Math.min(1, ratio));
    for (const group of groupsRef.current) {
      fileProgress.current.set(group.path, scrollProgress.current);
      if (group.id !== origin)
        groupEditors.current[group.id]?.scrollTo(scrollProgress.current);
    }
    if (origin === activeId) trackPosition();
  }
  function patchGroup(
    id: string,
    patch:
      | Partial<EditorGroupState>
      | ((g: EditorGroupState) => Partial<EditorGroupState>),
  ) {
    const next = groupsRef.current.map((g) =>
      g.id === id
        ? { ...g, ...(typeof patch === "function" ? patch(g) : patch) }
        : g,
    );
    groupsRef.current = next;
    setGroups(next);
  }
  function putBuffer(next: Buffer) {
    if (buffersRef.current[next.path]?.content !== next.content) {
      contentVersions.current.set(next.path, (contentVersions.current.get(next.path) ?? 0) + 1);
      for (const group of groupsRef.current)
        if (group.diagnostic?.path === next.path) patchGroup(group.id, { diagnostic: undefined });
    }
    buffersRef.current = { ...buffersRef.current, [next.path]: next };
    setBuffers(buffersRef.current);
  }
  const setActivePath = (path: string) => patchGroup(activeId, { path });
  const setTab = (tab: Tab) => patchGroup(activeId, { tab });
  const setActiveHeading = (activeHeading: number) =>
    patchGroup(activeId, { activeHeading });
  const setZoom = (zoom: number) => patchGroup(activeId, { zoom });
  const locked = useRef(false);
  const navigating = useRef(false);
  const queuedNavigation = useRef(
    new Map<string, { path: string; entryId?: string; link?: DocumentLink; fromDirectory?: boolean }>(),
  );
  const pendingSave = useRef<Promise<boolean> | null>(null);
  const dirtyBuffers = Object.values(buffers).filter(
    (b) => b.content !== b.saved,
  );
  const dirty = dirtyBuffers.length > 0 || directoryDirty || settingsDirty;
  const hasUnsavedChanges = dirty || publicationDirty;
  const activeEntry = project?.contents.entries.find(
    (entry) => entry.path === activePath,
  );
  const isMarkdown = !!buffer && isManuscript(project, buffer.path);
  const markdown = isMarkdown ? buffer.content : "";
  const followOutline = preferences.followOutline !== false;
  const currentFind = findStates[activeGroup.id];
  const findPaths = useMemo(
    () =>
      currentFind?.results &&
      new Set(currentFind.results.matches.map(({ document }) => document.path)),
    [currentFind?.results],
  );
  const outlinePath =
    (tab === "preview" || tab === "reader") && currentFind?.hit
      ? currentFind.hit.path
      : followOutline && (tab === "preview" || tab === "reader")
        ? (activeGroup.outlinePath ?? activePath)
        : activePath;
  const outlineBuffer = buffers[outlinePath];
  const [outlineText, setOutlineText] = useState<{
    path: string;
    text: string;
  }>();
  useEffect(() => {
    if (
      !outlinePath ||
      outlinePath === activePath ||
      outlineBuffer ||
      !isManuscript(project, outlinePath)
    )
      return;
    let live = true;
    void desktop()
      .invoke("readText", file, outlinePath)
      .then(
        ({ content }) => {
          if (live) setOutlineText({ path: outlinePath, text: content });
        },
        () => {
          if (live) setOutlineText(undefined);
        },
      );
    return () => {
      live = false;
    };
  }, [file, outlinePath, activePath, outlineBuffer, project?.revision]);
  const outlineSource =
    outlinePath === activePath
      ? markdown
      : (outlineBuffer?.content ??
        (outlineText?.path === outlinePath ? outlineText.text : ""));
  const v2 = !!project?.projectId;
  const { headings, fresh: freshOutline } = useMarkdownHeadings(
    outlinePath, isManuscript(project, outlinePath) ? outlineSource : "", v2, settings.markdownFeatures, standalone,
  );
  const [sectionReveal, setSectionReveal] = useState<{
    group: string;
    path: string;
    tab: Tab;
    content: string;
    heading: MarkdownHeading;
  }>();
  const [movedHeading, setMovedHeading] = useState<{ index: number }>();
  const currentSectionMove = useRef<typeof moveSection>(undefined);
  const canMoveSection =
    freshOutline && visible && !deliveryOpen && !busy && !!project &&
    !project.readonly && !project.files.some((item) => item.path === activePath && item.readonly) &&
    isMarkdown && editorFileKind(project,activePath)!=="mdx" && outlinePath === activePath && (tab === "source" || tab === "write");
  const contentVersion = contentVersions.current.get(activePath);
  const moveSection = useMemo(() => {
    if (!canMoveSection) return;
    return function move(from: MarkdownHeading, to: MarkdownHeading, side: SectionSide) {
      const current = buffersRef.current[activePath];
      const group = groupsRef.current.find(({ id }) => id === activeId);
      if (
        currentSectionMove.current !== move || (locked.current && !pendingSave.current) || !current ||
        current.content !== outlineSource || contentVersions.current.get(activePath) !== contentVersion ||
        group?.path !== activePath || group.tab !== tab
      ) return false;
      const next = moveMarkdownSection(current.content, headings, from, to, side, v2, settings.markdownFeatures, standalone);
      if (!next || !groupEditors.current[activeId]?.moveSection(current.content, next.content, next.heading)) return false;
      setSectionReveal({ group: activeId, path: activePath, tab, content: next.content, heading: next.heading });
      return true;
    };
  }, [canMoveSection, file, activeId, activePath, tab, outlineSource, contentVersion, headings, v2, settings.markdownFeatures, standalone]);
  currentSectionMove.current = moveSection;
  useEffect(() => {
    if (!sectionReveal) return;
    if (activeId !== sectionReveal.group || activePath !== sectionReveal.path || tab !== sectionReveal.tab || outlineSource !== sectionReveal.content) {
      setSectionReveal(undefined);
    } else if (freshOutline) {
      setSectionReveal(undefined);
      setMovedHeading({ index: sectionReveal.heading.index });
      void jumpHeading(sectionReveal.heading).catch((error) => notify(String(error), true));
    }
  }, [sectionReveal, activeId, activePath, tab, outlineSource, freshOutline]);
  const findOutline = useMemo(() => {
    const match = currentFind?.results?.matches.find(
      ({ document }) => document.path === outlinePath,
    );
    if (match?.document.content !== outlineSource) return;
    return findHeadings(
      outlineSource,
      headings,
      match.offsets,
      currentFind?.hit?.path === outlinePath
        ? currentFind.hit.start
        : undefined,
    );
  }, [currentFind, outlinePath, outlineSource, headings]);
  const moduleInfo=useMdxSymbols(project,file,activePath,buffers);
  const related=[...new Set(moduleInfo?.uses.map(item=>item.name).filter(p=>p.endsWith(".mdx")))];
  function openRelated(p:string){
    const other=splitEditor();
    void selectFile(p,other,undefined,{view:"preview"});
  }
  useEffect(()=>{if(mdxEnabled(project))setQuery("")},[activePath,activeId]);
  const groupPaths = groups.map((group) => group.path).join("\0");
  useEffect(() => {
    const open = new Set(groupPaths.split("\0"));
    const current = buffersRef.current;
    const recent = Object.values(current)
      .filter(
        (buffer) =>
          !open.has(buffer.path) &&
          buffer.content === buffer.saved &&
          buffer.content.length <= 512_000,
      )
      .slice(-4);
    for (const buffer of recent) open.add(buffer.path);
    const next = Object.fromEntries(
      Object.entries(current).filter(
        ([path, buffer]) => open.has(path) || buffer.content !== buffer.saved,
      ),
    );
    if (Object.keys(current).length !== Object.keys(next).length) {
      buffersRef.current = next;
      setBuffers(next);
    }
  }, [groupPaths]);
  const characterCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { path } of project?.contents.documents ?? []) {
      const draft = buffers[path];
      const saved = project?.documentCharacters?.[path];
      if (draft && (draft.content !== draft.saved || saved === undefined))
        counts.set(path, countDocumentCharacters(draft.content));
      else if (saved !== undefined) counts.set(path, saved);
    }
    return {
      counts,
      total: [...counts.values()].reduce((sum, count) => sum + count, 0),
    };
  }, [project, buffers]);
  const currentPath =
    (tab === "reader" && activeGroup.readingPosition?.path) || activePath;
  const currentBuffer = buffers[currentPath];
  const currentCount = useMemo(() => {
    const registered = characterCounts.counts.get(currentPath);
    if (registered !== undefined) return registered;
    if (!project || !isManuscript(project, currentPath)) return undefined;
    const saved = project.documentCharacters?.[currentPath];
    if (
      currentBuffer &&
      (currentBuffer.content !== currentBuffer.saved || saved === undefined)
    )
      return countDocumentCharacters(currentBuffer.content);
    return saved;
  }, [characterCounts, currentPath, project, currentBuffer]);
  const cursorLabel = tab === "source"
    ? t("行 {0}，列 {1}", cursor.line, cursor.column)
    : tab === "write" && activeGroup.visualCursor
      ? t("第 {0} 页，正文字符 {1}", activeGroup.visualCursor.page, activeGroup.visualCursor.characters)
      : "—";
  const fontSource = settings.appearance.font_family;
  const installedFont = systemFontName(fontSource);
  const packagedFont = fontSource.startsWith("resources/");
  const fontSizeOnDisk = project?.files.find(({ path }) => path === fontSource)?.bytes;
  const projectFont = (packagedFont || installedFont)
    ? [loadedFontPath === fontSource && "MardikorProjectFont", fallbackFontFamily,
      settings.v2?.fontFamily ?? "sans-serif"].filter(Boolean).join(", ")
    : "";
  useEffect(() => {
    const face = new FontFace(fallbackFontFamily, `url("${fallbackFontUrl}")`, { display: "swap" });
    document.fonts.add(face);
    return () => { document.fonts.delete(face); };
  }, []);
  useEffect(() => {
    setLoadedFontPath("");
    if (!packagedFont && !installedFont) return;
    let live = true;
    let font: FontFace | null = null;
    void (async () => {
        const source = installedFont
          ? `local(${JSON.stringify(installedFont)})`
          : `url(${await desktop().invoke("readFont", file, fontSource)})`;
        font = new FontFace("MardikorProjectFont", source);
        await font.load();
        if (live) {
          document.fonts.add(font);
          setLoadedFontPath(fontSource);
        }
      })()
      .catch(() => {
        if (live) notify(t("字体 {0} 无法加载，已使用内置回退字体。", installedFont ?? fontSource), "warning");
      });
    return () => {
      live = false;
      if (font) document.fonts.delete(font);
    };
  }, [file, fontSource, installedFont, packagedFont, fontSizeOnDisk, notify]);
  useEffect(() => onDirty(hasUnsavedChanges), [hasUnsavedChanges, onDirty]);
  useEffect(
    () =>
      window.mardikor?.onProjectChanged((target, revision) => {
        if (target === file) setDiskChange({ revision });
      }),
    [file],
  );

  useEffect(() => {
    if (!draftReady || !project || busy) return;
    const delay = dirtyBuffers.some(
      ({ content }) => content.length > previewTextLimit,
    )
      ? 3000
      : 500;
    const timer = setTimeout(() => {
      void persistRecovery();
    }, delay);
    return () => clearTimeout(timer);
  }, [
    draftReady,
    file,
    dirty,
    buffers,
    settings,
    settingsDirty,
    directoryDirty,
    project,
    busy,
    notify,
  ]);
  async function execute(work: () => Promise<unknown>) {
    while (pendingSave.current) await pendingSave.current;
    if (locked.current || publicationBusy) return;
    locked.current = true;
    setOperation("work");
    try {
      await work();
    } catch (error) {
      notify(String(error).replace(/^Error: /, ""), true);
    } finally {
      locked.current = false;
      setOperation(null);
    }
  }
  async function jumpHeading(heading: MarkdownHeading) {
    setDeliveryOpen(false);
    setActiveHeading(heading.index);
    if (tab === "write") {
      const reveal = () => groupEditors.current[activeId]?.jumpHeading(heading);
      if (deliveryOpen) requestAnimationFrame(reveal);
      else reveal();
      return;
    }
    if (tab === "preview" || tab === "reader") {
      patchGroup(activeId, {
        heading: { path: outlinePath, index: heading.index, key: Date.now() },
      });
      return;
    }
    patchGroup(activeId, {
      tab: "source",
      reveal: { path: activePath, line: heading.line, key: Date.now() },
    });
  }
  async function insertDrop(drop: NativeDocumentDrop) {
    if (drop.error) {
      notify(drop.error, true);
      return;
    }
    const target = groupsRef.current.find(
      (g) => g.id === (drop.group ?? activeId),
    );
    const project = projectRef.current;
    const current = target && buffersRef.current[target.path];
    const source = drop.resource ?? drop.token;
    if (
      !source ||
      !project ||
      !target ||
      !current ||
      project.readonly ||
      drop.document !== current.path ||
      drop.target !== target.tab ||
      (drop.resource && (drop.resource.project !== file || (target.tab !== "write" && !(target.tab==="source" && current.path.endsWith(".mdx"))))) ||
      project.files.some((item) => item.path === current.path && item.readonly) ||
      !isManuscript(project, current.path)
    ) {
      notify(
        t("当前文稿不可插入资源，请在可编辑的 Markdown 正文中重试。"),
        true,
      );
      return;
    }
    if (locked.current && !pendingSave.current) {
      notify(t("正在处理工程，请稍后重新拖入。"), "warning");
      return;
    }
    const marker = "MDKDROP" + crypto.randomUUID().replaceAll("-", "");
    const editor = groupEditors.current[target.id];
    const draft = editor?.dropDraft(drop.x, drop.y, marker);
    if (!draft || !editor) throw new Error(t("编辑器尚未就绪。"));
    setActiveId(target.id);
    await execute(async () => {
      const group = groupsRef.current.find(({ id }) => id === target.id);
      if (group?.path !== target.path || group.tab !== target.tab ||
          buffersRef.current[current.path]?.content !== current.content)
        throw new Error(t("资源插入位置已变化，请重新插入。"));
      const others = Object.values(buffersRef.current).filter(
        (b) => project.format!=="mdx" && b.path !== current.path && b.content !== b.saved,
      );
      const result = await desktop().invoke(
        "insertResources",
        file,
        source,
        {
          revision: projectRef.current!.revision,
          text: { path: current.path, content: draft.content, revision:current.revision??project.sourceRevisions?.[current.path] },
          marker,
          ...(others.length
            ? { texts: others.map(({ path, content }) => ({ path, content })) }
            : {}),
          outline: directoryRef.current ? changedOutlineNodes(savedOutline.current, directoryRef.current) : undefined,
          ...(settingsDirty ? { settings } : {}),
        },
      );
      editor.applyValue(result.content);
      for (const b of others)
        putBuffer({ ...buffersRef.current[b.path], saved: b.content });
      putBuffer({
        path: current.path,
        content: result.content,
        saved: result.content,
        revision: result.project.sourceRevisions?.[current.path]??result.project.revision,
      });
      setDirectoryDraft();
      setProject(result.project);
      setSettings(result.project.settings);
      setSettingsDirty(false);
      if (project.format !== "mdx" || !Object.values(buffersRef.current).some(
        b => b.path !== current.path && b.content !== b.saved,
      )) await desktop().recovery(file, null);
      notify(t("已插入 ") + result.resources.length + t(" 个资源。"));
    });
  }
  async function insertFromPicker(groupId: string) {
    const group = groupsRef.current.find((item) => item.id === groupId);
    if (!group || projectRef.current?.readonly || (locked.current && !pendingSave.current)) return;
    const picked = await desktop().pickDocumentResources();
    if (picked)
      await insertDrop({
        ...picked,
        group: groupId,
        document: group.path,
        target: group.tab === "write" ? "write" : "source",
        x: -1,
        y: -1,
      });
  }
  async function pasteImage(groupId: string, image: File) {
    const group = groupsRef.current.find((item) => item.id === groupId);
    if (!group || projectRef.current?.readonly || (locked.current && !pendingSave.current)) return;
    if (image.size > 16 * 1024 * 1024)
      throw new Error(t("剪贴板图片超过 16 MiB。"));
    const pasted = await desktop().pasteDocumentImage(
      new Uint8Array(await image.arrayBuffer()),
      image.type,
    );
    await insertDrop({
      ...pasted,
      group: groupId,
      document: group.path,
      target: group.tab === "write" ? "write" : "source",
      x: -1,
      y: -1,
    });
  }
  const dropHandler = useRef(insertDrop);
  dropHandler.current = insertDrop;
  useEffect(
    () =>
      window.mardikor?.onDocumentDrop((drop) => {
        void dropHandler
          .current(drop)
          .catch((error) => notify(String(error), true));
      }),
    [file, notify],
  );
  async function loadFile(
    path: string,
    loaded: MdkProject,
    view: Tab = "source",
    groupId = activeId,
    entryId?: string,
    reuse = false,
    fragment?: string,
    resume?: DocumentPosition,
  ) {
    const item = loaded.files.find((f) => f.path === path);
    if (item?.kind === "directory") return;
    const kind = editorFileKind(loaded, path);
    let current: Buffer | undefined = buffersRef.current[path];
    if (kind && kind !== "media") {
      if (!current || (!reuse && current.content === current.saved)) {
        const { content, encoding, revision } = item || kind === "mdx"
          ? await desktop().invoke("readText", file, path)
          : { content: loaded.projectId ? "" : stringify(loaded.settings), encoding: undefined };
        const latest = buffersRef.current[path];
        if (latest && latest !== current) current = latest;
        else {
          current = {
            path,
            content,
            saved: item || kind === "mdx" ? content : "",
            revision, encoding,
            pagination: current?.content === content ? current.pagination : undefined,
          };
          putBuffer(current);
        }
      }
    } else if (current) {
      const next = { ...buffersRef.current };
      delete next[path];
      buffersRef.current = next;
      setBuffers(next);
      current = undefined;
    }
    const tab = editorView(
      kind,
      view,
      current?.content,
      isStandaloneFile(loaded),
      supportsReadingMode(loaded),
    );
    let heading: EditorGroupState["heading"];
    if (fragment && current && kind === "markdown" && loaded.projectId) {
      let anchor = fragment;
      try {
        anchor = decodeURIComponent(fragment);
      } catch {
        /* Keep literal fragments. */
      }
      const target = markdownHeadings(
        settings.preview.live_preview ? current.content : current.saved,
        true, loaded.settings.markdownFeatures,
      ).find(({ anchor: value, authorId }) => value === anchor || authorId === anchor);
      if (target) heading = { path, index: target.index, key: Date.now() };
    }
    if (resume) {
      scrollProgress.current = resume.scroll;
      fileProgress.current.set(path, resume.scroll);
    }
    patchGroup(groupId, (g) => ({
      path,
      entryId,
      mdxSplit: kind==="mdx" && view==="write" && loaded.format==="mdx",
      linkFragment: fragment,
      keepVisual: undefined,
      tab:
        tab === "write" &&
        current &&
        current.content.length <= pageLength &&
        sourceOnly(current.content, loaded.format === "markdown" ? allMarkdownFeatures : loaded.settings.markdownFeatures, loaded.format === "markdown")
          ? "source"
          : tab,
      activeHeading: -1,
      outlinePath: undefined,
      revision: g.revision + 1,
      reveal: undefined,
      diagnostic: undefined,
      heading,
      cursor: resume?.cursor ?? { line: 1, column: 1 },
      visualCursor: undefined,
      readingPosition: undefined,
      resume,
    }));
  }
  async function refreshBuffers(
    loaded: MdkProject,
    from?: string,
    to?: string,
    moves?:Record<string,string>,
  ) {
    const remap = (p: string) => moves?.[p] ?? (
      from && to && (p === from || p.startsWith(from + "/"))
        ? to + p.slice(from.length)
        : p);
    if (from && to) {
      // oxlint-disable-next-line unicorn/no-useless-spread -- Snapshot entries before replacing keys in this Map.
      for (const [path, progress] of [...fileProgress.current]) {
        const next = remap(path);
        if (next !== path) {
          fileProgress.current.delete(path);
          fileProgress.current.set(next, progress);
        }
      }
    }
    const next: Record<string, Buffer> = {};
    for (const current of Object.values(buffersRef.current)) {
      const path = remap(current.path);
      if (!loaded.files.some((f) => f.path === path && f.is_text)) continue;
      if (current.content !== current.saved) next[path] = { ...current, path };
      else {
        const { content, encoding,revision } = await desktop().invoke("readText", file, path);
        next[path] = { path, content, saved: content, encoding,revision };
      }
    }
    buffersRef.current = next;
    setBuffers(next);
    const fallback =
      loaded.contents.entries.find((entry) => entry.path)?.path ??
      "contents.toml";
    for (const group of groupsRef.current) {
      const path = remap(group.path);
      if (!loaded.files.some((f) => f.path === path))
        await loadFile(fallback, loaded, "source", group.id);
      else patchGroup(group.id, (g) => ({ path, revision: g.revision + 1 }));
    }
  }
  const openedPath = useRef(file);
  useEffect(() => {
    const file = openedPath.current;
    if (!file || !initialProject) return;
    let live = true;
    setOperation("work");
    void (async () => {
      const loaded = {
        ...initialProject,
        contents: { ...initialProject.contents },
      };
      if (!live) return;
      setProject(loaded);
      setSettings(loaded.settings);
      const first = loaded.contents.entries
        .filter((entry) => entry.path)
        .sort((a, b) => comparePosition(a.position, b.position))[0];
      const targetPath = initialTarget?.path ?? first?.path ?? "contents.toml";
      if (initialTarget && !loaded.files.some(f => f.path === targetPath && f.is_text))
        throw new Error(t("工程中没有文件：{0}", targetPath));
      await loadFile(targetPath, loaded, initialView, activeId,
        loaded.contents.entries.find(item => item.path === targetPath)?.id, false, initialFragment);
      if (live && initialTarget?.line)
        patchGroup(activeId, {reveal:{path:targetPath, line:initialTarget.line,column:initialTarget.column,key:Date.now()}});
      if (!live) return;
      const draft = await desktop().recovery(file).catch((error: unknown) => {
        if (live) notify(String(error), true);
        return null;
      });
      if (!live) return;
      if (
        draft &&
        (await ask({
          title: t("恢复未提交的草稿？"),
          description:
            draft.revision === loaded.revision
              ? t("检测到上次未提交的正文、控制文件或目录更改。")
              : t(
                  "检测到草稿，但磁盘工程已有其他修改。恢复后将保留冲突保护，不能直接覆盖磁盘。",
                ),
          confirm: t("恢复草稿"),
        }))
      ) {
        if (!live) return;
        if (draft.positions) {
          setDirectoryDraft(recoverOutline(loaded.contents.entries, draft.positions));
        }
        const texts = [
          ...(draft.text ? [draft.text] : []),
          ...(draft.texts ?? []),
        ];
        const editableTexts = [];
        for (const text of texts) {
          let saved = "";
          let encoding: string | undefined;
          try {
            ({ content: saved, encoding } = await desktop().invoke("readText", file, text.path));
          } catch {
            /* Missing source retained in recovery. */
          }
          if (!live) return;
          if (encoding && encoding !== "UTF-8") continue;
          putBuffer({ ...text, saved, encoding });
          editableTexts.push(text);
        }
        if (editableTexts.length) {
          setActivePath(editableTexts[0].path);
          setTab("source");
          if (editableTexts.length > 1) {
            const recovered = editableTexts
              .slice(0, 2)
              .map((text) => newEditorGroup(text.path));
            groupsRef.current = recovered;
            setGroups(recovered);
            setActiveId(recovered[0].id);
          }
        }
        if (draft.settings) {
          setSettings(draft.settings);
          setSettingsDirty(true);
        }
        if (draft.revision !== loaded.revision)
          setDiskChange({ revision: loaded.revision });
        loaded.revision = draft.revision;
        setProject({ ...loaded });
      } else if (live && draft) await desktop().recovery(file, null);
      if (live) setDraftReady(true);
    })()
      .catch((error) => notify(String(error), true))
      .finally(() => {
        if (live) setOperation(null);
      });
    return () => {
      live = false;
    };
  }, [initialProject, initialView, initialFragment, initialTarget]);

  function captureSave() {
    return {
      buffers: buffersRef.current,
      directory: directoryRef.current,
      settings: settingsRef.current,
    };
  }
  function makeSnapshot(submitted = Object.values(buffersRef.current), {
    syncDirectory = true, directoryOnly = false, draft = false,
    captured = captureSave(),
  } = {}): SaveSnapshot {
    const project = projectRef.current!;
    const entries = syncDirectory ? captured.directory : undefined;
    const settings = captured.settings;
    const outline = entries && !draft ? changedOutlineNodes(savedOutline.current, entries) : undefined;
    return {
      revision: project.revision,
      ...(!directoryOnly && textSnapshot(submitted)),
      ...(outline?.length ? { outline } : {}),
      ...(entries && draft ? { positions: entries.map(({ id, position }) => ({ id, position })) } : {}),
      ...(!directoryOnly && settings.dirty ? { settings: settings.value } : {}),
    };
  }
  function persistRecovery() {
    const snapshot = makeSnapshot(undefined, { draft: true });
    return desktop().recovery(file,
      snapshot.text || snapshot.texts || snapshot.positions || snapshot.settings ? snapshot : null,
    ).catch((error) => notify(t("恢复草稿保存失败：") + String(error), true));
  }
  async function reloadDisk(discard = false) {
    if (
      discard &&
      dirty &&
      !(await ask({
        title: t("丢弃本地修改并重新加载？"),
        description: t(
          "重新加载将使用磁盘版本。需要保留本地修改时，可以先另存草稿副本。",
        ),
        confirm: t("重新加载磁盘版本"),
        danger: true,
      }))
    )
      return;
    await execute(async () => {
      const loaded = await desktop().invoke("open", file);
      const fallback =
        loaded.contents.entries.find((entry) => entry.path)?.path ??
        "contents.toml";
      const next: Record<string, Buffer> = {};
      const updated = [];
      for (const group of groupsRef.current) {
        const path =
          loaded.files.some((item) => item.path === group.path) ||
          (group.path === "settings.toml" && !isStandaloneFile(loaded))
            ? group.path
            : fallback;
        const item = loaded.files.find((item) => item.path === path);
        if (
          !next[path] &&
          (item?.is_text || (path === "settings.toml" && !item))
        ) {
          const { content, encoding,revision } = item
            ? await desktop().invoke("readText", file, path)
            : { content: stringify(loaded.settings), encoding: undefined };
          next[path] = { path, content, saved: item ? content : "", encoding,revision };
        }
        updated.push({
          ...group,
          path,
          outlinePath: undefined,
          activeHeading: -1,
          heading: undefined,
          reveal: undefined,
          revision: group.revision + 1,
        });
      }
      await desktop().recovery(file, null);
      buffersRef.current = next;
      groupsRef.current = updated;
      setBuffers(next);
      setGroups(updated);
      setDirectoryDraft();
      setProject(loaded);
      setSettings(loaded.settings);
      setSettingsDirty(false);
      setLastSaved("");
      setDiskChange((previous) =>
        !previous ||
        previous === diskChange ||
        previous.revision === loaded.revision
          ? undefined
          : previous,
      );
      notify(t("已加载磁盘中的最新版本。"));
    });
  }
  useEffect(() => {
    if (!diskChange || !project || !draftReady) return;
    if (diskChange.revision === project.revision) setDiskChange(undefined);
    else if (diskChange.revision && !dirty && !busy && !locked.current) {
      // Mark this revision attempted so a failed reload can be retried explicitly.
      const change = diskChange;
      if (lastAutoReload.current === change) return;
      lastAutoReload.current = change;
      void reloadDisk();
    }
  }, [diskChange, project?.revision, draftReady, dirty, busy]);

  async function saveDraftCopy() {
    const name = project?.format === "mdx" && buffer ? basename(buffer.path) : basename(file);
    const extension = /.+(\.[^.]+)$/.exec(name)?.[1] ?? "";
    const output = await desktop().dialog(
      project?.format === "mdx"
        ? "save-mdx"
        : project?.format === "text"
          ? "save-text"
          : standalone
            ? "save-markdown"
            : "save-project",
      name.slice(0, name.length - extension.length) + t("-草稿") + extension,
    );
    if (!output) return;
    if (project?.format === "mdx" && buffer) {
      const changes = await desktop().invoke(
        "inspectMdxCopy",
        file,
        output,
        buffer.path,
        buffer.content,
      );
      if (
        !(await ask({
          title: t("另存 MDX"),
          description: [t("本次仅复制当前源文件，另存位置可能改变相对引用。"), ...changes].join("\n"),
          confirm: t("另存 MDX"),
        }))
      )
        return;
    }
    await desktop().invoke(
      "copyDraft",
      file,
      output,
      project?.format === "mdx" && buffer
        ? { revision: project.revision, text: { path: buffer.path, content: buffer.content } }
        : makeSnapshot(undefined, { draft: true }),
    );
    notify(t("已另存草稿副本。"));
  }
  async function compareDisk() {
    if (!buffer) return;
    const { content } = await desktop().invoke("readText", file, activePath);
    setComparison({
      path: activePath,
      local: buffer.content.slice(0, 200_000),
      disk: content.slice(0, 200_000),
      truncated: Math.max(buffer.content.length, content.length) > 200_000,
    });
  }

  async function commitChanges(
    syncDirectory: boolean,
    changeAccess?: (snapshot: SaveSnapshot) => Promise<AccessChangeResult>,
    directoryOnly = false,
    captured = captureSave(),
  ): Promise<boolean> {
    const project = projectRef.current;
    if (!project || !file) return true;
    const submittedDirectory = syncDirectory ? captured.directory : undefined;
    const submitted = directoryOnly ? [] : Object.values(captured.buffers).flatMap((buffer) => {
      const current = buffersRef.current[buffer.path];
      if (!current || current.saved === buffer.content) return [];
      // A generated control may have been updated by the preceding snapshot.
      if (buffer.content === buffer.saved && (
        (buffer.path === "contents.toml" && submittedDirectory) ||
        (buffer.path === "settings.toml" && captured.settings.dirty) ||
        (buffer.path === CONTENTS_MARKDOWN_PATH && project.files.some(({ path, readonly }) => path === buffer.path && readonly))
      )) return [];
      return [{ ...buffer, saved: current.saved }];
    });
    const snapshot = makeSnapshot(submitted, { syncDirectory, directoryOnly, captured });
    if (!(changeAccess || submitted.length || snapshot.outline?.length || snapshot.settings)) {
      if (submittedDirectory && directoryRef.current === submittedDirectory)
        setDirectoryDraft();
      return true;
    }

    let loaded: MdkProject;
    let recoveryWarning: string | undefined;
    if (changeAccess) {
      const result = await changeAccess(snapshot);
      loaded = result.project;
      recoveryWarning = result.recoveryWarning;
    } else {
      await persistRecovery();
      try {
        loaded = await desktop().invoke("saveSnapshot", file, snapshot);
      } catch (error) {
        const invalid = submitted.find(buffer => {
          const issue = sourceIssue(buffer.path, buffer.content, project.projectId ? project.mode : undefined, project.features?.required.some(isMdxFeature));
          return issue && String(error).includes(issue.message);
        });
        if (!invalid) throw error;
        setFailedSource(previous => ({ path: invalid.path, attempt: previous.attempt + 1 }));
        return false;
      }
    }
    for (const b of submitted) {
      const current = buffersRef.current[b.path];
      if (current) putBuffer({ ...current, saved: b.content, revision: loaded.sourceRevisions?.[b.path] ?? current.revision });
    }
    if (submittedDirectory && directoryRef.current === submittedDirectory)
      setDirectoryDraft();
    const contentsSaved = submitted.some(({ path }) => path === "contents.toml");
    setProject(loaded, directoryRef.current ??
      (!contentsSaved && !snapshot.outline?.length ? projectRef.current?.contents.entries : undefined));
    const latestSettings = settingsRef.current;
    if (snapshot.settings && latestSettings.value === snapshot.settings) {
      settingsRef.current = { value: loaded.settings, dirty: false };
      setSettingsDirty(false);
      setSettings(loaded.settings);
    } else if (!latestSettings.dirty && (changeAccess || submitted.some(({ path }) => path === "settings.toml" || path === "mdk.toml"))) {
      setSettings(loaded.settings);
    }
    setDiskChange((previous) =>
      previous === diskChange ? undefined : previous,
    );
    // The commit only changed these control buffers. Do not reload or bump the
    // revisions of manuscripts, even if they are open in both editor groups.
    for (const control of [
      ...(loaded.synchronizedHeadingLinks ?? []),
      ...(submittedDirectory ? ["contents.toml"] : []),
      ...(snapshot.settings ? ["settings.toml"] : []),
      ...(loaded.files.some((item) => item.path === CONTENTS_MARKDOWN_PATH && item.readonly)
        ? [CONTENTS_MARKDOWN_PATH] : []),
    ]) {
      const current = buffersRef.current[control];
      const synchronized = loaded.synchronizedHeadingLinks?.includes(control);
      if (!current || (!synchronized && current.content !== current.saved)) continue;
      try {
        const { content } = await desktop().invoke("readText", file, control);
        const latest = buffersRef.current[control];
        if (latest && content !== latest.saved)
          putBuffer(latest === current && latest.content === latest.saved
            ? { path: control, content, saved: content }
            : { ...latest, saved: content });
      } catch (error) {
        notify(String(error), true);
      }
    }
    if (buffersRef.current[CONTENTS_MARKDOWN_PATH] &&
        !loaded.files.some((item) => item.path === CONTENTS_MARKDOWN_PATH)) {
      const { [CONTENTS_MARKDOWN_PATH]: removed, ...remaining } = buffersRef.current;
      if (removed.content === removed.saved) {
        buffersRef.current = remaining;
        setBuffers(remaining);
      }
      const fallback = loaded.contents.entries.find((entry) => entry.path)?.path ?? "contents.toml";
      for (const group of groupsRef.current)
        if (group.path === CONTENTS_MARKDOWN_PATH)
          await loadFile(fallback, loaded, "source", group.id, undefined, true);
    }
    if (!changeAccess) await persistRecovery();
    setLastSaved(
      new Date().toLocaleTimeString(appLocale(), {
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
    if (recoveryWarning) notify(recoveryWarning, "warning");
    else if (changeAccess) notify(t("访问保护已更新。"));
    return true;
  }

  const committing = useRef<Promise<boolean> | null>(null);
  async function flush(
    syncDirectory = true,
    changeAccess?: (snapshot: SaveSnapshot) => Promise<AccessChangeResult>,
    directoryOnly = false,
    captured = captureSave(),
  ): Promise<boolean> {
    while (committing.current) await committing.current.catch(() => false);
    const task = commitChanges(syncDirectory, changeAccess, directoryOnly, captured);
    committing.current = task;
    try {
      return await task;
    } finally {
      committing.current = null;
    }
  }

  const flushRef = useRef(flush);
  flushRef.current = flush;
  function startSave(kind: "auto" | "manual" | "directory" = "auto", savePublication?: () => Promise<boolean>) {
    const previous = pendingSave.current;
    if (previous && kind !== "manual") return previous;
    if (locked.current && !previous) return Promise.resolve(false);
    const captured = captureSave();
    locked.current = true;
    const run = async () => (await flushRef.current(true, undefined, kind === "directory", captured)) &&
      ((await savePublication?.()) ?? true);
    const saving = (previous ? previous.then(run) : run())
      .catch((error) => {
        if (captured.directory) failedDirectorySave.current = captured.directory;
        notify(String(error).replace(/^Error: /, ""), true);
        return false;
      })
      .finally(() => {
        if (pendingSave.current === saving) {
          pendingSave.current = null;
          locked.current = false;
        }
      });
    pendingSave.current = saving;
    return saving;
  }
  function saveDocument() {
    if (
      !projectRef.current ||
      projectRef.current.readonly ||
      publicationBusy ||
      (locked.current && !pendingSave.current)
    )
      return;
    void startSave("manual", deliveryOpen ? publicationRef.current?.save : undefined);
  }
  async function renameArchive() {
    if (standalone || !projectRef.current) return;
    const name = await ask({
      title: t("重命名 MDK 工程"),
      description: t("修改当前文件夹内的工程文件名。"),
      initial: basename(file).replace(/\.mdk$/i, ""),
      input: true,
      confirm: t("重命名"),
    });
    if (!name || !(await flush()) || (await publicationRef.current?.save()) === false) return;
    const target = await desktop().renameArchive(
      name,
      projectRef.current!.revision,
      projectRef.current!.mode,
    );
    if (target !== file) {
      setDiskChange(undefined);
      onRename(target);
    }
  }
  const refreshRef = useRef(async () => {});
  refreshRef.current = async () => {
    const loaded = await desktop().invoke("open", file);
    setProject(loaded);
    setSettings(loaded.settings);
    setSettingsDirty(false);
    await refreshBuffers(loaded);
  };
  const saveState = useRef({
    hasTextChanges: false,
    criticalDirty: false,
    settingsDirty,
    directoryDirty,
    externalChange: false,
    publicationBusy: false,
  });
  saveState.current = {
    hasTextChanges: dirtyBuffers.length > 0,
    criticalDirty: dirtyBuffers.some((b) =>
      ["contents.toml", "mimetype"].includes(b.path),
    ),
    settingsDirty,
    directoryDirty,
    externalChange: !!diskChange && diskChange.revision !== project?.revision,
    publicationBusy,
  };
  async function saveWorkspace(changeAccess?: (snapshot: SaveSnapshot) => Promise<AccessChangeResult>) {
    while (pendingSave.current) await pendingSave.current;
    if (locked.current) throw new Error(t("正在处理工程，请稍后再试。"));
    locked.current = true;
    setOperation("work");
    try {
      return await flushRef.current(true, changeAccess);
    } finally {
      locked.current = false;
      setOperation(null);
    }
  }
  useImperativeHandle(ref, () => ({
    flush: async () => !publicationBusy && await saveWorkspace() && ((await publicationRef.current?.save()) ?? true),
    changeAccess: saveWorkspace,
    showEditor: () => setDeliveryOpen(false),
  }));
  useEffect(() => {
    if (!preferences.autosave) return;
    const timer = setInterval(() => {
      const state = saveState.current;
      if (
        !(
          state.hasTextChanges ||
          state.settingsDirty ||
          state.directoryDirty
        ) ||
        state.criticalDirty ||
        state.externalChange || state.publicationBusy
      )
        return;
      void startSave();
    }, preferences.autosaveInterval * 1000);
    return () => clearInterval(timer);
  }, [file, preferences.autosave, preferences.autosaveInterval]);
  useEffect(() => {
    if (!draftReady || !directoryDraft || !liveDirectorySync || operation || publicationBusy ||
        (diskChange && diskChange.revision !== project?.revision) ||
        failedDirectorySave.current === directoryDraft) return;
    const attempt = () => {
      if (directoryRef.current !== directoryDraft) return;
      if (locked.current) {
        timer = setTimeout(attempt, 60);
        return;
      }
      void startSave("directory");
    };
    let timer = setTimeout(attempt, 60);
    return () => clearTimeout(timer);
  }, [draftReady, directoryDraft, liveDirectorySync, operation, publicationBusy, diskChange, project?.revision]);
  async function openFile(path: string, groupId: string, entryId?: string, link?: DocumentLink, fromDirectory?: boolean) {
    if (!project) return;
    const group = groupsRef.current.find(({ id }) => id === groupId);
    if (!link && group?.path === path && group.tab !== "settings") {
      if (entryId && entryId !== group.entryId)
        patchGroup(groupId, { entryId });
      if (group.tab === "reader")
        patchGroup(groupId, {
          heading: { path, index: -1, key: Date.now() },
        });
      return;
    }
    if (path === "contents.toml" && directoryRef.current) {
      if (
        !(await ask({
          title: t("更新目录后打开源码？"),
          description: t(
            "当前目录有待同步变更。先写入 contents.toml，再打开源码。",
          ),
          confirm: t("更新目录"),
        }))
      )
        return;
      while (pendingSave.current) await pendingSave.current;
      if (!(await flush())) return;
    }
    const loaded = projectRef.current ?? project;
    const previous = group?.tab;
    const view = link?.view ?? (previous && previous !== "settings" && (fromDirectory || previous === "reader")
      ? previous
      : "preview");
    if (link) entryId = loaded.contents.entries.find(entry => entry.path === path)?.id;
    await loadFile(path, loaded, view, groupId, entryId, true, link?.view === "preview" ? link.fragment : undefined);
    if (link?.view === "source") {
      patchGroup(groupId, { mdxSplit: link.split, diagnostic: link.location && { ...link.location } });
    }
  }
  const navigateIssue = useRef<(issue: ValidationIssue) => Promise<void>>(async () => {});
  navigateIssue.current = async issue => {
    if ((locked.current && !pendingSave.current) || publicationBusy) {
      notify(t("正在处理工程，请稍后再试。"), "info");
      return;
    }
    const loaded = projectRef.current;
    const path = issue.location?.path ?? issue.path;
    if (!loaded || !path || (!issueFiles.has(path) && !buffersRef.current[path])) return;
    const open = groupsRef.current.filter(group => group.path === path);
    const group = open.find(group => group.id === activeId) ?? open[0] ??
      groupsRef.current.find(group => group.id === activeId);
    if (!group) return;
    try {
      showEditor();
      setDeliveryOpen(false);
      setActiveId(group.id);
      await loadFile(path, loaded, "source", group.id, group.path === path ? group.entryId : undefined, true);
      const buffer = buffersRef.current[path];
      if (!buffer) return;
      const diagnostic = issue.field ? fieldLocation(path, buffer.content, issue.field) : undefined;
      const location = diagnostic ?? (issue.location && currentLocation(buffer.content, issue.location));
      if (location) patchGroup(group.id, { diagnostic: { ...location } });
      else if (issue.location) notify(t("报错位置已更改，请重新校验。"), "info", path);
    } catch (error) {
      notify(String(error), "error", path);
    }
  };
  const openIssue = useCallback((issue: ValidationIssue) => { void navigateIssue.current(issue); }, []);
  async function selectFile(
    path: string,
    groupId = activeId,
    entryId?: string,
    link?: DocumentLink,
    fromDirectory?: boolean,
  ) {
    if (publicationBusy || (locked.current && !pendingSave.current)) return;
    setDeliveryOpen(false);
    queuedNavigation.current.set(groupId, { path, entryId, link, fromDirectory });
    if (navigating.current) return;
    navigating.current = true;
    try {
      for (const [id, target] of queuedNavigation.current) {
        queuedNavigation.current.delete(id);
        if (!groupsRef.current.some((group) => group.id === id)) continue;
        await openFile(target.path, id, target.entryId, target.link, target.fromDirectory);
      }
    } catch (error) {
      queuedNavigation.current.clear();
      notify(error instanceof Error ? error.message : String(error), true);
    } finally {
      navigating.current = false;
    }
  }
  async function changeTab(next: Tab, groupId = activeId) {
    if (standalone && next === "settings")
      throw new Error(t("单 Markdown 工程没有 settings.toml。"));
    const target = groupsRef.current.find((g) => g.id === groupId);
    if (!target) return false;
    const targetBuffer = buffersRef.current[target.path];
    next = editorView(
      editorFileKind(project, target.path),
      next,
      targetBuffer?.content,
      standalone,
      supportsReadingMode(project),
    );
    patchGroup(groupId, (g) => ({
      tab: next,
      keepVisual: undefined,
      outlinePath: undefined,
      resume: undefined,
      readingPosition: undefined,
      revision: g.revision + 1,
    }));
    return true;
  }
  async function resumeDocument() {
    if (!resumePosition || !project) return;
    const loaded = projectRef.current ?? project;
    const entry = loaded.contents.entries.find(({ id, path }) =>
      id === resumePosition.entryId && path === resumePosition.path,
    ) ?? loaded.contents.entries.find(({ path }) => path === resumePosition.path);
    const position = {
      ...resumePosition,
      entryId: entry?.id,
      view: resumePosition.view === "reader" && !entry ? "preview" as const : resumePosition.view,
    };
    await loadFile(
      position.path, loaded, position.view, activeId,
      position.entryId, true, undefined, position,
    );
    setResumePosition(undefined);
  }
  async function setExtension(feature: string | readonly string[], group: "required" | "optional" | "off", edit?: () => void) {
    const tokens = typeof feature === "string" ? [feature] : feature;
    while (pendingSave.current) await pendingSave.current;
    if (!tokens.every(supportsMarkdownFeature) || projectRef.current?.readonly || locked.current)
      throw new Error("当前工程无法修改扩展声明。");
    if (standalone) {
      const previous = settingsRef.current.value;
      const enabled = (previous.markdownFeatures ?? allMarkdownFeatures).filter((value) => !tokens.includes(value));
      edit?.();
      setSettings({ ...previous, markdownFeatures: group === "off" ? enabled : [...enabled, ...tokens] });
      return;
    }
    const name = "mdk.toml";
    const activeProject = projectRef.current;
    const saved = buffersRef.current[name] ?? await desktop().invoke("readText", file, name).then(({ content }) => ({ path: name, content, saved: content }));
    if (activeProject !== projectRef.current || locked.current) throw new Error("工程状态已改变，请重试。");
    const current = buffersRef.current[name] ?? saved;
    const raw = parse(current.content, { integersAsBigInt: true });
    const parsed = inspectManifest(raw);
    const required = parsed.required.filter((value) => !tokens.includes(value));
    const optional = parsed.optional.filter((value) => !tokens.includes(value));
    if (group === "required") required.push(...tokens);
    if (group === "optional") optional.push(...tokens);
    raw.features = { ...raw.features as object, required, optional };
    const content = stringify(raw);
    edit?.();
    putBuffer({ ...current, content });
    const value = { ...settingsRef.current.value, markdownFeatures: [...required, ...optional].filter(supportsMarkdownFeature) };
    settingsRef.current = { ...settingsRef.current, value };
    setSettings(value);
  }
  function updateContent(path: string, content: string, pagination?: DocumentPages) {
    const current = buffersRef.current[path];
    if (current && (!current.encoding || current.encoding === "UTF-8") && current.content !== content)
      putBuffer({ ...current, content, pagination });
  }
  function applyOutline(move: (entries: MdkEntry[]) => MdkEntry[]) {
    const project = projectRef.current;
    if (!project || busy || (locked.current && !pendingSave.current)) return;
    try {
      if (project.readonly)
        throw new Error(t("未知 mode 的内容只读，请显式切换到 00 后编辑。"));
      const control = buffersRef.current["contents.toml"];
      if (control && control.content !== control.saved)
        throw new Error(t("请先保存或撤销 contents.toml 的源码更改。"));
      if (settingsRef.current.dirty) throw new Error(t("请先保存工程设置，再调整目录。"));
      const entries = move(project.contents.entries);
      if (entries === project.contents.entries) return;
      setDirectoryDraft(entries);
      displayProject({ ...project, contents: { ...project.contents, entries } });
    } catch (error) {
      notify(String(error).replace(/^Error: /, ""), true);
    }
  }
  async function importMarkdown() {
    if (!projectRef.current || !(await flush())) return;
    const result = await desktop().invoke("importMarkdown", file, projectRef.current.revision);
    if (!result) return;
    setProject(result.project);
    await refreshBuffers(result.project);
    setQuery("");
    const first = result.entries[0];
    const indexed = result.project.contents.entries.some((item) => item.id === first.id);
    if (!indexed) setTreeView(mdxEnabled(result.project)?"outline":"files");
    await loadFile(
      first.path,
      result.project,
      indexed ? "preview" : "source",
      activeId,
      indexed ? first.id : undefined,
    );
    notify(t("已导入 {0} 篇 Markdown 文稿。", result.entries.length));
  }
  async function addEntry(parent?: MdkEntry, mdx = false) {
    if (parent && parent.position.split(".").length >= MAX_OUTLINE_DEPTH)
      throw new Error(t("目录超过实现支持的 128 层。"));
    if (!project || !(await flush())) return;
    const filename = await ask({
      title: mdx ? t("新建 MDX 文稿") : t("新建文稿"),
      input: true,
      initial: nextManuscriptName(projectRef.current!.files) + (mdx ? ".mdx" : ""),
      confirm: t("创建文稿"),
    });
    if (!filename) return;
    const name = filename
      .trim()
      .replace(/(?:\.md)+$/i, "")
      .trimEnd();
    if (!name || name === "." || name === "..") throw new Error(t("文件名为空或包含非法字符。"));
    const before = new Set(projectRef.current!.contents.entries.map((entry) => entry.id));
    const current = projectRef.current!;
    const legacy =
      (mdx || name.endsWith(".mdx")) &&
      current.mode === "00" &&
      !current.features?.required.some(isMdxFeature)
        ? current.files.filter(
            (item) =>
              item.kind !== "directory" &&
              item.path.startsWith("markdown/") &&
              item.path.endsWith(".mdx"),
          )
        : [];
    const action =
      legacy.length &&
      (await ask({
        title: t("MDX 附件将作为正文检查"),
        description: legacy.map((item) => item.path).join("\n"),
        choices: [
          { value: "include", label: t("纳入工程") },
          { value: "move", label: t("移到附件区并更新链接") },
        ],
      }));
    if (legacy.length && !action) return;
    let loaded = await desktop().invoke(
      "addEntry",
      file,
      mdx && !name.endsWith(".mdx") ? name + ".mdx" : name,
      parent?.id ?? activeEntry?.id,
      ...(action
        ? ([current.revision, action === "move" ? "move" : "include"] as const)
        : ([] as const)),
    );
    const added = loaded.contents.entries.find((entry) => !before.has(entry.id))!;
    if (parent)
      loaded = await desktop().invoke(
        "reorderEntries",
        file,
        moveOutline(loaded.contents.entries, added.id, parent.position, "inside").map(
          ({ id, position }) => ({ id, position }),
        ),
      );
    setProject(loaded);
    await refreshBuffers(loaded);
    await loadFile(added.path, loaded, "source");
  }
  async function splitEntry(entry: MdkEntry) {
    const content = buffersRef.current[entry.path]?.content ??
      (await desktop().invoke("readText", file, entry.path)).content;
    const parts = splitMarkdownByHeading(content);
    if (parts.length < 2)
      throw new Error(t("至少需要两个同级的最浅层标题才能拆分。"));
    if (
      !(await ask({
        title: t("按标题拆分当前文稿？"),
        description: t(
          "将按最浅层标题拆成 {0} 篇文稿，插入当前文稿之后。首篇保留原文件和 ID，子目录保持原位；正文、换行和相对资源路径保持原样。",
          parts.length,
        ),
        confirm: t("保存并拆分"),
      })) ||
      !(await flush())
    )
      return;
    const loaded = await desktop().invoke("splitEntry", file, entry.id);
    setProject(loaded);
    await refreshBuffers(loaded);
    await loadFile(entry.path, loaded);
    notify(t("已拆分为 {0} 篇文稿。", parts.length));
  }
  async function deleteFiles(paths: string[], manuscript = false) {
    if (!paths.length || !(await flush())) return;
    const revision = projectRef.current!.revision;
    const confirmed = await ask({
      title: t(manuscript ? "删除文稿？" : paths.length === 1 ? "删除文件或目录？" : "删除所选项？"),
      description: paths.length === 1
        ? t("将删除 {0}，无法撤销。", displayArchivePath(paths[0]))
        : t("将删除 {0} 项，无法撤销。", paths.length),
      confirm: t("删除"),
      danger: true,
      checkReferences: async () => {
        const report = await desktop().invoke("inspectDeletion", file, paths, revision);
        const summary = report.count
          ? t("发现 {0} 处正文引用。", report.count)
          : report.unchecked ? t("引用检查未完成。") : t("未发现正文引用。");
        const details = report.references.map(({ source, target }) => displayArchivePath(source) + " → " + displayArchivePath(target));
        if (report.count > details.length) details.push(t("另有 {0} 处引用。", report.count - details.length));
        if (report.unchecked) details.push(t("{0} 篇文稿未能检查。", report.unchecked));
        return { summary, details, warning: !!(report.count || report.unchecked) };
      },
    });
    if (!confirmed) return;
    const loaded = await desktop().invoke("deleteProjectFiles", file, paths, revision);
    setProject(loaded);
    setSettings(loaded.settings);
    await refreshBuffers(loaded);
    setFileSelection(undefined);
    notify(t("删除完成。"));
  }
  async function treeAction(
    action: TreeAction,
    path: string,
    entry?: MdkEntry,
  ) {
    if (!project) return;
    if(action.startsWith("mdx-")){
      if(!await flush())return;
      const revision=projectRef.current!.revision;
      if(action==="mdx-import")return importResource(path,"files");
      if(action==="mdx-upgrade"){
        const {moves}=await desktop().invoke("mdxChanges",file,revision,"plan","","");
        if(!await ask({title:"升级为 mdk.mdx@2",description:Object.entries(moves).map(([a,b])=>a+" → "+b).join("\n")+"\n同步更新导入，在工程旁保留 .mdx-v1.bak 原件。",confirm:"迁移并备份"}))return;
        const result=await desktop().invoke("mdxChanges",file,revision,"backup","","");
        setProject(result.project);
        await refreshBuffers(result.project,undefined,undefined,result.moves);
        return;
      }
      const move=action==="mdx-move",folder=action==="mdx-folder";
      const input=await ask({title:move?"重命名或移动模块":"新建 MDX 文件或目录",input:true,initial:move?path:folder?"folder":action==="mdx-fragment"?"Part.mdx":action==="mdx-style"?"theme.css":action==="mdx-script"?"utils.ts":"Component.tsx",confirm:move?"更新引用并移动":"创建"});
      if(!input)return;
      const target=move?input:folder?path+"/"+input:action==="mdx-fragment"?"markdown/parts/"+input:assetPath(input,path);
      const result=await desktop().invoke("mdxChanges",file,revision,move?"move":folder?"folder":"create",path,target);
      setProject(result.project);
      await refreshBuffers(result.project,path,move?target:undefined);
      if(!move&&!folder)await loadFile(target,result.project,"source");
      return;
    }
    if (action === "split-by-heading" && entry) return splitEntry(entry);
    if (action === "group") {
      if (!(await flush())) return;
      const title = await ask({
        title: t("新建分组"),
        input: true,
        confirm: t("新建分组"),
      });
      if (!title?.trim()) return;
      const loaded = await desktop().invoke("addGroup", file, title, entry?.id);
      setProject(loaded);
      await refreshBuffers(loaded);
      return;
    }
    if (standalone)
      throw new Error(t("单 Markdown 工程不支持文稿编排或工程文件管理。"));
    if (action === "delete-document" || action === "delete-file")
      return deleteFiles([path], action === "delete-document");
    if (action === "extract-resources") return extractResources([path]);
    if (action === "extract-file") return extractResources([path], true);
    if (action === "import-files" || action === "import-folders")
      return importResource(
        isFixedResourceFolder(path) ? resourceRoot : path,
        action === "import-files" ? "files" : "folders",
      );
    if (action === "child") return addEntry(entry);
    if (!(await flush())) return;
    if (action === "index") {
      const loaded = await desktop().invoke("indexFile", file, path);
      setProject(loaded);
      await refreshBuffers(loaded);
      await loadFile(path, loaded, "preview");
      return;
    }
    if (action === "new-folder") {
      if (!isResourcePath(path))
        throw new Error(t("此操作仅限 resources 目录。"));
      const target = await ask({
        title: t("新建文件夹"),
        description: path,
        input: true,
        initial: t("新建文件夹"),
        confirm: t("创建"),
      });
      if (!target) return;
      const loaded = await desktop().invoke(
        "createResourceFolder",
        file,
        path,
        target,
        projectRef.current!.revision,
      );
      setProject(loaded);
      return;
    }
    if (action === "rename") {
      const target = await ask({
        title:
          entry?.kind === "group"
            ? t("分组名称")
            : entry
              ? t("重命名文稿")
              : t("重命名文件或目录"),
        description: entry
          ? t(
              "将保留稳定 ID。造成已知断链时保留原路径并拒绝操作；未知扩展可能按路径关联内容，请先确认其依赖或保留原路径。",
            )
          : t(
              "将同步可识别的 Markdown、工程字体和封面引用。未知扩展或附件内部的引用需手动确认。",
            ),
        input: true,
        initial: entry?.kind === "group" ? entry.title : basename(path),
        confirm: t("重命名"),
      });
      if (!target) return;
      const loaded = entry
        ? await desktop().invoke("renameEntry", file, entry.id, target)
        : await desktop().invoke(
            "renameResource",
            file,
            path,
            target,
            projectRef.current!.revision,
          );
      setProject(loaded);
      setSettings(loaded.settings);
      await refreshBuffers(
        loaded,
        path,
        entry
          ? loaded.contents.entries.find((item) => item.id === entry.id)!.path
          : path.slice(0, path.lastIndexOf("/") + 1) + target,
      );
      setFileSelection(undefined);
      return;
    }
    if (action === "delete" && entry) {
      if (!(await ask({
        title: t("删除目录项？"),
        description: t("正文文件保留，子项提升一级。"),
        confirm: t("删除"),
        danger: true,
      }))) return;
      const loaded = await desktop().invoke("deleteEntry", file, entry.id);
      setProject(loaded);
      setSettings(loaded.settings);
      await refreshBuffers(loaded);
      setFileSelection(undefined);
    }
  }
  async function importResource(
    folder: string,
    mode: "files" | "folders" = "files",
  ) {
    if (!(await flush())) return;
    const result = await desktop().invoke(
      "importResourcesTo",
      file,
      folder,
      mode,
      projectRef.current!.revision,
    );
    if (!result) return;
    setProject(result.project);
    notify(folder === resourceRoot
      ? t("已自动分类导入 {0} 项资源。", result.count)
      : t("已导入 {0} 项资源至 {1}。", result.count));
  }
  async function packProjectFont() {
    if (!(await flush()) || !projectRef.current) return;
    const result = await desktop().invoke("packFont", file, projectRef.current.revision);
    if (!result) return;
    await refreshRef.current();
    setSettings((current) => ({
      ...current,
      appearance: { ...current.appearance, font_family: result.path },
    }));
    setSettingsDirty(true);
    notify(t("字体已打包至 {0}。", result.path));
  }
  async function extractResources(paths: string[], projectFiles = false) {
    if (!project) return;
    const result = await desktop().invoke(
      projectFiles ? "extractProjectFiles" : "extractResources",
      file,
      paths,
      project.revision,
    );
    if (!result) return;
    notify(t("已提取 {0} 个文件至 {1}。", result.count, result.path));
  }
  async function disableMdx() {
    if (!project || !(await flush())) return;
    const name = "mdk.toml";
    const current = await desktop().invoke("readText", file, name);
    const raw = parse(current.content, { integersAsBigInt: true });
    const info = inspectManifest(raw);
    raw.features = {
      ...(raw.features as object),
      required: info.required.filter((token) => !isMdxFeature(token)),
    };
    const updated = await desktop().invoke("saveSnapshot", file, {
      revision: projectRef.current!.revision,
      text: { path: name, content: stringify(raw) },
    });
    setProject(updated);
    await refreshBuffers(updated);
  }
  async function selectMdxRoot() {
    if (!(await flush())) return;
    const loaded = await desktop().invoke("selectMdxRoot", file);
    if (!loaded) return;
    const entry = loaded.contents.entries[0];
    buffersRef.current = {};
    setBuffers({});
    setProject(loaded);
    for (const group of groupsRef.current)
      await loadFile(entry.path, loaded, group.tab, group.id, entry.id, true);
  }
  async function setMode(mode: string) {
    if (!project || !(await flush())) return;
    const loaded = await desktop().invoke("setMode", file, mode);
    setProject(loaded);
    await refreshBuffers(loaded);
  }
  function splitEditor(path?: string) {
    if (!project) return activeId;
    if (groupsRef.current.length === 2) {
      const other = groupsRef.current.find((g) => g.id !== activeId)!;
      setActiveId(other.id);
      groupEditors.current[other.id]?.focus();
      return other.id;
    }
    const source =
      groupsRef.current.find((g) => g.id === activeId) ?? groupsRef.current[0];
    const next = {
      ...newEditorGroup(path ?? source.path),
      tab: source.tab,
      zoom: source.zoom,
    };
    const updated = [source, next];
    groupsRef.current = updated;
    setGroups(updated);
    setActiveId(next.id);
    setGroupRatio(0.5);
    return next.id;
  }
  function closeGroup(id: string) {
    if (groupsRef.current.length < 2) return;
    const next = groupsRef.current.filter((g) => g.id !== id);
    groupsRef.current = next;
    setGroups(next);
    setActiveId(next[0].id);
  }
  const shortcutActions = useRef({ splitEditor, saveDocument });
  shortcutActions.current = { splitEditor, saveDocument };
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const bindings = new Map(
      shortcuts.map((action) => [
        shortcutKey(action, preferences.shortcuts),
        action,
      ]),
    );
    let compositionTarget: EventTarget | null = null;
    const startComposition = (event: CompositionEvent) => { compositionTarget = event.target; };
    const endComposition = () => { compositionTarget = null; };
    const keydown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        !projectRef.current ||
        event.defaultPrevented || compositionTarget === event.target ||
        target?.closest('dialog, [role="dialog"], [role="listbox"]')
      )
        return;
      const key = shortcutFromEvent(event);
      if (!key) return;
      const action = bindings.get(key);
      if (deliveryOpen) {
        if (action?.id === "save") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void shortcutActions.current.saveDocument();
        }
        return;
      }
      if (key === "Ctrl+F") {
        const groupId = target?.closest<HTMLElement>("[data-editor-group]")
          ?.dataset.editorGroup;
        const editable = target?.closest(
          "input,textarea,select,[contenteditable=true]",
        );
        if (
          (editable &&
            !target?.closest(
              ".monaco-editor,.document-body,.document-find-bar",
            )) ||
          (!groupId && target !== document.body)
        )
          return;
        if (groupEditors.current[groupId ?? activeId]?.find(target)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      // The editor handles visual actions after ProseMirror has read the
      // latest native selection. Workspace actions remain in capture phase.
      if (!action || isVisualShortcut(action)) return;
      if (isExtensionShortcut(action)) return;
      const state = shortcutActions.current;
      if (!event.repeat) {
        if (action.id === "save") void state.saveDocument();
        else if (!locked.current || pendingSave.current) {
          if (action.id === "split") state.splitEditor();
          else {
            const group = groupsRef.current[action.id === "left" ? 0 : 1];
            if (!group) return;
            setActiveId(group.id);
            groupEditors.current[group.id]?.focus();
          }
        }
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("compositionstart", startComposition, true);
    window.addEventListener("compositionend", endComposition, true);
    window.addEventListener("focusout", endComposition, true);
    window.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("compositionstart", startComposition, true);
      window.removeEventListener("compositionend", endComposition, true);
      window.removeEventListener("focusout", endComposition, true);
      window.removeEventListener("keydown", keydown, true);
    };
  }, [shortcutsEnabled, deliveryOpen, preferences.shortcuts, activeId]);
  function startResize(event: React.MouseEvent) {
    const start = event.clientX,
      width = sidebarWidth;
    const move = (event: MouseEvent) =>
      setSidebarWidth(
        Math.min(480, Math.max(240, width + event.clientX - start)),
      );
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  }
  const deletableSelection = fileSelection && [...fileSelection].filter(canDeleteProjectPath);
  const currentTreeHandlers: ProjectTreeHandlers = {
    onDeleteSelection: (paths) => void execute(() => deleteFiles(paths)),
    onExtractSelection: (paths) =>
      void execute(() => extractResources(paths, true)),
    onOpen: (path, entryId) => void selectFile(path, activeId, entryId, undefined, true),
    onMove: (id, parent, before) =>
      applyOutline((entries) => moveOutlineNode(entries, id, parent, before)),
    onAction: (action, path, entry) => {
      if (action === "open-side") {
        void selectFile(path, splitEditor());
        return;
      }
      if (
        entry &&
        (action === "up" || action === "down" || action === "indent" || action === "outdent")
      )
        applyOutline((entries) => adjustOutlineNode(entries, entry.id, action));
      else void execute(() => treeAction(action, path, entry));
    },
  };
  const latestTreeHandlers = useRef(currentTreeHandlers);
  useLayoutEffect(() => {
    latestTreeHandlers.current = currentTreeHandlers;
  });
  // Changes to editor text or cursor state do not rebuild the project tree.
  const treeHandlers = useMemo<ProjectTreeHandlers>(
    () => ({
      onExtractSelection: (paths) =>
        latestTreeHandlers.current.onExtractSelection?.(paths),
      onDeleteSelection: (paths) =>
        latestTreeHandlers.current.onDeleteSelection?.(paths),
      onOpen: (...args) => latestTreeHandlers.current.onOpen(...args),
      onMove: (...args) => latestTreeHandlers.current.onMove(...args),
      onAction: (...args) => latestTreeHandlers.current.onAction(...args),
    }),
    [],
  );
  const documentPath = (tab === "reader" ? outlinePath : activePath) || t("未选择文件");
  return (
    <div
      className={`editor-workspace ${project?.mode === "00" ? "mode-default" : ""} ${busy ? "is-busy" : ""} ${!deliveryOpen && tab === "reader" && supportsReadingMode(project) && reading.style.hideSidebars ? "reader-hide-sidebars" : ""}`}
    >
      {project && Object.values(buffers)
        .filter(buffer => (!buffer.encoding || buffer.encoding === "UTF-8") &&
          (buffer.path === "mimetype" || /\.(?:json|toml)$/i.test(buffer.path)) &&
          (buffer.content !== buffer.saved || groups.some(group => group.path === buffer.path && group.tab === "source")))
        .map(buffer => (
          <SourceIssueMessage
            key={buffer.path + ":" + (failedSource.path === buffer.path ? failedSource.attempt : 0)}
            path={buffer.path}
            content={buffer.content}
            mode={project.projectId ? project.mode : undefined}
            mdx={mdxEnabled(project)}
            onOpen={openIssue}
          />
        ))}
      {project && (
        <IssueMessage
          projectDiagnostics
          mdxDiagnostics={mdxDiagnostics}
          activePath={mdxDiagnostics ? activePath : undefined}
          issueFiles={issueFiles}
          onOpen={openIssue}
          issues={project.issues}
          readonly={project.readonly}
          source={t("工程诊断")}
        />
      )}
      <aside className="outline-panel" style={{ width: sidebarWidth }}>
        <div className="project-heading">
          <span className="project-caption">{t("当前工程")}</span>
          <strong title={file}>
            {basename(file).replace(/\.(mdk|md)$/i, "")}
          </strong>
          <div className="project-mode-controls">
            <Select
              aria-label={t("工程模式")}
              value={project?.mode ?? "00"}
              disabled={busy || standalone || project?.readonly || project?.features?.required.some(isMdxFeature)}
              onValueChange={(value) => void execute(() => setMode(value))}
            >
              <option value="00">
                {project?.format === "mdx" ? "MDX" : project?.format === "text" ? t("独立文本文件") : standalone ? t("单 Markdown 文件") : t("00 通用")}
              </option>
              <option value="01">{t("01 书籍")}</option>
              <option value="02">{t("02 漫画")}</option>
            </Select>
            {project?.features?.required.some(isMdxFeature) && !project.files.some(item=>item.path.startsWith("markdown/")&&item.path.endsWith(".mdx")) && <button className="button small" disabled={busy||project.readonly} onClick={()=>void execute(disableMdx)} title={t("关闭 MDX 正文支持")} aria-label={t("关闭 MDX 正文支持")}>MDX ×</button>}
            {project?.format==="mdx" && <button type="button" className="icon-button" aria-label={t("指定文档根目录")} title={t("指定文档根目录")} disabled={busy} onClick={()=>void execute(selectMdxRoot)}><FolderPlus size={15}/></button>}
          </div>
        </div>
        <div
          className="explorer-tabs"
          role="tablist"
          aria-label={t("目录视图")}
          onKeyDown={navigateTabs}
        >
          <button
            role="tab"
            aria-selected={treeView === "outline"}
            tabIndex={treeView === "outline" ? 0 : -1}
            className={treeView === "outline" ? "active" : ""}
            onClick={() => setTreeView("outline")}
          >
            <ListTree size={15} />
            {t("文稿目录")}
          </button>
          <button
            role="tab"
            aria-selected={treeView === "files"}
            tabIndex={treeView === "files" ? 0 : -1}
            className={treeView === "files" ? "active" : ""}
            onClick={() => setTreeView("files")}
          >
            <Files size={15} />
            {t("整体目录")}
          </button>
        </div>
        <label className="tree-search">
          <Search size={15} />
          <input
            aria-label={t("搜索工程目录")}
            placeholder={t("筛选目录…")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div
          className="sidebar-sections"
          ref={sidebarSections}
          style={{
            gridTemplateRows:
              "minmax(0, " +
              sidebarRatio +
              "fr) 6px minmax(0, " +
              (1 - sidebarRatio) +
              "fr)",
          }}
        >
          <section
            className="directory-section"
            aria-label={t("文稿与工程目录")}
          >
            <div className="outline-heading">
              <strong>
                {treeView === "outline" ? t("文稿目录") : t("工程文件")}{" "}
                <small>
                  {treeView === "outline"
                    ? (project?.contents.entries.length ?? 0)
                    : (project?.files.length ?? 0)}
                </small>
              </strong>
              <div className="button-row">
                {treeView === "outline" ? (
                  <>
                    <button
                      className="icon-button"
                      aria-label={t("新建文稿")}
                      disabled={
                        busy || !project || standalone || project.readonly
                      }
                      onClick={() => void execute(() => addEntry())}
                    >
                      <FilePlus2 size={16} />
                    </button>
                    {!standalone && project?.mode==="00" && <button className="icon-button" title={t("新建 MDX 文稿")} aria-label={t("新建 MDX 文稿")} disabled={busy||project.readonly}
                      onClick={()=>void execute(()=>addEntry(undefined,true))}><small>MX</small></button>}
                    <button
                      className="icon-button"
                      aria-label={t("导入 Markdown")}
                      title={t("导入 Markdown")}
                      disabled={busy || !project || standalone || project.readonly}
                      onClick={() => void execute(importMarkdown)}
                    >
                      <FileUp size={16} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={t("新建分组")}
                      title={t("新建分组")}
                      disabled={
                        busy || !project || standalone || project.readonly
                      }
                      onClick={() =>
                        void execute(() => treeAction("group", ""))
                      }
                    >
                      <FolderPlus size={16} />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="icon-button"
                      aria-label={t("在 resources 新建文件夹")}
                      title={t("在 resources 新建文件夹")}
                      disabled={
                        busy || !project || standalone || project.readonly
                      }
                      onClick={() =>
                        void execute(() =>
                          treeAction("new-folder", "resources"),
                        )
                      }
                    >
                      <FolderPlus size={16} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={t("多选")}
                      title={t("多选")}
                      aria-pressed={!!fileSelection}
                      disabled={busy || !project || standalone}
                      onClick={() =>
                        setFileSelection(fileSelection ? undefined : new Set())
                      }
                    >
                      <ListChecks size={16} />
                    </button>
                    {!!deletableSelection?.length && (
                      <button className="icon-button"
                        aria-label={t("删除所选项（{0}）", deletableSelection.length)}
                        title={t("删除所选项（{0}）", deletableSelection.length)}
                        disabled={busy || project?.readonly}
                        onClick={() => treeHandlers.onDeleteSelection?.(deletableSelection)}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            <ProjectTree mdxEnabled={mdxEnabled(project)} legacy={project?.features?.required.includes("mdk.mdx@1")} standaloneMdx={project?.format==="mdx"} onLocate={()=>{setTreeView("files");setQuery("")}}
              view={treeView}
              entries={project?.contents.entries ?? emptyEntries}
              files={treeFiles}
              selected={tab === "reader" ? outlinePath : activePath}
              selectedEntryId={
                tab === "reader" && outlinePath !== activePath
                  ? undefined
                  : activeGroup.entryId
              }
              query={query}
              findPaths={findPaths}
              findPath={currentFind?.hit?.path}
              busy={busy}
              readOnly={standalone || project?.readonly}
              showResources={!!project && !standalone}
              splitByHeading={project?.mode === "01" &&
                (project.projectId !== undefined || settings.mode.book.split_by_heading)}
              resourceProject={file}
              fileSelection={fileSelection}
              onFileSelection={setFileSelection}
              {...treeHandlers}
            />
          </section>
          <SplitHandle
            axis="horizontal"
            label={t("调整文稿目录与标题大纲高度")}
            value={sidebarRatio}
            onChange={setSidebarRatio}
            container={sidebarSections}
          />
          {moduleInfo ? (
            <section className="heading-outline module-outline" aria-label={t("模块符号与引用")}>
              <div className="module-outline-header">
                <strong>{t("模块符号与引用")}</strong>
                <small>{moduleInfo.symbols.length + moduleInfo.uses.length}</small>
              </div>
              <div className="module-outline-body">
                <div className="module-outline-group">
                  <div className="module-outline-title">
                    <span>{t("导出符号")}</span>
                    <small>{moduleInfo.symbols.length}</small>
                  </div>
                  {moduleInfo.symbols.length ? (
                    moduleInfo.symbols.map(({ name, location }, i) => (
                      <button
                        type="button"
                        key={i}
                        className="module-outline-row"
                        onClick={() => patchGroup(activeId, { diagnostic: { ...location } })}
                      >
                        <span className="module-outline-name">{name}</span>
                        <small className="module-outline-line">L{location.line}</small>
                      </button>
                    ))
                  ) : (
                    <p className="module-outline-empty">{t("暂无导出符号")}</p>
                  )}
                </div>
                <div className="module-outline-group">
                  <div className="module-outline-title">
                    <span>{t("被引用位置")}</span>
                    <small>{moduleInfo.uses.length}</small>
                  </div>
                  {moduleInfo.uses.length ? (
                    moduleInfo.uses.map(({ name, location }, i) => (
                      <div key={i} className="module-outline-ref">
                        <button
                          type="button"
                          className="module-outline-row"
                          title={`${name}:${location.line}`}
                          onClick={() =>
                            void selectFile(name, activeId, undefined, {
                              view: "source",
                              location,
                              split: false,
                            })
                          }
                        >
                          <span className="module-outline-name">
                            {name.replace(/^markdown\//, "")}
                          </span>
                          <small className="module-outline-line">:{location.line}</small>
                        </button>
                        {name.endsWith(".mdx") && (
                          <button
                            type="button"
                            className="module-outline-preview"
                            onClick={() => openRelated(name)}
                          >
                            {t("旁侧预览")}
                          </button>
                        )}
                      </div>
                    ))
                  ) : (
                    <p className="module-outline-empty">{t("暂未被文稿引用")}</p>
                  )}
                </div>
                {moduleInfo.incomplete && (
                  <small className="module-outline-note">{t("部分文件未能解析")}</small>
                )}
              </div>
            </section>
          ) : <HeadingOutline
            headings={headings}
            v2={v2}
            findMatches={findOutline?.matching}
            findActive={findOutline?.active}
            active={activeHeading}
            enabled={isMarkdown}
            follow={followOutline}
            move={moveSection}
            moved={movedHeading}
            emptyMessage={
              outlineSource.length > previewTextLimit
                ? t("文稿较大，实时大纲已暂停。")
                : undefined
            }
            onSelect={(heading) => {
              void jumpHeading(heading).catch((error) =>
                notify(String(error), true),
              );
            }}
          />}
        </div>
        {directoryDirty && (
          <button
            className="pending-directory"
            onClick={() => void saveDocument()}
          >
            {t("目录有待同步变更 · 更新目录")}
          </button>
        )}
        <div className="control-shortcuts">
          <button
            disabled={standalone}
            onClick={() => {
              setTreeView("files");
              void selectFile("contents.toml");
            }}
          >
            contents.toml
          </button>
          <button
            disabled={standalone}
            onClick={() => {
              setTreeView("files");
              void selectFile("settings.toml");
            }}
          >
            settings.toml
          </button>
        </div>
        <div className="import-resource">
          <button
            className="button small"
            disabled={busy || !project || standalone || project.readonly}
            onClick={() =>
              void execute(() => importResource(resourceRoot))
            }
          >
            <FilePlus2 size={14} />
            {t("导入资源")}
          </button>
        </div>
      </aside>
      <div className="outline-resizer" onMouseDown={startResize}>
        <GripVertical size={10} />
      </div>
      <div className="writing-area">
        <div className="document-topbar">
          <div className="document-title" title={documentPath}>
            <FileCode2 size={17} />
            <strong aria-label={documentPath}>
              <span className="document-full-name">{documentPath}</span>
              <span className="document-short-name" aria-hidden="true">{basename(documentPath)}</span>
            </strong>
            <span>
              {hasUnsavedChanges
                ? t("未保存")
                : lastSaved
                  ? t("已保存 {0}", lastSaved)
                  : t("已就绪")}
            </span>
          </div>
          <div className="button-row document-topbar-actions">
            {!deliveryOpen && resumePosition && project && isManuscript(project, resumePosition.path) &&
              project.files.some(({ path, is_text }) => path === resumePosition.path && is_text) && (
              <div className="button-row resume-position-prompt">
                <button type="button" className="button small" disabled={busy}
                  title={resumePosition.path} onClick={() => void resumeDocument().catch((error) => notify(String(error), true))}>
                  {t("从上次关闭的位置开始")}
                </button>
                <button type="button" className="icon-button"
                  aria-label={t("关闭恢复位置提示")} title={t("关闭恢复位置提示")}
                  onClick={() => setResumePosition(undefined)}>
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            <button
              className="icon-button"
              aria-label={t("打开文件所在位置")}
              title={
                standalone ? t("打开文件所在位置") : t("打开工程文件所在位置")
              }
              disabled={!project}
              onClick={() =>
                void desktop()
                  .revealFile(activePath)
                  .catch((error) => notify(String(error), true))
              }
            >
              <FolderSearch size={17} />
            </button>
            {project?.format==="mdx" && <button className="icon-button" disabled={busy||!buffer} title={t("另存 MDX")} aria-label={t("另存 MDX")} onClick={()=>void execute(saveDraftCopy)}><FilePlus2 size={16}/></button>}
            {project && !standalone && (
              <>
                <button className="icon-button" aria-label={t("访问保护")} title={t("访问保护")} aria-pressed={Boolean(project.protected)} disabled={busy || project.readonly} onClick={() => onManageAccess(Boolean(project.protected))}>
                  <LockKeyhole size={17} />
                </button>
                <button
                  className="icon-button"
                  aria-label={t("重命名 MDK 工程")}
                  title={t("重命名 MDK 工程")}
                  disabled={busy}
                  onClick={() => void execute(renameArchive)}
                >
                  <PencilLine size={17} />
                </button>
                <button
                  className="button small"
                  onClick={() => setCliInfo(true)}
                >
                  {t("CLI 信息")}
                </button>
              </>
            )}
            <button
              className="icon-button"
              aria-label={t("向右拆分编辑器")}
              title={[t("向右拆分编辑器"), splitKey]
                .filter(Boolean)
                .join(" · ")}
              disabled={busy || !project || deliveryOpen}
              onClick={() => splitEditor()}
            >
              <Columns2 size={17} />
            </button>
            <button
              className="button small"
              aria-label={t("保存")}
              disabled={busy || !project || !!project.readonly}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void saveDocument()}
            >
              <Save size={15} />
              <span className="save-label">{t("保存")}</span>
              {saveKey && <kbd>{saveKey}</kbd>}
            </button>
            {project?.format !== "text" && <button
              ref={deliveryButton}
              className={`button small ${deliveryOpen ? "" : "primary"}`}
              aria-expanded={deliveryOpen}
              disabled={busy || !project || !draftReady}
              onClick={deliveryOpen ? closeDelivery : () => setDeliveryOpen(true)}
            >
              {deliveryOpen ? <ArrowLeft size={14} /> : <Send size={14} />}
              {deliveryOpen ? t("返回文稿") : t("校验与导出")}
            </button>}
          </div>
        </div>
        {diskChange && (
          <div className="disk-change-bar" role="status">
            <CurrentMessage level="warning" source={basename(file)} announce={false}
              text={[diskChange.revision ? t("磁盘文件已变化") : t("磁盘文件暂不可读取"),
                dirty && t("本地修改已保留。另存副本将把本地草稿应用到磁盘版本。")].filter(Boolean).join(" ")} />
            <strong>
              {diskChange.revision
                ? t("磁盘文件已变化")
                : t("磁盘文件暂不可读取")}
            </strong>
            {dirty && (
              <span>
                {t("本地修改已保留。另存副本将把本地草稿应用到磁盘版本。")}
              </span>
            )}
            <button
              className="button small"
              disabled={busy}
              onClick={() => void reloadDisk(true)}
            >
              {t("重新加载")}
            </button>
            {dirty && (
              <button
                className="button small"
                disabled={busy}
                onClick={() => void execute(saveDraftCopy)}
              >
                {t("另存草稿副本")}
              </button>
            )}
            {buffer && diskChange.revision && (
              <button
                className="button small"
                disabled={busy}
                onClick={() => void execute(compareDisk)}
              >
                {t("对比当前文稿")}
              </button>
            )}
          </div>
        )}
        {(deliveryOpen || publicationDirty || publicationBusy) && project && project.format !== "text" && (
          <Delivery
            key={file}
            hidden={!deliveryOpen}
            file={file}
            revision={project.revision}
            getRevision={() => projectRef.current?.revision}
            protectedSource={project.protected}
            getDraft={project.format==="mdx" || project.features?.required.some(isMdxFeature)?()=>makeSnapshot():undefined}
            flush={() => saveWorkspace()}
            notify={notify}
            ask={ask}
            onConfigured={async () => {
              if (!standalone) await refreshRef.current();
            }}
            onPackDistribution={onPackDistribution}
            publicationRef={publicationRef}
            onPublicationDirty={setPublicationDirty}
            onPublicationBusy={setPublicationBusy}
            issueFiles={issueFiles}
            onOpenIssue={openIssue}
            busy={busy}
          />
        )}
        <div
          hidden={deliveryOpen}
          className={
            "editor-groups " + (groups.length === 2 ? "two-editor-groups" : "")
          }
          ref={groupContainer}
          style={
            groups.length === 2
              ? {
                  gridTemplateColumns:
                    "minmax(0, " +
                    groupRatio +
                    "fr) 6px minmax(0, " +
                    (1 - groupRatio) +
                    "fr)",
                }
              : undefined
          }
        >
          {groups.map((group, index) => (
            <div
              className="editor-group-slot"
              key={group.id}
              style={{ gridColumn: index === 0 ? 1 : 3 }}
            >
                <EditorGroup
                  onMdxDiagnostics={activeGroup.id === group.id ? setMdxDiagnostics : undefined}
                  chooseMdxRoot={project?.format==="mdx"?()=>void execute(selectMdxRoot):undefined}
                  ref={(editor) => {
                    groupEditors.current[group.id] = editor;
                  }}
                  group={group}
                  buffer={buffers[group.path] ?? null}
                  buffers={buffers}
                  project={project}
                  file={file}
                  settings={settings}
                  projectFont={projectFont}
                  packProjectFont={packProjectFont}
                  modelPool={modelPool}
                  onScroll={(ratio) => syncScroll(group.id, ratio)}
                  getScrollProgress={() =>
                    groupsRef.current.length === 2
                      ? scrollProgress.current
                      : (fileProgress.current.get(group.path) ?? 0)
                  }
                  active={activeGroup.id === group.id}
                  followOutline={followOutline}
                  theme={theme}
                  pageLength={pageLength}
                  showPageMarkers={preferences.showPageMarkers !== false}
                  allowTableHorizontalScroll={preferences.allowTableHorizontalScroll !== false}
                  reading={reading}
                  changeReading={changeReading}
                  ask={ask}
                  headings={outlinePath === group.path ? headings : undefined}
                  split={groups.length === 2}
                  label={index === 0 ? t("左栏") : t("右栏")}
                  busy={busy}
                  editingBlocked={operation === "work" || publicationBusy}
                  mdxControl={mdxControl}
                  sandboxSettings={preferences.mdxSandbox}
                  onSaveSandboxSettings={async (mdxSandbox) => {
                    await desktop().preferences({ ...preferences, mdxSandbox });
                  }}
                  onZoomWheel={delta => {
                    if (activeGroup.id !== group.id) setActiveId(group.id);
                    patchGroup(group.id, g => ({zoom: Math.max(60, Math.min(160, g.zoom - Math.sign(delta) * 10))}));
                  }}
                  shortcutOverrides={preferences.shortcuts}
                  shortcutsEnabled={shortcutsEnabled && !deliveryOpen}
                  directoryDirty={directoryDirty}
                  notify={notify}
                  execute={execute}
                  saveDocument={saveDocument}
                  related={activeGroup.id===group.id?related:[]} openRelated={openRelated}
                  openFile={(path, link) => {
                    if (!standalone && editorFileKind(project, path) === "text") {
                      setQuery("");
                      setTreeView("files");
                    }
                    return selectFile(path, group.id, undefined, link);
                  }}
                  onFindState={(results, hit) => {
                    setFindStates((previous) => {
                      if (
                        previous[group.id]?.results === results &&
                        previous[group.id]?.hit === hit
                      )
                        return previous;
                      const next = { ...previous };
                      if (results || hit) next[group.id] = { results, hit };
                      else delete next[group.id];
                      return next;
                    });
                  }}
                  revealSearch={({ path, content }, view) => {
                    if (operation === "work") return false;
                    const current = buffersRef.current[path];
                    if (current && current.content !== content) return false;
                    if (!current) putBuffer({ path, content, saved: content,revision:project?.sourceRevisions?.[path] });
                    if (path === group.path) return true;
                    patchGroup(group.id, {
                      path,
                      entryId: undefined,
                      tab: view,
                      keepVisual: view === "write",
                      outlinePath: view === "reader" ? path : undefined,
                      activeHeading: -1,
                      reveal: undefined,
                      heading: undefined,
                    });
                    return true;
                  }}
                  changeTab={(tab) => changeTab(tab, group.id)}
                  updateContent={(content) => updateContent(group.path, content)}
                  setExtension={setExtension}
                  updateSectionContent={(content, pagination) => updateContent(group.path, content, pagination)}
                  setPagination={(content, pagination) => {
                    const current = buffersRef.current[group.path];
                    if (
                      current?.content === content &&
                      current.pagination?.length !== pagination.length
                    )
                      putBuffer({ ...current, pagination });
                  }}
                  updatePages={(changes) => {
                    const current = buffersRef.current[group.path];
                    if (
                      !current?.pagination ||
                      changes.some(
                        ({ index }) =>
                          !current.pagination?.pages[index] ||
                          current.pagination.pages[index].readOnly,
                      )
                    )
                      return;
                    const next = replacePages(
                      current.content,
                      current.pagination,
                      changes,
                    );
                    if (next.content !== current.content)
                      putBuffer({
                        ...current,
                        content: next.content,
                        pagination: next.pagination,
                      });
                    return next;
                  }}
                  importResources={() => insertFromPicker(group.id)}
                  pasteImage={(image) => pasteImage(group.id, image)}
                  setSettings={setSettings}
                  setSettingsDirty={setSettingsDirty}
                  patch={(patch) => patchGroup(group.id, patch)}
                  onActivate={() => {
                    if (activeGroup.id !== group.id) setActiveId(group.id);
                  }}
                  onClose={() => closeGroup(group.id)}
                />
            </div>
          ))}
          {groups.length === 2 && (
            <SplitHandle
              axis="vertical"
              label={t("调整左右编辑组宽度")}
              value={groupRatio}
              onChange={setGroupRatio}
              container={groupContainer}
            />
          )}
        </div>
        <footer className="editor-statusbar">
          <div>
            <span className={`status-dot ${hasUnsavedChanges ? "unsaved" : ""}`} />
            {hasUnsavedChanges ? t("有未保存的更改") : t("所有更改已保存")}
            {busy ? t(" · 正在处理") : ""}
          </div>
          <span className="document-counters">
            {settings.preview.show_word_count && project && !standalone
              ? t(
                  "{0} · 本文 {1} 字符 · 全部文档 {2} 字符",
                  cursorLabel,
                  currentCount?.toLocaleString(appLocale()) ?? "—",
                  characterCounts.total.toLocaleString(appLocale()),
                )
              : settings.preview.show_word_count &&
                  standalone &&
                  currentCount !== undefined
                ? t(
                    "{0} · 本文 {1} 字符",
                    cursorLabel,
                    currentCount.toLocaleString(appLocale()),
                  )
                : tab === "source"
                  ? cursorLabel
                  : ""}
          </span>
          <div className="zoom-control">
            <button
              aria-label={t("缩小")}
              onClick={() => setZoom(Math.max(60, zoom - 10))}
            >
              <Minus size={13} />
            </button>
            <button onClick={() => setZoom(100)}>{zoom}%</button>
            <button
              aria-label={t("放大")}
              onClick={() => setZoom(Math.min(160, zoom + 10))}
            >
              <Plus size={13} />
            </button>
          </div>
        </footer>
      </div>
      {comparison && (
        <EditorDialog
          title={t("对比磁盘与本地 · ") + comparison.path}
          onClose={() => setComparison(undefined)}
        >
          <div className="disk-compare">
            <strong>{t("磁盘版本")}</strong>
            <strong>{t("本地缓冲区")}</strong>
            {comparison.truncated && <p>{t("长文稿仅对比前 20 万字符。")}</p>}
            <Suspense fallback={<p role="status">{t("正在加载差异…")}</p>}>
              <ConflictDiff
                theme={theme}
                path={comparison.path}
                disk={comparison.disk}
                local={comparison.local}
              />
            </Suspense>
          </div>
        </EditorDialog>
      )}
      {cliInfo && project && (
        <EditorDialog
          title={t("CLI 工程信息")}
          onClose={() => setCliInfo(false)}
        >
          <div className="cli-project-info">
            <label>
              {t("工程路径")} <input readOnly value={file} />
            </label>
            <label>
              {t("文稿 ID")} <input readOnly value={activeEntry?.id ?? ""} />
            </label>
            <label>
              {t("修订号")} <input readOnly value={project.revision} />
            </label>
            <button
              className="button"
              disabled={!activeEntry}
              onClick={() => {
                if (!activeEntry) return;
                const quote = (value: string) =>
                  "'" + value.replaceAll("'", "''") + "'";
                void desktop()
                  .edit(
                    "copy-text",
                    `mardikor read ${quote(file)} ${quote(activeEntry.id)}`,
                  )
                  .then(
                    () => notify(t("已复制 PowerShell 读取命令。")),
                    (error) => notify(String(error), true),
                  );
              }}
            >
              {t("复制读取命令（PowerShell）")}
            </button>
            <button
              className="button"
              onClick={() => {
                void desktop()
                  .edit(
                    "copy-text",
                    JSON.stringify(
                      {
                        path: file,
                        id: activeEntry?.id,
                        revision: project.revision,
                      },
                      null,
                      2,
                    ),
                  )
                  .then(
                    () => notify(t("已复制 CLI 工程信息。")),
                    (error) => notify(String(error), true),
                  );
              }}
            >
              {t("复制 JSON")}
            </button>
          </div>
        </EditorDialog>
      )}
    </div>
  );
});
