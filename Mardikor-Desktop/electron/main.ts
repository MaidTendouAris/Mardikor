import {createWebSession,clearMdxStorage,printProjection} from "./mdx-session";
import {LocalTools} from "./mdx-toolchain";
import {checkWorkspace,inspectWorkspace} from "./mdx-workspace";
import type {WebRequest,ToolRequest} from "../shared/mdx-web";
import {webSources} from "./mdx-source";
import {identity,type Identity} from "./mdx-trust";
import type {TrustRequest} from "../shared/mdx-trust";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  protocol,
  screen,
  shell,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import * as mdk from "./mdk";
import { serveMdxFrame } from "./mdx-frame";
import type { DocumentTarget } from "../shared/desktop";
import { mdxFrameUrl } from "../shared/mdx-runtime";
import { MdxNavigationRequired } from "./mdx-import";
import { initEnvelopeCrypto, passwordBytes, probeEnvelope, readBoundedFile } from "./envelope";
import { withAccess, type AccessSession } from "./access-session";
import { createMediaWindowShell, handleVideoFrame, mediaScheme, openMediaWindow, serveArtwork, serveMedia, type MediaWindowShell } from "./media-window";
import { Prelaunch, prelaunchArgument, setLoginStart, supportsLoginStart, type WarmWindow } from "./prelaunch";
import { MediaTrackSession, pendingMediaTrackCleanup } from "./media-tracks";
import { addedFile, BUFFERED_ENTRY_LIMIT, FileSnapshot, type StoreEntry } from "./archive-io";
import { mediaContainerType } from "./media";
import { previewMediaKind, previewMediaMime, standaloneMediaExtensions, standaloneMediaKind, type PlaybackKind } from "../shared/media-viewer";
import { isPlaybackSnapshot } from "../shared/playback";
import { seedArchiveIndex } from "./archive";
import type { ArchiveTask } from "./archive-worker";
import type { ArchiveProgress } from "../shared/archive-operation";
import {
  publishEnvelopeOutput,
  type EnvelopeResult,
  type EnvelopeTask,
} from "./envelope-operations";
import { isMdkeCompression, type AccessChangeResult, type EnvelopeAction } from "../shared/envelopes";
import type { SaveSnapshot } from "../shared/mdk";
import type { InsertionSource } from "./insertion-assets";
import { AppState } from "./state";
import { t, appLocale, resolveAppLocale, setAppLocale } from "../shared/i18n";
import { containsControl, validatePath } from "../shared/schema";
import { isTableLayoutUpdate } from "../shared/table-layout";
import { isDocumentPosition, type DocumentPosition } from "../shared/document-position";
import { insertionFormats, isPackagedResourceDrag } from "../shared/resources";
import { isStandaloneManuscript as isMarkdownFile, isMdxFile, isMdkFile, isSupportedDocument, numberedManuscriptName } from "../shared/workspace";
import * as markdownFile from "./markdown-file";
import { watchProjectFile } from "./project-watch";
import { openPdfPreviewWindow, pdfPreviewScheme } from "./pdf-preview-window";
import { fallbackFontFile, fallbackFontUrl, systemFontName } from "../shared/fonts";
import { listSystemFonts, readSystemFont } from "./system-fonts";
import { resourceName } from "./resource-files";
import { autoUpdater } from "electron-updater";
import { UpdateService } from "./update-service";
import type { UpdateAction } from "../shared/updates";
import type { MdkCommands, DialogKind, Preferences } from "../shared/desktop";

interface PlaybackGrant {
  resource: string;
  kind: PlaybackKind;
  abort: AbortController;
  tracks?: MediaTrackSession;
}
interface DocumentWindow extends WarmWindow {
  readyToShow?: boolean;
  prewarming: boolean;
  rendererReady?: boolean;
  codeReady?: boolean;
  present: () => void;
  recoveryOwner: string;
  dirty: boolean;
  mdxIdentity?:Identity;
  mdxDispose?:()=>Promise<void>|undefined;
  mdxTools?:LocalTools;
  mdxWeb?:ReturnType<typeof createWebSession>;
  mdxTicket?:string;
  mdxEntry?:string;
  activeProject: string;
  mdxRoot?:markdownFile.MdxRoot;
  documentPosition?: DocumentPosition;
  queuedFile?: string;
  queuedFragment?: string;
  queuedTarget?: DocumentTarget;
  approvedFiles: Set<string>;
  revisions: Map<string, string>;
  stopWatching?: () => void;
  stopMdxWatching?:()=>void;
  droppedFiles: Map<string, { sources: InsertionSource[]; expires: number }>;
  publicationOutputs: Map<string, { revision: string | null; expires: number }>;
  pdfPreview?: BrowserWindow;
  pdfPreviewJob?: symbol;
  access?: AccessSession;
  pendingAccess?: AccessSession;
  mediaWindows: Map<string, BrowserWindow>;
  playback: Map<string, PlaybackGrant>;
  bufferedPlayback?: { url: string; revision: string; entry: StoreEntry };
  archiveJob?: Int32Array;
  archiveBackgroundSave?: boolean;
  closeAfterArchive?: boolean;
}
const windows = new Map<number, DocumentWindow>();
const pendingFiles: string[] = [];
let acceptingFiles = false;
let pendingForeground = false;
let prelaunch: Prelaunch<DocumentWindow, MediaWindowShell> | undefined;
const loginLaunch = process.platform === "win32" && process.argv.includes(prelaunchArgument);
let state: AppState;
let updates: UpdateService;
let pendingWindowSize: Parameters<AppState["windowSize"]>[0];
let windowSizeTimer: ReturnType<typeof setTimeout> | undefined;
let envelopeWork: { owner: DocumentWindow; cancel: () => void } | undefined;

function windowAccess(context: DocumentWindow, file: string) {
  return context.access?.file === path.resolve(file) ? context.access : undefined;
}

function recover(context: DocumentWindow, file: string, value?: SaveSnapshot | null) {
  const access = windowAccess(context, file);
  if (!access && value !== null && fs.existsSync(file) && /\.mdk$/i.test(file) &&
    probeEnvelope(file) === "MDKP")
    throw new Error(t("此 MDK 需要访问口令。"));
  return state.recovery(file, value, context.recoveryOwner, access);
}

function envelopeWorker(owner: DocumentWindow, task: EnvelopeTask) {
  if (envelopeWork) throw new Error(t("已有封装任务正在运行。"));
  return new Promise<EnvelopeResult>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "envelope-worker.cjs"), {
      workerData: { task, locale: appLocale() },
    });
    const timer = setTimeout(() => stop(t("封装任务超过 120 秒的处理限额。")), 120_000);
    const finish = () => {
      clearTimeout(timer);
      if (envelopeWork?.cancel === cancel) envelopeWork = undefined;
    };
    function stop(message: string) {
      finish();
      reject(new Error(message));
      void worker.terminate();
    }
    envelopeWork = { owner, cancel: () => stop(t("封装任务已取消。")) };
    worker.once("message", ({ result, error }) => {
      finish();
      if (error) reject(new Error(error));
      else resolve(result);
    });
    worker.once("error", (error) => { finish(); reject(error); });
    worker.once("exit", (code) => {
      if (envelopeWork?.owner === owner && envelopeWork?.cancel === cancel) {
        stop(t("封装任务意外结束（{0}）。", code));
      }
    });
    const cancel = envelopeWork.cancel;
  });
}
function persistWindowSize() {
  clearTimeout(windowSizeTimer);
  if (!pendingWindowSize) return;
  try {
    state.windowSize(pendingWindowSize);
  } catch (error) {
    console.error(t("无法保存窗口尺寸"), error);
  }
  pendingWindowSize = undefined;
}
const updateSaves = new Map<
  string,
  { sender: number; finish: (saved: boolean) => void }
>();
function saveForUpdate(context: DocumentWindow) {
  return new Promise<boolean>((resolve) => {
    const request = randomUUID();
    const timer = setTimeout(() => finish(false), 60000);
    const finish = (saved: boolean) => {
      clearTimeout(timer);
      updateSaves.delete(request);
      resolve(saved);
    };
    updateSaves.set(request, { sender: context.window.webContents.id, finish });
    context.window.webContents.send("app:save-for-update", request);
  });
}
type DiscardedUpdate = {
  context: DocumentWindow;
  draft: ReturnType<AppState["recovery"]>;
};
async function prepareUpdate(discarded: DiscardedUpdate[]) {
  for (const context of windows.values()) {
    if (context.window.isDestroyed() || !context.dirty) continue;
    const { response } = await dialog.showMessageBox(context.window, {
      type: "question",
      title: t("安装更新前处理未保存内容"),
      message: t(
        "{0} 有未保存的更改。",
        path.basename(context.activeProject) || t("当前窗口"),
      ),
      detail: t("安装更新将关闭所有 Mardikor 窗口。"),
      buttons: [t("保存并更新"), t("放弃更改并更新"), t("取消更新")],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 2) return false;
    if (response === 0 && !(await saveForUpdate(context))) return false;
    if (response === 1)
      discarded.push({
        context,
        draft: context.activeProject
          ? recover(context, context.activeProject)
          : null,
      });
    else context.dirty = false;
  }
  const approvedDiscards = new Set(discarded.map((item) => item.context));
  if (
    [...windows.values()].some(
      (context) => context.dirty && !approvedDiscards.has(context),
    )
  )
    return false;
  // Discard only after every window has agreed. Cancelling a later window must
  // preserve earlier windows' dirty flags and recovery drafts.
  for (const { context } of discarded) {
    if (context.activeProject)
      recover(context, context.activeProject, null);
    context.dirty = false;
  }
  return true;
}
function largeArchive(file: string) {
  return (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > BUFFERED_ENTRY_LIMIT;
}
const archiveTasks = new Set<string>(["open", "validate", "saveSnapshot", "copyDraft", "importResource", "export", "exportPlan", "pack", "unpack", "saveMdkPublication", "inspectDeletion", "deleteProjectFiles"] satisfies ArchiveTask[]);

async function runArchiveTask<T>(context: DocumentWindow, task: ArchiveTask, args: unknown[], expected?: string,
  backgroundSave?: { access?: AccessSession }): Promise<T> {
  if (context.archiveJob) throw new Error(t("此窗口已有 MDK 文件操作正在运行。"));
  const progress = new SharedArrayBuffer(4);
  const state = new Int32Array(progress);
  const worker = new Worker(path.join(__dirname, "archive-worker.cjs"), {
    workerData: { task, args, progress, mdxRoot:context.mdxRoot, locale: appLocale(), expected, access: backgroundSave?.access },
  });
  context.archiveJob = state;
  context.archiveBackgroundSave = !!backgroundSave;
  const started = Date.now();
  const notify = (value: ArchiveProgress | null) => {
    if (!backgroundSave && !context.window.isDestroyed()) context.window.webContents.send("app:archive-progress", value);
  };
  try {
    return await new Promise<T>((resolve, reject) => {
      worker.on("message", (message: { progress?: ArchiveProgress; result: T; error?: string; index?: Parameters<typeof seedArchiveIndex>[1] }) => {
        if (message.progress) {
          if (Date.now() - started >= 300) notify(message.progress);
        } else if (message.error !== undefined) reject(new Error(message.error));
        else {
          if (message.index) {
            try { seedArchiveIndex(new FileSnapshot(path.resolve(args[0] as string)), message.index); }
            catch { /* A later operation will recheck a changed or missing source. */ }
          }
          resolve(message.result);
        }
      });
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error(t("MDK 文件操作意外结束。"))));
    });
  } finally {
    context.archiveJob = undefined;
    context.archiveBackgroundSave = undefined;
    notify(null);
    if (context.closeAfterArchive && !context.window.isDestroyed()) {
      context.closeAfterArchive = undefined;
      setImmediate(() => { if (!context.window.isDestroyed()) context.window.close(); });
    }
  }
}

function createHandlers(context: DocumentWindow): MdkCommands {
  const { droppedFiles, publicationOutputs } = context;
  async function extractFiles(
    file: string,
    paths: string[],
    revision: string,
    resourcesOnly: boolean,
  ) {
    const threaded = !windowAccess(context, file) && largeArchive(file);
    const args = [file, paths, revision, resourcesOnly];
    const plan = threaded ? undefined : mdk.prepareMdkResourceExtraction(file, paths, revision, resourcesOnly);
    const filename = threaded ? await runArchiveTask<string | undefined>(context, "extractPlan", args) : plan?.filename;
    const extract = (output: string) => threaded
      ? runArchiveTask<ReturnType<NonNullable<typeof plan>["extract"]>>(context, "extractFiles", [...args, output])
      : plan!.extract(output);
    if (filename) {
      const result = await dialog.showSaveDialog(context.window, {
        title: resourcesOnly ? t("提取资源文件") : t("提取文件"),
        defaultPath: filename,
      });
      return result.canceled || !result.filePath
        ? null
        : extract(result.filePath);
    }
    const result = await dialog.showOpenDialog(context.window, {
      title: resourcesOnly
        ? t("选择资源导出的目标目录")
        : t("选择文件提取的目标目录"),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled || !result.filePaths[0]
      ? null
      : extract(result.filePaths[0]);
  }
  async function exportServices(source?: string,draft?:import("../shared/mdk").SaveSnapshot) {
    const [publication, { publicationRuntime }] = await Promise.all([
      import("./publication"),
      import("./publication-runtime"),
    ]);
    const runtime = publicationRuntime(
      state,
      (file) => {
        const key = path.resolve(file),
          approval = publicationOutputs.get(key);
        publicationOutputs.delete(key);
        if (!approval || approval.expires < Date.now())
          throw new Error(t("请选择 PDF / EPUB 输出文件并确认覆盖。"));
        return approval.revision;
      },
      source
        ? (stage) => {
            if (!context.window.isDestroyed())
              context.window.webContents.send(
                "app:publication-progress",
                source,
                stage,
              );
          }
        : undefined,
      (name) => readSystemFont(context.window.webContents, name),draft,context.mdxRoot,
    );
    return { publication, runtime };
  }
  const handlers: MdkCommands = {
    packFont: async (file, revision) => {
      const source = path.resolve(file);
      if (context.activeProject !== source || !/^[0-9a-f]{64}$/.test(revision))
        throw new mdk.MdkRevisionError();
      const fontsFolder = process.platform === "win32" && process.env.SystemRoot
        ? path.join(process.env.SystemRoot, "Fonts")
        : undefined;
      const selected = await dialog.showOpenDialog(context.window, {
        title: t("打包允许分发的字体文件"),
        defaultPath: fontsFolder,
        filters: [{ name: t("字体文件"), extensions: ["otf", "ttf"] }],
        properties: ["openFile"],
      });
      const filename = selected.filePaths[0];
      if (selected.canceled || !filename || context.window.isDestroyed()) return null;
      const standalone = isMarkdownFile(file);
      const [{ fontMediaType, parsedFont }, publication] = await Promise.all([
        import("./document-font"),
        standalone ? undefined : import("./publication"),
      ]);
      if (context.window.isDestroyed()) return null;
      if (context.activeProject !== source) throw new mdk.MdkRevisionError();
      const name = path.basename(filename).normalize("NFC");
      resourceName(name);
      const bytes = readBoundedFile(filename, BUFFERED_ENTRY_LIMIT);
      fontMediaType(name, bytes);
      parsedFont(bytes);
      if (standalone)
        return markdownFile.packMarkdownFont(file, name, bytes, revision);
      const license = publication?.knownNotoLicense(bytes, path.join(app.getAppPath(), "assets/export"));
      return windowAccess(context, file)
        ? mdk.packMdkFont(file, name, bytes, revision, license)
        : runArchiveTask<ReturnType<typeof mdk.packMdkFont>>(
          context, "packFont", [file, name, bytes, revision, license]);
    },
    readFont: mdk.readMdkFont,
    publicationInfo: async (file) => {
      const { publication, runtime } = await exportServices();
      return publication.publicationInfo(file, runtime);
    },
    configurePublication: async (file, configuration, revision, format) => {
      const name = systemFontName(configuration?.appearance?.font_family);
      const font = name ? { name, bytes: await readSystemFont(context.window.webContents, name) } : undefined;
      const { publication, runtime } = await exportServices();
      return publication.configurePublication(
        file,
        configuration,
        revision,
        runtime,
        format,
        font,
      );
    },
    saveMarkdownCopy: async (source, output, content, cleanManuscript) => {
      if (!/\.md$/i.test(output) || path.resolve(source).toLowerCase() === path.resolve(output).toLowerCase())
        throw new Error("请选择新的 .md 文件。");
      if (isMdxFile(source)) throw new Error(t("此命令仅适用于 Markdown 文稿。"));
      if (cleanManuscript && !isMarkdownFile(source)) mdk.validateCleanMdkManuscript(source, cleanManuscript, content);
      await fs.promises.writeFile(output, content, { flag: "wx", encoding: "utf8" });
    },
    planPublication: async (file, format, presetId, reviewChoice,draft) => {
      const { publication, runtime } = await exportServices(file,draft);
      return publication.planPublication(file, format, runtime, presetId, reviewChoice);
    },
    previewPdf: async (file, fingerprint, presetId, reviewChoice,draft) => {
      if (context.activeProject !== path.resolve(file) || context.pdfPreviewJob)
        throw new Error(t("当前无法打开 PDF 导出预览。"));
      const job = Symbol();
      context.pdfPreviewJob = job;
      try {
        const { publication, runtime } = await exportServices(file,draft);
        if (context.pdfPreviewJob !== job || context.window.isDestroyed()) return;
        const bytes = await publication.previewPdf(file, fingerprint, runtime, presetId, reviewChoice);
        if (context.pdfPreviewJob !== job || context.window.isDestroyed()) {
          bytes.fill(0);
          return;
        }
        context.pdfPreview?.destroy();
        await openPdfPreviewWindow(context.window, file, bytes, (preview) => {
          context.pdfPreview = preview;
          preview.once("closed", () => {
            if (context.pdfPreview === preview) context.pdfPreview = undefined;
          });
        });
      } finally {
        if (context.pdfPreviewJob === job) context.pdfPreviewJob = undefined;
      }
    },
    exportPublication: async (file, output, format, fingerprint, presetId, reviewChoice,draft) => {
      const { publication, runtime } = await exportServices(file,draft);
      return publication.exportPublication(file, output, format, fingerprint, runtime, presetId, reviewChoice);
    },
    create: (file, mode) => mdk.createMdkProject(file, mode, true, t("新建文档")),
    saveMdkPublication: mdk.saveMdkPublication,
    open: mdk.openMdkProject,
    readEntry: mdk.readMdkEntry,
    saveEntry: mdk.saveMdkEntry,
    addEntry: (file, filename, afterId, acknowledgedRevision, action) => {
      if (acknowledgedRevision && action !== "include" && action !== "move")
        throw new Error(t("草稿无效。"));
      return mdk.addMdkEntry(
        file,
        filename,
        afterId,
        acknowledgedRevision,
        undefined,
        numberedManuscriptName,
        acknowledgedRevision ? (action === "move" ? "move" : true) : false,
      );
    },
    addGroup: mdk.addMdkGroup,
    indexFile: mdk.addMdkReference,
    deleteEntry: mdk.deleteMdkEntry,
    inspectDeletion: mdk.inspectProjectDeletion,
    deleteProjectFiles: mdk.deleteProjectFiles,
    renameEntry: mdk.renameMdkEntry,
    reorderEntries: mdk.reorderMdkEntries,
    splitEntry: mdk.splitMdkEntry,
    importResource: mdk.importMdkResource,
    importMarkdown: async (file, revision) => {
      const source = path.resolve(file);
      if (context.activeProject !== source || !/^[a-f0-9]{64}$/.test(revision))
        throw new mdk.MdkRevisionError();
      const result = await dialog.showOpenDialog(context.window, {
        title: t("导入 Markdown"),
        properties: ["openFile", "multiSelections"],
        filters: [
          {
            name: t("Markdown 文件"),
            extensions:
              mdk.readMdkMode(file) === "00" ? ["md", "markdown", "mdx"] : ["md", "markdown"],
          },
        ],
      });
      if (result.canceled || !result.filePaths.length || context.window.isDestroyed()) return null;
      if (context.activeProject !== source) throw new mdk.MdkRevisionError();
      let options: Parameters<typeof mdk.importMdkMarkdown>[3];
      if (result.filePaths.some(isMdxFile)) {
        const navigation: Record<string, string[]> = {};
        const inspect = (only: boolean, move = false) =>
          mdk.inspectMdxImport(file, result.filePaths, revision, only, move, navigation);
        let plan,
          sourceOnly = false;
        try {
          for (;;) {
            try {
              plan = inspect(false);
              break;
            } catch (error) {
              if (!(error instanceof MdxNavigationRequired)) throw error;
              const choice = await dialog.showMessageBox(context.window, {
                type: "question",
                message: t("链接指向尚未纳入的本地文稿"),
                detail: [error.file, ...error.targets].join("\n"),
                buttons: [t("纳入工程"), t("仅导入源码，稍后修复引用"), t("取消")],
                defaultId: 2,
                cancelId: 2,
              });
              if (choice.response === 2 || context.activeProject !== source) return null;
              if (choice.response === 1) {
                sourceOnly = true;
                plan = inspect(true);
                break;
              }
              (navigation[error.file] ??= []).push(...error.targets);
            }
          }
        } catch (error) {
          if (mdk.readMdkMode(file) !== "00") throw error;
          const confirm = await dialog.showMessageBox(context.window, {
            type: "warning",
            message: String(error),
            buttons: [t("仅导入源码，稍后修复引用"), t("取消")],
            defaultId: 1,
            cancelId: 1,
          });
          if (confirm.response !== 0) return null;
          sourceOnly = true;
          plan = inspect(true);
        }
        let moveAttachments = false;
        if (plan.affected.length) {
          const choice = await dialog.showMessageBox(context.window, {
            type: "question",
            message: t("MDX 附件将作为正文检查"),
            detail: plan.affected.join("\n"),
            buttons: [t("纳入工程"), t("移到附件区并更新链接"), t("取消")],
            defaultId: 2,
            cancelId: 2,
          });
          if (choice.response === 2 || context.activeProject !== source) return null;
          moveAttachments = choice.response === 1;
          if (moveAttachments) plan = inspect(sourceOnly, true);
        }
        const confirm = await dialog.showMessageBox(context.window, {
          type: "question",
          message: t("MDX 导入清单"),
          detail: plan.report.join("\n"),
          buttons: [t("导入并加入目录"), t("作为片段导入"), t("取消")],
          defaultId: 0,
          cancelId: 2,
        });
        if (confirm.response === 2 || context.activeProject !== source) return null;
        options = {
          fragments: confirm.response === 1,
          fingerprint: plan.fingerprint,
          sourceOnly,
          moveAttachments,
          navigation,
        };
      }
      if (windowAccess(context, source))
        return mdk.importMdkMarkdown(file, result.filePaths, revision, options);
      return runArchiveTask<ReturnType<typeof mdk.importMdkMarkdown>>(context, "importMarkdown", [
        file,
        result.filePaths,
        revision,
        options,
      ]);
    },
    createResourceFolder: mdk.createMdkResourceFolder,
    renameResource: mdk.renameMdkResource,
    deleteResource: mdk.deleteMdkResource,
    importResourcesTo: async (file, folder, mode, revision) => {
      if (mode !== "files" && mode !== "folders")
        throw new Error(t("文件对话框参数无效。"));
      const result = await dialog.showOpenDialog(context.window, {
        title: mode === "files" ? t("导入资源文件") : t("导入资源文件夹"),
        properties: [
          mode === "files" ? "openFile" : "openDirectory",
          "multiSelections",
        ],
      });
      if (result.canceled || !result.filePaths.length) return null;
      if (!windowAccess(context, file))
        return runArchiveTask<ReturnType<typeof mdk.importMdkResourceBatch>>(context, "importResourcesTo", [file, folder, result.filePaths, revision]);
      return mdk.importMdkResourceBatch(
        file,
        folder,
        result.filePaths,
        revision,
      );
    },
    extractResources: (file, paths, revision) =>
      extractFiles(file, paths, revision, true),
    extractProjectFiles: (file, paths, revision) =>
      extractFiles(file, paths, revision, false),
    insertResources: (file, source, insertion) => {
      if (typeof source !== "string") {
        const project = path.resolve(file);
        if (isMarkdownFile(project) || context.activeProject !== project || path.resolve(source.project) !== project)
          throw new Error(t("只能引用当前工程中的资源文件。"));
        const reference = { archivePath: source.path };
        if (!windowAccess(context, project) && largeArchive(project))
          return runArchiveTask<ReturnType<typeof mdk.insertMdkResources>>(context, "insertResources", [file, reference, insertion]);
        return mdk.insertMdkResources(file, reference, insertion);
      }
      const files = droppedFiles.get(source);
      droppedFiles.delete(source);
      if (!files || files.expires < Date.now())
        throw new Error(t("拖入文件授权已失效，请重新拖入。"));
      if (isMarkdownFile(file)) return markdownFile.insertMarkdownResources(file, files.sources, insertion);
      if (!windowAccess(context, file) && (largeArchive(file) || files.sources.some((source) => typeof source === "string" && largeArchive(source))))
        return runArchiveTask<ReturnType<typeof mdk.insertMdkResources>>(context, "insertResources", [file, files.sources, insertion]);
      return mdk.insertMdkResources(file, files.sources, insertion);
    },
    async selectMdxRoot(file) {
      if (context.activeProject !== path.resolve(file) || !isMdxFile(file))
        throw new Error(t("文件链接无效。"));
      const result = await dialog.showOpenDialog(context.window, {
        title: t("指定文档根目录"),
        properties: ["openDirectory"],
        defaultPath: path.dirname(file),
      });
      if (result.canceled || !result.filePaths[0] || context.activeProject !== path.resolve(file))
        return null;
      const grant = markdownFile.grantMdxRoot(file, result.filePaths[0]);
      const project = markdownFile.withMdxRoot(grant, () => markdownFile.openMarkdownFile(file));
      mdxReset(context,true);
      context.mdxRoot = grant;
      return project;
    },
    mdxChanges:mdk.mdxChanges,
    convertMdx: mdk.convertMdx,
    readMdxModule: (file,name) => {
      if(context.activeProject!==path.resolve(file))throw new Error(t("文件链接无效。"));
      return isMdxFile(file)?markdownFile.readMdxModule(file,name):mdk.readMdkModule(file,name);
    },
    listMdxFragments: (file,name) => {
      if(context.activeProject!==path.resolve(file)||!isMdxFile(file))throw new Error(t("文件链接无效。"));
      return markdownFile.listMdxFragments(file,name);
    },
    readText: mdk.readMdkTextFile,
    readDocuments: mdk.readMdkDocuments,
    saveText: mdk.saveMdkTextFile,
    addPublicationPreset: mdk.addPublicationPreset,
    updateSettings: mdk.updateMdkSettings,
    export: mdk.exportMdk,
    exportPlan: mdk.planMdkExport,
    saveSnapshot: mdk.saveMdkSnapshot,
    inspectMdxCopy: markdownFile.inspectMdxCopy,
    copyDraft: mdk.copyMdkDraft,
    readingUnits: mdk.readMdkReadingUnits,
    validate: mdk.validateMdk,
    readMode: mdk.readMdkMode,
    readResource: mdk.readMdkResource,
    setMode: mdk.setMdkMode,
    checkPackDirectory: mdk.checkMdkDirectory,
    pack: mdk.packMdk,
    unpack: mdk.unpackMdk,
  };
  return handlers;
}
const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
const rendererFile = path.join(__dirname, "../dist/index.html");
protocol.registerSchemesAsPrivileged([
  {scheme:"mdx-web",privileges:{secure:true,standard:true,corsEnabled:true,supportFetchAPI:true,stream:true}},
  {scheme:"mdx-view",privileges:{standard:true,secure:true}},
  {
    scheme: "mardikor-export",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: mediaScheme,
    privileges: { standard: true, secure: true, stream: true, corsEnabled: true, supportFetchAPI: true },
  },
  {
    scheme: pdfPreviewScheme,
    privileges: { standard: true, secure: true, stream: true, corsEnabled: true, supportFetchAPI: true },
  },
]);
if (process.env.MARDIKOR_USER_DATA)
  app.setPath("userData", process.env.MARDIKOR_USER_DATA);

function verifySender(
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
) {
  const frame = event.senderFrame;
  const context = windows.get(event.sender.id);
  if (
    !context ||
    event.sender !== context.window.webContents ||
    frame !== event.sender.mainFrame
  )
    throw new Error(t("不受信任的 IPC 来源。"));
  const url = frame?.url ?? "";
  if (!isRendererUrl(url))
    throw new Error(t("IPC 页面来源无效。"));
  return context;
}
function isRendererUrl(url: string) {
  return !!url && (devUrl
    ? new URL(url).origin === new URL(devUrl).origin
    : url.split(/[?#]/)[0] === pathToFileURL(rendererFile).href);
}
function assertApproved(
  context: DocumentWindow,
  file: unknown,
): asserts file is string {
  if (
    typeof file !== "string" ||
    !context.approvedFiles.has(path.resolve(file))
  )
    throw new Error(t("请通过文件对话框选择此路径。"));
}
function watchMdxDependencies(
  context: DocumentWindow,
  source: string,
  revisions: Record<string, string>,
) {
  context.stopMdxWatching?.();
  const stops: (() => void)[] = [];
  const grant = context.mdxRoot;
  for (const [relative, expected] of Object.entries(revisions)) {
    try {
      const target = markdownFile.withMdxRoot(grant, () =>
        markdownFile.resolveLocalMarkdownPath(source, relative),
      );
      const changed = () => {
        if (
          context.window.isDestroyed() ||
          context.activeProject !== source ||
          context.mdxRoot !== grant
        )
          return;
        let revision: string | null = null;
        try {
          revision = markdownFile.withMdxRoot(
            grant,
            () => markdownFile.readMarkdownFile(source, relative).revision,
          );
        } catch {
          /* Deleted or no longer authorized. */
        }
        if (revision !== expected)
          context.window.webContents.send(
            "app:project-changed",
            source,
            revision ? "mdx:" + relative + ":" + revision : null,
          );
      };
      fs.watchFile(target, { interval: 650, persistent: false }, changed);
      stops.push(() => fs.unwatchFile(target, changed));
    } catch {
      /* Never watch a path that no longer passes the root checks. */
    }
  }
  context.stopMdxWatching = () => stops.forEach((stop) => stop());
}
function watchActiveProject(context: DocumentWindow, source: string) {
  if (context.activeProject !== source) {
    persistDocumentPosition(context);
    closeProjectViewers(context);
    context.stopWatching?.();
    context.stopMdxWatching?.();
    if(context.activeProject)mdxReset(context,true);
    context.activeProject = source;
    let reportedRevision: string | null | undefined;
    context.stopWatching = watchProjectFile(source, (revision) => {
      if (context.window.isDestroyed() || context.activeProject !== source)
        return;
      const changed = context.revisions.get(source) !== revision;
      if (reportedRevision === (changed ? revision : undefined)) return;
      reportedRevision = changed ? revision : undefined;
      if(changed&&context.mdxIdentity){
        try{state.mdxTrust.status(context.recoveryOwner,inspectMdx(context,false))}catch{state.mdxTrust.revoke(context.mdxIdentity.key)}
        mdxReset(context);
      }
      context.window.webContents.send("app:project-changed", source, revision);
    });
  }
  context.window.setTitle(`${path.basename(source)} - Mardikor`);
}
function persistDocumentPosition(context: DocumentWindow) {
  const { activeProject, documentPosition } = context;
  context.documentPosition = undefined;
  if (activeProject && documentPosition) {
    try {
      state.documentPosition(activeProject, documentPosition);
    } catch (error) {
      console.error(error);
    }
  }
}
function closeProjectViewers(context: DocumentWindow) {
  context.pdfPreviewJob = undefined;
  context.pdfPreview?.destroy();
  for (const window of context.mediaWindows.values()) window.destroy();
  for (const grant of context.playback.values()) grant.abort.abort();
  context.playback.clear();
  context.bufferedPlayback = undefined;
}

function servePreviewPlayback(context: DocumentWindow, request: Request) {
  if (request.url === fallbackFontUrl) {
    const data = fs.readFileSync(path.join(app.getAppPath(), "assets/export", fallbackFontFile));
    return serveMedia(request, { header: { size: data.length }, data }, "font/otf");
  }
  const baseUrl = request.url.split("/audio/", 1)[0].replace(/\/cover$/, "");
  const grant = context.playback.get(baseUrl);
  const project = context.activeProject;
  if (!grant || !project) return new Response(null, { status: 404 });
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405 });
  try {
    if (request.url === baseUrl + "/cover" && grant.kind === "audio")
      return serveArtwork(request, playbackTracks(context, baseUrl, "audio"), grant.abort.signal);
    if (request.url !== baseUrl) {
      const variant = grant.tracks?.variant(request.url);
      return variant ? serveMedia(request, variant.entry, variant.mime, grant.abort.signal)
        : new Response(null, { status: 404 });
    }
    const entry = playbackEntry(context, project, grant.resource, baseUrl);
    const mime = mediaContainerType(entry.prefix(128 * 1024), previewMediaMime(grant.resource));
    if (!mime || previewMediaKind(mime) !== grant.kind)
      return new Response(null, { status: 415 });
    return serveMedia(request, entry, mime, grant.abort.signal);
  } catch {
    return new Response(null, { status: 404 });
  }
}
function playbackEntry(context: DocumentWindow, project: string, resource: string, url: string) {
  if (isMarkdownFile(project))
    return addedFile(resource, markdownFile.resolveLocalMarkdownPath(project, resource));
  const revision = new FileSnapshot(project).key;
  const cached = context.bufferedPlayback;
  if (cached?.url === url && cached.revision === revision) return cached.entry;
  const entry = withAccess(windowAccess(context, project), () => mdk.mdkAttachment(project, resource));
  if (Buffer.isBuffer(entry.data)) context.bufferedPlayback = { url, revision, entry };
  return entry;
}

function playbackTracks(context: DocumentWindow, url: unknown, kind?: PlaybackKind) {
  const grant = typeof url === "string" ? context.playback.get(url) : undefined;
  const project = context.activeProject;
  if (typeof url !== "string" || !grant || (kind && grant.kind !== kind) || !project)
    throw new Error(t("媒体预览参数无效。"));
  if (!grant.tracks) {
    const entry = playbackEntry(context, project, grant.resource, url);
    grant.tracks = new MediaTrackSession(() => entry, url, grant.kind, grant.abort.signal, !!windowAccess(context, project));
  }
  return grant.tracks;
}
const counts: Record<keyof MdkCommands, [number, number]> = {
  packFont: [2, 2],
  readFont: [2, 2],
  publicationInfo: [1, 1],
  configurePublication: [3, 4],
  saveMdkPublication: [3, 3],
  saveMarkdownCopy: [3, 4],
  planPublication: [2, 5],
  previewPdf: [2, 5],
  exportPublication: [4, 7],
  create: [2, 2],
  open: [1, 1],
  readEntry: [2, 2],
  saveEntry: [3, 3],
  addEntry: [2, 5],
  addGroup: [2, 3],
  indexFile: [2, 2],
  deleteEntry: [2, 2],
  inspectDeletion: [3, 3],
  deleteProjectFiles: [3, 3],
  renameEntry: [3, 3],
  reorderEntries: [2, 2],
  splitEntry: [2, 2],
  importResource: [3, 3],
  importMarkdown: [2, 2],
  createResourceFolder: [4, 4],
  renameResource: [4, 4],
  deleteResource: [3, 3],
  importResourcesTo: [4, 4],
  extractResources: [3, 3],
  extractProjectFiles: [3, 3],
  insertResources: [3, 3],
  selectMdxRoot:[1,1],
  convertMdx: [2,3],
  mdxChanges:[5,5],
  readMdxModule:[2,2],
  listMdxFragments:[2,2],
  readText: [2, 2],
  readDocuments: [2, 2],
  saveText: [3, 3],
  addPublicationPreset: [3, 3],
  updateSettings: [2, 2],
  export: [2, 5],
  exportPlan: [1, 3],
  saveSnapshot: [2, 2],
  inspectMdxCopy: [4, 4],
  copyDraft: [3, 3],
  readingUnits: [1, 1],
  validate: [1, 2],
  readMode: [1, 1],
  readResource: [2, 2],
  setMode: [2, 2],
  checkPackDirectory: [1, 1],
  pack: [2, 2],
  unpack: [2, 2],
};
function registerDroppedFiles(context: DocumentWindow, paths: unknown) {
  const { droppedFiles } = context;
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 16 ||
    paths.some(
      (p) => typeof p !== "string" || !path.isAbsolute(p) || p.length > 32768,
    )
  )
    throw new Error(t("拖入文件无效，一次最多 16 个文件。"));
  return registerInsertionSources(droppedFiles, paths);
}
function registerInsertionSources(
  droppedFiles: DocumentWindow["droppedFiles"],
  sources: InsertionSource[],
) {
  for (const [key, value] of droppedFiles)
    if (value.expires < Date.now()) droppedFiles.delete(key);
  if (droppedFiles.size >= 32) throw new Error(t("请完成当前资源操作后重试。"));
  const token = randomUUID();
  droppedFiles.set(token, { sources, expires: Date.now() + 60000 });
  setTimeout(() => droppedFiles.delete(token), 60000).unref();
  return {
    token,
    names: sources.map((source) =>
      typeof source === "string" ? path.basename(source) : source.name,
    ),
  };
}
function mdxReset(context:DocumentWindow,release=false){
  const cleanup=context.mdxDispose?.();
  context.mdxDispose=undefined;
  context.mdxTools?.dispose();
  context.mdxTools=undefined;
  if(release){
    state.mdxTrust.release(context.recoveryOwner);
    context.mdxIdentity=undefined;
  }
  if(!context.window.isDestroyed())context.window.webContents.send("app:mdx-reset");
  return cleanup;
}
function inspectMdx(context:DocumentWindow,checkRevision=true){
  const file=context.activeProject;
  if(!file)throw Error("没有打开的 MDX 工程");
  const revision=checkRevision?context.revisions.get(file):undefined;
  if(isMdxFile(file)){
    const current=identity(context.mdxRoot?.directory??path.dirname(file));
    const project=markdownFile.withMdxRoot(context.mdxRoot,()=>markdownFile.openMarkdownFile(file));
    if(revision&&project.revision!==revision)throw new mdk.MdkRevisionError();
    current.modules=project.files.filter(f=>f.is_text).map(f=>f.path);
    try {
      const {dependencies,info}=inspectWorkspace(current.root);
      current.packages=[...info.plugins,...dependencies];
    } catch {current.packages=["无法读取本地工具链配置"]}
    return current;
  }
  return withAccess(windowAccess(context,file),()=>mdk.mdxArchive(file,revision).current);
}
function registerIpc() {
  function localTools(context:DocumentWindow,grant:import("../shared/mdx-trust").TrustStatus){
    checkWorkspace(grant);
    if(context.mdxIdentity?.key!==grant.key||!isMdxFile(context.activeProject))throw Error("工作区已改变");
    if(context.mdxTools&&context.mdxTools.grant.key!==grant.key)throw Error("请重新授权工作区");
    return context.mdxTools??=new LocalTools(context.window,grant,app.getPath("userData"));
  }
  ipcMain.handle("app:mdx-tools",async(event,request:ToolRequest)=>{
    const context=verifySender(event);
    if(request.action==="stop"&&context.mdxTools){
      context.mdxTools.stop();
      return context.mdxTools.status();
    }
    if(request.action==="monitor"&&context.mdxTools)return context.mdxTools.status();
    const grant=state.mdxTrust.status(context.recoveryOwner,inspectMdx(context));
    const tools=localTools(context,grant);
    if(request.action==="start")await tools.start(request.script,request.port,request.manifest);
    return tools.status(request.action==="info");
  });
  ipcMain.handle("app:mdx-web",async(event,request:WebRequest)=>{
    const context=verifySender(event);
    const file=context.activeProject;
    const owner=context.recoveryOwner;
    if(request.action==="stop"){
      if(!request.ticket||context.mdxTicket===request.ticket){
        context.mdxTools?.cancelBuild();
        await context.mdxDispose?.();
      }
      return {};
    }
    if(request.action==="metrics")return context.mdxWeb?.metrics()??{};
    if(request.action==="focus"){context.mdxWeb?.focus();return {};}
    if(request.action==="bounds"){context.mdxWeb?.setBounds(request.bounds);return {};}
    if(request.action==="mode"){context.mdxWeb?.setMode(request.mode,request.bounds);return context.mdxWeb?.metrics()??{};}
    const grant=state.mdxTrust.status(owner,inspectMdx(context));
    if(request.action==="clear"){
      await context.mdxDispose?.();
      await clearMdxStorage(grant.key);
      return {};
    }
    if(request.action==="print"){
      const target=path.resolve(request.output);
      const approval=context.publicationOutputs.get(target);
      context.publicationOutputs.delete(target);
      if(!approval||approval.expires<Date.now()||!/\.pdf$/i.test(target)||grant.level<2||!grant.modules.includes(request.entry))throw Error("请先授权并选择 PDF 文件");
      let timer:NodeJS.Timeout|undefined;
      try{
        const print=grant.level===2?printProjection(context.window,request.entry):context.mdxEntry===request.entry?context.mdxWeb?.print():undefined;
        if(!print)throw Error("请先启动当前文稿");
        const bytes=await Promise.race([print,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("等待预览就绪超时")),grant.timeout*1000)})]);
        if(context.activeProject!==file||state.mdxTrust.status(owner,inspectMdx(context)).level!==grant.level)throw Error("工程授权已改变");
        const {checkSnapshotPdf}=await import("./publication");
        checkSnapshotPdf(bytes);
        mdk.publishVerifiedFile(target,bytes,()=>true,{overwrite:approval.revision!==null,expectedRevision:approval.revision??undefined});
      }finally{clearTimeout(timer)}
      return {message:"已保存当前文稿运行态 PDF"};
    }
    if(request.action!=="preview"||grant.level<3||!grant.modules.includes(request.entry))throw Error("需要 L3 授权");
    const onFailure=(reason:string)=>{
      if(context.activeProject!==file)return;
      state.mdxTrust.revoke(grant.key);
      for(const w of windows.values())if(w===context||w.mdxIdentity?.key===grant.key)mdxReset(w);
      if(!context.window.isDestroyed()&&reason!=="已关闭 Web 预览")void dialog.showMessageBox(context.window,{type:"warning",message:"已回退至 L1",detail:reason});
    };
    try{
      context.mdxTicket=request.ticket;
      const input=markdownFile.withMdxRoot(context.mdxRoot,()=>withAccess(windowAccess(context,file),()=>webSources(file,context.revisions.get(file)!,request.entry,request.buffers,grant)));
      const web=context.mdxWeb??=createWebSession(context.window,grant,onFailure);
      context.mdxTicket=request.ticket;context.mdxEntry=request.entry;
      context.mdxDispose=()=>{
        context.mdxDispose=undefined;context.mdxWeb=undefined;context.mdxTicket=undefined;context.mdxEntry=undefined;
        return web.shutdown();
      };
      const local=grant.level===4?localTools(context,grant):undefined;
      await web.preview(input,local?()=>local.compile(input,request.manifest??""):undefined,{mode:request.mode,bounds:request.bounds});
      return web.metrics();
    }catch(e){
      if(context.mdxTicket===request.ticket||context.mdxWeb&&!context.mdxTicket)onFailure(String(e));
      throw e;
    }
  });
  ipcMain.handle("app:mdx-trust",(event,request:TrustRequest)=>{
    const context=verifySender(event);
    const trust=state.mdxTrust;
    if(request.action==="list")return {records:trust.list()};
    if(request.action==="revoke"){
      trust.revoke(request.key);
      for(const w of windows.values())if(w.mdxIdentity?.key===request.key)mdxReset(w);
      return {records:trust.list()};
    }
    if(!context.activeProject&&request.action==="status")return {};
    const current=inspectMdx(context,request.action==="grant");
    const owner=context.recoveryOwner;
    context.mdxIdentity=current;
    if(request.action==="grant"){
      if(current.key!==request.key||current.digest!==request.digest)throw new mdk.MdkRevisionError();
      const status=trust.grant(owner,current,request.grant,request.remember);
      for(const w of windows.values())if(w.mdxIdentity?.key===current.key)mdxReset(w);
      return {status};
    }
    const status=trust.status(owner,current);
    if(!current.directory&&context.revisions.get(context.activeProject)!==mdk.fileRevision(context.activeProject))status.level=1;
    return {status};
  });
  ipcMain.handle("app:cancel-archive", (event) => {
    const context = verifySender(event);
    if (context.archiveJob && !context.archiveBackgroundSave)
      Atomics.compareExchange(context.archiveJob, 0, 0, 1);
  });
  ipcMain.handle("app:update", async (event, action: UpdateAction) => {
    verifySender(event);
    if (action === "status") return updates.status();
    if (action === "check") return updates.check();
    if (action === "download") return updates.download();
    if (action === "cancel-download") return updates.cancelDownload();
    if (action === "install") {
      const discarded: DiscardedUpdate[] = [];
      const result = await updates.install(() => prepareUpdate(discarded));
      if (result.phase === "downloaded")
        for (const { context, draft } of discarded) {
          if (context.window.isDestroyed()) continue;
          context.dirty = true;
          if (draft && context.activeProject)
            recover(context, context.activeProject, draft);
        }
      return result;
    }
    throw new Error(t("更新操作无效。"));
  });
  ipcMain.on("app:saved-for-update", (event, request, success) => {
    verifySender(event);
    const pending = updateSaves.get(request);
    if (pending?.sender === event.sender.id) pending.finish(success === true);
  });
  ipcMain.handle("app:register-drop", (event, paths) => {
    const context = verifySender(event);
    return registerDroppedFiles(context, paths);
  });
  ipcMain.handle("app:pick-document-resources", async (event) => {
    const context = verifySender(event);
    const result = await dialog.showOpenDialog(context.window, {
      title: t("插入本地资源"),
      properties: ["openFile", "multiSelections"],
      filters: isMarkdownFile(context.activeProject) ? [
        {
          name: t("支持的图片、音视频及 PDF"),
          extensions: Object.keys(insertionFormats).filter((extension) => insertionFormats[extension].kind !== "font"),
        },
      ] : undefined,
    });
    return result.canceled || !result.filePaths.length
      ? null
      : registerDroppedFiles(context, result.filePaths);
  });
  ipcMain.handle("app:paste-document-image", (event, bytes, mime) => {
    const { droppedFiles } = verifySender(event);
    if (
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > 16 * 1024 * 1024
    )
      throw new Error(t("剪贴板图片为空或超过 16 MiB。"));
    const extension = Object.keys(insertionFormats).find(
      (key) =>
        insertionFormats[key].kind === "image" &&
        insertionFormats[key].mime === mime,
    );
    if (!extension) throw new Error(t("不支持此剪贴板图片格式。"));
    for (const [token, pending] of droppedFiles)
      if (typeof pending.sources[0] !== "string") droppedFiles.delete(token);
    return registerInsertionSources(droppedFiles, [
      {
        name: t("剪贴板图片.") + extension,
        bytes: Buffer.from(bytes),
      },
    ]);
  });
  ipcMain.handle("app:edit", (event, action, text) => {
    verifySender(event);
    if (action === "copy-text") {
      if (typeof text !== "string" || text.length > 16 * 1024 * 1024)
        throw new Error(t("复制内容无效或过大。"));
      clipboard.writeText(text);
      return;
    }
    if (action === "copy") event.sender.copy();
    else if (action === "cut") event.sender.cut();
    else if (action === "paste") event.sender.paste();
    else if (action === "paste-text") event.sender.pasteAndMatchStyle();
    else if (action === "select-all") event.sender.selectAll();
    else throw new Error(t("编辑命令无效。"));
  });
  ipcMain.handle("app:recovery", (event, file, value) => {
    const context = verifySender(event);
    assertApproved(context, file);
    if (
      value !== undefined &&
      value !== null &&
      (!value ||
        typeof value !== "object" ||
        typeof value.revision !== "string")
    )
      throw new Error(t("恢复草稿参数无效。"));
    const recovery = recover(context, file, value);
    return value === undefined ? recovery : null;
  });
  ipcMain.handle("app:inspect-envelope", (event, file) => {
    const context = verifySender(event);
    assertApproved(context, file);
    return probeEnvelope(file)
      ? envelopeWorker(context, { kind: "inspect", file: path.resolve(file) })
      : { kind: "plain" };
  });
  ipcMain.handle("app:cancel-envelope", (event) => {
    const context = verifySender(event);
    if (envelopeWork?.owner === context) envelopeWork.cancel();
  });
  ipcMain.handle("app:lock-envelope", async(event, file) => {
    const context = verifySender(event);
    if (typeof file !== "string" || context.activeProject !== path.resolve(file) ||
      !context.access || context.dirty)
      throw new Error(t("请先保存未完成的更改，再锁定工程。"));
    const cleanup=mdxReset(context,true);
    context.mdxRoot=undefined;
    context.access.key.fill(0);
    context.access = undefined;
    closeProjectViewers(context);
    context.stopWatching?.();
    context.stopMdxWatching?.();
    context.stopWatching = undefined;
    persistDocumentPosition(context);
    context.activeProject = "";
    context.revisions.delete(path.resolve(file));
    context.window.setTitle("Mardikor");
    await cleanup;
  });
  ipcMain.handle("app:envelope", async (event, file, action: EnvelopeAction) => {
    const context = verifySender(event);
    assertApproved(context, file);
    file = path.resolve(file);
    if (!action || !["unlock", "set-access", "pack", "extract", "rekey"].includes(action.kind))
      throw new Error(t("封装操作参数无效。"));
    if (action.passphrase !== undefined && !(action.kind === "set-access" && action.passphrase === null))
      passwordBytes(action.passphrase).fill(0);
    if (action.kind === "rekey" && action.nextPassphrase !== undefined)
      passwordBytes(action.nextPassphrase).fill(0);
    const access = windowAccess(context, file);
    if (action.kind === "unlock") {
      if (typeof action.passphrase !== "string") throw new Error(t("此 MDK 需要访问口令。"));
      const value = await envelopeWorker(context, { kind: "unlock", file, passphrase: action.passphrase });
      if (!("access" in value) || !value.access) throw new Error(t("封装操作参数无效。"));
      try {
        await initEnvelopeCrypto();
        if (context.window.isDestroyed()) return;
        context.pendingAccess?.key.fill(0);
        context.pendingAccess = { ...value.access, file };
        return;
      } finally {
        if (context.pendingAccess?.key !== value.access.key) value.access.key.fill(0);
      }
    }
    if (action.kind === "set-access") {
      if (action.passphrase === undefined || !action.snapshot || !/\.mdk$/i.test(file))
        throw new Error(t("封装操作参数无效。"));
      const assertActive = () => {
        if (context.window.isDestroyed() || context.activeProject !== file ||
          state.hasOtherRecovery(file, context.recoveryOwner, access) ||
          [...windows.values()].some((other) => other !== context && other.activeProject === file))
          throw new Error(t("请先处理此工程的其他恢复草稿并关闭其他窗口。"));
      };
      assertActive();
      const revision = context.revisions.get(file);
      if (!revision || action.snapshot.revision !== revision) throw new mdk.MdkRevisionError();
      const value = await envelopeWorker(context, {
        kind: "set-access", file, passphrase: action.passphrase, access, revision, snapshot: action.snapshot,
      });
      if (!("bytes" in value)) throw new Error(t("封装操作参数无效。"));
      let adopted = false;
      try {
        await initEnvelopeCrypto();
        assertActive();
        if (!value.project) throw new Error(t("封装操作参数无效。"));
        const updated = publishEnvelopeOutput(file, file, value, true);
        let recoveryWarning: string | undefined;
        try {
          state.recovery(file, null, context.recoveryOwner, access);
        } catch (error) {
          recoveryWarning = t("旧恢复草稿清理失败：{0}", String(error));
        }
        context.access?.key.fill(0);
        mdxReset(context,true);
        context.access = value.access && { ...value.access, file };
        adopted = true;
        context.revisions.set(file, updated);
        return {
          project: { ...value.project, revision: updated, protected: Boolean(value.access) },
          recoveryWarning,
        } satisfies AccessChangeResult;
      } finally {
        if (!adopted) { value.access?.key.fill(0); value.bytes.fill(0); }
      }
    }
    assertApproved(context, action.output);
    if (!(action.kind === "extract" ? /\.mdk$/i : /\.mdke$/i).test(action.output))
      throw new Error(t("封装输出的文件扩展名无效。"));
    if (action.kind === "pack" && action.compression !== undefined && !isMdkeCompression(action.compression))
      throw new Error(t("MDKE 压缩配置无效。"));
    const task: EnvelopeTask = action.kind === "pack"
      ? { kind: "pack", file, passphrase: action.passphrase, access, allowOverlap: action.allowOverlap === true, compression: action.compression }
      : { kind: action.kind, file, passphrase: action.passphrase, nextPassphrase: action.kind === "rekey" ? action.nextPassphrase : undefined };
    const value = await envelopeWorker(context, task);
    if ("overlap" in value) return value;
    if (!("bytes" in value)) throw new Error(t("封装操作参数无效。"));
    if (context.window.isDestroyed()) {
      value.bytes.fill(0);
      return;
    }
    publishEnvelopeOutput(file, path.resolve(action.output), value);
    return value.report;
  });
  ipcMain.handle("app:open-url", (event, url) => {
    verifySender(event);
    if (
      typeof url !== "string" ||
      url.length > 8192 ||
      !/^https?:\/\/|^mailto:/i.test(url) ||
      containsControl(url)
    )
      throw new Error(t("禁止的导航协议。"));
    return shell.openExternal(url);
  });
  ipcMain.handle("app:open-document-window", (event, target: DocumentTarget) => {
    const context = verifySender(event);
    const file = context.activeProject;
    // Links inside an MDK resolve in its existing workspace, never against the host directory.
    if (!isMarkdownFile(file)) throw new Error(t("此窗口不能打开本地文件链接。"));
    if (typeof target?.path !== "string" || target.path.length > 4096)
      throw new Error(t("文件链接无效。"));
    const { path: name, line, column, fragment } = target;
    validatePath(name);
    if ((fragment !== undefined && (typeof fragment !== "string" || containsControl(fragment) || fragment.length > 8192)) ||
        [line,column].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1 || n > 67108864)))
      throw new Error(t("文件链接无效。"));
    if (!isMarkdownFile(name) || name.startsWith("state/")) throw new Error(t("文件链接无效。"));
    const resolved = markdownFile.withMdxRoot(context.mdxRoot, () => markdownFile.resolveLocalMarkdownPath(file,name));
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync.native(resolved) !== resolved)
      throw new Error(t("文件链接无效。"));
    createWindow(resolved,fragment,false,{path:path.basename(resolved),line,column});
  });
  ipcMain.handle("app:open-markdown-link", async (event, href) => {
    const context = verifySender(event);
    if (typeof href !== "string" || !isMarkdownFile(context.activeProject))
      throw new Error(t("此窗口不能打开本地文件链接。"));
    const target = markdownFile.resolveMarkdownLink(
      context.activeProject,
      href,
    );
    if (isMarkdownFile(target.path)) createWindow(target.path, target.fragment, false, {path:path.basename(target.path)});
    else {
      const error = await shell.openPath(target.path);
      if (error) throw new Error(t("无法用默认应用打开文件：{0}", error));
    }
  });
  ipcMain.handle("app:choose-markdown-reference", async (event) => {
    const context = verifySender(event);
    const source = context.activeProject;
    if (!isMarkdownFile(source)) throw new Error(t("此窗口不能打开本地文件链接。"));
    const result = await dialog.showOpenDialog(context.window, {
      title: t("引用 Markdown 文档"),
      defaultPath: path.dirname(source),
      filters: [{ name: t("Markdown 文件"), extensions: ["md"] }],
      properties: ["openFile"],
    });
    const target = result.filePaths[0];
    if (!target || result.canceled || context.window.isDestroyed() || context.activeProject !== source)
      return null;
    return markdownFile.markdownFileReference(source, target);
  });
  ipcMain.handle("app:open-local-media", (event, file) => {
    assertApproved(verifySender(event), file);
    openStandaloneMedia(path.resolve(file), standaloneMediaKind(file));
  });
  ipcMain.handle("app:prepare-playback", (event, project, resource, kind) => {
    const context = verifySender(event);
    assertApproved(context, project);
    if (
      context.activeProject !== path.resolve(project) ||
      typeof resource !== "string" || resource.length > 65535 ||
      (kind !== "video" && kind !== "audio")
    ) throw new Error(t("媒体预览参数无效。"));
    validatePath(resource);
    const url = `${mediaScheme}://preview/${randomUUID()}`;
    context.playback.set(url, { resource, kind, abort: new AbortController() });
    return url;
  });
  ipcMain.handle("app:release-playback", (event, url) => {
    const context = verifySender(event);
    const grant = context.playback.get(url);
    if (!grant) return;
    grant.abort.abort();
    context.playback.delete(url);
    if (context.bufferedPlayback?.url === url)
      context.bufferedPlayback = undefined;
  });
  ipcMain.handle("app:playback-tracks", (event, url) =>
    playbackTracks(verifySender(event), url).info());
  ipcMain.handle("app:playback-subtitle", (event, url, index) =>
    playbackTracks(verifySender(event), url, "video").subtitle(index));
  ipcMain.handle("app:playback-audio-track", (event, url, index, current) =>
    playbackTracks(verifySender(event), url, "video").switchAudio(index, current));
  ipcMain.handle("app:video-frame", (event, url: unknown, action: unknown, frame: unknown) => {
    const context = verifySender(event);
    const grant = typeof url === "string" ? context.playback.get(url) : undefined;
    if (grant?.kind !== "video" || !context.activeProject)
      throw new Error(t("无法读取当前视频帧。"));
    const result = handleVideoFrame({
      owner: context.window,
      project: context.activeProject,
      resource: grant.resource,
      theme: state.preferences().appTheme ?? "light",
      devUrl,
    }, action, frame);
    if (!(result instanceof BrowserWindow)) return result;
    const key = `frame:${result.id}`;
    context.mediaWindows.set(key, result);
    result.once("closed", () => context.mediaWindows.delete(key));
  });
  ipcMain.handle("app:open-media", (event, project, resource, kind, playback: unknown) => {
    const context = verifySender(event);
    assertApproved(context, project);
    if (
      context.activeProject !== path.resolve(project) ||
      typeof resource !== "string" || resource.length > 65535 ||
      (kind !== "image" && kind !== "video" && kind !== "audio" && kind !== "attachment")
    ) throw new Error(t("媒体预览参数无效。"));
    if (playback !== undefined && ((kind !== "audio" && kind !== "video") || !isPlaybackSnapshot(playback)))
      throw new Error(t("媒体预览参数无效。"));
    const key = `${kind}:${resource}`;
    const existing = context.mediaWindows.get(key);
    if (existing) {
      if (playback) existing.webContents.send("media:transfer", playback);
      if (!process.env.MARDIKOR_HEADLESS) {
        if (existing.isMinimized()) existing.restore();
        existing.show();
      }
      return;
    }
    const entry = withAccess(windowAccess(context, project), () =>
      isMarkdownFile(project)
        ? addedFile(resource, markdownFile.resolveLocalMarkdownPath(project, resource))
        : mdk.mdkAttachment(project, resource),
    );
    const window = openMediaWindow({
      owner: context.window, project, resource, kind, entry, devUrl, playback,
      theme: state.preferences().appTheme ?? "light",
      restricted: !!windowAccess(context, project),
    });
    context.mediaWindows.set(key, window);
    window.once("closed", () => context.mediaWindows.delete(key));
  });
  ipcMain.handle("app:convert-markdown", async (event) => {
    const { window } = verifySender(event);
    const input = await dialog.showOpenDialog(window, {
      title: t("选择要转换的 Markdown"),
      properties: ["openFile"],
      filters: [{ name: t("Markdown 文件"), extensions: ["md", "markdown"] }],
    });
    const source = input.filePaths[0];
    if (input.canceled || !source || window.isDestroyed()) return false;
    const saved = await dialog.showSaveDialog(window, {
      title: t("保存转换后的 MDK"),
      defaultPath: path.join(path.dirname(source), path.parse(source).name + ".mdk"),
      filters: [{ name: t("MDK 工程"), extensions: ["mdk"] }],
    });
    if (saved.canceled || !saved.filePath) return false;
    const output = saved.filePath;
    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, "conversion-worker.cjs"), {
        workerData: { source, output, locale: appLocale() },
      });
      worker.once("message", () => resolve());
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(t("转换任务意外结束（{0}）。", code))));
    });
    state.remember(output, "00");
    createWindow(output);
    return true;
  });
  ipcMain.handle("app:reveal-file", (event, entry: unknown) => {
    const { activeProject } = verifySender(event);
    if (!activeProject || typeof entry !== "string")
      throw new Error(t("当前文件无效。"));
    const target =
      !isMdkFile(activeProject) &&
      entry &&
      entry !== path.basename(activeProject)
        ? markdownFile.resolveLocalMarkdownPath(activeProject, entry)
        : activeProject;
    if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile())
      throw new Error(t("当前文件不存在。"));
    shell.showItemInFolder(target);
  });
  ipcMain.handle("app:rename-archive", (event, name, revision, mode) => {
    const context = verifySender(event);
    const file = context.activeProject;
    if (
      !/\.mdk$/i.test(file) ||
      typeof name !== "string" ||
      name.length > 255 ||
      typeof mode !== "string" ||
      !/^[\da-f]{2}$/i.test(mode)
    )
      throw new Error(t("工程名称无效。"));
    assertApproved(context, file);
    if (
      typeof revision !== "string" ||
      revision !== context.revisions.get(file)
    )
      throw new mdk.MdkRevisionError();
    const target = mdk.mdkRenameTarget(file, name);
    if (target === file) return file;
    const sourcePath = fs.realpathSync.native(file);
    for (const other of windows.values()) {
      if (other === context) continue;
      const opened = other.activeProject || other.queuedFile;
      if (!opened) continue;
      let resolved: string;
      try {
        resolved = fs.realpathSync.native(opened);
      } catch {
        continue;
      }
      if (resolved === sourcePath)
        throw new Error(t("请先关闭其他打开此工程的窗口。"));
    }
    const access = windowAccess(context, file);
    const draft = recover(context, file);
    mdk.renameMdkArchive(file, target, revision);
    for (const other of windows.values()) {
      other.approvedFiles.delete(file);
      other.revisions.delete(file);
    }
    context.approvedFiles.add(target);
    context.revisions.set(target, revision);
    if (access) access.file = path.resolve(target);
    watchActiveProject(context, target);
    try {
      state.remember(target, mode, file);
      if (draft) {
        state.recovery(target, draft, context.recoveryOwner, access);
        state.recovery(file, null, context.recoveryOwner, access);
      }
    } catch (error) {
      console.error(error);
    }
    return target;
  });
  ipcMain.handle(
    "mdk:invoke",
    async (event, command: keyof MdkCommands, args: unknown[]) => {
      const context = verifySender(event);
      const handlers = createHandlers(context);
      const { revisions } = context;
      if (
        typeof command !== "string" ||
        !Object.hasOwn(handlers, command) ||
        !Array.isArray(args)
      )
        throw new Error(t("IPC 命令无效。"));
      const [minimum, maximum] = counts[command];
      if (args.length < minimum || args.length > maximum)
        throw new Error(t("IPC 参数数量无效。"));
      args.forEach((arg, index) => {
        if (arg === undefined && ((index >= 2 && (command === "planPublication" || command === "previewPdf")) || (index >= 4 && command === "exportPublication"))) return;
        if (
          index === 1 &&
          [
            "convertMdx",
            "reorderEntries",
            "updateSettings",
            "saveSnapshot",
            "configurePublication",
            "saveMdkPublication",
          ].includes(command)
        )
          return;
        if (
          index === 2 &&
          (command === "addEntry" || command === "addGroup") &&
          arg === undefined
        )
          return;
        if (command === "insertResources" &&
            (index === 2 || (index === 1 && isPackagedResourceDrag(arg)))) return;
        if (
          (index===1 && command==="validate") ||
          (index===2 && command==="exportPlan") ||
          (index===4 && command==="export") ||
          (index === 1 && command === "exportPlan") ||
          (index === 3 && command === "export")
        )
          return;
        if (
          index === 1 &&
          (command === "extractResources" ||
            command === "extractProjectFiles" ||
            command === "readDocuments" ||
            command === "inspectDeletion" ||
            command === "deleteProjectFiles")
        ) {
          if (
            !Array.isArray(arg) ||
            arg.length > 10000 ||
            arg.some((item) => typeof item !== "string" || item.length > 65535)
          )
            throw new Error(t("IPC 参数类型或大小无效。"));
          return;
        }
        if ((index === 4 && (command === "planPublication" || command === "previewPdf")) || (index===6 && command==="exportPublication") || (index === 2 && command === "copyDraft")) {
          if (!arg || typeof arg !== "object") throw new Error(t("草稿无效。"));
          return;
        }
        if (typeof arg !== "string" || arg.length > 16 * 1024 * 1024)
          throw new Error(t("IPC 参数类型或大小无效。"));
      });
      assertApproved(context, args[0]);
      if(command==="convertMdx" && args.length===3)assertApproved(context,args[2]);
      if (
        [
          "export",
          "exportPublication",
          "saveMarkdownCopy",
          "inspectMdxCopy",
          "copyDraft",
          "pack",
          "unpack",
          "importResource",
        ].includes(command)
      )
        assertApproved(context, args[1]);
      const source = path.resolve(args[0]);
      const mutating = [
        "mdxChanges",
        "configurePublication",
        "packFont",
        "saveMdkPublication",
        "saveEntry",
        "indexFile",
        "addEntry",
        "addGroup",
        "deleteEntry",
        "deleteProjectFiles",
        "renameEntry",
        "reorderEntries",
        "splitEntry",
        "importResource",
        "insertResources",
        "importMarkdown",
        "saveText",
        "addPublicationPreset",
        "updateSettings",
        "setMode",
        "createResourceFolder",
        "renameResource",
        "deleteResource",
        "importResourcesTo",
        "saveSnapshot",
      ].includes(command);
      const backgroundSave = command === "saveSnapshot" || command === "inspectMdxCopy" || command==="convertMdx" || (command==="open"&&isMdxFile(source));
      const threaded =
        context.pendingAccess?.file !== source &&
        (backgroundSave || (archiveTasks.has(command) && (command === "pack" || isMdkFile(source)) &&
          !windowAccess(context, source) &&
          (command === "pack" || command === "saveMdkPublication" || command === "inspectDeletion" || largeArchive(source) ||
            (command === "importResource" && largeArchive(args[1] as string)))));
      if (
        mutating && !threaded && command !== "insertResources" && command !== "importResourcesTo" &&
        revisions.has(source) &&
        mdk.fileRevision(source) !== revisions.get(source)
      )
        throw new Error(
          t("磁盘工程已被其他进程修改；存在保存冲突，请重新打开或另存副本。"),
        );
      const standaloneHandlers: Partial<MdkCommands> = {
        packFont: handlers.packFont,
        readFont: markdownFile.readMarkdownFont,
        publicationInfo: handlers.publicationInfo,
        configurePublication: handlers.configurePublication,
        planPublication: handlers.planPublication,
        saveMarkdownCopy: handlers.saveMarkdownCopy,
        previewPdf: handlers.previewPdf,
        exportPublication: handlers.exportPublication,
        create: markdownFile.createMarkdownFile,
        open: markdownFile.openMarkdownFile,
        selectMdxRoot:handlers.selectMdxRoot,
        convertMdx:mdk.convertMdx,
        readMdxModule:handlers.readMdxModule,
        listMdxFragments:handlers.listMdxFragments,
        readText: markdownFile.readMarkdownFile,
        saveSnapshot: markdownFile.saveMarkdownSnapshot,
        inspectMdxCopy: handlers.inspectMdxCopy,
        copyDraft: markdownFile.copyMarkdownDraft,
        readResource: markdownFile.readMarkdownResource,
        insertResources: handlers.insertResources,
      };
      const handler =
        command !== "checkPackDirectory" &&
        command !== "pack" &&
        !isMdkFile(source)
          ? standaloneHandlers[command]
          : handlers[command];
      if (!handler)
        throw new Error(t("此功能仅适用于 MDK 工程，单 Markdown 模式不可用。"));
      const prior=mutating && context.activeProject===source && context.mdxIdentity && isMdkFile(source)
        ? context.mdxIdentity:undefined;
      const opening = command === "open" || command === "create";
      const access = opening && context.pendingAccess?.file === source
        ? context.pendingAccess
        : windowAccess(context, source);
      let result: unknown;
      try {
        result = threaded
          ? await runArchiveTask(context, command as ArchiveTask, args,
              mutating ? revisions.get(source) : undefined, backgroundSave ? { access } : undefined)
          : await markdownFile.withMdxRoot(context.mdxRoot,()=>withAccess(access, () =>
          (handler as (...values: unknown[]) => unknown)(...args),
        ));
      } catch (error) {
        if (opening) {
          context.pendingAccess?.key.fill(0);
          context.pendingAccess = undefined;
        }
        throw error;
      }
      if (opening) {
        if(context.activeProject===source&&context.mdxIdentity){
          try{state.mdxTrust.status(context.recoveryOwner,inspectMdx(context,false))}catch{mdxReset(context,true)}
        }
        if(context.activeProject!==source)context.mdxRoot=undefined;
        if (context.access !== access) context.access?.key.fill(0);
        if (context.pendingAccess !== access) context.pendingAccess?.key.fill(0);
        context.pendingAccess = undefined;
        context.access = (result as { protected?: boolean }).protected ? access : undefined;
        if (!context.access) access?.key.fill(0);
        state.remember(
          args[0],
          !isMdkFile(source)
            ? isMdxFile(source) ? "mdx" : isMarkdownFile(source) ? "markdown" : "text"
            : (result as { mode: string }).mode,
        );
        watchActiveProject(context, source);
      }
      if(result && isMdxFile(source) && (opening || command==="selectMdxRoot" || command==="saveSnapshot"))
        watchMdxDependencies(context,source,(result as {sourceRevisions?:Record<string,string>}).sourceRevisions??{});
      if (
        result !== null &&
        (mutating || command === "open" || command === "create") &&
        fs.existsSync(source)
      )
        revisions.set(
          source,
          (
            result as
              { revision?: string; project?: { revision: string } } | undefined
          )?.revision ??
            (result as { project?: { revision: string } } | undefined)?.project
              ?.revision ??
            mdk.fileRevision(source),
        );
      if(prior&&result&&context.activeProject===source&&prior===context.mdxIdentity){
        try{
          const next=inspectMdx(context);
          state.mdxTrust.refresh(context.recoveryOwner,prior,next);
          context.mdxIdentity=next;
        }catch{mdxReset(context,true)}
      }
      return result;
    },
  );
  ipcMain.handle(
    "app:dialog",
    async (event, kind: DialogKind, defaultPath?: string) => {
      const context = verifySender(event);
      const { approvedFiles, publicationOutputs } = context;
      if (
        ![
          "open-file",
          "open-project",
          "save-project",
          "save-markdown",
          "save-mdx",
          "save-text",
          "save-pdf",
          "save-epub",
          "save-mdke",
          "resource",
          "directory",
        ].includes(kind) ||
        (defaultPath !== undefined && typeof defaultPath !== "string")
      )
        throw new Error(t("文件对话框参数无效。"));
      const filters =
        kind === "save-mdke"
          ? [{ name: t("MDKE 分发包"), extensions: ["mdke"] }]
          : kind === "save-pdf" || kind === "save-epub"
          ? [
              {
                name: kind === "save-pdf" ? t("PDF 文档") : t("EPUB 电子书"),
                extensions: [kind === "save-pdf" ? "pdf" : "epub"],
              },
            ]
          : kind === "save-text"
            ? [{ name: t("所有文件"), extensions: ["*"] }]
            : kind === "save-mdx" ? [{ name: "MDX", extensions: ["mdx"] }]
            : kind === "save-markdown"
            ? [{ name: t("Markdown 文件"), extensions: ["md"] }]
            : kind === "open-project" || kind === "open-file"
              ? [
                  ...(kind === "open-file" ? [
                    { name: t("所有文件"), extensions: ["*"] },
                    { name: t("图片、音频和视频"), extensions: standaloneMediaExtensions },
                  ] : [{ name: "Mardikor / Markdown", extensions: ["mdk", "mdke", "md", "mdx"] }]),
                  { name: t("MDKE 分发包"), extensions: ["mdke"] },
                  { name: t("MDK 工程"), extensions: ["mdk"] },
                  { name: t("Markdown 文件"), extensions: ["md"] },
                  { name: "MDX", extensions: ["mdx"] },
                ]
              : [{ name: t("Mardikor 工程"), extensions: ["mdk"] }];
      let selected: string | undefined;
      if (
        ["save-project", "save-mdx", "save-markdown", "save-text", "save-pdf", "save-epub", "save-mdke"].includes(
          kind,
        )
      ) {
        const result = await dialog.showSaveDialog(context.window, {
          defaultPath:
            defaultPath ??
            (kind === "save-mdx" ? "Untitled.mdx" : kind === "save-markdown" ? t("未命名.md") : t("未命名.mdk")),
          filters,
        });
        if (!result.canceled) selected = result.filePath;
      } else {
        const result = await dialog.showOpenDialog(context.window, {
          ...(kind === "open-file" ? { title: t("打开文件") } : {}),
          properties: [kind === "directory" ? "openDirectory" : "openFile"],
          ...(kind === "open-project" || kind === "open-file" ? { filters } : {}),
        });
        if (!result.canceled) selected = result.filePaths[0];
      }
      if (selected) {
        approvedFiles.add(path.resolve(selected));
        if (kind === "save-pdf" || kind === "save-epub") {
          for (const [key, value] of publicationOutputs)
            if (value.expires < Date.now()) publicationOutputs.delete(key);
          publicationOutputs.set(path.resolve(selected), {
            revision: fs.existsSync(selected)
              ? mdk.fileRevision(selected)
              : null,
            expires: Date.now() + 300000,
          });
        }
      }
      return selected ?? null;
    },
  );
  ipcMain.handle("app:recent", (event) => {
    const context = verifySender(event);
    const recent = state.recent();
    // Recent items can be added by another window after this one was created.
    if (!context.prewarming)
      for (const file of recent)
        context.approvedFiles.add(path.resolve(file.path));
    return recent;
  });
  ipcMain.handle("app:table-layouts", (event, file, change) => {
    const context = verifySender(event);
    if (typeof file !== "string" || context.activeProject !== path.resolve(file)) return {};
    if (change !== undefined) {
      if (!isTableLayoutUpdate(change)) return {};
      validatePath(change.document);
    }
    return state.tableLayouts(context.activeProject, change);
  });
  ipcMain.handle("app:document-position", (event, file) => {
    const context = verifySender(event);
    if (typeof file === "string" && context.activeProject === path.resolve(file))
      return state.documentPosition(context.activeProject);
  });
  ipcMain.on("app:track-document-position", (event, file, position) => {
    try {
      const context = verifySender(event);
      if (typeof file !== "string" || context.activeProject !== path.resolve(file) ||
          !isDocumentPosition(position)) return;
      validatePath(position.path);
      context.documentPosition = position;
    } catch {
      // Ignore malformed updates and windows already closing.
    }
  });
  ipcMain.handle("app:system-fonts", (event) => listSystemFonts(verifySender(event).window.webContents));
  ipcMain.handle("app:startup", (event) => {
    const context = verifySender(event);
    return {
      locale: appLocale(),
      hasDocument: !!context.queuedFile,
      prewarming: context.prewarming,
      windowsPrelaunch: process.platform === "win32",
      windowsLoginStart: supportsLoginStart(),
    };
  });
  ipcMain.handle("app:preferences", (event, value?: Preferences) => {
    verifySender(event);
    const previous = state.preferences();
    const result = state.preferences(value);
    if (value) {
      if (previous.startAtLogin !== result.startAtLogin)
        setLoginStart(result.startAtLogin === true);
      configurePrelaunch(result);
      for (const { window } of windows.values())
        if (!window.isDestroyed() && window.webContents.id !== event.sender.id)
          window.webContents.send("app:preferences-changed", result);
      if (app.isPackaged && !process.env.MARDIKOR_HEADLESS)
        void updates.automatic();
    }
    return result;
  });
  ipcMain.handle(
    "app:reading-preferences",
    (event, change?: import("../shared/reading").ReadingChange) => {
      verifySender(event);
      const value = state.readingPreferences(change);
      if (change !== undefined)
        for (const { window } of windows.values())
          if (
            !window.isDestroyed() &&
            window.webContents.id !== event.sender.id
          )
            window.webContents.send("app:reading-preferences-changed", value);
      return value;
    },
  );
  ipcMain.handle("app:window", (event, action: string) => {
    const { window } = verifySender(event);
    if (action === "minimize") window.minimize();
    else if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === "close") window.close();
    else if (action !== "isMaximized") throw new Error(t("窗口操作无效。"));
    return !window.isDestroyed() && window.isMaximized();
  });
  ipcMain.on("app:dirty", (event, value) => {
    const context = verifySender(event);
    if (typeof value === "boolean") context.dirty = value;
  });
  ipcMain.on("app:saved-before-close", (event, success) => {
    const context = verifySender(event);
    if (success === true) {
      context.dirty = false;
      context.window.close();
    }
  });
  ipcMain.on("app:ready", (event) => {
    const context = verifySender(event);
    context.rendererReady = true;
    deliverOpen(context);
  });
  ipcMain.on("app:prewarm-ready", (event) => {
    const context = verifySender(event);
    if (context.prewarming) context.codeReady = true;
  });
}

function deliverOpen(context: DocumentWindow) {
  if (!context.rendererReady || !context.queuedFile) return;
  context.window.webContents.send("app:open-project", context.queuedFile, context.queuedFragment, context.queuedTarget);
  context.queuedTarget = undefined;
  context.queuedFile = undefined;
  context.queuedFragment = undefined;
}

function configurePrelaunch(preferences: Preferences) {
  prelaunch?.configure(preferences.backgroundPrelaunch === true ||
    (loginLaunch && preferences.startAtLogin === true));
}

function openWorkspace(file?: string, fragment?: string) {
  const warm = prelaunch?.takeWorkspace();
  if (!warm) {
    createWindow(file, fragment);
    return;
  }
  warm.prewarming = false;
  for (const recent of state.recent()) warm.approvedFiles.add(path.resolve(recent.path));
  if (file) warm.approvedFiles.add(file);
  warm.queuedFile = file;
  warm.queuedFragment = fragment;
  deliverOpen(warm);
  warm.present();
}

function showWorkbench() {
  const focused = BrowserWindow.getFocusedWindow();
  const workspaces = [...windows.values()].filter((workspace) =>
    !workspace.prewarming && !workspace.window.isDestroyed(),
  );
  const context = process.platform !== "win32" && focused
    ? windows.get(focused.webContents.id)
    : workspaces.find((workspace) => workspace.window === focused) ?? workspaces.at(-1);
  const window = context?.window ??
    (process.platform === "win32" ? undefined : focused ?? BrowserWindow.getAllWindows().at(-1));
  if (!window || window.isDestroyed()) {
    openWorkspace();
    return;
  }
  if (context && !context.readyToShow) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function openStandaloneMedia(file: string, kind: ReturnType<typeof standaloneMediaKind>) {
  if (!kind) throw new Error(t("媒体预览参数无效。"));
  const resource = path.basename(file);
  const entry = addedFile(resource, file);
  const warm = prelaunch?.takeMedia();
  try {
    openMediaWindow({
      project: file, resource, kind, entry, devUrl,
      theme: state.preferences().appTheme ?? "light",
    }, warm);
  } catch (error) {
    if (warm && !warm.window.isDestroyed()) warm.window.destroy();
    throw error;
  }
}

function openExternalFile(file: string) {
  const kind = standaloneMediaKind(file);
  if (!kind && !isSupportedDocument(file) && !markdownFile.canOpenSourceFile(file)) return false;
  const full = path.resolve(file);
  if (!acceptingFiles) {
    pendingFiles.push(full);
    return true;
  }
  prelaunch?.schedule();
  if (!kind) openWorkspace(full);
  else {
    try {
      openStandaloneMedia(full, kind);
    } catch (error) {
      dialog.showErrorBox(t("无法打开媒体查看窗口。"), String(error));
    }
  }
  return true;
}
function openArguments(argv: string[], workingDirectory = process.cwd()) {
  let handled = false;
  for (const argument of argv)
    if (!argument.startsWith("-") && openExternalFile(path.resolve(workingDirectory, argument)))
      handled = true;
  return handled;
}
function createWindow(file?: string, fragment?: string, prewarming = false, target?: DocumentTarget) {
  const previous = pendingWindowSize ?? state.windowSize();
  // Electron reveals a hidden window when maximizing it. Keep that native
  // transition transparent and start Chromium at the final window size.
  const concealMaximize = Boolean(!prewarming && previous?.maximized && !process.env.MARDIKOR_HEADLESS && process.platform !== "linux");
  const focused = BrowserWindow.getFocusedWindow();
  const { workAreaSize } = focused
    ? screen.getDisplayMatching(focused.getBounds())
    : screen.getPrimaryDisplay();
  const minWidth = Math.min(1024, workAreaSize.width);
  const minHeight = Math.min(700, workAreaSize.height);
  const window = new BrowserWindow({
    title: "Mardikor",
    icon: path.join(app.getAppPath(), "assets/icon.png"),
    width: Math.min(
      workAreaSize.width,
      Math.max(minWidth, previous?.width ?? 1440),
    ),
    height: Math.min(
      workAreaSize.height,
      Math.max(minHeight, previous?.height ?? 940),
    ),
    minWidth,
    minHeight,
    frame: false,
    show: false,
    opacity: concealMaximize ? 0 : 1,
    backgroundColor: "#f4f6fa",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      partition: `workspace-${randomUUID()}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Tests can render animations without displaying their windows.
      offscreen: process.env.MARDIKOR_HEADLESS === "offscreen",
      backgroundThrottling: !process.env.MARDIKOR_HEADLESS,
    },
  });
  const context: DocumentWindow = {
    window,
    prewarming,
    isReady: () => Boolean(context.rendererReady && context.codeReady && context.readyToShow),
    present: () => {
      if (process.env.MARDIKOR_HEADLESS) return;
      if (previous?.maximized && !window.isMaximized()) {
        if (process.platform !== "linux") window.setOpacity(0);
        window.maximize();
      }
      if (concealMaximize || previous?.maximized) window.setOpacity(1);
      window.show();
    },
    recoveryOwner: randomUUID(),
    dirty: false,
    activeProject: "",
    queuedFile: file,
    queuedFragment: fragment,
    queuedTarget: target,
    approvedFiles: new Set(
      prewarming ? [] : state.recent().map((recent) => path.resolve(recent.path)),
    ),
    revisions: new Map(),
    droppedFiles: new Map(),
    publicationOutputs: new Map(),
    mediaWindows: new Map(),
    playback: new Map(),
  };
  if (file) context.approvedFiles.add(file);
  const id = window.webContents.id;
  windows.set(id, context);
  const rememberSize = () => {
    if (context.prewarming || window.isMinimized() || window.isFullScreen()) return;
    const { width, height } = window.getNormalBounds();
    pendingWindowSize = { width, height, maximized: window.isMaximized() };
    clearTimeout(windowSizeTimer);
    windowSizeTimer = setTimeout(persistWindowSize, 250);
  };
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("did-start-loading", () => closeProjectViewers(context));
  const session = window.webContents.session;
  session.protocol.handle("mdx-view",serveMdxFrame);
  window.webContents.on("will-frame-navigate", event=>{ if(!event.isMainFrame && event.url!==mdxFrameUrl) event.preventDefault(); });
  session.protocol.handle(mediaScheme, (request) =>
    servePreviewPlayback(context, request),
  );
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) =>
      callback(contents.id === id && details.isMainFrame && isRendererUrl(contents.getURL()) &&
        (permission === "fullscreen" || permission === "local-fonts")),
  );
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    contents?.id === id && details.isMainFrame && isRendererUrl(contents.getURL()) &&
      (permission === "fullscreen" || permission === "local-fonts"),
  );
  window.webContents.session.webRequest.onHeadersReceived(
    (details, callback) => {
      if(details.url===mdxFrameUrl) return callback({responseHeaders:details.responseHeaders});
      const script = devUrl ? "'self' 'unsafe-inline'" : "'self'";
      const connect = devUrl
        ? `${new URL(devUrl).origin} ${new URL(devUrl).origin.replace(/^http/, "ws")}`
        : "'self'";
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [
            `default-src 'self'; script-src ${script}; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${mediaScheme}://preview; media-src 'self' data: blob: ${mediaScheme}:; font-src 'self' data: ${mediaScheme}:; connect-src ${connect}; object-src 'none'; base-uri 'none'; frame-src mdx-view://runtime`,
          ],
        },
      });
    },
  );
  window.on("close", (event) => {
    if (context.archiveJob) {
      event.preventDefault();
      context.closeAfterArchive = true;
      if (!context.archiveBackgroundSave) Atomics.compareExchange(context.archiveJob, 0, 0, 1);
      return;
    }
    if (context.dirty) {
      const choice = dialog.showMessageBoxSync(window!, {
        type: "question",
        buttons: [t("保存并关闭"), t("放弃更改并关闭"), t("取消")],
        defaultId: 0,
        cancelId: 2,
        title: t("尚有未保存的更改"),
        message: t("关闭后，未保存的工程更改和导出配置会丢失。"),
      });
      if (choice === 1 && context.activeProject)
        recover(context, context.activeProject, null);
      if (choice !== 1) {
        event.preventDefault();
        if (choice === 0) window?.webContents.send("app:save-before-close");
      }
    }
  });
  window.on("closed", () => {
    mdxReset(context,true);
    windows.delete(id);
    session.protocol.unhandle("mdx-view");
    session.protocol.unhandle(mediaScheme);
    session.setPermissionRequestHandler(null);
    session.setPermissionCheckHandler(null);
    session.webRequest.onHeadersReceived(null);
    persistDocumentPosition(context);
    if (context.archiveJob) Atomics.compareExchange(context.archiveJob, 0, 0, 1);
    closeProjectViewers(context);
    if (envelopeWork?.owner === context) envelopeWork.cancel();
    context.access?.key.fill(0);
    context.pendingAccess?.key.fill(0);
    context.stopWatching?.();
    context.stopMdxWatching?.();
    persistWindowSize();
    for (const pending of updateSaves.values())
      if (pending.sender === id) pending.finish(false);
    state.releaseRecovery(context.recoveryOwner);
  });
  window.once("ready-to-show", () => {
    context.readyToShow = true;
    if (!context.prewarming) {
      if (previous?.maximized && process.env.MARDIKOR_HEADLESS) window.maximize();
      context.present();
    }
    window.on("resize", rememberSize);
    const maximizedChanged = () => {
      rememberSize();
      window.webContents.send("app:window-maximized", window.isMaximized());
    };
    window.on("maximize", maximizedChanged);
    window.on("unmaximize", maximizedChanged);
    window.webContents.send("app:window-maximized", window.isMaximized());
  });
  window.webContents.on("did-start-loading", () => {
    context.rendererReady = false;
    context.codeReady = false;
    context.queuedFile ??= context.activeProject || undefined;
  });
  window.webContents.on("render-process-gone", () => {
    if (context.prewarming) window.destroy();
  });
  if (concealMaximize) window.maximize();
  void (devUrl ? window.loadURL(devUrl) : window.loadFile(rendererFile)).catch((error) => {
    if (window.isDestroyed()) return;
    if (context.prewarming) window.destroy();
    else console.error(error);
  });
  return context;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argv, workingDirectory) => {
    if (openArguments(argv, workingDirectory) || argv.includes(prelaunchArgument)) return;
    if (acceptingFiles) showWorkbench();
    else pendingForeground = true;
  });
  app.on("open-file", (event, file) => {
    event.preventDefault();
    openExternalFile(file);
  });
  app
    .whenReady()
    .then(() => {
      const systemLocale = process.env.MARDIKOR_HEADLESS
        ? (process.env.MARDIKOR_TEST_SYSTEM_LOCALE ?? "zh-CN")
        : (app.getPreferredSystemLanguages()[0] ?? app.getLocale());
      setAppLocale(resolveAppLocale("system", systemLocale));
      state = new AppState(
        process.env.MARDIKOR_USER_DATA ?? app.getPath("userData"),
      );
      setAppLocale(
        resolveAppLocale(state.preferences().language, systemLocale),
      );
      const canInstallUpdate =
        app.isPackaged &&
        process.platform === "win32" &&
        !process.env.PORTABLE_EXECUTABLE_FILE;
      if (canInstallUpdate)
        process.env.MARDIKOR_UPDATE_INSTALL_DIR = path.dirname(
          app.getPath("exe"),
        );
      updates = new UpdateService(
        autoUpdater,
        {
          enabled: () => state.preferences().autoCheckUpdates !== false,
          lastChecked: () => state.updateCheck(),
          checked: (at) => {
            state.updateCheck(at);
          },
        },
        app.getVersion(),
        canInstallUpdate,
        (status) => {
          for (const context of windows.values())
            context.window.webContents.send("app:update-status", status);
        },
      );
      Menu.setApplicationMenu(null);
      registerIpc();
      if (process.platform === "win32") {
        prelaunch = new Prelaunch(showWorkbench,
          () => createWindow(undefined, undefined, true),
          () => createMediaWindowShell({ devUrl, theme: state.preferences().appTheme ?? "light" }),
        );
        configurePrelaunch(state.preferences());
      }
      // Queue all launch arguments before creating windows so no early OS open
      // event or second-instance request can overwrite another pending document.
      openArguments(process.argv);
      acceptingFiles = true;
      const files = pendingFiles.splice(0);
      for (const file of files) openExternalFile(file);
      if (pendingForeground || (!files.length && !loginLaunch)) showWorkbench();
      else if (!BrowserWindow.getAllWindows().length && !prelaunch?.resident && process.platform !== "darwin") app.quit();
      if (app.isPackaged && !process.env.MARDIKOR_HEADLESS) {
        setTimeout(() => void updates.automatic(), 5000).unref();
        setInterval(
          () => {
            if (windows.size) void updates.automatic();
          },
          60 * 60 * 1000,
        ).unref();
      }
      app.on("activate", () => {
        if (!BrowserWindow.getAllWindows().length) createWindow();
      });
    })
    .catch((error) => {
      dialog.showErrorBox(t("Mardikor 启动失败"), String(error));
      app.quit();
    });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && !prelaunch?.resident) app.quit();
  });
  app.on("will-quit", (event) => {
    prelaunch?.dispose();
    const pending = pendingMediaTrackCleanup();
    if (!pending) return;
    event.preventDefault();
    void pending.then(() => app.quit());
  });
}
