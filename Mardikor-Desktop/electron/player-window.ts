import { powerSaveBlocker, screen, type BrowserWindow, type Rectangle } from "electron";
import type { PlaybackKind, PlayerWindowState } from "../shared/media-viewer";
import { t } from "../shared/i18n";

type NormalWindow = {
  bounds: Rectangle;
  minimum: number[];
  pinned: boolean;
  maximized: boolean;
};

export function attachPlayerWindow(
  window: BrowserWindow,
  kind: PlaybackKind,
  checkSender: (event: Electron.IpcMainInvokeEvent) => void,
) {
  let normal: NormalWindow | undefined;
  // On fractional scale factors Windows may round both edges outwards.
  // Reuse the requested bounds until the user actually moves/resizes the window.
  let restored: { requested: Rectangle; observed: Rectangle } | undefined;
  let playing = false;
  let blocker: { id: number; display: boolean } | undefined;

  function updatePower() {
    const display = playing && kind === "video" && window.isVisible() && !window.isMinimized();
    if (blocker && (!playing || display !== blocker.display)) {
      powerSaveBlocker.stop(blocker.id);
      blocker = undefined;
    }
    if (playing && !blocker) {
      const id = powerSaveBlocker.start(display ? "prevent-display-sleep" : "prevent-app-suspension");
      blocker = { id, display };
    }
  }
  function clear() {
    playing = false;
    updatePower();
    if (process.platform === "win32" && !window.isDestroyed()) window.setProgressBar(-1);
  }
  window.on("show", updatePower);
  window.on("hide", updatePower);
  window.on("restore", updatePower);
  window.on("minimize", updatePower);
  window.once("closed", clear);
  window.webContents.on("render-process-gone", clear);
  window.webContents.on("did-start-loading", clear);
  window.webContents.ipc.handle("media:progress", (event, fraction: unknown, active: unknown) => {
    checkSender(event);
    if (
      typeof active !== "boolean" ||
      typeof fraction !== "number" ||
      !Number.isFinite(fraction) ||
      (fraction !== -1 && (fraction < 0 || fraction > 1))
    )
      throw new Error(t("媒体预览参数无效。"));
    if (playing !== active) {
      playing = active;
      updatePower();
    }
    if (process.platform === "win32")
      window.setProgressBar(fraction, { mode: active ? "normal" : "paused" });
  });

  function toggleCompact() {
    if (window.isFullScreen()) return;
    if (normal) {
      if (window.isMaximized()) window.unmaximize();
      window.setMinimumSize(normal.minimum[0], normal.minimum[1]);
      window.setBounds(normal.bounds);
      restored = { requested: normal.bounds, observed: window.getNormalBounds() };
      window.setAlwaysOnTop(normal.pinned);
      if (normal.maximized) window.maximize();
      normal = undefined;
      return;
    }
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    const bounds = window.getNormalBounds();
    const unchanged =
      restored &&
      (["x", "y", "width", "height"] as const).every((key) => bounds[key] === restored?.observed[key]);
    normal = {
      bounds: restored && unchanged ? restored.requested : bounds,
      minimum: window.getMinimumSize(),
      pinned: window.isAlwaysOnTop(),
      maximized: window.isMaximized(),
    };
    if (normal.maximized) window.unmaximize();
    const width = Math.min(440, workArea.width);
    const height = Math.min(kind === "audio" ? 164 : 282, workArea.height);
    window.setMinimumSize(Math.min(width, 360), Math.min(height, kind === "audio" ? 144 : 230));
    window.setBounds({
      x: workArea.x + Math.max(0, workArea.width - width - 20),
      y: workArea.y + Math.max(0, workArea.height - height - 20),
      width,
      height,
    });
    window.setAlwaysOnTop(true);
  }

  return (action: "pin" | "compact"): PlayerWindowState => {
    if (action === "pin") window.setAlwaysOnTop(!window.isAlwaysOnTop());
    else toggleCompact();
    return { compact: !!normal, pinned: window.isAlwaysOnTop() };
  };
}
