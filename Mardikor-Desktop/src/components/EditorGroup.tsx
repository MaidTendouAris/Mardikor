import {MdxWebRuntime,SnapshotButton} from "./MdxWebRuntime";
import {MdxPermissions,type TrustController} from "./MdxPermissions";
import {safeGrant} from "../../shared/mdx-trust";
import {isMdxFeature} from "../../shared/workspace";
import { t } from "../../shared/i18n";
import { navigateTabs } from "../services/tab-navigation";
import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  BookOpen,
  Braces,
  Eye,
  Pencil,
  Puzzle,
  Search,
  Settings2,
  Columns2,
  X,
} from "lucide-react";
import type { Editor } from "@tiptap/react";
import {
  RichEditor,
  RichToolbar,
  richDropDraft,
  richWindowPages,
  type RichSectionHandle,
} from "./RichEditor";
import { Select } from "./Select";
import { ProjectSettings } from "./ProjectSettings";
import { MdxEnvironment, MdxModeSelect, type MdxRunMode } from "./MdxRuntime";
import {sandboxDefaults, type SandboxSettings} from "../../shared/mdx-runtime";
import { MdxPreview,useMdx } from "./MdxPreview";
import type { MdxAction, MdxResult } from "../../shared/mdx";
import { ReadingPreview } from "./ReadingPreview";
import { DocumentReader, type DocumentReaderHandle } from "./DocumentReader";
import {
  PagedPreview,
  type PagePoint,
  type PagedPreviewHandle,
} from "./PagedPreview";
import { PageNavigation } from "./PageNavigation";
import { DocumentFindBar } from "./DocumentFindBar";
import { CurrentMessage } from "./MessageCenter";
import { MediaPreview } from "./MediaPreview";
import { EditorMenu, type EditorMenuItem } from "./EditorMenu";
import type { SourceEditorHandle, SourceModelPool } from "./SourceEditor";
import { desktop, desktopErrorMessage } from "../services/desktop";
import {
  editorMediaTarget,
  previewMediaLabel,
  type EditorMediaTarget,
} from "../services/editor-media";
import { previewMediaKind, previewMediaMime } from "../../shared/media-viewer";
import {
  mayContainMath,
  renderPreview,
  settingsToCss,
} from "../services/preview";
import { usePreviewMath } from "../services/preview-math";
import { useSourceFind } from "../services/use-source-find";
import type {
  FindMatches,
  SearchHit,
  SearchResults,
} from "../services/document-find";
import { findLocations, projectFindHit } from "../services/find-mapping";
import {
  revealFindRect,
  useMappedFind,
  useMappedMatches,
} from "../services/use-mapped-find";
import type { PreviewArgs } from "../services/preview-page";
import { followPreviewLink } from "../services/document-links";
import { relativeReference,resolveReference } from "../../shared/references";
import { isManuscript, isStandaloneFile, isStandaloneManuscript } from "../../shared/workspace";
import {
  requiresSourceMode,
  type MarkdownHeading,
} from "../../shared/markdown";
import { canEditVisually, isLargeDocument } from "../services/document-size";
import {
  editWindowAt,
  headingOffsetAtLine,
  pageAtLine,
  paginateMarkdown,
  replacePage,
  replacePages,
  shiftEditWindow,
  type DocumentPages,
  type EditPageWindow,
} from "../services/document-pages";
import {
  richPageDraft,
  richPageParts,
  richPageTextPosition,
  type RichPageChange,
} from "../services/rich-pages";
import { richDropTransaction, richFileDropPosition } from "../services/rich-markdown";
import { markdownSourceBlocks, richSourceSelection } from "../services/rich-extension-source";
import { ExtensionToolbar, type ExtensionToolbarHandle } from "./ExtensionToolbar";
import { parse } from "smol-toml";
import { inspectManifest } from "../../shared/mdk-v2";
import { allMarkdownFeatures, markdownFeatures, supportsMarkdownFeature } from "../../shared/markdown-features";
import { watchTableLayouts } from "../services/table-layout";
import { enhancePreviewContent } from "../services/preview-content";
import { usePreviewPlayback } from "./usePreviewPlayback";
import { markdownTask } from "../services/markdown-tasks";
import { reservedSectionNumbers } from "../../shared/heading-numbering";
import { countDocumentCharacters } from "../../shared/document-position";
import { Selection } from "@tiptap/pm/state";
import { v2StyleValue } from "../../shared/v2-typography";
import {
  type MdkProject,
  type MdkSettings,
  type SourceLocation,
} from "../../shared/mdk";
import { insertionFormat, type InsertionDraft } from "../../shared/resources";
import {
  documentDestination,
  editorFileKind,
  editorView,
  supportsReadingMode,
  type DocumentLink,
  type EditorGroupState,
  type EditorTab,
  type TextBuffer,
} from "../services/editor-groups";
import type { Ask, Notify } from "../App";
import type { ReadingChange, ReadingPreferences } from "../../shared/reading";
import type { ResolvedAppTheme } from "../../shared/desktop";
import {
  browserFormatKeys, extensionShortcuts, shortcutFromEvent, shortcutKey, visualShortcuts,
  type ShortcutOverrides,
} from "../../shared/shortcuts";
import { SourceToolbar } from "./SourceToolbar";
import type { RichToolbarHandle } from "./RichToolbar";

const SourceEditor = lazy(async () => {
  // Monaco translates action labels when its modules are first evaluated.
  if (document.documentElement.lang === "zh-CN")
    await import("monaco-editor/nls/lang/zh-cn.js");
  const module = await import("./SourceEditor");
  return { default: module.SourceEditor };
});
const noMarkdownFeatures: readonly string[] = [];

export interface EditorGroupHandle {
  find: (target?: Element | null) => boolean;
  scrollTo: (ratio: number) => void;
  jumpHeading: (heading: MarkdownHeading) => void;
  dropDraft: (x: number, y: number, marker: string) => InsertionDraft;
  applyValue: (content: string) => void;
  moveSection: (before: string, content: string, heading: MarkdownHeading) => boolean;
  focus: () => void;
}
interface Props {
  group: EditorGroupState;
  buffer: TextBuffer | null;
  buffers: Record<string, TextBuffer>;
  project: MdkProject | null;
  file: string;
  settings: MdkSettings;
  projectFont: string;
  packProjectFont: () => Promise<void>;
  modelPool: SourceModelPool;
  active: boolean;
  followOutline: boolean;
  theme: ResolvedAppTheme;
  pageLength: number;
  showPageMarkers: boolean;
  allowTableHorizontalScroll: boolean;
  reading: ReadingPreferences;
  changeReading: (change: ReadingChange) => Promise<ReadingPreferences>;
  ask: Ask;
  headings?: MarkdownHeading[];
  split: boolean;
  label: string;
  busy: boolean;
  editingBlocked: boolean;
  shortcutOverrides?: ShortcutOverrides;
  shortcutsEnabled: boolean;
  directoryDirty: boolean;
  notify: Notify;
  execute: (work: () => Promise<unknown>) => Promise<void>;
  saveDocument: () => void;
  related?:string[];openRelated?:(name:string)=>void;
  openFile: (path: string, link?: DocumentLink) => Promise<void>;
  mdxControl:TrustController;
  sandboxSettings?: SandboxSettings;
  onSaveSandboxSettings?: (next: SandboxSettings) => Promise<void>;
  onZoomWheel: (delta:number) => void;
  chooseMdxRoot?:()=>void;
  onMdxDiagnostics?: (issues?: MdxResult["issues"]) => void;
  revealSearch: (hit: SearchHit, view: EditorTab) => boolean;
  onFindState: (results?: SearchResults, hit?: SearchHit) => void;
  changeTab: (tab: EditorTab) => Promise<boolean>;
  updateContent: (content: string) => void;
  setExtension: (feature: string | readonly string[], group: "required" | "optional" | "off", edit?: () => void) => Promise<void>;
  setPagination: (content: string, layout: DocumentPages) => void;
  updatePages: (changes: RichPageChange[]) => ReturnType<typeof replacePages> | undefined;
  updateSectionContent: (content: string, pagination?: DocumentPages) => void;
  importResources: () => Promise<void>;
  pasteImage: (image: File) => Promise<void>;
  setSettings: (settings: MdkSettings) => void;
  setSettingsDirty: (dirty: boolean) => void;
  patch: (patch: Partial<EditorGroupState>) => void;
  onActivate: () => void;
  onClose: () => void;
  onScroll: (ratio: number) => void;
  getScrollProgress: () => number;
}
export const EditorGroup = forwardRef<EditorGroupHandle, Props>(
  function EditorGroup(
    {
      group,
      buffer,
      buffers,
      project,
      file,
      settings,
      projectFont,
      packProjectFont,
      modelPool,
      active,
      followOutline,
      theme,
      pageLength,
      showPageMarkers,
      allowTableHorizontalScroll,
      reading,
      changeReading,
      ask,
      headings,
      split,
      label,
      busy,
      editingBlocked,
      shortcutOverrides,
      shortcutsEnabled,
      directoryDirty,
      notify,
      execute,
      saveDocument,
      related,openRelated,
      openFile,
      mdxControl,
      sandboxSettings = sandboxDefaults, onSaveSandboxSettings, onZoomWheel,
      chooseMdxRoot,
      onMdxDiagnostics,
      revealSearch,
      onFindState,
      changeTab,
      updateContent,
      setExtension,
      setPagination,
      updatePages,
      updateSectionContent,
      importResources,
      pasteImage,
      setSettings,
      setSettingsDirty,
      patch,
      onActivate,
      onClose,
      onScroll,
      getScrollProgress,
    },
    ref,
  ) {
    const {
      path: activePath,
      tab: selectedTab,
      revision,
      reveal: headingReveal,
      heading: previewHeading,
    } = group;
    const fileKind = editorFileKind(project, activePath);
    const isMdx = fileKind === "mdx";
    const isMarkdown = !!buffer && !isMdx && isManuscript(project, buffer.path);
    const sourceEncoding = buffer?.encoding ?? project?.encoding;
    const legacyEncoding = !!sourceEncoding && sourceEncoding !== "UTF-8";
    const readOnly = legacyEncoding || !!project?.readonly || !!project?.files.find((item) => item.path === activePath)?.readonly;
    const markdown = isMarkdown ? buffer.content : "";
    const latestMarkdown = useRef(markdown);
    latestMarkdown.current = markdown;
    const visualAvailable = isMarkdown && canEditVisually(markdown);
    const standalone = isStandaloneFile(project);
    const interpretedFeatures = settings.markdownFeatures ?? (standalone ? allMarkdownFeatures : noMarkdownFeatures);
    const [detected, setDetected] = useState<{ source: string; features: string[] }>();
    const [noteTarget, setNoteTarget] = useState<{ path: string; label: string }>();
    useEffect(() => {
      if (!project?.projectId || !markdown || !visualAvailable ||
          allMarkdownFeatures.every((feature) => interpretedFeatures.includes(feature))) return;
      let stop: (() => void) | undefined;
      const timer = setTimeout(() => {
        stop = markdownTask<string[]>({ kind: "extensions", text: markdown },
          (features) => setDetected({ source: markdown, features }));
      }, 250);
      return () => { clearTimeout(timer); stop?.(); };
    }, [project?.projectId, markdown, interpretedFeatures, visualAvailable]);
    const suggested = project?.projectId && detected?.source === markdown
      ? detected.features.filter((feature) => !interpretedFeatures.includes(feature))
      : [];
    const readingAvailable = supportsReadingMode(project);
    const tab = editorView(
      fileKind,
      selectedTab,
      group.keepVisual ? "" : markdown,
      standalone,
      readingAvailable,
    );
    useEffect(() => {
      if (tab !== selectedTab) patch({ tab, outlinePath: undefined });
    }, [selectedTab, tab]);
    const mdxLevel = mdxControl.status?.level ?? 1;
    const interactiveMdx =
      mdxLevel === 2 &&
      (!mdxControl.status?.remember ||
        mdxControl.explicit ||
        !!sandboxSettings?.interactive);
    const mdxRunMode: MdxRunMode =
      mdxLevel === 4
        ? "local"
        : mdxLevel === 3
          ? "web"
          : interactiveMdx
            ? "sandbox"
            : "static";
    const selectMdxRunMode = (next: MdxRunMode) => {
      if (next === "static") {
        void mdxControl.apply(safeGrant);
      } else if (next === "sandbox") {
        void mdxControl.apply(
          { ...safeGrant, level: 2 },
          mdxControl.remember,
        );
      } else if (next === "web") {
        void mdxControl.apply(
          { ...mdxControl.webConfig, level: 3 },
          mdxControl.remember,
        );
      } else if (next === "local") {
        if (mdxLevel === 4) return;
        mdxControl.openConfig("local");
      }
    };
    const [splitPreview, setSplitPreview] = useState(false);
    const [sourceSelected, setSourceSelected] = useState(false);
    const [sourceLine, setSourceLine] = useState<{ line: number }>();
    const showMdxSplit = isMdx && (group.mdxSplit ?? splitPreview);
    const modulePaths=useMemo(()=>new Set(project?.files.map(f=>f.path)),[project?.files]);
    const mdxState = useMdx(
      file,
      isMdx && tab !== "reader" ? activePath : "",
      buffers,
      project?.revision,
      standalone,undefined,modulePaths,
    );
    const diagnostics = mdxState?.diagnostics;
    useEffect(() => {
      if (!onMdxDiagnostics || !diagnostics) return;
      onMdxDiagnostics(diagnostics);
      return () => onMdxDiagnostics(undefined);
    }, [onMdxDiagnostics, diagnostics]);
    async function mdxCommand(action: MdxAction) {
      if(mdxState?.stale)return;
      let input:string|null="";
      if(action==="include"){
        const options=new Set(project?.files.filter(item=>item.is_text && item.path!==activePath && item.path.endsWith(".mdx") && (standalone||item.path.startsWith("markdown/"))).map(f=>f.path));
        if(standalone)for(const item of await desktop().invoke("listMdxFragments",file,activePath)) options.add(item);
        input=await ask({title:t("引用文稿"),initial:"./part.mdx",input:true,suggestions:[...options].map(name=>{
          const ref=relativeReference(activePath,name);return ref.startsWith("../")?ref:"./"+ref;
        })});
      }else if(action==="rename")input=await ask({title:t("重命名标签"),input:true});
      if(input===null)return;
      await sourceEditor.current?.mdxAction(action, input, async (candidate) => {
        const { expandMdx } = await import("../../shared/mdx");
        const sources = new Map([[activePath, candidate]]);
        for (;;) {
          const needed = new Set<string>();
          const result = expandMdx(
            activePath,
            (name) => {
              if (!sources.has(name)) needed.add(name);
              return sources.get(name);
            },
            !standalone,
          );
          if (!needed.size) {
            const error = result.issues.find((issue) => issue.code !== "app.mardikor.mdx.unsupported");
            if (error) throw new Error(error.message);
            return;
          }
          for (const name of needed)
            sources.set(
              name,
              buffers[name]?.content ?? (await desktop().invoke("readText", file, name)).content,
            );
        }
      });
    }
    const [richEditor, setRichEditorInstance] = useState<Editor | null>(null);
    const [dropLine, setDropLine] = useState<ReturnType<typeof richFileDropPosition>>();
    useEffect(() => {
      setDropLine(undefined);
      if (tab !== "write" || !richEditor || busy) return;
      return window.mardikor?.onDocumentDrag((point) => {
        if (point?.target !== "write" || point.group !== group.id ||
            point.document !== activePath) {
          setDropLine(undefined);
          return;
        }
        const position = richFileDropPosition(richEditor, point.x, point.y);
        const viewport = richEditor.view.dom.closest(".paged-preview-viewport,.document-canvas")
          ?.getBoundingClientRect();
        if (!position || !viewport) {
          setDropLine(undefined);
          return;
        }
        const left = Math.max(viewport.left, position.left);
        const right = Math.min(viewport.right, position.left + position.width);
        setDropLine({
          ...position, left, width: Math.max(0, right - left),
          top: Math.max(viewport.top + 3, Math.min(viewport.bottom - 3, position.top)),
        });
      });
    }, [tab, richEditor, busy, group.id, activePath]);
    const setRichEditor = useCallback(
      (editor: Editor | null) => setRichEditorInstance(editor),
      [],
    );
    const sourceEditor = useRef<SourceEditorHandle>(null);
    const richToolbar = useRef<RichToolbarHandle>(null);
    const extensionToolbar = useRef<ExtensionToolbarHandle>(null);
    const richSection = useRef<RichSectionHandle>(null);
    const sourceHeadings = useMemo(
      () => headings?.slice().sort((a, b) => a.line - b.line),
      [headings],
    );
    const host = useRef<HTMLElement>(null);
    const wheelZoom = useRef(onZoomWheel);
    wheelZoom.current = onZoomWheel;
    useEffect(() => {
      const element = host.current;
      if (!element) return;
      const wheel = (event: WheelEvent) => {
        if (!(event.ctrlKey || event.metaKey) || !(event.target instanceof Element) ||
          !event.target.closest(".document-canvas,.rich-toolbar-container")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.deltaY) wheelZoom.current(event.deltaY);
      };
      element.addEventListener("wheel", wheel, { capture: true, passive: false });
      return () => element.removeEventListener("wheel", wheel, true);
    }, []);
    useEffect(() => {
      if (!host.current || !file) return;
      return watchTableLayouts(host.current, activePath, (change) =>
        window.mardikor?.tableLayouts(file, change) ?? Promise.resolve({}));
    }, [file, activePath]);
    const previewRef = useRef<HTMLElement>(null);
    const pagedPreview = useRef<PagedPreviewHandle>(null);
    const reader = useRef<DocumentReaderHandle>(null);
    const returnFindFocus = useRef<HTMLElement | null>(null);
    const findDestination = useRef<string | undefined>(undefined);
    const findScroll = useRef(0);
    const [findFocus, setFindFocus] = useState(0);
    const find = useSourceFind(file, project, buffers, (hit) => {
      if (!revealSearch(hit, tab)) return false;
      findDestination.current = hit.path;
      findScroll.current = performance.now() + 350;
      return true;
    });
    const findDocuments = useMemo(() => {
      const result = new Map<string, FindMatches>();
      if (find.results)
        for (const match of find.results.matches)
          result.set(match.document.path, {
            ...match,
            length: find.results.length,
          });
      return result;
    }, [find.results]);
    const documentMatches = findDocuments.get(activePath);
    const publishFind = useRef(onFindState);
    publishFind.current = onFindState;
    useEffect(
      () => publishFind.current(find.results, find.hit),
      [find.results, find.hit],
    );
    useEffect(() => () => publishFind.current(), []);
    const searchReveal = useRef<SearchHit | undefined>(undefined);
    searchReveal.current =
      tab === "source" && find.hit?.path === activePath ? find.hit : undefined;
    useEffect(() => {
      if (!find.anchor || findDestination.current === activePath) return;
      findDestination.current = undefined;
      find.setAnchor({ path: activePath, id: group.entryId });
    }, [activePath, group.entryId]);
    useEffect(() => {
      findDestination.current = undefined;
      find.close();
    }, [file]);
    useEffect(() => {
      if (tab === "settings") find.close();
    }, [tab]);
    function openFind(target?: Element | null) {
      if (!project || tab === "settings" || (standalone && !isMarkdown && !isMdx))
        return false;
      if (!find.anchor) {
        const focused = target ?? document.activeElement;
        returnFindFocus.current =
          focused instanceof HTMLElement && host.current?.contains(focused)
            ? focused
            : null;
        findDestination.current = undefined;
        find.open(
          (tab === "reader" ? reader.current?.currentDocument() : undefined) ?? {
            path: activePath,
            id: group.entryId,
          },
        );
      }
      setFindFocus((value) => value + 1);
      return true;
    }
    function closeFind() {
      const jumped = findDestination.current === activePath;
      find.close();
      requestAnimationFrame(() => {
        if (jumped && tab === "source") sourceEditor.current?.focus();
        else if (returnFindFocus.current?.isConnected)
          returnFindFocus.current.focus();
        else if (tab === "source") sourceEditor.current?.focus();
        else host.current?.focus();
      });
    }
    const outlineFrame = useRef(0);
    const sourceCursorMoved = useRef(0);
    const lastSourceLine = useRef<{ path: string; line: number } | undefined>(
      undefined,
    );
    const expectedSourceScroll = useRef<number | null>(null);
    const expectedScroll = useRef(new WeakMap<HTMLElement, number>());
    function scrollTo(ratio: number, origin?: HTMLElement | "source") {
      if (!origin && performance.now() < findScroll.current) return;
      ratio = Math.max(0, Math.min(1, ratio));
      if (tab === "reader") {
        reader.current?.scrollTo(ratio);
        return;
      }
      if (tab === "source" && origin !== "source") {
        expectedSourceScroll.current = ratio;
        sourceEditor.current?.scrollTo(ratio);
      }
      const selectors =
        tab === "source"
          ? ".inline-preview"
          : tab === "preview"
            ? ".reading-preview,.mdx-page"
            : ".document-canvas";
      if (origin !== "source" && origin?.matches(".paged-preview-viewport"))
        return;
      pagedPreview.current?.scrollTo(ratio);
      host.current?.querySelectorAll<HTMLElement>(selectors).forEach((node) => {
        if (node === origin || node.scrollHeight <= node.clientHeight) return;
        expectedScroll.current.set(node, ratio);
        node.scrollTop = ratio * (node.scrollHeight - node.clientHeight);
      });
    }
    const viewportReady = () =>
      requestAnimationFrame(() => {
        if (!find.hit) scrollTo(getScrollProgress());
        if (tab === "preview") {
          const viewport = host.current?.querySelector<HTMLElement>(
            ".reading-preview,.mdx-page,.paged-preview-viewport",
          );
          if (viewport) followViewport(viewport);
        }
      });
    const layoutScroll = useRef(viewportReady);
    layoutScroll.current = viewportReady;
    useEffect(() => {
      const observer = new ResizeObserver(() => layoutScroll.current());
      if (host.current) observer.observe(host.current);
      return () => observer.disconnect();
    }, []);
    useEffect(() => {
      viewportReady();
    }, [tab, activePath]);
    function reportScroll(ratio: number, origin: HTMLElement | "source") {
      if (performance.now() < findScroll.current) return;
      const expected =
        origin === "source"
          ? expectedSourceScroll.current
          : expectedScroll.current.get(origin);
      if (origin === "source") expectedSourceScroll.current = null;
      else expectedScroll.current.delete(origin);
      if (expected != null && Math.abs(expected - ratio) < 0.004) return;
      scrollTo(ratio, origin);
      onScroll(ratio);
    }
    const codeBuffer = buffer;
    const large = isMarkdown && isLargeDocument(markdown);
    const activeEntry =
      project?.contents.entries.find((entry) => entry.id === group.entryId) ??
      project?.contents.entries.find((e) => e.path === activePath);
    const reserved = useMemo(
      () =>
        reservedSectionNumbers(
          project?.contents.entries.map((entry) => entry.position) ?? [],
        ),
      [project?.contents.entries],
    );
    const activeFile = project?.files.find((f) => f.path === activePath);
    const pathMediaKind = previewMediaKind(previewMediaMime(activePath));
    const [resource, setResource] = useState<{ file: string; path: string; data: string }>();
    const resourceData = resource?.file === file && resource.path === activePath ? resource.data : "";
    useEffect(() => {
      let live = true;
      setResource(undefined);
      if (fileKind === "media" && pathMediaKind !== "audio" && pathMediaKind !== "video") {
        void desktop()
          .invoke("readResource", file, activePath)
          .then((data) => {
            if (live) setResource({ file, path: activePath, data });
          })
          .catch((error) => {
            if (live) notify(String(error), true);
          });
      }
      return () => {
        live = false;
      };
    }, [file, activePath, fileKind, pathMediaKind]);
    const resolveResource = useCallback(
      async (source: string) => {
        const target = resolveReference(activePath, source, true);
        return target.kind === "local"
          ? desktop().invoke("readResource", file, target.path)
          : "";
      },
      [file, activePath],
    );
    const [previewMenu, setPreviewMenu] = useState<{
      x: number;
      y: number;
      items: EditorMenuItem[];
      keyboard: boolean;
    } | null>(null);
    const previewMenuFocus = useRef<HTMLElement | null>(null);
    const closePreviewMenu = useCallback(() => {
      setPreviewMenu(null);
      if (document.activeElement?.closest(".editor-context-menu"))
        previewMenuFocus.current?.focus({ preventScroll: true });
      previewMenuFocus.current = null;
    }, []);
    useEffect(closePreviewMenu, [file, activePath, tab, closePreviewMenu]);
    const currentMediaKind = fileKind === "media"
      ? pathMediaKind ??
        previewMediaKind(resourceData.match(/^data:([^;]+)/)?.[1])
      : undefined;
    const currentMedia: EditorMediaTarget | undefined = fileKind === "media" && (currentMediaKind || !standalone)
      ? { kind: currentMediaKind ?? "attachment", path: activePath, reference: activePath }
      : undefined;
    const isTextAttachment = (media: EditorMediaTarget) => !!media.path &&
      media.kind === "attachment" && editorFileKind(project, media.path) === "text";
    async function viewMedia(media: EditorMediaTarget) {
      if (media.path === null) {
        notify(t("媒体查看器仅支持工程内或 Markdown 目录内的本地资源。"), true);
        return;
      }
      try {
        if (isTextAttachment(media)) await openFile(media.path);
        else await desktop().openMedia(file, media.path, media.kind);
      } catch (error) {
        notify(desktopErrorMessage(error), true);
      }
    }
    function openLinkedDocument(path: string, link: DocumentLink) {
      const destination = documentDestination(project, activePath, path);
      if (!destination) {
        notify(t("工程中没有文件：{0}", path), true);
        return;
      }
      if (destination === "window") {
        const target = link.view === "source"
          ? { path, line: link.location?.line ?? 1, column: link.location?.column }
          : { path, fragment: link.fragment };
        void desktop().openDocumentWindow(target).catch(error => notify(desktopErrorMessage(error), true));
      } else if (link.view === "source" && path === activePath && tab !== "reader") {
        patch({ tab: "source", mdxSplit: link.split, diagnostic: link.location && { ...link.location } });
      } else {
        void openFile(path, link);
      }
    }
    function openMdxSource(path: string, location?: SourceLocation) {
      openLinkedDocument(path, { view: "source", location, split: tab !== "reader" && showMdxSplit });
    }
    function openPreviewTarget(target: string, fragment?: string) {
      if (isStandaloneManuscript(target)) {
        openLinkedDocument(target, { view: "preview", fragment });
        return;
      }
      const kind = editorFileKind(project, target);
      if (standalone || kind === "text") {
        void openFile(target);
      } else {
        void viewMedia({ kind: "attachment", path: target, reference: target });
      }
    }
    function showPreviewMenu(element: Element, x: number, y: number, keyboard = false) {
      if (element.closest("button,input,select,textarea,[contenteditable='true']") &&
          !element.closest(".preview-player"))
        return false;
      const resource = element.closest(".resource-preview");
      const preview = !resource && (
        element.closest("article.preview-body") ??
        element.closest(".preview-body") ??
        element.closest(".reading-preview,.inline-preview,.reader-viewport")
          ?.querySelector(".preview-body")
      );
      if (!preview && !resource) return false;

      const copy = (text: string) =>
        void desktop().edit("copy-text", text)
          .catch((error) => notify(desktopErrorMessage(error), true));
      const items: EditorMenuItem[] = [];
      if (resource) {
        if (currentMedia)
          items.push({
            id: "view-media",
            label: previewMediaLabel(currentMedia.kind),
            run: () => void viewMedia(currentMedia),
          });
        items.push({
          id: "copy-path",
          label: t("复制资源路径"),
          run: () => copy(activePath),
        });
      } else if (preview) {
        const source = element.closest<HTMLElement>("[data-source-path]")
          ?.dataset.sourcePath ?? activePath;
        const media = editorMediaTarget(element, source);
        const anchor = element.closest<HTMLAnchorElement>("a");
        const href = anchor?.dataset.mdkLink ?? anchor?.getAttribute("href");
        if (media) {
          items.push(
            { id: "view-media", label: isTextAttachment(media) ? t("打开链接") : previewMediaLabel(media.kind), run: () => void viewMedia(media) },
            {
              id: "copy-reference",
              label: media.inlineImage ? t("复制图片地址") : t("复制链接地址"),
              run: () => copy(media.reference),
            },
          );
        } else if (anchor && href && href !== "#") {
          items.push(
            { id: "open-link", label: t("打开链接"), run: () => anchor.click() },
            { id: "copy-link", label: t("复制链接地址"), run: () => copy(href) },
          );
        }
        const selection = window.getSelection();
        const selected = selection && preview.contains(selection.anchorNode) && preview.contains(selection.focusNode)
          ? selection.toString()
          : "";
        items.push(
          {
            id: "copy",
            label: t("复制"),
            shortcut: "Ctrl+C",
            separator: items.length > 0,
            disabled: !selected,
            run: () => copy(selected),
          },
          {
            id: "select-preview",
            label: t("全选当前预览"),
            run: () => window.getSelection()?.selectAllChildren(preview),
          },
        );
      }
      previewMenuFocus.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      setPreviewMenu({ x, y, items, keyboard });
      return true;
    }
    const previewMarkdown = settings.preview.live_preview
      ? markdown
      : isMarkdown
        ? buffer.saved
        : "";
    const layoutText = tab === "write" ? markdown : previewMarkdown;
    const paged =
      isMarkdown &&
      (layoutText.length > pageLength || !!buffer?.pagination) &&
      (tab === "write" ||
        tab === "preview" ||
        (tab === "source" && splitPreview));
    const [pageIndex, setPageIndex] = useState(0);
    const [editingPageIndex, setEditingPage] = useState(0);
    const [windowSelection, setWindowSelection] = useState<EditPageWindow>();
    const queuedRichHeading = useRef<MarkdownHeading | null>(null);
    const queuedRichPoint = useRef<PagePoint | null | undefined>(undefined);
    const [cancelled, setCancelled] = useState(false);
    const [savedLayout, setSavedLayout] = useState<{
      text: string;
      layout: DocumentPages;
    }>();
    const storedLayout =
      layoutText === markdown
        ? buffer?.pagination
        : savedLayout?.text === layoutText
          ? savedLayout.layout
          : undefined;
    const layout =
      storedLayout?.length === pageLength ? storedLayout : undefined;
    const page = Math.min(
      pageIndex,
      Math.max(0, (layout?.pages.length ?? 1) - 1),
    );
    const editingPage = Math.min(
      editingPageIndex,
      Math.max(0, (layout?.pages.length ?? 1) - 1),
    );
    const currentPage = paged ? layout?.pages[editingPage] : undefined;
    const editWindow =
      layout &&
      tab === "write" &&
      visualAvailable &&
      currentPage &&
      !currentPage.readOnly
        ? windowSelection &&
          windowSelection.last < layout.pages.length &&
          !layout.pages
            .slice(windowSelection.first, windowSelection.last + 1)
            .some(({ readOnly }) => readOnly)
          ? windowSelection
          : editWindowAt(layout, editingPage)
        : undefined;
    const windowPages = useMemo(() => richWindowPages({
      content: layoutText, pagination: layout, window: editWindow,
    }), [layout, layoutText, editWindow?.first, editWindow?.last]);
    const windowText =
      editWindow && layout
        ? layoutText.slice(
            layout.pages[editWindow.first].start,
            layout.pages[editWindow.last + 1]?.start,
          )
        : "";
    const layoutHeadings = sourceHeadings?.length
      ? sourceHeadings
      : layout?.headings;
    const offset =
      editWindow && layoutHeadings && layout
        ? headingOffsetAtLine(
            layoutHeadings,
            layout.pages[editWindow.first].line,
          )
        : 0;
    const priorHeadingLevels = useMemo(
      () => layoutHeadings?.slice(0, offset).map(({ level }) => level),
      [layoutHeadings, offset],
    );
    const unsupported = useMemo(
      () =>
        tab === "write" &&
        (!visualAvailable ||
          (paged
            ? !!currentPage?.readOnly
            : requiresSourceMode(buffer?.saved ?? "", interpretedFeatures, standalone))),
      [tab, visualAvailable, paged, currentPage?.readOnly, buffer?.saved, interpretedFeatures, standalone],
    );
    const layoutReady = useRef(setPagination);
    layoutReady.current = setPagination;
    useEffect(() => {
      setCancelled(false);
      setNoteTarget(undefined);
      setPageIndex(0);
      setEditingPage(0);
      setWindowSelection(undefined);
      queuedRichHeading.current = null;
      queuedRichPoint.current = undefined;
    }, [activePath]);
    useLayoutEffect(() => {
      if (tab === "write") {
        setEditingPage(page);
        setWindowSelection(undefined);
      }
    }, [tab]);
    useEffect(() => {
      if (!paged || layout || cancelled) return;
      const timer = setTimeout(
        () => {
          stop = markdownTask<DocumentPages>(
            {
              kind: "pages",
              text: layoutText,
              length: pageLength,
              v2: !!project?.projectId,
              features: interpretedFeatures,
              standalone,
            },
            (result) => {
              if (layoutText === markdown)
                layoutReady.current(layoutText, result);
              else setSavedLayout({ text: layoutText, layout: result });
            },
            (error) => {
              setCancelled(true);
              notify(error, true);
            },
          );
        },
        tab === "source" ? 140 : 0,
      );
      let stop: (() => void) | undefined;
      return () => {
        clearTimeout(timer);
        stop?.();
      };
    }, [
      paged,
      layout,
      cancelled,
      layoutText,
      pageLength,
      activePath,
      tab,
      layoutText === markdown,
    ]);
    const previewMath = usePreviewMath(
      !paged &&
        ((tab === "source" && splitPreview) ||
          (tab === "write" && unsupported)) &&
        (!settings.v2 || interpretedFeatures.includes(markdownFeatures.math)) && mayContainMath(previewMarkdown),
    );
    const previewSettings = useMemo(
      () => ({
        ...settings,
        preview: {
          ...settings.preview,
          show_toc: false,
          show_title:
            project?.mode === "00" ||
            tab === "write" ||
            settings.preview.show_title,
        },
      }),
      [settings, project?.mode, tab],
    );
    const previewArgs = useMemo<PreviewArgs>(
      () => [
        layoutText,
        previewSettings,
        activeEntry?.position,
        project?.mode,
        group.id + "-",
        activePath,
        standalone,
        reserved.get(activeEntry?.position ?? ""),
        undefined,
        undefined,
        true,
      ],
      [
        layoutText,
        previewSettings,
        activeEntry?.position,
        project?.mode,
        group.id,
        activePath,
        standalone,
        reserved,
      ],
    );
    const previewHtml = useMemo(() => {
      if (
        !isMarkdown ||
        paged ||
        !((tab === "source" && splitPreview) || unsupported)
      )
        return "";
      return renderPreview(
        previewMarkdown,
        previewSettings,
        activeEntry?.position,
        project?.mode,
        group.id + "-",
        activePath,
        standalone,
        reserved.get(activeEntry?.position ?? ""),
        undefined,
        undefined,
        true,
      );
    }, [
      tab,
      splitPreview,
      isMarkdown,
      paged,
      unsupported,
      previewMath,
      previewMarkdown,
      previewSettings,
      activeEntry?.position,
      project?.mode,
      group.id,
      activePath,
      standalone,
      reserved,
    ]);
    const inlineFind = useMemo(
      () =>
        !paged && previewHtml && find.hit?.path === activePath
          ? projectFindHit(find.hit, previewMarkdown)
          : undefined,
      [paged, previewHtml, find.hit, activePath, previewMarkdown],
    );
    const inlineMatches = useMemo(
      () =>
        !paged && previewHtml
          ? findLocations(documentMatches, previewMarkdown)
          : [],
      [paged, previewHtml, documentMatches, previewMarkdown],
    );
    const richFind = useMemo(() => {
      if (tab !== "write" || unsupported || find.hit?.path !== activePath)
        return;
      if (!paged) return projectFindHit(find.hit, markdown);
      if (!layout || !editWindow) return;
      const start = layout.pages[editWindow.first].start;
      const end = layout.pages[editWindow.last + 1]?.start ?? markdown.length;
      const location = projectFindHit(find.hit, markdown);
      if (location.start >= start && location.start < end)
        return {
          ...location,
          start: location.start - start,
          end: location.end - start,
        };
    }, [
      tab,
      unsupported,
      find.hit,
      activePath,
      paged,
      markdown,
      layout,
      editWindow?.first,
      editWindow?.last,
    ]);
    const richMatches = useMemo(() => {
      if (tab !== "write" || unsupported) return [];
      if (!paged) return findLocations(documentMatches, markdown);
      if (!layout || !editWindow) return [];
      const start = layout.pages[editWindow.first].start;
      const end = layout.pages[editWindow.last + 1]?.start ?? markdown.length;
      return findLocations(documentMatches, markdown, start, end, -start);
    }, [
      tab,
      unsupported,
      documentMatches,
      paged,
      markdown,
      layout,
      editWindow?.first,
      editWindow?.last,
    ]);
    function revealBodyFind(rect: DOMRect, anchor: HTMLElement) {
      findScroll.current = performance.now() + 100;
      if (paged) {
        pagedPreview.current?.revealFind(rect);
        return;
      }
      const viewport = anchor.closest<HTMLElement>(
        ".inline-preview,.document-canvas",
      );
      if (viewport) {
        revealFindRect(viewport, rect);
        followViewport(viewport);
      }
    }
    const richBody = useRef<HTMLElement | null>(null);
    richBody.current =
      richEditor && !richEditor.isDestroyed ? richEditor.view.dom : null;
    useMappedFind(
      previewRef,
      previewMarkdown,
      inlineFind,
      previewHtml,
      revealBodyFind,
    );
    useMappedMatches(previewRef, previewMarkdown, inlineMatches, previewHtml);
    const previewMarkup = useMemo(
      () => ({ __html: previewHtml }),
      [previewHtml],
    );
    useEffect(() => previewRef.current ? enhancePreviewContent(previewRef.current) : undefined, [previewHtml, tab, splitPreview, unsupported]);
    const inlinePlayback = usePreviewPlayback(
      previewRef,
      (tab === "source" && splitPreview) || (tab === "write" && unsupported) ? file : undefined,
      activePath,
      previewHtml,
    );
    useMappedFind(
      richBody,
      paged ? windowText : markdown,
      richFind,
      richEditor?.state.doc,
      revealBodyFind,
      true,
    );
    useMappedMatches(
      richBody,
      paged ? windowText : markdown,
      richMatches,
      richEditor?.state.doc,
      true,
    );
    useEffect(() => {
      let live = true;
      previewRef.current?.querySelectorAll("img").forEach((image) => {
        const src = image.getAttribute("data-mdk-ref") ?? "";
        image.removeAttribute("src");
        void resolveResource(src)
          .then((value) => {
            if (live && value) image.src = value;
          })
          .catch(() => {
            if (live) image.alt = t("资源不可用：") + src;
          });
      });
      return () => {
        live = false;
      };
    }, [previewHtml, tab, splitPreview, resolveResource]);
    function follow(lineOrViewport: number | HTMLElement) {
      if (!active || !followOutline) return;
      let index = -1;
      let path = activePath;
      if (typeof lineOrViewport === "number") {
        let lo = 0,
          hi = sourceHeadings?.length ?? 0;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (sourceHeadings![mid].line <= lineOrViewport) lo = mid + 1;
          else hi = mid;
        }
        index = sourceHeadings?.[lo - 1]?.index ?? -1;
      } else {
        const viewport = lineOrViewport;
        const rows =
          viewport.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6");
        const readingLine = viewport.getBoundingClientRect().top + 24;
        let lo = 0,
          hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (rows[mid].getBoundingClientRect().top <= readingLine)
            lo = mid + 1;
          else hi = mid;
        }
        const row = rows[Math.max(0, lo - 1)];
        if (!row) return;
        path =
          row.closest<HTMLElement>("[data-source-path]")?.dataset.sourcePath ??
          path;
        const numbered = /mdk-heading-(\d+)$/.exec(row.id);
        if (numbered) index = Number(numbered[1]) - 1;
        else {
          const slice = row.closest<HTMLElement>("[data-heading-offset]");
          const localIndex = slice
            ? Array.from(slice.querySelectorAll("h1,h2,h3,h4,h5,h6")).indexOf(
                row,
              )
            : Math.max(0, lo - 1);
          index = Number(slice?.dataset.headingOffset ?? 0) + localIndex;
        }
      }
      if (
        index !== group.activeHeading ||
        path !== (group.outlinePath ?? activePath)
      )
        patch({ activeHeading: index, outlinePath: path });
    }
    const latestFollow = useRef(follow);
    latestFollow.current = follow;
    function followViewport(viewport: HTMLElement) {
      if (!followOutline || !active) return;
      cancelAnimationFrame(outlineFrame.current);
      outlineFrame.current = requestAnimationFrame(() =>
        latestFollow.current(viewport),
      );
    }
    useEffect(() => () => cancelAnimationFrame(outlineFrame.current), []);
    useEffect(() => {
      if (!active || !followOutline) return;
      if (tab === "source")
        follow(
          lastSourceLine.current?.path === activePath
            ? lastSourceLine.current.line
            : (sourceEditor.current?.firstVisibleLine() ?? group.cursor.line),
        );
      if (tab === "preview") {
        const viewport = host.current?.querySelector<HTMLElement>(
          ".reading-preview,.paged-preview-viewport",
        );
        if (viewport) followViewport(viewport);
      }
    }, [active, followOutline, tab, sourceHeadings]);
    useEffect(() => {
      if (!richEditor || tab !== "write") return;
      const update = () => {
        const { doc, selection } = richEditor.state;
        const part = paged
          ? richPageParts(richEditor.state).filter(({ pos }) => pos <= selection.head).at(-1)
          : undefined;
        const start = part?.pos ?? 0;
        patch({
          visualCursor: {
            start: part ? (layout?.pages[part.index]?.start ?? 0) : 0,
            offset: selection.head - start,
            page: (part?.index ?? 0) + 1,
            characters: countDocumentCharacters(doc.textBetween(start, selection.head, "\n")),
          },
        });
      };
      update();
      richEditor.on("selectionUpdate", update);
      return () => { richEditor.off("selectionUpdate", update); };
    }, [richEditor, tab, layout, paged]);
    useEffect(() => {
      if (!richEditor || !active || !followOutline || tab !== "write") return;
      const update = () => {
        const rows = richEditor.view.dom.querySelectorAll("h1,h2,h3,h4,h5,h6");
        let lo = 0,
          hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (
            richEditor.view.posAtDOM(rows[mid], 0) <=
            richEditor.state.selection.from
          )
            lo = mid + 1;
          else hi = mid;
        }
        const index = offset + lo - 1;
        if (index !== group.activeHeading)
          patch({ activeHeading: index, outlinePath: activePath });
      };
      richEditor.on("selectionUpdate", update);
      return () => {
        richEditor.off("selectionUpdate", update);
      };
    }, [
      richEditor,
      active,
      followOutline,
      tab,
      activePath,
      group.activeHeading,
      offset,
    ]);
    useEffect(() => {
      if (previewHeading && previewHeading.path === activePath)
        pagedPreview.current?.jump("mdk-heading-" + (previewHeading.index + 1));
    }, [previewHeading, activePath]);
    function selectEditingPage(index: number) {
      setEditingPage(index);
      if (
        layout &&
        (!editWindow || index < editWindow.first || index > editWindow.last)
      )
        setWindowSelection(editWindowAt(layout, index));
    }
    function openFootnote(label: string) {
      if (!layout) return;
      const definition = markdownSourceBlocks(markdown, interpretedFeatures).find(({ type, text }) =>
        type === "mdk_note_definition" &&
        /^ {0,3}\[\^([^\]]+)\]:/.exec(text)?.[1].normalize("NFC") === label);
      if (!definition) return;
      const index = layout.pages.findLastIndex(({ start }) => start <= definition.from);
      if (index < 0) return;
      if (!layout.pages[index].readOnly) {
        setNoteTarget({ path: activePath, label });
        selectEditingPage(index);
      }
      pagedPreview.current?.showPage(index);
    }
    useEffect(() => {
      if (noteTarget?.path !== activePath || !richEditor || richEditor.isDestroyed) return;
      const note = richEditor.view.dom.querySelector<HTMLElement>(`[data-rich-note="${CSS.escape(noteTarget.label)}"]`);
      if (!note) return;
      note.focus({ preventScroll: true });
      note.scrollIntoView({ block: "center" });
      setNoteTarget(undefined);
    }, [noteTarget, activePath, richEditor, editWindow?.first, editWindow?.last]);
    function activatePage(index: number, point?: PagePoint) {
      queuedRichPoint.current = point ?? null;
      selectEditingPage(index);
    }
    function selectRichHeading(editor: Editor, index: number) {
      let current = 0,
        position = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading" && current++ === index)
          position = pos + 1;
      });
      if (position >= 0)
        editor
          .chain()
          .focus()
          .setTextSelection(position)
          .scrollIntoView()
          .run();
    }
    useLayoutEffect(() => {
      if (!richEditor || richEditor.isDestroyed) return;
      if (queuedRichHeading.current) {
        const heading = queuedRichHeading.current;
        queuedRichHeading.current = null;
        selectRichHeading(richEditor, heading.index - offset);
      } else if (queuedRichPoint.current !== undefined) {
        const point = queuedRichPoint.current;
        queuedRichPoint.current = undefined;
        const position =
          point &&
          ((point.block !== undefined && point.textOffset !== undefined
            ? richPageTextPosition(
                richEditor,
                point.index,
                point.block,
                point.textOffset,
              )
            : undefined) ??
            richEditor.view.posAtCoords({ left: point.x, top: point.y })?.pos);
        richEditor.commands.focus(position ?? "start", {
          scrollIntoView: false,
        });
      }
    }, [richEditor, editWindow?.first, editWindow?.last]);
    const restoredVisual = useRef<EditorGroupState["resume"]>(undefined);
    useLayoutEffect(() => {
      const resume = group.resume;
      const visual = resume?.visual;
      if (!visual || resume.view !== "write" || resume === restoredVisual.current ||
          tab !== "write" || (paged && !layout)) return;
      const after = layout?.pages.findIndex(({ start }) => start > visual.start) ?? 1;
      const page = after < 0 ? layout!.pages.length - 1 : Math.max(0, after - 1);
      if (layout?.pages[page]?.readOnly) {
        restoredVisual.current = resume;
        return;
      }
      if (layout && (!editWindow || page < editWindow.first || page > editWindow.last)) {
        selectEditingPage(page);
        return;
      }
      if (!richEditor || richEditor.isDestroyed || !richEditor.view.dom.isConnected) return;
      const part = layout && richPageParts(richEditor.state).find(({ index }) => index === page);
      if (layout && !part) return;
      const { doc, tr } = richEditor.state;
      const offset = Math.min((part?.pos ?? 0) + visual.offset, part?.end ?? doc.content.size);
      richEditor.view.dispatch(tr.setSelection(Selection.near(doc.resolve(offset))));
      restoredVisual.current = resume;
      richEditor.view.focus();
    }, [group.resume, tab, paged, layout, richEditor, editWindow?.first, editWindow?.last]);
    useLayoutEffect(() => {
      const position = group.resume;
      if (!position || tab === "reader") return;
      const frame = requestAnimationFrame(() => scrollTo(position.scroll));
      return () => cancelAnimationFrame(frame);
    }, [group.resume, tab, activePath]);
    useImperativeHandle(
      ref,
      () => ({
        find: openFind,
        scrollTo,
        jumpHeading(heading) {
          if (tab === "write" && layout && paged) {
            const target = pageAtLine(layout.pages, heading.line);
            if (layout.pages[target].readOnly) {
              pagedPreview.current?.jump("mdk-heading-" + (heading.index + 1));
              return;
            }
            if (
              !editWindow ||
              target < editWindow.first ||
              target > editWindow.last ||
              !richEditor
            ) {
              queuedRichHeading.current = heading;
              selectEditingPage(target);
              pagedPreview.current?.showPage(target);
              return;
            }
          }
          if (!richEditor) {
            previewRef.current
              ?.querySelector(`[id$="mdk-heading-${heading.index + 1}"]`)
              ?.scrollIntoView({ block: "start" });
            return;
          }
          selectRichHeading(richEditor, heading.index - offset);
        },
        dropDraft(x, y, marker) {
          if (tab === "write" && richEditor && editWindow && layout) {
            const position = x >= 0 && y >= 0 ? richFileDropPosition(richEditor, x, y) : undefined;
            const transaction = richDropTransaction(richEditor, x, y, marker, position);
            return {
              marker,
              content: replacePages(
                markdown,
                layout,
                richPageDraft(richEditor, transaction, position?.before ? position.pos : undefined),
              ).content,
            };
          }
          const draft =
            tab === "write" && richEditor
              ? richDropDraft(richEditor, x, y, marker)
              : sourceEditor.current?.dropDraft(x, y, marker);
          if (!draft) throw new Error(t("编辑器尚未就绪。"));
          return draft;
        },
        applyValue(content) {
          if (tab === "write" && paged) return;
          if (tab === "write" && richEditor)
            richEditor.commands.setContent(content, {
              contentType: "markdown",
              emitUpdate: false,
            });
          else sourceEditor.current?.applyValue(content);
        },
        moveSection(before, content, heading) {
          if (busy || readOnly || before !== markdown) return false;
          if (tab === "source")
            return sourceEditor.current?.moveSection(before, content) ?? false;
          if (tab !== "write" || !richSection.current) return false;
          if (!paged) return richSection.current.move(before, { content });
          const pagination = paginateMarkdown(content, pageLength, !!project?.projectId, interpretedFeatures, standalone);
          const target = pageAtLine(pagination.pages, heading.line);
          const page = pagination.pages[target].readOnly
            ? pagination.pages.findIndex((part) => !part.readOnly)
            : target;
          const window = editWindowAt(pagination, page);
          return !!window && richSection.current.move(before, {
            content, pagination, page, window,
          });
        },
        focus() {
          if (tab === "write") richEditor?.commands.focus();
          else if (tab === "source") sourceEditor.current?.focus();
          else host.current?.focus();
        },
      }),
      [
        richEditor,
        tab,
        layout,
        editWindow,
        offset,
        paged,
        markdown,
        find.anchor,
        project,
        activePath,
        group.entryId,
        busy,
        readOnly,
        pageLength,
      ],
    );
    const setCursor = (cursor: { line: number; column: number }) =>
      patch({ cursor });
    const style = {
      ...settingsToCss(settings),
      ...(projectFont ? { "--preview-font-family": projectFont } : {}),
      zoom: group.zoom / 100,
    } as CSSProperties;
    const projectTheme = settings.appearance.theme;
    const scrollTables = allowTableHorizontalScroll &&
      (!settings.v2 || v2StyleValue(settings, "tables.overflow") !== "wrap");
    const documentTheme = ["light", "dark", "warm", "system"].includes(
      projectTheme,
    )
      ? projectTheme
      : undefined;
    const choices = [
      ...new Set([
        activePath,
        ...(project?.files
          .filter((f) => f.kind !== "directory")
          .map((f) => f.path) ?? []),
        "settings.toml",
      ]),
    ].filter(Boolean);
    const manifestDraft = buffers["mdk.toml"];
    const declarations = useMemo(() => {
      if (manifestDraft && manifestDraft.content !== manifestDraft.saved) {
        try { return inspectManifest(parse(manifestDraft.content, { integersAsBigInt: true })); }
        catch { /* An invalid draft is reported by the source editor. */ }
      }
      return project?.features;
    }, [manifestDraft, project?.features]);
    function applyExtensionSource(expected: string, next: string, feature?: string) {
      if (expected !== latestMarkdown.current || readOnly || editingBlocked) throw new Error("正文或编辑状态已改变。");
      if (expected === next) return;
      if (tab === "source" && sourceEditor.current?.moveSection(expected, next)) return;
      if (tab === "write" && richSection.current) {
        const features = feature ? [...interpretedFeatures, feature] : interpretedFeatures;
        const pagination = paged ? paginateMarkdown(next, pageLength, !!project?.projectId, features, standalone) : undefined;
        const index = pagination ? Math.min(editingPage, pagination.pages.length - 1) : undefined;
        const window = pagination && index !== undefined
          ? (editWindow && editWindow.last < pagination.pages.length &&
            !pagination.pages.slice(editWindow.first, editWindow.last + 1).some(({ readOnly }) => readOnly)
              ? editWindow : editWindowAt(pagination, index))
          : undefined;
        if (richSection.current.move(expected, { content: next, pagination, page: index, window })) return;
      }
      updateContent(next);
    }
    function extensionSelection(origin?: { from: number; to: number }) {
      if (tab === "source") return sourceEditor.current?.selectionOffsets();
      if (!richEditor || richEditor.isDestroyed || unsupported) return;
      let { from, to } = origin ?? richEditor.state.selection;
      const view = richEditor.view;
      const native = view.dom.ownerDocument.getSelection();
      if (!origin && native?.anchorNode && native.focusNode &&
        view.dom.contains(native.anchorNode) && view.dom.contains(native.focusNode)) {
        const anchor = view.posAtDOM(native.anchorNode, native.anchorOffset);
        const head = view.posAtDOM(native.focusNode, native.focusOffset);
        from = Math.min(anchor, head);
        to = Math.max(anchor, head);
      }
      if (!paged) return richSourceSelection(richEditor, markdown, interpretedFeatures, from, to);
      const part = richPageParts(richEditor.state).find(({ pos, end }) => from >= pos && from < end);
      const start = part && layout?.pages[part.index]?.start;
      if (start === undefined || !part || to > part.end) return;
      const selection = richSourceSelection(richEditor,
        markdown.slice(start, layout?.pages[part.index + 1]?.start),
        interpretedFeatures, from, to, part);
      if (selection) return { start: start + selection.start, end: start + selection.end };
    }
    function extensionStart(position: number, source: string) {
      const point = extensionSelection({ from: position, to: position });
      if (!point || !markdown.startsWith(source, point.start))
        throw new Error(t("扩展内容的位置已改变，请重新打开编辑控件。"));
      return point.start;
    }
    function replaceExtensionAt(start: number, source: string, value: string) {
      applyExtensionSource(markdown, markdown.slice(0, start) + value +
        markdown.slice(start + source.length));
    }
    const extensionTools = isMarkdown && tab === "write" && <ExtensionToolbar
      key={activePath} ref={extensionToolbar} shortcutOverrides={shortcutOverrides} source={markdown} file={file} path={activePath} enabled={interpretedFeatures} required={declarations?.required ?? []}
      manuscripts={project?.files.filter(({ path, kind }) => kind !== "directory" && path.startsWith("markdown/") && path.endsWith(".md")).map(({ path }) => path) ?? []}
      unknown={[...(declarations?.required ?? []), ...(declarations?.optional ?? [])].filter((token) => !supportsMarkdownFeature(token) && token !== "mdk.settings-full@1")}
      standalone={standalone} readOnly={readOnly || editingBlocked}
      variant={unsupported ? "fallback" : "ribbon"}
      ask={ask} notify={notify}
      selection={extensionSelection}
      apply={async (expected, next, feature) => {
        if (feature && !interpretedFeatures.includes(feature))
          await setExtension(feature, "optional", () => applyExtensionSource(expected, next, feature));
        else applyExtensionSource(expected, next);
      }} declare={setExtension} />;
    const renderRich = (text: string, paginated: boolean) => (
      <div
        className={paginated ? "paged-editor-slice" : "document-paper"}
        style={paginated ? undefined : style}
        data-document-drop-zone={editingBlocked || readOnly ? undefined : "write"}
        data-document-path={activePath}
        onClickCapture={(event) => {
          if ((event.ctrlKey || event.metaKey) && (event.target as Element).closest("a")) {
            event.stopPropagation();
            followPreviewLink(
              event,
              activePath,
              standalone,
              openPreviewTarget,
              (error) => notify(error, true),
            );
          }
        }}
      >
        <RichEditor
          key={activePath + (paginated ? ":paged" : "")}
          content={text}
          settings={settings}
          standalone={standalone}
          editExtension={(position, source) => void (async () => {
            const start = extensionStart(position, source);
            const next = await ask({ title: t("编辑 Markdown"), initial: source, input: true, multiline: true });
            if (next !== null) {
              const eol = source.match(/\r\n|\r|\n/)?.[0] ?? markdown.match(/\r\n|\r|\n/)?.[0] ?? "\n";
              replaceExtensionAt(start, source, next.replace(/\r\n|\r|\n/g, eol));
            }
          })().catch((error) => notify(String(error), true))}
          replaceExtension={(position, source, value) => {
            try {
              replaceExtensionAt(extensionStart(position, source), source, value);
              richEditor?.commands.focus();
              return true;
            } catch (error) {
              notify(String(error), true);
              return false;
            }
          }}
          chapterPosition={
            project?.mode === "01" && settings.mode.book.chapter_numbering
              ? activeEntry?.position
              : undefined
          }
          priorHeadingLevels={paginated ? priorHeadingLevels : undefined}
          reservedSections={reserved.get(activeEntry?.position ?? "")}
          revision={revision}
          openFootnote={openFootnote}
          editable={!editingBlocked && !readOnly}
          onChange={updateContent}
          sectionRef={richSection}
          documentView={paginated
            ? { content: markdown, pagination: layout, page: editingPage, window: editWindow }
            : { content: markdown }}
          onSectionChange={({ content, pagination, page, window }) => {
            updateSectionContent(content, pagination);
            if (page !== undefined) {
              setEditingPage(page);
              setWindowSelection(window);
            }
          }}
          onShortcut={(event) => {
            const key = shortcutFromEvent(event);
            if (!key) return false;
            const extension = shortcutsEnabled && extensionShortcuts.find((item) => shortcutKey(item, shortcutOverrides) === key);
            if (extension) return extensionToolbar.current?.run(extension.id, event.repeat) ?? false;
            const action = shortcutsEnabled && visualShortcuts.find((item) => shortcutKey(item, shortcutOverrides) === key);
            if (!action) return browserFormatKeys.has(key);
            if (!event.repeat) richToolbar.current?.shortcut(action);
            return true;
          }}
          pageWindow={
            paginated && windowPages && layout && editWindow
              ? {
                  pages: windowPages,
                  update: updatePages,
                  expand: (direction) => {
                    const next = shiftEditWindow(layout, editWindow, direction);
                    if (next === editWindow) return;
                    pagedPreview.current?.preserve();
                    setWindowSelection(next);
                  },
                }
              : undefined
          }
          onReady={setRichEditor}
          resolveResource={resolveResource}
        />
      </div>
    );
    return (
      <MdxEnvironment.Provider value={{paths:modulePaths,settings:sandboxSettings,zoom:group.zoom,wheel:onZoomWheel}}>
      <section
        ref={host}
        className={"editor-group " + (active ? "active-editor-group" : "")}
        data-editor-group={group.id}
        data-document-theme={documentTheme}
        data-scroll-tables={scrollTables}
        role="region"
        aria-label={label + t("编辑组")}
        tabIndex={-1}
        onContextMenu={(event) => {
          const element = event.target;
          if (
            !event.defaultPrevented && element instanceof Element &&
            event.currentTarget.contains(element) &&
            showPreviewMenu(element, event.clientX, event.clientY)
          ) event.preventDefault();
        }}
        onKeyDown={(event) => {
          const element = event.target;
          if (
            event.defaultPrevented || !(element instanceof Element) ||
            !event.currentTarget.contains(element) ||
            (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
          ) return;
          const bounds = element.getBoundingClientRect();
          if (showPreviewMenu(element, bounds.left + 12, bounds.top + 12, true)) event.preventDefault();
        }}
        onPointerDownCapture={() => {
          sourceCursorMoved.current = 0;
          onActivate();
        }}
        onFocusCapture={() => {
          onActivate();
        }}
        onWheelCapture={() => {
          findScroll.current = 0;
          sourceCursorMoved.current = 0;
          onActivate();
        }}
        onLoadCapture={paged ? undefined : viewportReady}
        onScrollCapture={(event) => {
          const node = event.target;
          if (
            !(node instanceof HTMLElement) ||
            (paged && node.matches(".paged-inline")) ||
            !node.matches(
              ".document-canvas,.reading-preview,.inline-preview,.mdx-page",
            ) ||
            node.scrollHeight <= node.clientHeight
          )
            return;
          reportScroll(
            node.scrollTop / (node.scrollHeight - node.clientHeight),
            node,
          );
          followViewport(node);
        }}
      >
        {dropLine && createPortal(
          <div
            className="resource-drop-line"
            style={{ top: dropLine.top, left: dropLine.left, width: dropLine.width }}
            aria-hidden="true"
          >
            <span>{t("在此插入资源")}</span>
          </div>,
          document.body,
        )}
        {previewMenu && (
          <EditorMenu
            x={previewMenu.x}
            y={previewMenu.y}
            ariaLabel={t("预览右键菜单")}
            focusFirst={previewMenu.keyboard}
            onClose={closePreviewMenu}
            items={previewMenu.items}
          />
        )}
        {split && (
          <header className="editor-group-heading">
            <span>{label}</span>
            <Select
              aria-label={label + t("文件")}
              value={activePath}
              disabled={busy}
              onValueChange={(value) => void openFile(value)}
            >
              {choices.map((p) => (
                <option
                  key={p}
                  value={p}
                  disabled={standalone && p === "settings.toml"}
                >
                  {p}
                </option>
              ))}
            </Select>
            <button
              className="icon-button"
              aria-label={t("关闭") + label}
              title={t("关闭") + label}
              disabled={busy}
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </header>
        )}
        <div className="document-tabs">
          <div
            className="document-mode-tabs"
            role="tablist"
            aria-label={t("编辑模式")}
            onKeyDown={navigateTabs}
          >
            {[
              { id: "source", name: t("源码"), icon: Braces },
              { id: "write", name: t("编辑"), icon: Pencil },
              { id: "preview", name: t("预览"), icon: Eye },
              ...(readingAvailable || isMdx
                ? [{ id: "reader", name: t("阅读"), icon: BookOpen }]
                : []),
              { id: "settings", name: t("工程设置"), icon: Settings2 },
            ].map((item) => (
              <button
                role="tab"
                key={item.id}
                aria-label={item.name}
                aria-selected={tab === item.id}
                tabIndex={tab === item.id ? 0 : -1}
                title={
                  item.id==="write" && isMdx ? t("MDX 文稿暂不支持可视化编辑") : item.id === "write" && isMarkdown && !visualAvailable
                    ? t("此文稿可使用源码编辑或分页预览")
                    : undefined
                }
                className={tab === item.id ? "active" : ""}
                disabled={
                  busy ||
                  !project ||
                  (!fileKind && item.id !== "settings") ||
                  (item.id === "write" && !visualAvailable) ||
                  editorView(
                    fileKind,
                    item.id as EditorTab,
                    markdown,
                    standalone,
                    readingAvailable,
                  ) !== item.id
                }
                onClick={(event) => {
                  const trigger = event.currentTarget;
                  const keyboard = event.detail === 0;
                  void changeTab(item.id as EditorTab).then(() => {
                    if (keyboard && document.activeElement === document.body) trigger.focus();
                  });
                }}
              >
                <item.icon size={15} />
                <span>{item.name}</span>
              </button>
            ))}
          </div>
          <div className="document-view-actions">
            {active&&(isMdx||fileKind?.startsWith("mdx-")||tab==="reader"&&project?.features?.required.some(isMdxFeature))&&(
              <MdxPermissions
                control={mdxControl}
                sandboxSettings={sandboxSettings}
                onSaveSandboxSettings={onSaveSandboxSettings}
              />
            )}
            {related?.length===1?(
              <button className="button small mdx-related-btn" onClick={()=>openRelated?.(related[0])}>{t("预览引用文稿")}</button>
            ):related&&related.length>1?(
              <Select
                aria-label={t("预览引用文稿")}
                title={t("预览引用文稿")}
                className="mdx-mode mdx-related-select"
                popupClassName="mdx-mode-popup"
                value=""
                onValueChange={(value)=>{if(value)openRelated?.(value)}}
              >
                <option value="">{t("预览引用文稿")}</option>
                {related.map(p=><option key={p} value={p}>{p.replace(/^markdown\//,"")}</option>)}
              </Select>
            ):null}
            {((isMdx&&(tab==="preview"||(tab==="source"&&showMdxSplit))) ||
             (tab==="reader"&&project?.mode==="00"&&project.features?.required.some(isMdxFeature)))&&(
              <MdxModeSelect
                mode={mdxRunMode}
                change={selectMdxRunMode}
                allowWeb={tab !== "reader"}
                allowLocal={!!mdxControl.status?.directory}
              />
            )}
            {isMdx && interactiveMdx && (tab==="preview" || (tab==="source" && showMdxSplit)) && (mdxControl.status?.level??1)<3 && (
              <SnapshotButton entry={activePath}/>
            )}
            {project &&
              tab !== "settings" &&
              (isMarkdown || isMdx || !standalone) && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("查找")}
                  aria-expanded={!!find.anchor}
                  onMouseDown={(event) => event.preventDefault()}
                  title={t("查找")}
                  onClick={() => openFind()}
                >
                  <Search size={16} />
                </button>
              )}
            {tab === "source" && (isMarkdown || isMdx) && (
              <button
                aria-label={t("切换源码与预览分栏")}
                title={t("源码与预览分栏")}
                className={`icon-button ${(isMdx?showMdxSplit:splitPreview) ? "selected" : ""}`}
                onClick={() => isMdx ? patch({mdxSplit:!showMdxSplit}) : setSplitPreview(!splitPreview)}
              >
                <Columns2 size={16} />
              </button>
            )}
            {suggested.length > 0 && (tab === "preview" || tab === "write" || tab === "source") && (
              <div className="markdown-extension-hint" role="status">
                {readOnly ? <span>{t("{0} 项扩展未启用", suggested.length)}</span> : (
                  <button type="button" className="text-button" disabled={busy}
                    aria-label={t("启用扩展")}
                    title={t("当前文稿使用了 {0} 项未启用的 Markdown 扩展。", suggested.length)}
                    onClick={() => void (async () => {
                      const confirmed = await ask({
                        title: t("启用检测到的 Markdown 扩展？"),
                        description: t("下列扩展将作为可选能力应用到整个工程，保存时写入声明。") +
                          "\n\n" + suggested.join("\n"),
                        confirm: t("启用扩展"),
                      });
                      if (confirmed) await setExtension(suggested, "optional");
                    })().catch((error) => notify(String(error), true))}>
                    <Puzzle size={14} aria-hidden="true" />
                    <span>{t("{0} 项扩展未启用", suggested.length)}</span>
                  </button>
                )}
              </div>
            )}
            {tab === "write" && unsupported && extensionTools}
            {tab === "write" && unsupported && (
              <button
                className="text-button"
                onClick={() => void changeTab("source")}
              >
                {t("切换到源码")}
              </button>
            )}
            {tab==="source"&&isMdx&&<button type="button" className="icon-button" title={t("定位预览")} aria-label={t("定位预览")} onClick={()=>{
              patch({mdxSplit:true});setSourceLine({line:lastSourceLine.current?.line??1});
            }}><Eye size={15}/></button>}
            {tab !== "reader" && isMarkdown && (
              <PageNavigation
                key={activePath}
                page={paged ? page : 0}
                count={
                  paged
                    ? (layout?.pages.length ?? 0)
                    : isMarkdown &&
                        (tab === "write" ||
                          tab === "preview" ||
                          (tab === "source" && splitPreview))
                      ? 1
                      : 0
                }
                disabled={busy || !paged}
                onPage={(index) => {
                  if (tab === "write") selectEditingPage(index);
                  pagedPreview.current?.showPage(index);
                }}
              />
            )}
          </div>
        </div>
        {find.anchor && (
          <div className="document-find-anchor">
            <DocumentFindBar find={find} focus={findFocus} close={closeFind} />
          </div>
        )}
        {tab === "write" && richEditor && !unsupported && (
          <RichToolbar
            key={activePath}
            commandRef={richToolbar}
            editor={richEditor}
            active={active}
            tableToolsHost={host.current}
            extensionTools={extensionTools}
            onReviewComment={(selection) => extensionToolbar.current?.commentAt(extensionSelection(selection))}
            packaged={!standalone}
            shortcutOverrides={shortcutOverrides}
            disabled={editingBlocked || readOnly}
            sourceEditable={!busy && !readOnly}
            sourceText={paged ? windowText : markdown}
            notify={notify}
            sourcePath={activePath}
            onViewMedia={viewMedia}
            files={project?.files ?? []}
            onImport={importResources}
            onSourceInsert={async (text) => {
              const content =
                editWindow && layout
                  ? replacePage(
                      markdown,
                      layout,
                      editWindow.first,
                      text,
                      editWindow.last,
                    ).content
                  : text;
              if (!(await changeTab("source"))) return;
              if (sourceEditor.current)
                sourceEditor.current.applyValue(content);
              else updateContent(content);
              requestAnimationFrame(() => sourceEditor.current?.focus());
            }}
          />
        )}
        {tab === "source" && (isMarkdown || isMdx) && buffer && (
          <SourceToolbar
            disabled={readOnly || editingBlocked || busy}
            mdx={isMdx}
            stale={!!(mdxState?.stale || mdxState?.error || diagnostics?.some(issue=>issue.status==="fail" && issue.path===activePath))}
            pending={mdxState?.source !== buffer.content}
            groups={mdxState?.groups}
            cursor={{...group.cursor, selected:sourceSelected}}
            onFormat={action=>sourceEditor.current?.formatMarkdown(action)}
            onMdx={action=>void mdxCommand(action).catch(error=>notify(desktopErrorMessage(error),true))}
            onImport={()=>void importResources().catch(error=>notify(String(error),true))}
          />
        )}
        <div
          className={`document-canvas ${tab === "source" ? "source-canvas" : ""} ${tab === "reader" ? "reader-canvas" : ""}`}
          onPasteCapture={(event) => {
            if ((!isMarkdown && !isMdx) || !["source", "write"].includes(tab)) return;
            if (tab === "write" && !richEditor) return;
            const image = Array.from(event.clipboardData.files).find((file) =>
              file.type.startsWith("image/"),
            );
            if (!image) return;
            event.preventDefault();
            event.stopPropagation();
            void pasteImage(image).catch((error) =>
              notify(String(error), true),
            );
          }}
        >
          {codeBuffer &&
            (tab === "source" || (!large && sourceEditor.current)) && (
              <div
                className={`source-workspace ${(showMdxSplit || (splitPreview && isMarkdown)) ? "split-preview" : ""}`}
                hidden={tab !== "source" || !buffer}
              >
                <section
                  className="source-pane"
                  data-document-drop-zone={
                    (isMarkdown || isMdx) && !readOnly && !editingBlocked && tab === "source" ? "source" : undefined
                  }
                  data-document-path={buffer?.path}
                >
                  {tab === "source" && active && legacyEncoding && (
                    <CurrentMessage level="warning" source={codeBuffer.path}
                      text={t("检测到编码：{0}。当前文件为只读。请在第三方编辑器中编辑，或转为 UTF-8 后重试。", sourceEncoding)} />
                  )}
                  {tab === "source" && active && ["contents.toml", "mimetype"].includes(codeBuffer.path) && (
                    <CurrentMessage level={directoryDirty && codeBuffer.path === "contents.toml" ? "warning" : "info"}
                      source={codeBuffer.path} text={directoryDirty && codeBuffer.path === "contents.toml"
                        ? t("目录有待同步变更，源码显示上次保存的版本。请先点击“更新目录”。")
                        : t("关键工程文件，保存前执行格式校验。")} />
                  )}
                  <Suspense
                    fallback={
                      <p className="editor-loading">
                        {t("正在加载源码编辑器…")}
                      </p>
                    }
                  >
                    <SourceEditor
                      theme={theme}
                      ref={sourceEditor}
                      modelPool={modelPool}
                      onViewportReady={viewportReady}
                      onScroll={
                        tab === "source"
                          ? (ratio, line) => {
                              const expected = expectedSourceScroll.current;
                              const programmatic =
                                expected != null &&
                                Math.abs(expected - ratio) < 0.004;
                              reportScroll(ratio, "source");
                              // A keyboard caret jump also scrolls Monaco. Keep
                              // the caret's heading until scrolling resumes.
                              if (
                                !programmatic &&
                                Date.now() - sourceCursorMoved.current > 150
                              ) {
                                lastSourceLine.current = {
                                  path: activePath,
                                  line,
                                };
                                follow(line);
                              }
                            }
                          : undefined
                      }
                      mdxEnabled={isMdx || (activePath.endsWith(".toml") && project?.mode === "00" && project.features?.required.some(isMdxFeature))}
                      modules={isMdx||fileKind?.startsWith("mdx-")?modulePaths:undefined} packaged={!standalone}
                      goModule={name=>void openFile(name,{view:"source",split:false})}
                      mdxIssues={diagnostics}
                      diagnostic={group.diagnostic}
                      reveal={headingReveal}
                      findReveal={searchReveal.current}
                      findMatches={
                        tab === "source" ? documentMatches : undefined
                      }
                      path={codeBuffer.path}
                      value={codeBuffer.content}
                      zoom={group.zoom}
                      largeDocument={large}
                      mdkV2Mode={project?.projectId ? project.mode : undefined}
                      resumeCursor={tab === "source" && group.resume?.view === "source" ? group.resume.cursor : undefined}
                      readOnly={
                        readOnly ||
                        editingBlocked ||
                        tab !== "source" ||
                        !buffer ||
                        (directoryDirty && codeBuffer.path === "contents.toml")
                      }
                      onChange={updateContent}
                      onPosition={(line, column, selected) => {
                        if (tab !== "source") return;
                        if (isMdx) setSourceSelected(selected);
                        sourceCursorMoved.current = Date.now();
                        lastSourceLine.current = { path: activePath, line };
                        setCursor({ line, column });
                        follow(line);
                      }}
                    />
                  </Suspense>
                </section>
              </div>
            )}
          {isMdx && (tab==="preview" || (tab==="source"&&showMdxSplit)) ? (
            <div
              className={[
                tab === "source" ? "inline-preview" : "",
                "mdx-page",
                (mdxControl.status?.level ?? 1) >= 3 ? "mdx-page-web" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {(mdxControl.status?.level??1)>=3 ? (
                <div className="mdx-web-stage">
                  <MdxWebRuntime key={mdxControl.status?.key+"-"+mdxControl.status?.level+"-"+mdxControl.session} entry={activePath} buffers={buffers} revision={project?.revision} control={mdxControl}/>
                </div>
              ) : (
                <article className="preview-body document-paper" style={style}>
                  <MdxPreview state={mdxState} file={file} path={activePath} standalone={standalone}
                    interactive={interactiveMdx} onRoot={chooseMdxRoot} findMatches={documentMatches} findHit={find.hit?.path===activePath?find.hit:undefined}
                    heading={previewHeading} fragment={group.linkFragment}
                    sourceLine={tab==="source"?sourceLine:undefined}
                    mermaid={standalone||interpretedFeatures.includes(markdownFeatures.mermaid)}
                    onOpen={openPreviewTarget} onError={message=>notify(message,true)}
                    onSource={openMdxSource}/>
                </article>
              )}
            </div>
          ) : tab === "reader" && project ? (
            <DocumentReader
              zoom={group.zoom}
              interactiveMdx={interactiveMdx}
              onMdxSource={openMdxSource}
              ref={reader}
              file={file}
              revision={project.revision}
              activePath={activePath}
              activeEntryId={group.entryId}
              buffers={buffers}
              projectSettings={settings}
              comic={project.mode === "02"}
              value={reading}
              change={changeReading}
              ask={ask}
              notify={notify}
              heading={previewHeading}
              findHit={find.hit}
              findDocuments={findDocuments}
              resume={group.resume?.view === "reader" ? group.resume : undefined}
              onPosition={(readingPosition) => patch({ readingPosition })}
              onHeading={(path, index) => {
                if (
                  active &&
                  followOutline &&
                  (path !== group.outlinePath || index !== group.activeHeading)
                )
                  patch({ outlinePath: path, activeHeading: index });
              }}
              onScroll={onScroll}
              openFile={openPreviewTarget}
            />
          ) : tab === "settings" ? (
            <ProjectSettings
              value={settings}
              fonts={
                project?.files
                  .filter((item) => item.kind === "resource" && insertionFormat(item.path)?.kind === "font")
                  .map((item) => item.path) ?? []
              }
              busy={busy}
              onPackFont={() => void execute(packProjectFont)}
              formDisabled={!!project?.readonly || !!project?.settings_readonly}
              onChange={(value) => {
                setSettings(value);
                setSettingsDirty(true);
              }}
              onSave={saveDocument}
              onSource={(path) => void openFile(path)}
            />
          ) : paged ? (
            <PagedPreview
              key={activePath + ":" + pageLength}
              ref={pagedPreview}
              className={tab === "source" ? "inline-preview paged-inline" : ""}
              args={previewArgs}
              playbackFile={tab === "write" ? undefined : file}
              findHit={find.hit?.path === activePath ? find.hit : undefined}
              findMatches={documentMatches}
              onFindPage={
                tab === "write" && visualAvailable
                  ? selectEditingPage
                  : undefined
              }
              layout={layout}
              onPage={setPageIndex}
              headings={sourceHeadings}
              showMarkers={showPageMarkers}
              preparing={!cancelled}
              onTogglePreparing={() => setCancelled(!cancelled)}
              editor={
                tab === "write" && layout
                  ? {
                      range: editWindow,
                      content:
                        editWindow && !unsupported
                          ? renderRich(windowText, true)
                          : undefined,
                      activate: activatePage,
                    }
                  : undefined
              }
              initialFragment={group.linkFragment}
              style={style}
              resolveResource={resolveResource}
              onOpen={openPreviewTarget}
              onError={(error) => notify(error, true)}
              onScroll={(ratio, viewport, programmatic) => {
                if (!programmatic) reportScroll(ratio, viewport);
                followViewport(viewport);
              }}
            />
          ) : tab === "preview" &&
            fileKind === "media" &&
            activeFile &&
            project ? (
            <MediaPreview
              file={file}
              current={activeFile}
              data={resourceData}
              files={project.files}
              view={currentMedia && {
                label: previewMediaLabel(currentMedia.kind),
                open: () => void viewMedia(currentMedia),
              }}
              onSelect={(path) => void openFile(path)}
            />
          ) : tab === "preview" && project ? (
            <ReadingPreview
              key={activePath}
              entry={activeEntry}
              reservedSections={reserved.get(activeEntry?.position ?? "")}
              onLayout={viewportReady}
              onInitialPosition={onScroll}
              file={file}
              mode={project.mode}
              standalone={standalone}
              settings={previewSettings}
              style={style}
              onOpen={openPreviewTarget}
              onError={(error) => notify(error, true)}
              initialFragment={group.linkFragment}
              activeDocument={
                isMarkdown && buffer
                  ? { path: buffer.path, markdown: previewMarkdown }
                  : undefined
              }
              heading={previewHeading}
              findHit={find.hit}
              findMatches={documentMatches}
            />
          ) : buffer ? (
            <>
              {inlinePlayback}
              {tab === "write" && (
                <div className="paper-wrapper">
                  {unsupported ? (
                    <article
                      className="document-paper preview-body"
                      tabIndex={0}
                      style={style}
                      ref={previewRef}
                      onClick={(event) =>
                        followPreviewLink(
                          event,
                          activePath,
                          standalone,
                          openPreviewTarget,
                          (error) => notify(error, true),
                        )
                      }
                      dangerouslySetInnerHTML={previewMarkup}
                    />
                  ) : (
                    renderRich(buffer.content, false)
                  )}
                </div>
              )}
              {tab === "source" && splitPreview && isMarkdown && (
                <div
                  className={
                    tab === "source" ? "inline-preview" : "paper-wrapper"
                  }
                >
                  <article
                    className="document-paper preview-body"
                    tabIndex={0}
                    style={style}
                    ref={previewRef}
                    onClick={(event) =>
                      followPreviewLink(
                        event,
                        activePath,
                        standalone,
                        openPreviewTarget,
                        (error) => notify(error, true),
                      )
                    }
                    dangerouslySetInnerHTML={previewMarkup}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="workspace-empty">
              <p>
                {activeEntry
                  ? t("文稿文件缺失：") +
                    activeEntry.path +
                    t(
                      "。请在整体目录中恢复同名文件，或显式删除目录项；不会自动创建空白正文。",
                    )
                  : t("从左侧选择文稿或工程文件。")}
              </p>
            </div>
          )}
        </div>
      </section>
      </MdxEnvironment.Provider>
    );
  },
);
