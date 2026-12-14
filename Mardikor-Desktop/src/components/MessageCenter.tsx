import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Bell, Check, CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import { appLocale, t } from "../../shared/i18n";
import { isMdxPreviewHint } from "../../shared/mdx-runtime";
import { sourceIssue } from "../../shared/source-diagnostics";
import type { ValidationIssue } from "../../shared/mdk";
import {
  clearHistory,
  dismissToast,
  getMessages,
  registerMessage,
  subscribeMessages,
  type Message,
  type MessageLevel,
} from "../services/messages";
import "../styles/messages.css";

const levels = {
  success: { icon: Check, label: "操作成功" },
  info: { icon: Info, label: "提示" },
  warning: { icon: TriangleAlert, label: "警告" },
  error: { icon: CircleAlert, label: "错误" },
} as const;

// A condition belongs to its view and disappears from the center when resolved.
export function CurrentMessage({
  text,
  level,
  source,
  details,
  announce = true,
  delay = 0,
  link,
  actionLabel,
  onAction,
}: {
  text: string;
  level: MessageLevel;
  source?: string;
  details?: Message["details"];
  announce?: boolean;
  delay?: number;
  link?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const id = useId();
  useEffect(() => {
    const register = () => registerMessage(id, { text, level, source, details, actionLabel, onAction }, announce);
    if (!delay) return register();
    let remove: (() => void) | undefined;
    const timer = setTimeout(() => { remove = register(); }, delay);
    return () => { clearTimeout(timer); remove?.(); };
  }, [id, text, level, source, details, actionLabel, onAction, announce, delay]);
  return link ? (
    <button
      type="button"
      className="message-reference"
      data-level={level}
      popoverTarget="window-message-center"
      title={text}
    >
      <CircleAlert size={15} aria-hidden="true" />
      {link}
    </button>
  ) : null;
}

type OpenIssue = (issue: ValidationIssue) => void;

function jumpLabel(issue: ValidationIssue) {
  return issue.location
    ? t(
        "跳转到第 {0} 行，第 {1} 列",
        issue.location.line,
        issue.location.column,
      )
    : issue.field
      ? t("定位字段 {0}", issue.field)
      : t("打开 {0}", issue.path ?? "");
}

export const SourceIssueMessage = memo(function SourceIssueMessage({
  path,
  content,
  mode,
  mdx = false,
  onOpen,
}: {
  path: string;
  content: string;
  mode?: string;
  mdx?: boolean;
  onOpen: OpenIssue;
}) {
  const issue = useMemo(
    () => sourceIssue(path, content, mode, mdx),
    [path, content, mode, mdx],
  );
  const jump = useMemo(() => issue && (() => onOpen(issue)), [issue, onOpen]);
  return (
    issue && (
      <CurrentMessage
        level="error"
        source={path}
        delay={450}
        text={issue.message}
        actionLabel={issue.location ? jumpLabel(issue) : t("打开 {0}", path)}
        onAction={jump}
      />
    )
  );
});

export const IssueMessage = memo(function IssueMessage({
  issues,
  projectDiagnostics,
  mdxDiagnostics,
  activePath,
  source,
  readonly,
  issueFiles,
  onOpen,
}: {
  issues: ValidationIssue[];
  projectDiagnostics?: boolean;
  mdxDiagnostics?: ValidationIssue[];
  activePath?: string;
  source: string;
  readonly?: boolean;
  issueFiles: ReadonlySet<string>;
  onOpen: OpenIssue;
}) {
  const problems = useMemo(() => {
    const visible = issues.filter((issue) => issue.severity !== "info");
    // Only the workspace filters preview hints. Delivery and publication keep the full report.
    if (!projectDiagnostics) return visible;
    const saved = visible.filter(issue => !isMdxPreviewHint(issue) &&
      !(mdxDiagnostics && issue.code.startsWith("app.mardikor.mdx.") &&
        (issue.location?.path ?? issue.path) === activePath));
    const live = mdxDiagnostics?.filter(issue => issue.status === "fail" &&
      !saved.some(item => item.code === issue.code && item.path === issue.path &&
        item.location?.line === issue.location?.line)) ?? [];
    return [...saved, ...live];
  }, [issues, projectDiagnostics, mdxDiagnostics, activePath]);
  const details = useMemo(
    () =>
      problems.map((issue) => {
        const path = issue.location?.path ?? issue.path;
        const canOpen = path && issueFiles.has(path);
        return {
          text: [
            t(levels[issue.severity].label),
            issue.path,
            issue.code,
            issue.message,
          ]
            .filter(Boolean)
            .join(" · "),
          actionLabel: canOpen ? jumpLabel(issue) : undefined,
          onAction: canOpen ? () => onOpen(issue) : undefined,
        };
      }),
    [problems, issueFiles, onOpen],
  );
  const first =
    details.find(
      (item, index) =>
        item.onAction &&
        problems[index].severity === "error" &&
        (problems[index].location || problems[index].field),
    ) ?? details.find((item) => item.onAction);
  if (!problems.length) return null;
  const errors = problems.filter((issue) => issue.severity === "error").length;
  const summary = t("{0} 项错误，{1} 项警告", errors, problems.length - errors);
  return (
    <CurrentMessage
      source={source}
      level={errors ? "error" : "warning"}
      text={
        readonly
          ? t(
              "工程只读。{0}。修复核心错误或使用支持所需能力的版本后可保存和交付。",
              summary,
            )
          : readonly === false && errors
            ? t("{0}。当前可保存，交付前需修复错误。", summary)
            : summary
      }
      details={details}
      actionLabel={first?.actionLabel}
      onAction={first?.onAction}
    />
  );
});

function MessageContent({
  message,
  expanded = false,
}: {
  message: Message;
  expanded?: boolean;
}) {
  const { icon: Icon, label } = levels[message.level];
  function action(label?: string, run?: () => void) {
    return (
      label &&
      run && (
        <button
          className="message-action"
          type="button"
          onClick={(event) => {
            event.currentTarget
              .closest<HTMLElement>(".message-center")
              ?.hidePopover();
            dismissToast(message.id);
            run();
          }}
        >
          {label}
        </button>
      )
    );
  }
  return (
    <>
      <span className="message-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="message-copy">
        <div className="message-meta">
          <strong>{t(label)}</strong>
          {message.source && (
            <span title={message.source}>{message.source}</span>
          )}
          {expanded && (
            <time dateTime={new Date(message.time).toISOString()}>
              {new Date(message.time).toLocaleTimeString(appLocale(), {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
          )}
          {message.count > 1 && <small>×{message.count}</small>}
        </div>
        <p>{message.text}</p>
        {action(message.actionLabel, message.onAction)}
        {expanded && message.details && (
          <details>
            <summary>{t("查看详情")}</summary>
            {message.details.map((detail, index) => (
              <div key={index} className="message-detail">
                <p>{detail.text}</p>
                {action(detail.actionLabel, detail.onAction)}
              </div>
            ))}
          </details>
        )}
      </div>
    </>
  );
}

function topSurface() {
  return (
    Array.from(document.querySelectorAll("dialog:modal")).at(-1) ??
    document.fullscreenElement ??
    document.body
  );
}

export function MessageCenter() {
  const { history, current, toast } = useSyncExternalStore(
    subscribeMessages,
    getMessages,
  );
  const panel = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const panelId = "window-message-center";
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const [paused, setPaused] = useState(false);
  const [host, setHost] = useState(topSurface);
  const active = Array.from(current.values()).reverse();
  const latest = Math.max(history[0]?.id ?? 0, active[0]?.id ?? 0);
  const unseen = [...active, ...history].filter(
    (item) => item.id > seen,
  ).length;

  useLayoutEffect(() => {
    const sync = () => setHost(topSurface());
    const changed = (event: Event) => {
      if (event.target instanceof HTMLDialogElement) sync();
    };
    // A modal can also be unmounted directly, without a close event.
    const observer = new MutationObserver(() => {
      if (!host.isConnected) sync();
    });
    if (host instanceof HTMLDialogElement && host.parentNode)
      observer.observe(host.parentNode, { childList: true });
    document.addEventListener("toggle", changed, true);
    document.addEventListener("fullscreenchange", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("toggle", changed, true);
      document.removeEventListener("fullscreenchange", sync);
    };
  }, [host, toast?.id]);
  useLayoutEffect(() => {
    setOpen(false);
  }, [host]);
  useEffect(() => {
    if (open) {
      setSeen(latest);
      if (toast) dismissToast(toast.id);
    }
  }, [open, latest, toast]);
  useLayoutEffect(() => {
    setPaused(false);
    if (toast && !open && popup.current?.isConnected)
      popup.current.showPopover();
  }, [toast, open, host]);
  useEffect(() => {
    if (!toast || open || paused) return;
    const timer = setTimeout(
      () => dismissToast(toast.id),
      toast.level === "error" || toast.level === "warning" ? 9000 : 3500,
    );
    return () => clearTimeout(timer);
  }, [toast, open, paused]);

  function rows(messages: Message[]) {
    return messages.map((message) => (
      <li key={message.id} data-level={message.level}>
        <MessageContent message={message} expanded />
      </li>
    ));
  }
  return (
    <>
      <button
        type="button"
        className="message-bell"
        popoverTarget={panelId}
        title={t("消息中心")}
        aria-label={t("消息中心")}
        aria-expanded={open}
        aria-description={unseen ? t("{0} 条未读消息", unseen) : undefined}
      >
        <Bell size={16} />
        {unseen > 0 && <i aria-hidden="true" />}
      </button>
      {createPortal(
        <>
          <div
            className="message-center"
            id={panelId}
            popover="auto"
            ref={panel}
            role="dialog"
            aria-label={t("消息中心")}
            onToggle={(event) =>
              setOpen(event.currentTarget.matches(":popover-open"))
            }
          >
            <header>
              <Bell size={16} />
              <strong>{t("消息中心")}</strong>
              <button
                className="message-close"
                aria-label={t("关闭消息中心")}
                popoverTarget={panelId}
                popoverTargetAction="hide"
              >
                <X size={16} />
              </button>
            </header>
            {open && (
              <div className="message-list">
                {!!active.length && (
                  <section>
                    <h3>{t("当前消息")}</h3>
                    <ul>{rows(active)}</ul>
                  </section>
                )}
                {!!history.length && (
                  <section>
                    <div className="message-section-head">
                      <h3>{t("最近消息")}</h3>
                      <button type="button" onClick={clearHistory}>
                        {t("清空记录")}
                      </button>
                    </div>
                    <ul>{rows(history)}</ul>
                  </section>
                )}
                {!active.length && !history.length && (
                  <p className="message-empty">{t("暂无消息")}</p>
                )}
              </div>
            )}
          </div>
          {toast && !open && (
            <div
              key={toast.id}
              ref={popup}
              popover="manual"
              className="toast"
              data-level={toast.level}
              role={toast.level === "error" ? "alert" : "status"}
              onPointerEnter={() => setPaused(true)}
              onPointerLeave={(event) =>
                setPaused(event.currentTarget.contains(document.activeElement))
              }
              onFocus={() => setPaused(true)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  setPaused(event.currentTarget.matches(":hover"));
              }}
            >
              <MessageContent message={toast} />
              <div className="message-toast-actions">
                <button
                  type="button"
                  aria-label={t("关闭提示")}
                  onClick={() => dismissToast(toast.id)}
                >
                  <X size={14} />
                </button>
                <button
                  type="button"
                  aria-label={t("查看消息记录")}
                  title={t("查看消息记录")}
                  onClick={() => {
                    panel.current?.showPopover();
                    panel.current?.querySelector("button")?.focus();
                  }}
                >
                  <Bell size={14} />
                </button>
              </div>
            </div>
          )}
        </>,
        host,
      )}
    </>
  );
}
