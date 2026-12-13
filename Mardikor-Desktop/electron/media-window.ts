import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  screen,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import { rename, rm } from "node:fs/promises";
import { addAbortSignal, Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { AppTheme } from "../shared/desktop";
import { appLocale, t } from "../shared/i18n";
import {
  formatPlaybackTime,
  previewMediaKind,
  previewMediaMime,
  type MediaViewerInfo,
  type AttachmentViewerKind,
} from "../shared/media-viewer";
import { BUFFERED_ENTRY_LIMIT, StoreEntry } from "./archive-io";
import { requireDiskSpace } from "./archive-write";
import { MediaTrackSession } from "./media-tracks";
import { attachPlayerWindow } from "./player-window";
import type { PlaybackSnapshot } from "../shared/playback";
import {
  assertPassiveSvg,
  detectMediaType,
  mediaContainerType,
  publicationRasterSize,
} from "./media";

export const mediaScheme = "mardikor-media";

type MediaWindowSource = {
  owner?: BrowserWindow;
  project: string;
  resource: string;
  theme: AppTheme;
  devUrl?: string;
};

function mediaPng(png: unknown, message: string) {
  if (!(png instanceof Uint8Array) || png.byteLength > 64 * 1024 * 1024)
    throw new Error(message);
  const data = Buffer.from(png);
  if (detectMediaType(data) !== "image/png") throw new Error(message);
  publicationRasterSize(data);
  return data;
}

function copyMediaPng(data: Buffer<ArrayBuffer>) {
  return clipboard.write([
    new ClipboardItem({ "image/png": new Blob([data], { type: "image/png" }) }),
  ]);
}

export function handleVideoFrame(source: MediaWindowSource, action: unknown, frame: unknown) {
  const message = t("无法读取当前视频帧。");
  if ((action !== "copy" && action !== "view") || !frame || typeof frame !== "object" ||
      !("png" in frame) || !("seconds" in frame) || typeof frame.seconds !== "number" ||
      !Number.isFinite(frame.seconds) || frame.seconds < 0)
    throw new Error(message);
  const data = mediaPng(frame.png, message);
  if (action === "copy") return copyMediaPng(data);
  const timestamp = formatPlaybackTime(frame.seconds).replaceAll(":", "-");
  const milliseconds = String(Math.floor((frame.seconds % 1) * 1000)).padStart(3, "0");
  const name = `${path.posix.parse(source.resource).name}-${t("视频帧")}-${timestamp}-${milliseconds}.png`;
  return openMediaWindow({ ...source, resource: name, kind: "image", entry: new StoreEntry(name, data) });
}

export function serveMedia(
  request: Request,
  entry: { header: Pick<StoreEntry["header"], "size">; data: StoreEntry["data"] },
  mime: string,
  lease?: AbortSignal,
) {
  const size = entry.header.size;
  const headers = {
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method === "HEAD") {
    return new Response(null, {
      headers: { ...headers, "Content-Length": String(size) },
    });
  }
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const range = request.headers.get("range");
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    }
    if (!match || (!match[1] && !match[2]) || start > end) {
      return new Response(null, {
        status: 416,
        headers: { ...headers, "Content-Range": `bytes */${size}` },
      });
    }
  }
  // Bound copies to a chunk while allowing Chromium to seek with range requests.
  let offset = start;
  const bytes = entry.data;
  const signal = lease ? AbortSignal.any([request.signal, lease]) : request.signal;
  const body = Buffer.isBuffer(bytes)
    ? new ReadableStream<Uint8Array>({
        pull(controller) {
          signal.throwIfAborted();
          const next = Math.min(offset + 256 * 1024, end + 1);
          if (next > offset)
            controller.enqueue(new Uint8Array(bytes.subarray(offset, next)));
          offset = next;
          if (offset > end) controller.close();
        },
      })
    : (Readable.toWeb(addAbortSignal(signal, bytes.stream(start, end))) as
        ReadableStream<Uint8Array>);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "Content-Length": String(end - start + 1),
      ...(range && {
        "Content-Range": `bytes ${start}-${end}/${size}`,
      }),
    },
  });
}

export async function serveArtwork(request: Request, tracks: MediaTrackSession, signal: AbortSignal) {
  const cover = await tracks.artwork();
  return cover && !signal.aborted
    ? serveMedia(request, { header: { size: cover.bytes.length }, data: cover.bytes }, cover.mime, signal)
    : new Response(null, { status: 404 });
}

function mediaBounds(kind: AttachmentViewerKind, owner?: BrowserWindow) {
  const { workArea } = owner
    ? screen.getDisplayMatching(owner.getBounds())
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = Math.min(workArea.width, kind === "audio" ? 800 : 1040);
  const height = Math.min(workArea.height, kind === "audio" ? 500 : 740);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width, height,
  };
}

function mediaBackground(theme: AppTheme) {
  return theme === "dark" ? "#141414" : theme === "warm" ? "#eee6d8" : "#f4f6fa";
}

export type MediaWindowShell = ReturnType<typeof createMediaWindowShell>;

// The shell owns a fresh session. No media protocol or file is bound until publish.
export function createMediaWindowShell({
  owner,
  devUrl,
  theme,
  kind = "video",
}: Pick<MediaWindowSource, "owner" | "devUrl" | "theme"> & { kind?: AttachmentViewerKind }) {
  const bounds = mediaBounds(kind, owner);
  let assigned = false;
  let rendererReady = false;
  let painted = false;
  let mounted = false;
  let presented = false;
  let mediaRequest: ((request: Request) => Promise<Response>) | undefined;
  let resolveInfo!: (info: MediaViewerInfo | null) => void;
  const info = new Promise<MediaViewerInfo | null>((resolve) => { resolveInfo = resolve; });
  const window = new BrowserWindow({
    title: "Mardikor",
    icon: path.join(app.getAppPath(), "assets/icon.png"),
    ...bounds,
    minWidth: Math.min(bounds.width, 480),
    minHeight: Math.min(bounds.height, kind === "audio" ? 144 : 300),
    frame: false,
    show: false,
    backgroundColor: mediaBackground(theme),
    webPreferences: {
      preload: path.join(__dirname, "media-preload.cjs"),
      partition: `media-${randomUUID()}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: process.env.MARDIKOR_HEADLESS !== "offscreen",
      offscreen: process.env.MARDIKOR_HEADLESS === "offscreen",
    },
  });
  const contents = window.webContents;
  const session = contents.session;
  // Chromium creates the renderer's URL loader when the page loads.
  // Install an empty handler first and bind the file only when assigned.
  session.protocol.handle(mediaScheme, (request) =>
    mediaRequest?.(request) ?? new Response(null, { status: 404 }),
  );
  const file = path.join(__dirname, "../dist/media-viewer.html");
  const url = devUrl
    ? new URL("/media-viewer.html", devUrl).href
    : pathToFileURL(file).href;
  window.on("page-title-updated", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  session.setPermissionRequestHandler((sender, permission, callback) => {
    callback(sender === contents && assigned && permission === "fullscreen");
  });
  session.setPermissionCheckHandler(
    (sender, permission) => sender === contents && assigned && permission === "fullscreen",
  );
  session.webRequest.onHeadersReceived({ urls: [url] }, (details, callback) => {
    const script = devUrl ? "'self' 'unsafe-inline'" : "'self'";
    const connect = devUrl
      ? `'self' ${new URL(devUrl).origin.replace(/^http/, "ws")}`
      : "'none'";
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          `default-src 'self'; script-src ${script}; style-src 'self' 'unsafe-inline'; img-src ${mediaScheme}:; media-src ${mediaScheme}:; connect-src ${connect}; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`,
        ],
      },
    });
  });
  function checkSender(event: Electron.IpcMainInvokeEvent) {
    if (
      event.senderFrame !== contents.mainFrame ||
      event.senderFrame?.url !== url
    )
      throw new Error(t("不受信任的 IPC 来源。"));
  }
  contents.ipc.handle("media:info", (event) => {
    checkSender(event);
    return info;
  });
  contents.ipc.handle("media:ready", (event) => {
    checkSender(event);
    rendererReady = true;
  });
  contents.ipc.handle("media:present", (event) => {
    checkSender(event);
    mounted = true;
    show();
  });
  function show() {
    if (presented || !assigned || !painted || !mounted || process.env.MARDIKOR_HEADLESS) return;
    presented = true;
    window.show();
  }
  window.once("ready-to-show", () => {
    painted = true;
    show();
  });
  contents.on("render-process-gone", () => {
    if (!assigned && !window.isDestroyed()) window.destroy();
  });
  window.once("closed", () => {
    resolveInfo(null);
    mediaRequest = undefined;
    session.protocol.unhandle(mediaScheme);
    session.setPermissionRequestHandler(null);
    session.setPermissionCheckHandler(null);
    session.webRequest.onHeadersReceived(null);
  });
  void (devUrl ? window.loadURL(url) : window.loadFile(file)).catch((error) => {
    if (window.isDestroyed()) return;
    window.destroy();
    if (!assigned) return;
    if (!owner) dialog.showErrorBox(t("无法打开媒体查看窗口。"), String(error));
    else if (!owner.isDestroyed())
      void dialog.showMessageBox(owner, {
        type: "error",
        message: t("无法打开媒体查看窗口。"),
        detail: String(error),
      });
  });
  return {
    window, contents, checkSender,
    isReady: () => rendererReady && painted && !assigned,
    publish(next: MediaViewerInfo, request?: typeof mediaRequest) {
      mediaRequest = request;
      assigned = true;
      resolveInfo(next);
    },
  };
}

export function openMediaWindow({
  owner,
  project,
  resource,
  kind,
  entry,
  theme,
  devUrl,
  restricted = false,
  playback,
}: MediaWindowSource & {
  kind: AttachmentViewerKind;
  entry: StoreEntry;
  restricted?: boolean;
  playback?: PlaybackSnapshot;
}, shell?: MediaWindowShell) {
  const extensionMime = previewMediaMime(resource);
  const sample = entry.prefix(128 * 1024);
  const detected = detectMediaType(sample);
  const containerMime = mediaContainerType(sample, extensionMime);
  const mediaKind = previewMediaKind(containerMime);
  if (kind === "attachment") kind = mediaKind ?? "attachment";
  let available = !!mediaKind && mediaKind === kind;
  if (kind === "image" && entry.header.size > BUFFERED_ENTRY_LIMIT)
    available = false;
  if (available && containerMime === "image/svg+xml") {
    try {
      assertPassiveSvg(entry.getData());
    } catch {
      available = false;
    }
  }
  const truncated = entry.header.size > sample.length;
  let previewText: string | undefined;
  const pdf = sample.subarray(0, 5).toString("ascii") === "%PDF-";
  if (kind === "attachment" && !detected && !pdf && sample.length) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(sample, {
        stream: truncated,
      });
      const binary = Array.from(decoded).some((character) => {
        const code = character.charCodeAt(0);
        return (code < 32 && !"\t\r\n".includes(character)) || (code >= 127 && code <= 159);
      });
      if (!binary) previewText = decoded;
    } catch {
      /* Opaque attachment. */
    }
  }
  const mediaBase = `${mediaScheme}://viewer/${randomUUID()}`;
  const src = `${mediaBase}/resource`;
  const coverSrc = `${mediaBase}/cover`;
  const info: MediaViewerInfo = {
    kind,
    name: path.posix.basename(resource),
    path: resource,
    bytes: entry.header.size,
    mime:
      containerMime ??
      (pdf
        ? "application/pdf"
        : previewText !== undefined
          ? "text/plain"
          : "application/octet-stream"),
    src: available ? src : null,
    artwork: kind === "audio" && available ? coverSrc : undefined,
    playback,
    restricted,
    text: previewText,
    truncated,
    locale: appLocale(),
    theme,
  };
  const title =
    kind === "image"
      ? t("图片查看器")
      : kind === "video"
        ? t("视频播放器")
        : kind === "audio"
          ? t("音频播放器")
          : t("附件详情");
  const { window, contents, checkSender, publish } =
    shell ?? createMediaWindowShell({ owner, devUrl, theme, kind });
  if (shell) {
    const bounds = mediaBounds(kind, owner);
    window.setMinimumSize(Math.min(bounds.width, 480), Math.min(bounds.height, kind === "audio" ? 144 : 300));
    window.setBounds(bounds);
  }
  window.setBackgroundColor(mediaBackground(theme));
  window.setTitle(`${info.name} — ${title}`);
  const lifetime = new AbortController();
  const tracks = (kind === "video" || kind === "audio") && info.src
    ? new MediaTrackSession(() => entry, src, kind, lifetime.signal, restricted)
    : undefined;
  async function handleMediaRequest(request: Request) {
    if (request.url === src) return serveMedia(request, entry, info.mime, lifetime.signal);
    if (tracks && request.url === info.artwork) return serveArtwork(request, tracks, lifetime.signal);
    const variant = tracks?.variant(request.url);
    return variant ? serveMedia(request, variant.entry, variant.mime, lifetime.signal)
      : new Response(null, { status: 404 });
  }

  function playbackTracks(event: Electron.IpcMainInvokeEvent) {
    checkSender(event);
    if (!tracks) throw new Error(t("媒体预览参数无效。"));
    return tracks;
  }
  contents.ipc.handle("media:tracks", (event) => playbackTracks(event).info());
  contents.ipc.handle("media:subtitle", (event, index) => playbackTracks(event).subtitle(index));
  contents.ipc.handle("media:audio-track", (event, index, current) => playbackTracks(event).switchAudio(index, current));
  const playerWindow = tracks && (kind === "audio" || kind === "video")
    ? attachPlayerWindow(window, kind, checkSender) : undefined;
  if (playerWindow) contents.ipc.handle("media:copy-statistics", (event, text: unknown) => {
    checkSender(event);
    if (typeof text !== "string" || text.length > 16384) throw new Error(t("媒体预览参数无效。"));
    clipboard.writeText(text);
  });
  contents.ipc.handle("media:window", (event, action: unknown) => {
    checkSender(event);
    if (playerWindow && (action === "pin" || action === "compact")) return playerWindow(action);
    if (action === "minimize") window.minimize();
    else if (action === "maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === "close") window.close();
    else throw new Error(t("媒体预览参数无效。"));
  });
  const reportMaximized = () =>
    contents.send("media:maximized", window.isMaximized());
  window.on("maximize", reportMaximized);
  window.on("unmaximize", reportMaximized);
  contents.ipc.handle("media:save", async (event) => {
    checkSender(event);
    const result = await dialog.showSaveDialog(window, {
      title: t("提取原文件"),
      defaultPath: path.join(app.getPath("downloads"), info.name),
    });
    if (result.canceled || !result.filePath || window.isDestroyed())
      return false;
    const normalize = (value: string) =>
      process.platform === "win32"
        ? path.resolve(value).toLowerCase()
        : path.resolve(value);
    if (normalize(result.filePath) === normalize(project))
      throw new Error(t("不能覆盖当前工程文件。"));
    requireDiskSpace(result.filePath, entry.header.size, t("提取原文件"));
    const temporary = path.join(
      path.dirname(result.filePath),
      `.mardikor-${randomUUID()}.tmp`,
    );
    let crc = 0;
    const bytes = entry.data;
    try {
      const input = Buffer.isBuffer(bytes)
        ? Readable.from([bytes])
        : bytes.stream(0, entry.header.size - 1);
      await pipeline(
        input,
        new Transform({
          transform(chunk: Buffer, _encoding, next) {
            crc = crc32(chunk, crc);
            next(null, chunk);
          },
        }),
        fs.createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
      );
      if (entry.crc !== undefined && entry.crc !== crc)
        throw new Error(t("实际大小或 CRC 不一致：{0}", resource));
      if (window.isDestroyed()) return false;
      await rename(temporary, result.filePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return true;
  });
  contents.ipc.handle("media:copy-image", (event, png: unknown) => {
    checkSender(event);
    const message = t("无法复制图片。");
    if (info.kind !== "image" || !info.src) throw new Error(message);
    return copyMediaPng(mediaPng(png, message));
  });
  const frameWindows = new Set<BrowserWindow>();
  contents.ipc.handle("media:video-frame", (event, action: unknown, frame: unknown) => {
    checkSender(event);
    if (info.kind !== "video" || !info.src) throw new Error(t("无法读取当前视频帧。"));
    const result = handleVideoFrame({ owner: window, project, resource, theme, devUrl }, action, frame);
    if (!(result instanceof BrowserWindow)) return result;
    frameWindows.add(result);
    result.once("closed", () => frameWindows.delete(result));
  });
  window.once("closed", () => {
    lifetime.abort();
    for (const frame of frameWindows) frame.destroy();
    if (Buffer.isBuffer(entry.data)) entry.data.fill(0);
  });
  publish(info, info.src ? handleMediaRequest : undefined);
  return window;
}
