import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import type { ToolStatus, ToolInfo } from "../../shared/mdx-web";
import { desktop } from "../services/desktop";

export function MdxTools({
  onBuild,
  active,
}: {
  onBuild: (manifest: string) => void;
  active: boolean;
}) {
  const [info, setInfo] = useState<ToolInfo>();
  const [status, setStatus] = useState<ToolStatus>();
  const [script, select] = useState("");
  const [port, setPort] = useState(5173);
  const [error, report] = useState("");
  const [starting, setStarting] = useState(false);
  async function refresh() {
    try {
      const { info } = await desktop().mdxTools({ action: "info" });
      setInfo(info);
      const name =
        info?.scripts.find((s) => s.name === "dev" || s.name === "start")
          ?.name ??
        info?.scripts[0]?.name ??
        "";
      select(name);
      report("");
    } catch (e) {
      report(String(e));
    }
  }
  useEffect(() => {
    void refresh();
    const poll = setInterval(
      () =>
        void desktop()
          .mdxTools({ action: "monitor" })
          .then(setStatus)
          .catch(() => {}),
      950,
    );
    return () => clearInterval(poll);
  }, []);
  async function start() {
    if (!info) return;
    setStarting(true);
    report("");
    try {
      setStatus(
        await desktop().mdxTools({
          action: "start",
          script,
          port,
          manifest: info.manifest,
        }),
      );
    } catch (e) {
      report(String(e));
    } finally {
      setStarting(false);
    }
  }
  const statusParts = [
    status?.building ? t("构建 PID {0}", status.building) : "",
    status?.server ? t("服务 PID {0}", status.server) : "",
    status?.address || (starting ? t("等待服务…") : ""),
    `${status?.memory ?? 0} MiB`,
    `CPU ${status?.cpu ?? 0}%`,
  ].filter(Boolean);
  return (
    <section className="mdx-tools">
      <div className="mdx-tools-head">
        <h4>{t("本地工具链 · L4")}</h4>
        {info?.root && <code className="mdx-web-entry">{info.root}</code>}
      </div>
      <p className="mdx-tools-note">
        {t("以下插件和脚本以当前账户运行，可访问本机文件和网络。Web 预览权限仅约束页面。")}
      </p>
      {error && (
        <p className="mdx-permissions-alert" role="alert">
          {error}
        </p>
      )}
      {info && (
        <>
          <pre>{info.plugins.join("\n") || t("未配置自定义插件")}</pre>
          <div className="button-row">
            <button
              type="button"
              className="button small primary"
              onClick={() => onBuild(info.manifest)}
              disabled={!!status?.building}
            >
              {active ? t("重新构建") : t("构建并预览")}
            </button>
            <button
              type="button"
              className="button small"
              onClick={() => void refresh()}
            >
              {t("刷新工作区配置")}
            </button>
          </div>
          {info.scripts.length > 0 && (
            <div className="mdx-tools-dev">
              <h5>{t("开发服务")}</h5>
              <div className="mdx-tools-dev-controls">
                <select
                  aria-label={t("本地脚本")}
                  value={script}
                  onChange={(e) => select(e.target.value)}
                  disabled={!!status?.server || starting}
                >
                  {info.scripts.map((s) => (
                    <option key={s.name} value={s.name}>
                      npm run {s.name}
                    </option>
                  ))}
                </select>
                <label className="mdx-port-field">
                  <span>{t("127.0.0.1 端口")}</span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(+e.target.value)}
                    disabled={!!status?.server || starting}
                  />
                </label>
              </div>
              <pre>{info.scripts.find((s) => s.name === script)?.command}</pre>
              <div className="button-row">
                <button
                  type="button"
                  className="button small"
                  onClick={() => void start()}
                  disabled={!!status?.server || starting}
                >
                  {t("启动开发服务")}
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={!status?.server && !starting}
                  onClick={() =>
                    void desktop()
                      .mdxTools({ action: "stop" })
                      .then(setStatus, (e) => report(String(e)))
                  }
                >
                  {t("终止本地进程")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      <p className="mdx-tools-status" role="status">
        {statusParts.join(" · ")}
      </p>
      <details className="mdx-tools-audit">
        <summary>{t("构建日志与审计记录")}</summary>
        {status?.audit && (
          <small className="mdx-tools-audit-path">
            {t("本机审计文件")} · {status.audit}
          </small>
        )}
        <pre>{status?.logs.join("\n") || t("暂无构建记录")}</pre>
      </details>
    </section>
  );
}
