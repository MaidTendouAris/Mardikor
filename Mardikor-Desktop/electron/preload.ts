import { setAppLocale, t } from "../shared/i18n";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopApi, WindowStartup } from "../shared/desktop";

import {
  isPackagedResourceDrag,
  packagedResourceDragType,
  type NativeDocumentDrag,
  type NativeDocumentDrop,
} from "../shared/resources";

const dropListeners = new Set<(drop: NativeDocumentDrop) => void>();
const dragListeners = new Set<(point: NativeDocumentDrag | null) => void>();
let dragPoint: NativeDocumentDrag | null = null;
let dragFrame = 0;
function reportDrag(point: NativeDocumentDrag | null) {
  dragPoint = point;
  if (!point) {
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    for (const listener of dragListeners) listener(null);
    return;
  }
  if (dragFrame) return;
  dragFrame = requestAnimationFrame(() => {
    dragFrame = 0;
    for (const listener of dragListeners) listener(dragPoint);
  });
}
function dropZone(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest<HTMLElement>("[data-document-drop-zone]")
    : null;
}
function documentPoint(event: DragEvent, zone: HTMLElement | null): NativeDocumentDrag {
  const mode = zone?.dataset.documentDropZone;
  return {
    x: event.clientX,
    y: event.clientY,
    target: mode === "source" || mode === "write" ? mode : "",
    document: zone?.dataset.documentPath,
    group: zone?.closest<HTMLElement>("[data-editor-group]")?.dataset.editorGroup,
  };
}

function isFileDrag(event: DragEvent) {
  return (
    event.dataTransfer?.types.includes("Files") ||
    !!event.dataTransfer?.files.length
  );
}
function resourceDrag(event: DragEvent) {
  const packaged = event.dataTransfer?.types.includes(packagedResourceDragType);
  if (!packaged && !isFileDrag(event) && !(event.type === "dragleave" && dragPoint)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const zone = dropZone(event.target);
  if (event.type === "dragleave") {
    if (!zone || zone !== dropZone(event.relatedTarget)) reportDrag(null);
    return;
  }
  const point = documentPoint(event, zone);
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = point.target && (!packaged || point.target === "write" || point.document?.endsWith(".mdx"))
      ? "copy" : "none";
  reportDrag(point.target === "write" ? point : null);
}
function resourceDrop(event: DragEvent) {
  const packaged = event.dataTransfer?.types.includes(packagedResourceDragType);
  if (!packaged && !isFileDrag(event)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  reportDrag(null);
  const listeners = [...dropListeners];
  const files = Array.from(event.dataTransfer?.files ?? []);
  const point = {
    ...documentPoint(event, dropZone(event.target)),
    names: files.map((file) => file.name),
  };
  const emit = (drop: NativeDocumentDrop) => {
    for (const listener of listeners)
      if (dropListeners.has(listener)) listener(drop);
  };
  if (packaged) {
    if (point.target !== "write" && !(point.target==="source" && point.document?.endsWith(".mdx"))) return;
    try {
      const resource: unknown = JSON.parse(event.dataTransfer!.getData(packagedResourceDragType));
      if (!isPackagedResourceDrag(resource)) throw new Error();
      emit({ ...point, resource, names: [resource.path.split("/").at(-1)!] });
    } catch {
      emit({ ...point, error: t("资源不存在或是目录。") });
    }
    return;
  }
  if (!point.target) {
    emit({
      ...point,
      error: t("请将受支持的文件拖入可编辑的 Markdown 正文。"),
    });
    return;
  }
  let paths: string[];
  try {
    paths = files.map((file) => webUtils.getPathForFile(file));
    if (!paths.length || paths.some((p) => !p))
      throw new Error(t("请从文件管理器拖入本地文件。"));
  } catch (error) {
    emit({ ...point, error: String(error) });
    return;
  }
  void ipcRenderer
    .invoke("app:register-drop", paths)
    .then((result) => emit({ ...point, ...result }))
    .catch((error) => emit({ ...point, error: String(error) }));
}
// Install before renderer libraries: a resource drag must never start the
// directory tree's HTML5 backend while its terminal drop is handled here.
for (const type of ["dragenter", "dragover", "dragleave"])
  window.addEventListener(type, resourceDrag as EventListener, true);
window.addEventListener("drop", resourceDrop, true);
window.addEventListener("blur", () => reportDrag(null));
window.addEventListener("dragend", () => reportDrag(null), true);

const api: DesktopApi = {
  mdxTools:request=>ipcRenderer.invoke("app:mdx-tools",request),
  mdxWeb:request=>ipcRenderer.invoke("app:mdx-web",request),
  mdxTrust:request=>ipcRenderer.invoke("app:mdx-trust",request),
  onMdxReset:callback=>{const listener=()=>callback();ipcRenderer.on("app:mdx-reset",listener);return ()=>ipcRenderer.removeListener("app:mdx-reset",listener)},
  inspectEnvelope: (file) => ipcRenderer.invoke("app:inspect-envelope", file),
  envelope: (file, action) => ipcRenderer.invoke("app:envelope", file, action),
  lockEnvelope: (file) => ipcRenderer.invoke("app:lock-envelope", file),
  cancelEnvelope: () => ipcRenderer.invoke("app:cancel-envelope"),
  cancelArchive: () => ipcRenderer.invoke("app:cancel-archive"),
  onArchiveProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof callback>[0]) => callback(progress);
    ipcRenderer.on("app:archive-progress", listener);
    return () => { ipcRenderer.removeListener("app:archive-progress", listener); };
  },
  convertMarkdown: () => ipcRenderer.invoke("app:convert-markdown"),
  update: (action) => ipcRenderer.invoke("app:update", action),
  onUpdate: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      status: import("../shared/updates").UpdateStatus,
    ) => callback(status);
    ipcRenderer.on("app:update-status", listener);
    return () => ipcRenderer.removeListener("app:update-status", listener);
  },
  onSaveForUpdate: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: string) => {
      void callback()
        .then((saved) =>
          ipcRenderer.send("app:saved-for-update", request, saved),
        )
        .catch(() => ipcRenderer.send("app:saved-for-update", request, false));
    };
    ipcRenderer.on("app:save-for-update", listener);
    return () => ipcRenderer.removeListener("app:save-for-update", listener);
  },
  edit: (action, text) => ipcRenderer.invoke("app:edit", action, text),
  pickDocumentResources: () =>
    ipcRenderer.invoke("app:pick-document-resources"),
  pasteDocumentImage: (bytes, mime) =>
    ipcRenderer.invoke("app:paste-document-image", bytes, mime),
  onDocumentDrop: (callback) => {
    dropListeners.add(callback);
    return () => {
      dropListeners.delete(callback);
    };
  },
  onDocumentDrag: (callback) => {
    dragListeners.add(callback);
    return () => { dragListeners.delete(callback); };
  },
  onProjectChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      file: string,
      revision: string | null,
    ) => callback(file, revision);
    ipcRenderer.on("app:project-changed", listener);
    return () => ipcRenderer.removeListener("app:project-changed", listener);
  },
  onPublicationProgress: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      file: string,
      stage: import("../shared/publication").PublicationStage,
    ) => callback(file, stage);
    ipcRenderer.on("app:publication-progress", listener);
    return () =>
      ipcRenderer.removeListener("app:publication-progress", listener);
  },
  invoke: (command, ...args) => ipcRenderer.invoke("mdk:invoke", command, args),
  dialog: (kind, defaultPath) =>
    ipcRenderer.invoke("app:dialog", kind, defaultPath),
  recent: () => ipcRenderer.invoke("app:recent"),
  systemFonts: () => ipcRenderer.invoke("app:system-fonts"),
  prewarmReady: () => ipcRenderer.send("app:prewarm-ready"),
  startup: async () => {
    const startup: WindowStartup = await ipcRenderer.invoke("app:startup");
    setAppLocale(startup.locale);
    return startup;
  },
  preferences: (value) => ipcRenderer.invoke("app:preferences", value),
  readingPreferences: (change) =>
    ipcRenderer.invoke("app:reading-preferences", change),
  onReadingPreferencesChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      value: Parameters<typeof callback>[0],
    ) => callback(value);
    ipcRenderer.on("app:reading-preferences-changed", listener);
    return () =>
      ipcRenderer.removeListener("app:reading-preferences-changed", listener);
  },
  onPreferencesChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      value: Parameters<typeof callback>[0],
    ) => callback(value);
    ipcRenderer.on("app:preferences-changed", listener);
    return () =>
      ipcRenderer.removeListener("app:preferences-changed", listener);
  },
  window: (action) => ipcRenderer.invoke("app:window", action),
  setDirty: (dirty) => ipcRenderer.send("app:dirty", dirty),
  tableLayouts: (file, change) => ipcRenderer.invoke("app:table-layouts", file, change),
  documentPosition: (file) => ipcRenderer.invoke("app:document-position", file),
  trackDocumentPosition: (file, position) => ipcRenderer.send("app:track-document-position", file, position),
  openExternal: (url) => ipcRenderer.invoke("app:open-url", url),
  renameArchive: (name, revision, mode) =>
    ipcRenderer.invoke("app:rename-archive", name, revision, mode),
  openDocumentWindow: (target) => ipcRenderer.invoke("app:open-document-window", target),
  openMarkdownLink: (href) =>
    ipcRenderer.invoke("app:open-markdown-link", href),
  chooseMarkdownReference: () => ipcRenderer.invoke("app:choose-markdown-reference"),
  openLocalMedia: (file) => ipcRenderer.invoke("app:open-local-media", file),
  openMedia: (project, path, kind, playback) =>
    ipcRenderer.invoke("app:open-media", project, path, kind, playback),
  preparePlayback: (project, path, kind) =>
    ipcRenderer.invoke("app:prepare-playback", project, path, kind),
  releasePlayback: (url) => ipcRenderer.invoke("app:release-playback", url),
  playbackTracks: (url) => ipcRenderer.invoke("app:playback-tracks", url),
  playbackSubtitle: (url, index) => ipcRenderer.invoke("app:playback-subtitle", url, index),
  playbackAudioTrack: (url, index, current) => ipcRenderer.invoke("app:playback-audio-track", url, index, current),
  videoFrame: (url, action, frame) => ipcRenderer.invoke("app:video-frame", url, action, frame),
  revealFile: (path) => ipcRenderer.invoke("app:reveal-file", path),
  onWindowMaximized: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) =>
      callback(maximized);
    ipcRenderer.on("app:window-maximized", listener);
    return () => ipcRenderer.removeListener("app:window-maximized", listener);
  },
  recovery: (path, value) => ipcRenderer.invoke("app:recovery", path, value),
  onSaveBeforeClose: (callback) => {
    const listener = () => {
      void callback()
        .then((success) => ipcRenderer.send("app:saved-before-close", success))
        .catch(() => ipcRenderer.send("app:saved-before-close", false));
    };
    ipcRenderer.on("app:save-before-close", listener);
    return () => ipcRenderer.removeListener("app:save-before-close", listener);
  },
  onOpenProject: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      file: string,
      fragment?: string,
      target?: import("../shared/desktop").DocumentTarget,
    ) => callback(file, fragment, target);
    ipcRenderer.on("app:open-project", listener);
    ipcRenderer.send("app:ready");
    return () => ipcRenderer.removeListener("app:open-project", listener);
  },
};
contextBridge.exposeInMainWorld("mardikor", api);
