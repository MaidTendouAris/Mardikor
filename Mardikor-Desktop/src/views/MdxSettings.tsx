import {TrustManager} from "../components/MdxPermissions";
import "../styles/mdx.css";
import { useState } from "react";
import { ArrowLeft, Check, RotateCcw, ShieldCheck } from "lucide-react";
import { t } from "../../shared/i18n";
import {
  sandboxDefaults,
  sandboxRanges,
  validSandbox,
  type SandboxSettings,
} from "../../shared/mdx-runtime";
import type { Notify } from "../App";
import { MdxOptions } from "../components/MdxRuntime";

export function MdxSettings({
  value = sandboxDefaults,
  onBack,
  onSave,
  notify,
}: {
  value?: SandboxSettings;
  onBack: () => void;
  onSave: (value: SandboxSettings) => Promise<void>;
  notify: Notify;
}) {
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const changed = (Object.keys(value) as (keyof SandboxSettings)[]).some(
    (key) => value[key] !== draft[key],
  );
  async function save() {
    if (!validSandbox(draft)) return;
    setBusy(true);
    try {
      await onSave(draft);
    } catch (error) {
      notify(String(error), true);
    } finally {
      setBusy(false);
    }
  }
  function numberField(key: keyof typeof sandboxRanges, label: string) {
    const [min, max] = sandboxRanges[key];
    const n = draft[key];
    const invalid = !Number.isInteger(n) || n < min || n > max;
    return (
      <label className="setting-row" key={key}>
        <span>
          <strong>{label}</strong>
          <small>{t("范围 {0}–{1}，默认 {2}", min, max, sandboxDefaults[key])}</small>
        </span>
        <input
          type="number"
          min={min}
          max={max}
          step={1}
          aria-label={label}
          aria-invalid={invalid}
          value={Number.isNaN(n) ? "" : n}
          disabled={busy}
          onChange={(e) => setDraft({ ...draft, [key]: e.currentTarget.valueAsNumber })}
        />
      </label>
    );
  }
  return (
    <section className="settings-page app-settings-page page-scroll mdx-settings">
      <header className="app-settings-header">
        <div className="button-row">
          <button
            className="icon-button"
            aria-label={t("返回应用设置")}
            title={t("返回应用设置")}
            onClick={onBack}
            disabled={busy}
          >
            <ArrowLeft size={18} />
          </button>
          <h1>{t("MDX 沙箱配置")}</h1>
        </div>
        <div className="button-row">
          {changed && (
            <span role="status">
              {validSandbox(draft) ? t("有未保存的更改") : t("请输入范围内的整数。")}
            </span>
          )}
          <button className="button" disabled={busy} onClick={() => setDraft(sandboxDefaults)}>
            <RotateCcw size={15} />
            {t("恢复默认配置")}
          </button>
          <button
            className="button primary"
            disabled={busy || !changed || !validSandbox(draft)}
            onClick={() => void save()}
          >
            <Check size={16} />
            {t("保存配置")}
          </button>
        </div>
      </header>
      <TrustManager/>
      <section className="settings-card">
        <header>
          <h2>
            <ShieldCheck size={17} /> L2 · {t("离线运行与隔离")}
          </h2>
        </header>
        <div className="setting-row">
          <span>
            <strong>{t("默认运行模式")}</strong>
            <small>
              仅用于重新打开已记住 L2 授权的工程。陌生工程始终从 L1 开始。
            </small>
          </span>
          <MdxOptions
            active={draft.interactive}
            change={(interactive) => setDraft({ ...draft, interactive })}
            label={t("默认运行模式")}
            disabled={busy}
          />
        </div>
        {numberField("timeout", t("脚本执行超时（秒）"))}
        <div className="setting-row">
          <span>
            <strong>{t("始终启用的保护")}</strong>
            <small>
              {t(
                "禁止联网、同源访问、宿主 DOM、Node 与 Electron IPC。超时后终止 Worker，回退至静态预览。",
              )}
            </small>
          </span>
        </div>
      </section>
      <section className="settings-card">
        <header>
          <h2>{t("沙箱渲染能力")}</h2>
        </header>
        {(
          [
            ["styles", t("允许安全行内样式")],
            ["svg", t("允许基础 SVG 图形")],
            ["mermaid", t("预渲染 Mermaid 图表")],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="setting-row">
            <span>
              <strong>{label}</strong>
            </span>
            <input
              type="checkbox"
              disabled={busy}
              checked={draft[key]}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })}
            />
          </label>
        ))}
      </section>
      <section className="settings-card">
        <header>
          <h2>{t("资源与展开上限")}</h2>
        </header>
        {numberField("depth", t("最大导入深度"))}
        {numberField("modules", t("模块数量（含入口）"))}
        {numberField("images", t("图片数量（含图表）"))}
        {numberField("nodes", t("渲染节点数量"))}
      </section>
    </section>
  );
}
