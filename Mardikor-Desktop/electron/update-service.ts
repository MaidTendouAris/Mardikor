import { CancellationError, CancellationToken } from "builder-util-runtime";
import type { AppUpdater } from "electron-updater";
import type { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor";
import { t } from "../shared/i18n";
import { releasePage, repositoryUrl, type AutomaticUpdateCheck, type UpdateStatus } from "../shared/updates";

export const updateInterval = 24 * 60 * 60 * 1000;
export interface UpdateStore {
  enabled(): boolean;
  lastChecked(): number;
  checked(at: number): void;
}
type Client = Pick<
  AppUpdater,
  | "on"
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "allowPrerelease"
  | "allowDowngrade"
  | "checkForUpdates"
  | "downloadUpdate"
  | "quitAndInstall"
>;
type UpdateResponse = Electron.IncomingMessage & { destroy(error?: Error): void };

function trackDownloadRequests(client: Client, token: CancellationToken) {
  // The pinned updater does not register every installer/range request with its token.
  const executor = (client as Client & { httpExecutor?: ElectronHttpExecutor }).httpExecutor;
  if (!executor) return;
  const createRequest = executor.createRequest;
  const active = new Map<Electron.ClientRequest, UpdateResponse | undefined>();
  const cancel = (request: Electron.ClientRequest) => {
    const response = active.get(request);
    if (!active.delete(request)) return;
    const error = new CancellationError();
    request.abort();
    response?.destroy(error);
    if (request.listenerCount("error")) request.emit("error", error);
  };
  executor.createRequest = function (options, onResponse) {
    const forget = () => active.delete(request);
    const request = createRequest.call(this, options, (response: UpdateResponse) => {
      if (!active.has(request)) {
        response.destroy();
        return;
      }
      active.set(request, response);
      // The outgoing request can close before the response body arrives.
      response.once("end", forget);
      response.once("aborted", forget);
      response.once("error", forget);
      onResponse(response);
    });
    active.set(request, undefined);
    request.once("error", forget);
    request.once("redirect", forget);
    if (token.cancelled) queueMicrotask(() => cancel(request));
    return request;
  };
  token.once("cancel", () => { for (const request of active.keys()) cancel(request); });
  return () => { executor.createRequest = createRequest; };
}

type CheckResult = Partial<UpdateStatus> & Pick<AutomaticUpdateCheck, "phase" | "message">;

function byteCount(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function failure(error: unknown): CheckResult {
  const message = error instanceof Error ? error.message : String(error);
  return { phase: "error", message: t("更新操作失败：{0}", message.slice(0, 1200)) };
}

export class UpdateService {
  private value: UpdateStatus;
  private checking?: Promise<UpdateStatus>;
  private downloading?: Promise<UpdateStatus>;
  private downloadToken?: CancellationToken;
  private installing = false;
  private downloadedVersion?: string;
  constructor(
    private client: Client,
    private store: UpdateStore,
    version: string,
    canInstall: boolean,
    private broadcast: (status: UpdateStatus) => void,
    private now = Date.now,
  ) {
    client.autoDownload = false;
    client.autoInstallOnAppQuit = false;
    client.allowPrerelease = false;
    client.allowDowngrade = false;
    this.value = {
      phase: "idle",
      currentVersion: version,
      lastChecked: store.lastChecked(),
      message: t("尚未检查更新。"),
      releaseNotes: "",
      releaseUrl: releasePage,
      canInstall,
    };
    client.on("download-progress", (info) => {
      if (!this.downloadToken || this.downloadToken.cancelled || this.value.phase !== "downloading") return;
      const total = byteCount(info.total) || undefined;
      const transferred = byteCount(info.transferred) ?? 0;
      const percent = total ? transferred / total * 100 : info.percent;
      this.set({
        progress: {
          transferred,
          total,
          bytesPerSecond: byteCount(info.bytesPerSecond),
          percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : undefined,
        },
      });
    });
    client.on("error", (error) => {
      // Requested operations report their promise rejection after the updater has cleaned up.
      if (this.value.phase !== "checking" && !this.downloadToken)
        this.set(failure(error));
    });
  }
  status() {
    return { ...this.value };
  }
  private set(value: Partial<UpdateStatus>) {
    this.value = { ...this.value, ...value };
    this.broadcast(this.status());
  }
  async automatic() {
    const last = this.store.lastChecked(),
      now = this.now();
    if (
      !this.store.enabled() ||
      (last > 0 && last <= now && now - last < updateInterval)
    )
      return this.status();
    return this.check(true);
  }
  check(automatic = false): Promise<UpdateStatus> {
    if (this.checking) return this.checking;
    if (this.downloadToken || this.installing || this.value.phase === "preparing")
      return Promise.resolve(this.status());
    this.checking = (async () => {
      const at = this.now();
      let result: CheckResult;
      try {
        this.store.checked(at);
        this.set({
          phase: "checking",
          lastChecked: at,
          latestVersion: undefined,
          targetBytes: undefined,
          progress: undefined,
          releaseNotes: "",
          releaseUrl: releasePage,
          message: t("正在检查 GitHub Releases…"),
        });
        const checked = await this.client.checkForUpdates();
        if (!checked) {
          result = {
            phase: "idle",
            message: t("当前运行环境不支持在线检查，请在正式安装版中检查更新。"),
          };
        } else if (!checked.isUpdateAvailable) {
          result = { phase: "current", message: t("当前已是最新版本。") };
        } else {
          const info = checked.updateInfo;
          const notes = typeof info.releaseNotes === "string"
            ? info.releaseNotes
            : info.releaseNotes?.find((note) => note.version === info.version)?.note ?? "";
          const downloaded = this.downloadedVersion === info.version;
          result = {
            phase: downloaded ? "downloaded" : "available",
            latestVersion: info.version,
            targetBytes: byteCount(info.files?.find((file) => /\.exe(?:[?#]|$)/i.test(file.url))?.size) || undefined,
            releaseUrl: `${repositoryUrl}/releases/tag/v${encodeURIComponent(info.version)}`,
            releaseNotes: notes.slice(0, 12000),
            message: downloaded ? t("更新已下载，等待手动安装。") : t("发现新版本 {0}，请手动下载。", info.version),
          };
        }
      } catch (error) {
        result = failure(error);
      }
      this.set({
        ...result,
        lastChecked: at,
        automaticCheck: automatic
          ? { at, phase: result.phase, message: result.message }
          : this.value.automaticCheck,
      });
      return this.status();
    })().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }
  download(): Promise<UpdateStatus> {
    if (this.downloading) return this.downloading;
    if (!this.value.canInstall)
      throw new Error(t("此版本请从发布页下载对应安装包或便携版。"));
    const version = this.value.latestVersion;
    if (!version || !["available", "error"].includes(this.value.phase))
      throw new Error(t("请先检查并选择可用更新。"));
    const token = new CancellationToken();
    this.downloadToken = token;
    this.set({
      phase: "downloading",
      progress: { transferred: 0 },
      message: t("正在下载更新。"),
    });
    this.downloading = Promise.resolve().then(async () => {
      const restoreTransport = trackDownloadRequests(this.client, token);
      try {
        if (!token.cancelled) await this.client.downloadUpdate(token);
        if (!token.cancelled) {
          this.downloadedVersion = version;
          this.set({
            phase: "downloaded",
            progress: undefined,
            message: t("更新已下载。点击安装并重启后，将沿用当前安装设置并自动重启。"),
          });
        }
      } catch (error) {
        if (!token.cancelled) this.set({ ...failure(error), progress: undefined });
      } finally {
        if (token.cancelled) {
          this.set({ phase: "available", progress: undefined, message: t("已停止下载更新。") });
        }
        restoreTransport?.();
        token.dispose();
        this.downloadToken = undefined;
        this.downloading = undefined;
      }
      return this.status();
    });
    return this.downloading;
  }
  cancelDownload() {
    const token = this.downloadToken;
    if (!token || token.cancelled) return this.status();
    this.set({ phase: "cancelling", message: t("正在停止下载…") });
    token.cancel();
    return this.status();
  }
  async install(prepare: () => Promise<boolean>) {
    if (this.installing) return this.status();
    if (!this.value.canInstall || this.value.phase !== "downloaded")
      throw new Error(t("请先手动下载更新。"));
    this.installing = true;
    this.set({
      phase: "preparing",
      message: t("正在准备安装并处理所有窗口的未保存内容…"),
    });
    try {
      if (!(await prepare())) {
        this.set({
          phase: "downloaded",
          message: t("已取消安装。更新文件保留，文档仍保持打开。"),
        });
        return this.status();
      }
      this.client.quitAndInstall(true, true);
    } catch (error) {
      this.set({
        phase: "downloaded",
        message: t("安装未开始：{0}", String(error).slice(0, 1000)),
      });
    } finally {
      this.installing = false;
    }
    return this.status();
  }
}
