import { appLocale, t, type LanguagePreference } from "../../shared/i18n";
import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Check, ChevronRight, ExternalLink, Keyboard } from "lucide-react";
import { license, version } from "../../package.json";
import licenseText from "../../LICENSE?raw";
import cliGuide from "../../../docs/CLI.md?raw";
import cliGuideEnglish from "../../../docs/CLI.en.md?raw";
import {
  defaultPageLength,
  defaultResumePromptSeconds,
  maxResumePromptSeconds,
  minPageLength,
  maxPageLength,
  type Preferences,
} from "../../shared/desktop";
import type { Notify } from "../App";
import { desktop } from "../services/desktop";
import { Select } from "../components/Select";
import { UpdateControls } from "../components/AppUpdate";
import { repositoryUrl, type UpdateStatus } from "../../shared/updates";
import { renderPreview } from "../services/preview";
import { MdxSettings } from "./MdxSettings";
import { ShortcutSettings } from "./ShortcutSettings";

const cliGuideHtml = renderPreview(
  appLocale() === "en" ? cliGuideEnglish : cliGuide,
);
const licenseHtml = renderPreview("# " + licenseText);

export interface AppSettingsDraft {
  preferences?: Preferences;
  language?: LanguagePreference;
}

export function AppSettings({
  value,
  draftState,
  windowsPrelaunch,
  windowsLoginStart,
  onDraftChange,
  onChange,
  notify,
  update,
  showUpdate,
  onShowUpdate,
}: {
  value: Preferences;
  draftState: AppSettingsDraft;
  windowsPrelaunch: boolean;
  windowsLoginStart: boolean;
  onDraftChange: Dispatch<SetStateAction<AppSettingsDraft>>;
  onChange: (value: Preferences) => void;
  notify: Notify;
  update: UpdateStatus | null;
  showUpdate: boolean;
  onShowUpdate: () => void;
}) {
  const { preferences: pending, language: draftLanguage } = draftState;
  const draft = pending ?? value;
  const setDraft = (preferences: Preferences) => onDraftChange((current) => ({ ...current, preferences }));
  const language = draftLanguage ?? value.language ?? "system";
  const [busy, setBusy] = useState(false);
  const [showSandbox, setShowSandbox] = useState(false);
  const sandboxButton = useRef<HTMLButtonElement>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const shortcutsButton = useRef<HTMLButtonElement>(null);
  const updateSection = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!showUpdate) return;
    if (showSandbox) { setShowSandbox(false); return; }
    if (showShortcuts) {
      setShowShortcuts(false);
      return;
    }
    updateSection.current?.scrollIntoView({ block: "start" });
    updateSection.current?.focus({ preventScroll: true });
    onShowUpdate();
  }, [showUpdate, showSandbox, showShortcuts, onShowUpdate]);
  const returningFromShortcuts = useRef(false);
  useLayoutEffect(() => {
    if (!showShortcuts && returningFromShortcuts.current) {
      returningFromShortcuts.current = false;
      shortcutsButton.current?.focus();
    }
  }, [showShortcuts]);
  const changed = language !== (value.language ?? "system") || Object.entries(draft).some(
    ([key, field]) => key !== "mdxSandbox" && key !== "shortcuts" && key !== "language" && field !== value[key as keyof Preferences],
  );
  async function save() {
    setBusy(true);
    try {
      const changedLanguage = language !== (value.language ?? "system");
      onChange(
        await desktop().preferences({
          ...draft,
          shortcuts: value.shortcuts,
          mdxSandbox: value.mdxSandbox,
          language,
        }),
      );
      onDraftChange((current) => ({
        preferences: current.preferences === pending ? undefined : current.preferences,
        language: current.language === draftLanguage ? undefined : current.language,
      }));
      notify(
        changedLanguage
          ? t("语言偏好已保存，重启应用后生效。")
          : t("应用设置已保存。"),
      );
    } catch (error) {
      notify(String(error), true);
    } finally {
      setBusy(false);
    }
  }
  if (showSandbox)
    return (
      <MdxSettings
        value={value.mdxSandbox}
        onBack={() => {
          setShowSandbox(false);
          requestAnimationFrame(() => sandboxButton.current?.focus());
        }}
        onSave={async mdxSandbox => {
          onChange(await desktop().preferences({ ...value, mdxSandbox }));
          notify(t("应用设置已保存。"));
        }}
        notify={notify}
      />
    );
  if (showShortcuts)
    return (
      <ShortcutSettings
        value={value.shortcuts}
        onBack={() => {
          returningFromShortcuts.current = true;
          setShowShortcuts(false);
        }}
        onSave={async (shortcuts) => {
          onChange(await desktop().preferences({ ...value, shortcuts }));
          notify(t("快捷键已保存。"));
        }}
      />
    );
  return (
    <section className="settings-page app-settings-page page-scroll">
      <header className="app-settings-header">
        <h1>{t("应用设置")}</h1>
        <div className="button-row">
          {changed && <span role="status">{t("有未保存的更改")}</span>}
          <button className="button primary" disabled={busy || !changed} onClick={() => void save()}>
            <Check size={16} /> {t("保存偏好")}
          </button>
        </div>
      </header>
      <div className="settings-card">
        <label className="setting-row">
          <span>
            <strong>{t("应用语言")}</strong>
            <small>{t("语言设置将在重启应用后生效。")}</small>
          </span>
          <Select
            aria-label={t("应用语言")}
            className="short-input"
            value={language}
            onValueChange={(language) => onDraftChange((current) => ({ ...current, language: language as LanguagePreference }))}
          >
            <option value="system">{t("跟随系统")}</option>
            <option value="en">English</option>
            <option value="zh-CN">简体中文</option>
          </Select>
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("软件主题")}</strong>
            <small>
              {t("应用于窗口、侧栏和编辑器。工程可单独设置文稿配色。")}
            </small>
          </span>
          <Select
            aria-label={t("软件主题")}
            className="short-input"
            value={draft.appTheme ?? "light"}
            onValueChange={(value) =>
              setDraft({
                ...draft,
                appTheme: value as Preferences["appTheme"],
              })
            }
          >
            <option value="light">{t("浅色")}</option>
            <option value="dark">{t("深色")}</option>
            <option value="warm">{t("护眼")}</option>
            <option value="system">{t("跟随系统")}</option>
          </Select>
        </label>
      </div>
      <section className="settings-card" aria-labelledby="editing-preferences">
        <div className="settings-card-heading">
          <h2 id="editing-preferences">{t("编辑与保存")}</h2>
        </div>
        <label className="setting-row">
          <span>
            <strong>{t("双击文件时打开的视图")}</strong>
            <small>
              {t(
                "从文件管理器打开 .md/.mdk 或启动时直接打开文件时使用，不影响新建工程。可视化不支持的内容将以源码打开。",
              )}
            </small>
          </span>
          <Select
            aria-label={t("双击文件时打开的视图")}
            className="short-input"
            value={draft.externalOpenView ?? "preview"}
            onValueChange={(value) =>
              setDraft({
                ...draft,
                externalOpenView: value as Preferences["externalOpenView"],
              })
            }
          >
            <option value="preview">{t("预览")}</option>
            <option value="source">{t("源码")}</option>
            <option value="write">{t("编辑")}</option>
          </Select>
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("恢复位置提示时长")}</strong>
            <small>{t("单位为秒，设为 0 时常驻。也可以在提示上手动关闭。")}</small>
          </span>
          <input
            className="short-input"
            type="number"
            min={0}
            aria-label={t("恢复位置提示时长")}
            max={maxResumePromptSeconds}
            step={1}
            value={draft.resumePromptSeconds ?? defaultResumePromptSeconds}
            onChange={(event) => {
              const seconds = event.currentTarget.valueAsNumber;
              if (Number.isInteger(seconds))
                setDraft({ ...draft, resumePromptSeconds: Math.min(maxResumePromptSeconds, Math.max(0, seconds)) });
            }}
          />
        </label>
        <div className="setting-row">
          <span>
            <strong>{t("MDX 沙箱配置")}</strong>
            <small>{t("设置默认预览模式、组件渲染与离线运行上限。")}</small>
          </span>
          <button type="button" className="button small" ref={sandboxButton} onClick={() => setShowSandbox(true)}>
            {t("MDX 沙箱配置")} <ChevronRight size={15} />
          </button>
        </div>
        <div className="setting-row">
          <span>
            <strong>{t("键盘快捷键")}</strong>
            <small>{t("设置正文格式、保存和编辑组操作的组合键。")}</small>
          </span>
          <button
            className="button small"
            ref={shortcutsButton}
            onClick={() => setShowShortcuts(true)}
          >
            <Keyboard size={16} />
            {t("配置快捷键")}
            <ChevronRight size={15} />
          </button>
        </div>
        <label className="setting-row">
          <span>
            <strong>{t("每页目标字符数")}</strong>
            <small>
              {t(
                "可视化编辑和预览共用此设置。实际页长会按 Markdown 块边界调整。",
              )}
            </small>
          </span>
          <input
            aria-label={t("每页目标字符数")}
            className="short-input"
            type="number"
            min={minPageLength}
            max={maxPageLength}
            step={1}
            value={
              Number.isNaN(draft.pageLength)
                ? ""
                : (draft.pageLength ?? defaultPageLength)
            }
            onChange={(event) =>
              setDraft({ ...draft, pageLength: event.target.valueAsNumber })
            }
          />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("显示分页标记")}</strong>
            <small>{t("在连续滚动的正文旁标出每页起点。")}</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("显示分页标记")}
            checked={draft.showPageMarkers !== false}
            onChange={(event) =>
              setDraft({ ...draft, showPageMarkers: event.target.checked })
            }
          />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("允许表格横向滚动")}</strong>
            <small>{t("宽表格可在表格内左右滚动。关闭后，表格适应正文宽度。")}</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("允许表格横向滚动")}
            checked={draft.allowTableHorizontalScroll !== false}
            onChange={(event) =>
              setDraft({ ...draft, allowTableHorizontalScroll: event.target.checked })
            }
          />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("标题大纲跟随窗格")}</strong>
            <small>{t("按当前编辑光标或预览位置高亮标题并滚动大纲。")}</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("标题大纲跟随窗格")}
            checked={draft.followOutline !== false}
            onChange={(event) =>
              setDraft({ ...draft, followOutline: event.target.checked })
            }
          />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("自动保存")}</strong>
            <small>{t("自动保存当前正文或源码，有效校验后写入工程。")}</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={draft.autosave}
            onChange={(e) => setDraft({ ...draft, autosave: e.target.checked })}
          />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("保存间隔")}</strong>
            <small>{t("每隔指定秒数检查一次未保存内容。")}</small>
          </span>
          <div className="input-with-unit">
            <input
              aria-label={t("保存间隔")}
              type="number"
              min={5}
              max={3600}
              value={draft.autosaveInterval}
              onChange={(e) =>
                setDraft({ ...draft, autosaveInterval: +e.target.value })
              }
            />
            <span>{t("秒")}</span>
          </div>
        </label>
        <label className="setting-row">
          <span>
            <strong>{t("目录实时同步阈值")}</strong>
            <small>{t("按 markdown/ 下的 .md 文件数计算。未超过阈值时，调整后在后台同步。超过阈值时，由手动更新目录或自动保存写入。")}</small>
          </span>
          <input
            aria-label={t("目录实时同步阈值")}
            className="short-input"
            type="number"
            min={1}
            value={draft.directorySyncThreshold}
            onChange={(e) =>
              setDraft({ ...draft, directorySyncThreshold: +e.target.value })
            }
          />
        </label>
      </section>
      {windowsPrelaunch && (
        <section className="settings-card" aria-labelledby="windows-startup-heading">
          <div className="settings-card-heading">
            <h2 id="windows-startup-heading">{t("启动")}</h2>
          </div>
          <label className="setting-row">
            <span>
              <strong>{t("后台预启动")}</strong>
              <small>{t("在托盘待命，加快打开文档和媒体。")}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={t("后台预启动")}
              checked={draft.backgroundPrelaunch === true}
              onChange={(event) => setDraft({ ...draft, backgroundPrelaunch: event.target.checked })}
            />
          </label>
          <label className="setting-row">
            <span>
              <strong>{t("登录 Windows 时启动")}</strong>
              <small>{t(windowsLoginStart ? "登录时仅显示托盘图标。" : "仅安装版可用。")}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={t("登录 Windows 时启动")}
              checked={draft.startAtLogin === true}
              disabled={!windowsLoginStart}
              onChange={(event) => setDraft({ ...draft, startAtLogin: event.target.checked })}
            />
          </label>
        </section>
      )}
      <div className="settings-card update-settings" ref={updateSection} tabIndex={-1}>
        <div className="settings-card-heading">
          <h2>{t("应用更新")}</h2>
        </div>
        <label className="setting-row">
          <span>
            <strong>{t("每日自动检查更新")}</strong>
            <small>
              {t(
                "每 24 小时检查一次 GitHub Releases，结果记录在消息中心。下载与安装由你手动启动。更改后点击“保存偏好”生效。",
              )}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("每日自动检查更新")}
            checked={draft.autoCheckUpdates !== false}
            onChange={(event) =>
              setDraft({ ...draft, autoCheckUpdates: event.target.checked })
            }
          />
        </label>
        <UpdateControls status={update} notify={notify} />
      </div>
      <p className="settings-storage-note">
        {t("应用设置保存在本机，不写入 .mdk 文件。")}
      </p>
      <section
        className="settings-card app-information"
        aria-labelledby="app-information-heading"
      >
        <div className="settings-card-heading">
          <h2 id="app-information-heading">{t("关于 Mardikor")}</h2>
        </div>
        <div className="setting-row">
          <span>{t("版本号")}</span>
          <code>{update?.currentVersion ?? version}</code>
        </div>
        {[
          {
            title: t("许可证（{0}）", license),
            label: t("许可证全文"),
            html: licenseHtml,
          },
          {
            title: t("命令行使用指南"),
            label: t("命令行指南全文"),
            html: cliGuideHtml,
          },
        ].map(({ title, label, html }) => (
          <details key={label} className="app-document">
            <summary>{title}</summary>
            <div
              className="preview-body app-document-body"
              role="region"
              tabIndex={0}
              aria-label={label}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </details>
        ))}
        <div className="button-row">
          {[
            { label: t("GitHub 仓库"), url: repositoryUrl },
            { label: t("问题反馈"), url: repositoryUrl + "/issues" },
          ].map(({ label, url }) => (
            <a
              key={url}
              className="button"
              href={url}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (!window.mardikor) return;
                event.preventDefault();
                void desktop()
                  .openExternal(url)
                  .catch((error) => notify(String(error), true));
              }}
            >
              {label}
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          ))}
        </div>
      </section>
    </section>
  );
}
