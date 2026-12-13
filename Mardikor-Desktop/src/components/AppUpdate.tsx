import { appLocale, t } from "../../shared/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, RefreshCw, Square } from "lucide-react";
import type { UpdateAction, UpdateStatus } from "../../shared/updates";
import { desktop } from "../services/desktop";
import { renderReleaseNotes } from "../services/release-notes";
import { CurrentMessage } from "./MessageCenter";
import { notify as postMessage, type Notify } from "../services/messages";

export function useAppUpdate() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    if (!window.mardikor) return;
    let listening = true;
    let received = false;
    const unsubscribe = window.mardikor.onUpdate((next) => {
      received = true;
      setStatus(next);
    });
    void window.mardikor
      .update("status")
      .then((initial) => { if (listening && !received) setStatus(initial); })
      .catch(() => {});
    return () => { listening = false; unsubscribe(); };
  }, []);
  return status;
}
function formatBytes(bytes: number | undefined) {
  if (bytes === undefined) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return bytes.toLocaleString(appLocale(), { maximumFractionDigits: 2 }) + " " + units[unit];
}

export function UpdateControls({
  status,
  notify,
}: {
  status: UpdateStatus | null;
  notify: Notify;
}) {
  const [pending, setPending] = useState(false);
  const notes = status?.releaseNotes;
  const releaseUrl = status?.releaseUrl;
  const notesHtml = useMemo(
    () => (notes && releaseUrl ? renderReleaseNotes(notes, releaseUrl) : ""),
    [notes, releaseUrl],
  );
  async function perform(action: UpdateAction) {
    setPending(true);
    try {
      await desktop().update(action);
    } catch (error) {
      notify(String(error), true);
    } finally {
      setPending(false);
    }
  }
  const downloading = status?.phase === "downloading";
  const cancelling = status?.phase === "cancelling";
  const progress = status?.progress;
  const target = status?.targetBytes ?? progress?.total;
  const transferred = formatBytes(progress?.transferred);
  const transferredLabel = progress?.total && target !== progress.total
    ? transferred + " / " + formatBytes(progress.total)
    : transferred;
  const speed = progress?.bytesPerSecond;
  const busy = pending || downloading || cancelling ||
    status?.phase === "checking" || status?.phase === "preparing";
  const stop = () => void desktop().update("cancel-download").catch((error) => notify(String(error), true));
  return (
    <>
      <p>
        {t("当前版本：")}
        {status?.currentVersion ?? "—"}
        {status?.latestVersion ? t(" · 新版本：{0}", status.latestVersion) : ""}
      </p>
      <p role="status" aria-label={t("更新状态")}>
        {status?.message ?? t("正在读取更新状态…")}
      </p>
      {status?.lastChecked ? (
        <p className="muted">
          {t("上次检查：")}
          {new Date(status.lastChecked).toLocaleString(appLocale())}
        </p>
      ) : null}
      {(downloading || cancelling) && (
        <>
          <progress
            aria-label={t("更新下载进度")}
            max={100}
            value={progress?.percent}
          />
          <div className="update-progress-facts muted">
            <span>{t("目标文件 {0}", formatBytes(target))}</span>
            <span>{t("已下载 {0}", transferredLabel)}</span>
            <span>{t("速度 {0}", speed === undefined || cancelling ? "—" : t("{0}/秒", formatBytes(speed)))}</span>
          </div>
        </>
      )}
      <div className="update-actions">
        <button
          className="button"
          disabled={!status || busy}
          onClick={() => void perform("check")}
        >
          <RefreshCw size={15} />
          {t("立即检查更新")}
        </button>
        {status?.canInstall &&
          status.latestVersion &&
          ["available", "error"].includes(status.phase) && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() => void perform("download")}
            >
              <Download size={15} />
              {t("下载更新")}
            </button>
          )}
        {(downloading || cancelling) && (
          <button className="button" disabled={cancelling} onClick={stop}>
            <Square size={15} />
            {t("停止下载")}
          </button>
        )}
        {status?.phase === "downloaded" && (
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void perform("install")}
          >
            {t("安装并重启")}
          </button>
        )}
        <button
          className="button"
          onClick={() =>
            void desktop()
              .openExternal(
                status?.releaseUrl ??
                  "https://github.com/MaidTendouAris/Mardikor/releases",
              )
              .catch((error) => notify(String(error), true))
          }
        >
          <ExternalLink size={15} />
          {t("查看发布页")}
        </button>
      </div>
      {status && !status.canInstall && (
        <p className="muted">
          {t("便携版及当前运行环境请在发布页下载对应版本。")}
        </p>
      )}
      {notesHtml && (
        <details className="update-notes">
          <summary>{t("版本说明")}</summary>
          <div
            className="update-notes-content"
            dangerouslySetInnerHTML={{ __html: notesHtml }}
            onClick={(event) => {
              const href = (event.target as Element).closest<HTMLAnchorElement>(
                "a[href]",
              )?.href;
              if (!href) return;
              event.preventDefault();
              void desktop().openExternal(href)
                .catch((error) => notify(String(error), true));
            }}
          />
        </details>
      )}
    </>
  );
}
export function UpdateNotice({
  status,
  onOpen,
}: {
  status: UpdateStatus | null;
  onOpen: () => void;
}) {
  const automatic = status?.automaticCheck;
  const shown = useRef<number>(undefined);
  useEffect(() => {
    if (!automatic || shown.current === automatic.at) return;
    shown.current = automatic.at;
    postMessage(automatic.message, automatic.phase === "error" ? "error" : "info", t("自动检查更新"), {
      announce: automatic.phase === "available" || automatic.phase === "error",
      actionLabel: t("查看更新"),
      onAction: onOpen,
    });
  }, [automatic, onOpen]);
  const stop = useCallback(() => {
    void desktop().update("cancel-download").catch((error) => postMessage(String(error), true));
  }, []);
  if (!status || (automatic?.at === status.lastChecked &&
      automatic.phase === status.phase && automatic.message === status.message)) return null;
  if (status.phase === "downloading" || status.phase === "cancelling") {
    return <CurrentMessage level="info" source={t("更新状态")} text={status.message}
      actionLabel={status.phase === "downloading" ? t("停止下载") : t("查看更新")}
      onAction={status.phase === "downloading" ? stop : onOpen} />;
  }
  if (status.phase !== "available" && status.phase !== "downloaded" && status.phase !== "error") return null;
  return <CurrentMessage level={status.phase === "error" ? "error" : "info"}
    source={t("更新状态")} text={status.phase === "downloaded" ? t("更新已准备好") : status.message}
    actionLabel={t("查看更新")} onAction={onOpen} />;
}
