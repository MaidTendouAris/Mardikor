import { app, BrowserWindow, Menu, Tray } from "electron";
import path from "node:path";
import { t } from "../shared/i18n";

export const prelaunchArgument = "--background-prelaunch";
const loginItemName = "Mardikor.Prelaunch";

export function supportsLoginStart() {
  return process.platform === "win32" && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE;
}

export function setLoginStart(openAtLogin: boolean) {
  if (!supportsLoginStart() || process.env.MARDIKOR_HEADLESS) return;
  app.setLoginItemSettings({
    name: loginItemName,
    path: app.getPath("exe"),
    args: [prelaunchArgument],
    openAtLogin,
  });
}

export interface WarmWindow {
  window: BrowserWindow;
  isReady: () => boolean;
}

export class Prelaunch<Workspace extends WarmWindow, Media extends WarmWindow> {
  private tray?: Tray;
  private stopped = false;
  private workspace?: Workspace;
  private media?: Media;
  private workspaceTimer?: ReturnType<typeof setTimeout>;
  private mediaTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private openWorkspace: () => void,
    private warmWorkspace: () => Workspace,
    private warmMedia: () => Media,
  ) {}

  get resident() {
    return !!this.tray;
  }

  configure(enabled: boolean) {
    if (!enabled || this.stopped) {
      this.dispose();
      return;
    }
    if (!this.tray) {
      const tray = new Tray(path.join(app.getAppPath(), "assets/icon.png"));
      tray.setToolTip("Mardikor");
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: t("打开 Mardikor"), click: this.openWorkspace },
        { label: t("停止预启动"), click: () => this.stop() },
      ]));
      tray.on("double-click", this.openWorkspace);
      this.tray = tray;
    }
    this.schedule();
  }

  schedule() {
    clearTimeout(this.mediaTimer);
    clearTimeout(this.workspaceTimer);
    if (!this.resident) return;
    // Refill after a burst of opens, with the standalone player first.
    if (!this.media || this.media.window.isDestroyed())
      this.mediaTimer = setTimeout(() => { this.media = this.warm(this.warmMedia); }, 650);
    if (!this.workspace || this.workspace.window.isDestroyed())
      this.workspaceTimer = setTimeout(() => { this.workspace = this.warm(this.warmWorkspace); }, 1500);
  }

  private warm<Slot extends WarmWindow>(create: () => Slot) {
    if (!this.resident) return;
    try {
      return create();
    } catch (error) {
      console.error("Prelaunch failed:", error);
    }
  }

  takeWorkspace() {
    const slot = this.workspace;
    if (!slot || slot.window.isDestroyed() || !slot.isReady()) return;
    this.workspace = undefined;
    this.schedule();
    return slot;
  }

  takeMedia() {
    const slot = this.media;
    if (!slot || slot.window.isDestroyed() || !slot.isReady()) return;
    this.media = undefined;
    this.schedule();
    return slot;
  }

  private stop() {
    this.stopped = true;
    this.dispose();
    if (!BrowserWindow.getAllWindows().length) app.quit();
  }

  dispose() {
    clearTimeout(this.workspaceTimer);
    clearTimeout(this.mediaTimer);
    this.tray?.destroy();
    this.tray = undefined;
    const slots = [this.workspace, this.media];
    this.workspace = undefined;
    this.media = undefined;
    for (const slot of slots)
      if (slot && !slot.window.isDestroyed()) slot.window.destroy();
  }
}
