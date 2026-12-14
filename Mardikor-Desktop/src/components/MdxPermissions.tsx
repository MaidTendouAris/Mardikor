import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { ShieldAlert, SlidersHorizontal, X } from "lucide-react";
import { t } from "../../shared/i18n";
import { desktop } from "../services/desktop";
import {
  sandboxDefaults,
  sandboxRanges,
  validSandbox,
  type SandboxSettings,
} from "../../shared/mdx-runtime";
import {
  safeGrant,
  type Grant,
  type TrustStatus,
  type TrustRecord,
} from "../../shared/mdx-trust";

export type ConfigTab = "sandbox" | "web" | "local";
export interface WebCapabilities {
  storage: boolean;
  hosts: string[];
  device: boolean;
  timeout: number;
  memory: number;
}
const defaultWebCapabilities: WebCapabilities = {
  storage: safeGrant.storage,
  hosts: [],
  device: safeGrant.device,
  timeout: safeGrant.timeout,
  memory: safeGrant.memory,
};

export function useMdxTrust(file: string, enabled: boolean, revision?: string) {
  const [loaded, setLoaded] = useState<{
    file: string;
    status?: TrustStatus;
  }>();
  const status = enabled && loaded?.file === file ? loaded.status : undefined;
  const [session, setSession] = useState(0);
  const [explicit, setExplicit] = useState<string>();
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [reviewTab, setReviewTab] = useState<ConfigTab>("sandbox");
  const [webDraft, setWebDraft] = useState<{
    key: string;
    config: WebCapabilities;
    remember: boolean;
  }>();
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++generation.current;
    try {
      const { status } = await desktop().mdxTrust({ action: "status" });
      if (ticket !== generation.current) return;
      setLoaded({ file, status });
      setError("");
      if (status?.changed) {
        setReviewTab(status.changed >= 3 ? "web" : "sandbox");
        setReview(true);
      }
    } catch (e) {
      if (ticket === generation.current) {
        setLoaded(undefined);
        setError(String(e));
      }
    }
  }, [file]);
  useEffect(() => {
    if (!enabled) {
      setLoaded(undefined);
      setWebDraft(undefined);
      return;
    }
    void reload();
    const stop = desktop().onMdxReset(() => {
      setLoaded(undefined);
      setSession((v) => v + 1);
      setExplicit(undefined);
      setWebDraft(undefined);
      void reload();
    });
    return () => {
      generation.current++;
      stop();
    };
  }, [file, enabled, revision, reload]);

  const webConfig: WebCapabilities =
    status && webDraft?.key === status.key
      ? webDraft.config
      : status && status.level >= 3
        ? {
            storage: status.storage,
            hosts: status.hosts,
            device: status.device,
            timeout: status.timeout,
            memory: status.memory,
          }
        : defaultWebCapabilities;

  const remember =
    status && !status.protected
      ? webDraft?.key === status.key
        ? webDraft.remember
        : !!status.remember
      : false;

  const saveWebDraft = useCallback(
    (config: WebCapabilities, nextRemember: boolean) => {
      if (!status) return;
      setWebDraft({
        key: status.key,
        config: {
          ...config,
          storage: status.protected ? false : config.storage,
        },
        remember: status.protected ? false : nextRemember,
      });
    },
    [status],
  );

  const openConfig = useCallback(
    (tab?: ConfigTab) => {
      const level = status?.level ?? 1;
      setReviewTab(tab ?? (level >= 3 ? "web" : "sandbox"));
      setReview(true);
    },
    [status],
  );

  async function apply(grant: Grant, nextRemember = false) {
    if (!status) return;
    const sanitized: Grant = status.protected
      ? { ...grant, storage: false }
      : grant;
    const allowRemember = status.protected ? false : nextRemember;
    try {
      const response = await desktop().mdxTrust({
        action: "grant",
        key: status.key,
        digest: status.digest,
        grant: sanitized,
        remember: allowRemember,
      });
      setLoaded({ file, status: response.status });
      setExplicit(sanitized.level === 2 ? status.key : undefined);
      if (sanitized.level >= 3) {
        setWebDraft({
          key: status.key,
          config: {
            storage: sanitized.storage,
            hosts: sanitized.hosts,
            device: sanitized.device,
            timeout: sanitized.timeout,
            memory: sanitized.memory,
          },
          remember: allowRemember,
        });
      }
      setError("");
      setReview(false);
    } catch (e) {
      setError(String(e));
      setReview(true);
    }
  }
  return {
    status,
    apply,
    review,
    setReview,
    reviewTab,
    setReviewTab,
    openConfig,
    webConfig,
    remember,
    saveWebDraft,
    error,
    session,
    explicit: !!status && explicit === status.key,
  };
}
export type TrustController = ReturnType<typeof useMdxTrust>;
const names = ["安全静态", "受限沙箱", "完整 Web", "工程工具链"] as const;

export function MdxPermissions({
  control,
  sandboxSettings = sandboxDefaults,
  onSaveSandboxSettings,
}: {
  control: TrustController;
  sandboxSettings?: SandboxSettings;
  onSaveSandboxSettings?: (next: SandboxSettings) => Promise<void>;
}) {
  const { status, error } = control;
  const level = status?.level ?? 1;
  const [sandboxDraft, setSandboxDraft] = useState<SandboxSettings>(sandboxSettings);
  const [webDraft, setWebDraft] = useState<WebCapabilities>(defaultWebCapabilities);
  const [remember, saveRemember] = useState(false);
  const [network, allowNetwork] = useState(false);
  const [domains, setDomains] = useState("");
  const [full, setFull] = useState(false);
  const [saving, setSaving] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (control.review) {
      setSandboxDraft(sandboxSettings);
      setWebDraft(control.webConfig);
      saveRemember(control.remember);
      allowNetwork(control.webConfig.hosts.length > 0);
      setDomains(control.webConfig.hosts.join(", "));
      setFull(status?.level === 4);
      modal.current?.showModal();
    } else {
      modal.current?.close();
    }
  }, [control.review, control.webConfig, control.remember, sandboxSettings, status]);

  const requested = status?.requirements.join(" · ");
  const LevelIcon = level >= 4 ? ShieldAlert : SlidersHorizontal;
  const activeTab =
    control.reviewTab === "local" && !status?.directory
      ? "web"
      : control.reviewTab;
  const sandboxValid = validSandbox(sandboxDraft);
  const sandboxChanged = (
    Object.keys(sandboxDefaults) as (keyof SandboxSettings)[]
  ).some((k) => sandboxDraft[k] !== sandboxSettings[k]);

  async function handleSave() {
    if (!status) return;
    setSaving(true);
    try {
      if (sandboxChanged && sandboxValid && onSaveSandboxSettings) {
        await onSaveSandboxSettings(sandboxDraft);
      }
      const nextWeb: WebCapabilities = {
        ...webDraft,
        storage: status.protected ? false : webDraft.storage,
        hosts: network ? domains.split(/[,，\s]+/).filter(Boolean) : [],
      };
      const nextRemember = status.protected ? false : remember;
      control.saveWebDraft(nextWeb, nextRemember);

      if (activeTab === "local" && status.directory) {
        await control.apply({ ...nextWeb, level: 4 }, nextRemember);
        return;
      }
      if (level >= 3) {
        await control.apply({ ...nextWeb, level }, nextRemember);
        return;
      }
      if (level === 2 && nextRemember !== !!status.remember) {
        await control.apply({ ...safeGrant, level: 2 }, nextRemember);
        return;
      }
      control.setReview(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`mdx-access level-${level}${requested && level === 1 ? " has-request" : ""}`}
        aria-label={t("MDX 权限")}
        title={
          requested
            ? `${t("功能配置")} · L${level} ${t(names[level - 1])} · ${t("声明需求")}：${requested}`
            : `${t("功能配置")} · L${level} ${t(names[level - 1])}`
        }
        onClick={() => control.openConfig()}
      >
        <LevelIcon size={13} aria-hidden="true" />
        <span>L{level}</span>
        <span className="mdx-access-label">{t("功能配置")}</span>
        {status?.hosts.length ? (
          <span className="mdx-access-tag">{t("联网")}</span>
        ) : null}
        {requested && level === 1 ? (
          <span className="mdx-access-dot" aria-hidden="true" />
        ) : null}
      </button>
      {createPortal(
        <dialog
          ref={modal}
          className="mdx-permissions"
          onCancel={() => control.setReview(false)}
        >
          <header className="mdx-permissions-header">
            <h3>{t("MDX 功能与权限配置")}</h3>
            <button
              type="button"
              className="icon-button"
              aria-label={t("取消")}
              title={t("取消")}
              onClick={() => control.setReview(false)}
            >
              <X size={16} />
            </button>
          </header>
          {error && (
            <p className="mdx-permissions-alert" role="alert">
              {error}
            </p>
          )}
          {status && (
            <>
              {status.changed && (
                <p className="mdx-permissions-alert" role="alert">
                  {t(
                    "工程可执行代码已在外部变更。原 L{0} 授权已失效，请复核后决定是否继续信任。",
                    status.changed,
                  )}
                </p>
              )}
              <div className="mdx-permissions-summary">
                <div className="mdx-permissions-meta">
                  <span className="mdx-permissions-key">
                    {status.directory ? t("目录及其子目录") : t("当前工程")}
                  </span>
                  <span className="mdx-permissions-path">{status.root}</span>
                </div>
                <div className="mdx-permissions-meta">
                  <span className="mdx-permissions-key">
                    {t("工程声明的需求")}
                  </span>
                  <span>{requested || t("未声明")}</span>
                </div>
                <details className="mdx-permissions-files">
                  <summary>
                    {t(
                      "源码与配置 {0} 项 · 依赖 {1} 项",
                      status.modules.length,
                      status.packages.length,
                    )}
                  </summary>
                  <div className="mdx-permissions-file-list">
                    {[...status.packages, ...status.modules].map((p, i) => (
                      <div key={i}>{p}</div>
                    ))}
                  </div>
                </details>
              </div>

              <div
                className="mdx-config-tabs"
                role="tablist"
                aria-label={t("功能配置分类")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "sandbox"}
                  className={activeTab === "sandbox" ? "active" : ""}
                  onClick={() => control.setReviewTab("sandbox")}
                >
                  {t("L2 沙箱功能")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "web"}
                  className={activeTab === "web" ? "active" : ""}
                  onClick={() => control.setReviewTab("web")}
                >
                  {t("L3 Web 功能")}
                </button>
                {status.directory && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "local"}
                    className={activeTab === "local" ? "active" : ""}
                    onClick={() => control.setReviewTab("local")}
                  >
                    {t("L4 本地工作区")}
                  </button>
                )}
              </div>

              {activeTab === "sandbox" && (
                <div className="mdx-permissions-group">
                  <p className="mdx-permissions-note">
                    {t(
                      "调整 L2 受限沙箱的离线渲染能力与执行上限（修改对 L2 预览实时生效）。",
                    )}
                  </p>
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={sandboxDraft.styles}
                      onChange={(e) =>
                        setSandboxDraft({
                          ...sandboxDraft,
                          styles: e.target.checked,
                        })
                      }
                    />
                    <span>{t("允许安全行内样式")}</span>
                  </label>
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={sandboxDraft.svg}
                      onChange={(e) =>
                        setSandboxDraft({
                          ...sandboxDraft,
                          svg: e.target.checked,
                        })
                      }
                    />
                    <span>{t("允许基础 SVG 图形")}</span>
                  </label>
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={sandboxDraft.mermaid}
                      onChange={(e) =>
                        setSandboxDraft({
                          ...sandboxDraft,
                          mermaid: e.target.checked,
                        })
                      }
                    />
                    <span>{t("预渲染 Mermaid 图表")}</span>
                  </label>
                  <div className="mdx-budget-grid">
                    <label className="mdx-field">
                      <span className="mdx-field-label">
                        {t("脚本执行超时（秒）")}
                      </span>
                      <input
                        className="mdx-input"
                        type="number"
                        min={sandboxRanges.timeout[0]}
                        max={sandboxRanges.timeout[1]}
                        value={
                          Number.isNaN(sandboxDraft.timeout)
                            ? ""
                            : sandboxDraft.timeout
                        }
                        onChange={(e) =>
                          setSandboxDraft({
                            ...sandboxDraft,
                            timeout: e.currentTarget.valueAsNumber,
                          })
                        }
                      />
                    </label>
                    <label className="mdx-field">
                      <span className="mdx-field-label">
                        {t("模块数量（含入口）")}
                      </span>
                      <input
                        className="mdx-input"
                        type="number"
                        min={sandboxRanges.modules[0]}
                        max={sandboxRanges.modules[1]}
                        value={
                          Number.isNaN(sandboxDraft.modules)
                            ? ""
                            : sandboxDraft.modules
                        }
                        onChange={(e) =>
                          setSandboxDraft({
                            ...sandboxDraft,
                            modules: e.currentTarget.valueAsNumber,
                          })
                        }
                      />
                    </label>
                  </div>
                </div>
              )}

              {activeTab === "web" && (
                <div className="mdx-permissions-group">
                  <p className="mdx-permissions-note">
                    {t("Core · 允许执行工程代码和离线 Web 组件")}
                  </p>
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={webDraft.storage}
                      disabled={status.protected}
                      onChange={(e) =>
                        setWebDraft({
                          ...webDraft,
                          storage: e.target.checked,
                        })
                      }
                    />
                    <span>{t("工程独立持久存储")}</span>
                  </label>
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={network}
                      onChange={(e) => allowNetwork(e.target.checked)}
                    />
                    <span>{t("允许联网")}</span>
                  </label>
                  {network && (
                    <input
                      className="mdx-input"
                      aria-label={t("允许的域名")}
                      placeholder={t("HTTPS 域名，逗号分隔。* 表示全部公共域名")}
                      value={domains}
                      onChange={(e) => setDomains(e.target.value)}
                    />
                  )}
                  <label className="mdx-check">
                    <input
                      type="checkbox"
                      checked={webDraft.device}
                      onChange={(e) =>
                        setWebDraft({
                          ...webDraft,
                          device: e.target.checked,
                        })
                      }
                    />
                    <span>{t("允许逐项申请设备权限")}</span>
                  </label>
                  <div className="mdx-budget-grid">
                    <label className="mdx-field">
                      <span className="mdx-field-label">
                        {t("启动超时（秒）")}
                      </span>
                      <input
                        className="mdx-input"
                        type="number"
                        min={3}
                        max={180}
                        value={webDraft.timeout}
                        onChange={(e) =>
                          setWebDraft({
                            ...webDraft,
                            timeout: +e.target.value,
                          })
                        }
                      />
                    </label>
                    <label className="mdx-field">
                      <span className="mdx-field-label">
                        {t("内存预算（MiB）")}
                      </span>
                      <input
                        className="mdx-input"
                        type="number"
                        min={128}
                        max={4096}
                        value={webDraft.memory}
                        onChange={(e) =>
                          setWebDraft({
                            ...webDraft,
                            memory: +e.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                  {level < 3 && (
                    <p className="mdx-permissions-note">
                      {t(
                        "保存后将记住以上 L3 配置；在右侧下拉框切换至「完整 Web 运行」即可按此配置启动。",
                      )}
                    </p>
                  )}
                </div>
              )}

              {activeTab === "local" && status.directory && (
                <div className="mdx-permissions-group">
                  <label className="mdx-check mdx-check-danger">
                    <input
                      type="checkbox"
                      checked={full}
                      onChange={(e) => setFull(e.target.checked)}
                    />
                    <span>
                      {t(
                        "我信任整个本地目录。构建命令与插件可使用我的系统账户权限读写文件和联网。",
                      )}
                    </span>
                  </label>
                </div>
              )}

              <label className="mdx-check">
                <input
                  type="checkbox"
                  disabled={status.protected}
                  checked={remember}
                  onChange={(e) => saveRemember(e.target.checked)}
                />
                <span>{t("记住此工程或目录（默认仅本次会话）")}</span>
              </label>
            </>
          )}
          <footer className="mdx-permissions-footer">
            {status && (
              <button
                type="button"
                className="button"
                disabled={saving}
                onClick={() => void control.apply(safeGrant)}
              >
                {t("撤销并回到 L1")}
              </button>
            )}
            <div className="button-row">
              <button
                type="button"
                className="button"
                disabled={saving}
                onClick={() => control.setReview(false)}
              >
                {t("关闭")}
              </button>
              {status && (
                <button
                  type="button"
                  className="button primary"
                  disabled={
                    saving ||
                    !sandboxValid ||
                    (activeTab === "local" && !full)
                  }
                  onClick={() => void handleSave()}
                >
                  {activeTab === "local" ? t("确认并启用 L4") : t("应用配置")}
                </button>
              )}
            </div>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  );
}
export function TrustManager() {
  const [records, set] = useState<TrustRecord[]>([]);
  useEffect(() => {
    void desktop()
      .mdxTrust({ action: "list" })
      .then((r) => set(r.records ?? []));
  }, []);
  return (
    <section className="settings-card">
      <header>
        <h2>{t("信任与沙箱管理")}</h2>
      </header>
      {records.length === 0 && (
        <div className="setting-row">
          <span>
            <small>
              {t("尚无本机授权。陌生文稿仅使用 L1 安全静态预览。")}
            </small>
          </span>
        </div>
      )}
      {records.map((r, i) => (
        <div key={i} className="setting-row mdx-trust-row">
          <span>
            <strong>
              L{r.level} · {r.root}
            </strong>
            <small>
              {[
                r.remember ? t("已记住") : t("仅本次会话"),
                r.hosts.join(", "),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
          <button
            type="button"
            className="button"
            onClick={() =>
              void desktop()
                .mdxTrust({ action: "revoke", key: r.key })
                .then((x) => set(x.records ?? []))
            }
          >
            {t("撤销")}
          </button>
        </div>
      ))}
    </section>
  );
}
