import { MdxTools } from "./MdxTools";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileDown,
  PanelTop,
  Square,
  Trash2,
} from "lucide-react";
import { t } from "../../shared/i18n";
import type { WebBounds, WebMode, WebResult } from "../../shared/mdx-web";
import type { Buffers } from "./MdxPreview";
import type { TrustController } from "./MdxPermissions";
import { desktop } from "../services/desktop";
import { safeGrant } from "../../shared/mdx-trust";

function isViewportOccluded(rect: DOMRect): boolean {
  if (rect.width < 2 || rect.height < 2) return true;
  if (document.hidden) return true;
  if (
    document.querySelector("dialog[open], .menu-dismiss, .update-preparing")
  ) {
    return true;
  }
  const overlays = document.querySelectorAll(
    "[data-radix-popper-content-wrapper], [popover]:popover-open, .editor-context-menu, .project-context-menu",
  );
  for (const el of overlays) {
    const r = el.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      r.left < rect.right &&
      r.right > rect.left &&
      r.top < rect.bottom &&
      r.bottom > rect.top
    ) {
      return true;
    }
  }
  return false;
}

export function SnapshotButton({ entry }: { entry: string }) {
  const [message, set] = useState("");
  return (
    <span className="mdx-snapshot-wrap">
      <button
        type="button"
        className="button small"
        onClick={async () => {
          try {
            const output = await desktop().dialog(
              "save-pdf",
              entry
                .split("/")
                .pop()
                ?.replace(/\.mdx$/i, ".pdf"),
            );
            if (output)
              set(
                (await desktop().mdxWeb({ action: "print", entry, output }))
                  .message ?? "",
              );
          } catch (e) {
            set(String(e));
          }
        }}
      >
        <FileDown size={13} aria-hidden="true" />
        {t("运行态快照 PDF")}
      </button>
      {message && <small className="mdx-snapshot-msg">{message}</small>}
    </span>
  );
}

export function MdxWebRuntime({
  entry,
  buffers,
  control,
  revision,
}: {
  entry: string;
  buffers: Buffers;
  control: TrustController;
  revision?: string;
}) {
  const local = control.status?.level === 4;
  const [build, run] = useState<{ manifest: string }>();
  const [ticket] = useState(() => crypto.randomUUID());
  const [stats, set] = useState<WebResult>({});
  const [error, report] = useState("");
  const [mode, setMode] = useState<WebMode>("embedded");
  const [toolsOpen, setToolsOpen] = useState(true);
  const modeRef = useRef<WebMode>(mode);
  modeRef.current = mode;
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastBoundsKey = useRef("");

  const detached = mode === "detached";
  const ready = !!stats.elapsed;
  const waitingManual = local && !build;

  const measureBounds = useCallback((): WebBounds => {
    const el = viewportRef.current;
    if (modeRef.current !== "embedded" || !el || error || waitingManual) {
      return { x: 0, y: 0, width: 0, height: 0, visible: false };
    }
    const rect = el.getBoundingClientRect();
    const visible = !isViewportOccluded(rect);
    return {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(0, Math.round(rect.width)),
      height: Math.max(0, Math.round(rect.height)),
      visible,
    };
  }, [error, waitingManual]);

  const sendBounds = useCallback(
    (force = false) => {
      if (modeRef.current !== "embedded") return;
      const bounds = measureBounds();
      const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height},${bounds.visible ? 1 : 0}`;
      if (!force && key === lastBoundsKey.current) return;
      lastBoundsKey.current = key;
      void desktop()
        .mdxWeb({ action: "bounds", bounds })
        .catch(() => {});
    },
    [measureBounds],
  );

  useEffect(() => {
    const poll = setInterval(
      () =>
        void desktop()
          .mdxWeb({ action: "metrics" })
          .then((v) => {
            set(v);
            if (v.mode && v.mode !== modeRef.current) {
              modeRef.current = v.mode;
              setMode(v.mode);
              lastBoundsKey.current = "";
            }
          })
          .catch(() => {}),
      900,
    );
    return () => {
      clearInterval(poll);
      void desktop()
        .mdxWeb({ action: "stop", ticket })
        .catch(() => {});
    };
  }, [ticket]);

  useEffect(() => {
    if (local && !build) return;
    const timer = setTimeout(
      () =>
        void desktop()
          .mdxWeb({
            action: "preview",
            entry,
            ticket,
            manifest: build?.manifest,
            mode: modeRef.current,
            bounds: modeRef.current === "embedded" ? measureBounds() : undefined,
            buffers: Object.entries(buffers).map(([p, b]) => [p, b.content]),
          })
          .then(
            (v) => {
              set(v);
              report("");
              lastBoundsKey.current = "";
              requestAnimationFrame(() => sendBounds(true));
            },
            (e) => report(String(e)),
          ),
      220,
    );
    return () => clearTimeout(timer);
  }, [entry, ticket, buffers, revision, local, build, measureBounds, sendBounds]);

  useEffect(() => {
    if (detached) {
      lastBoundsKey.current = "";
      return;
    }
    let frame = 0;
    const schedule = (force = false) => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        sendBounds(force);
      });
    };
    schedule(true);
    const resizeObserver = new ResizeObserver(() => schedule());
    if (viewportRef.current) resizeObserver.observe(viewportRef.current);
    resizeObserver.observe(document.documentElement);
    const mutationObserver = new MutationObserver(() => schedule());
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "style", "class", "data-state"],
    });
    const onChange = () => schedule();
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    document.addEventListener("visibilitychange", onChange);
    document.addEventListener("toggle", onChange, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
      document.removeEventListener("visibilitychange", onChange);
      document.removeEventListener("toggle", onChange, true);
    };
  }, [detached, sendBounds, toolsOpen, error, waitingManual]);

  const toggleMode = useCallback(async () => {
    const next: WebMode = modeRef.current === "detached" ? "embedded" : "detached";
    modeRef.current = next;
    lastBoundsKey.current = "";
    setMode(next);
    const bounds = next === "embedded" ? measureBounds() : undefined;
    try {
      const nextStats = await desktop().mdxWeb({
        action: "mode",
        mode: next,
        bounds,
      });
      set(nextStats);
      if (next === "embedded") {
        requestAnimationFrame(() => sendBounds(true));
      }
    } catch (e) {
      report(String(e));
    }
  }, [measureBounds, sendBounds]);

  const statusText = ready
    ? t("已就绪 · {0} ms", stats.elapsed ?? 0)
    : waitingManual
      ? t("等待手动启动")
      : t("正在打包与渲染…");

  const networkSummary = `${
    control.status?.hosts.length
      ? t("网络 · {0}", control.status.hosts.join(", "))
      : t("离线运行")
  } · ${
    control.status?.storage
      ? t("存储 {0} B", stats.storage ?? 0)
      : t("临时存储")
  }`;

  if (detached) {
    return (
      <div className="mdx-web-detached-wrap">
        <section className="mdx-web-runtime mdx-web-detached">
          <header className="mdx-web-header">
            <div>
              <span
                className={`mdx-web-badge level-${control.status?.level ?? 3}`}
              >
                L{control.status?.level ?? 3}
              </span>
              <h3>{t("独立 Web 预览")}</h3>
            </div>
            <code className="mdx-web-entry">{entry}</code>
          </header>
          {error ? (
            <p className="mdx-permissions-alert" role="alert">
              {error}
            </p>
          ) : (
            <div className="mdx-web-metrics">
              <div className="mdx-metric">
                <span>{t("运行状态")}</span>
                <strong>{statusText}</strong>
              </div>
              <div className="mdx-metric">
                <span>{t("模块与资源")}</span>
                <strong>
                  {ready
                    ? t(
                        "{0} 个文件 · {1} MiB · CPU {2}%",
                        stats.modules ?? 0,
                        stats.memory ?? 0,
                        stats.cpu ?? 0,
                      )
                    : "—"}
                </strong>
              </div>
              <div className="mdx-metric">
                <span>{t("网络与存储")}</span>
                <strong>{networkSummary}</strong>
              </div>
            </div>
          )}
          <div className="button-row">
            {ready && (
              <button
                type="button"
                className="button small primary"
                onClick={() => void desktop().mdxWeb({ action: "focus" })}
              >
                <ExternalLink size={13} aria-hidden="true" />
                {t("显示预览窗口")}
              </button>
            )}
            <button
              type="button"
              className="button small"
              aria-pressed={true}
              onClick={() => void toggleMode()}
            >
              <PanelTop size={13} aria-hidden="true" />
              {t("嵌入预览")}
            </button>
            {ready && <SnapshotButton entry={entry} />}
            <button
              type="button"
              className="button small"
              onClick={() => void control.apply(safeGrant)}
            >
              <Square size={12} aria-hidden="true" />
              {t("强制停止并回到 L1")}
            </button>
            {control.status?.storage && (
              <button
                type="button"
                className="button small"
                onClick={async () => {
                  await desktop().mdxWeb({ action: "clear" });
                  await control.apply(safeGrant);
                }}
              >
                <Trash2 size={13} aria-hidden="true" />
                {t("清空存储并停止")}
              </button>
            )}
          </div>
          {local && (
            <MdxTools
              active={!!build}
              onBuild={(manifest) => run({ manifest })}
            />
          )}
        </section>
      </div>
    );
  }

  return (
    <section className="mdx-web-runtime mdx-web-embedded">
      <header className="mdx-web-bar">
        <div className="mdx-web-bar-meta">
          <span className={`mdx-web-badge level-${control.status?.level ?? 3}`}>
            L{control.status?.level ?? 3}
          </span>
          <strong className="mdx-web-bar-status">{statusText}</strong>
          {ready && (
            <span className="mdx-web-bar-stats">
              {t(
                "{0} 个文件 · {1} MiB · CPU {2}%",
                stats.modules ?? 0,
                stats.memory ?? 0,
                stats.cpu ?? 0,
              )}
              {" · "}
              {networkSummary}
            </span>
          )}
        </div>
        <div className="mdx-web-bar-actions">
          {local && (
            <button
              type="button"
              className="button small"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((v) => !v)}
            >
              {toolsOpen ? (
                <ChevronUp size={13} aria-hidden="true" />
              ) : (
                <ChevronDown size={13} aria-hidden="true" />
              )}
              {t("本地工具链")}
            </button>
          )}
          <button
            type="button"
            className="button small"
            aria-pressed={false}
            onClick={() => void toggleMode()}
          >
            <ExternalLink size={13} aria-hidden="true" />
            {t("独立窗口")}
          </button>
          {ready && <SnapshotButton entry={entry} />}
          <button
            type="button"
            className="button small"
            onClick={() => void control.apply(safeGrant)}
          >
            <Square size={12} aria-hidden="true" />
            {t("强制停止并回到 L1")}
          </button>
          {control.status?.storage && (
            <button
              type="button"
              className="button small"
              onClick={async () => {
                await desktop().mdxWeb({ action: "clear" });
                await control.apply(safeGrant);
              }}
            >
              <Trash2 size={13} aria-hidden="true" />
              {t("清空存储并停止")}
            </button>
          )}
        </div>
      </header>
      {local && toolsOpen && (
        <div className="mdx-web-tools-dock">
          <MdxTools
            active={!!build}
            onBuild={(manifest) => run({ manifest })}
          />
        </div>
      )}
      {error ? (
        <div className="mdx-web-error-wrap">
          <p className="mdx-permissions-alert" role="alert">
            {error}
          </p>
        </div>
      ) : (
        <div ref={viewportRef} className="mdx-web-viewport">
          {!ready && (
            <div className="mdx-web-viewport-placeholder">
              <strong>{statusText}</strong>
              <span>
                {waitingManual
                  ? t("请在上方本地工具链面板点击「构建并预览」")
                  : entry}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
