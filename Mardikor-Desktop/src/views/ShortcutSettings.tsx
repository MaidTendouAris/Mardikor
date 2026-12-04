import { notify } from "../services/messages";
import { t } from "../../shared/i18n";
import { useState, type KeyboardEvent } from "react";
import { ArrowLeft, Check, RotateCcw } from "lucide-react";
import {
  shortcutError,
  shortcutFromEvent,
  shortcutKey,
  shortcutLabel,
  shortcutPlatform,
  isExtensionShortcut,
  isVisualShortcut,
  keyboardComposing,
  shortcuts,
  tableShortcuts,
  type ShortcutId,
  type ShortcutOverrides,
} from "../../shared/shortcuts";

const categories = [
  "保存与窗格",
  "文本与标题",
  "段落与列表",
  "插入与链接",
  "表格操作",
  "Markdown 扩展",
] as const;
const tableActions = new Set<ShortcutId>([
  "table",
  ...tableShortcuts.map(({ id }) => id),
]);

function shortcutCategory(
  action: (typeof shortcuts)[number],
): (typeof categories)[number] {
  if (isExtensionShortcut(action)) return "Markdown 扩展";
  if (!isVisualShortcut(action)) return "保存与窗格";
  if (tableActions.has(action.id)) return "表格操作";
  if (
    "block" in action ||
    action.id === "task-check" ||
    action.id === "code-language"
  )
    return "段落与列表";
  if ("level" in action || "command" in action || action.id === "clear")
    return "文本与标题";
  return "插入与链接";
}

const shortcutGroups = categories.map((name) => ({
  name,
  actions: shortcuts.filter((action) => shortcutCategory(action) === name),
}));

export function ShortcutSettings({
  value,
  onSave,
  onBack,
}: {
  value: ShortcutOverrides | undefined;
  onSave: (value: ShortcutOverrides) => Promise<void>;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState<ShortcutOverrides>(value ?? {});
  const [recording, setRecording] = useState<keyof ShortcutOverrides>();
  const [busy, setBusy] = useState(false);
  const platform = shortcutPlatform();

  function record(
    event: KeyboardEvent<HTMLButtonElement>,
    id: keyof ShortcutOverrides,
  ) {
    if (
      recording !== id ||
      event.key === "Tab" ||
      keyboardComposing(event.nativeEvent) ||
      event.getModifierState("AltGraph")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      setRecording(undefined);
      return;
    }
    if (["Control", "Meta", "Shift", "Alt"].includes(event.key) || event.repeat)
      return;
    const key = shortcutFromEvent(event.nativeEvent, platform);
    if (!key) {
      notify(
        t(
          "请按住 {0}，再按字母、数字、功能键、斜杠或反斜杠。",
          platform === "mac" ? "⌘" : "Ctrl",
        ),
        "warning",
        t("键盘快捷键"),
      );
      return;
    }
    const next = { ...draft, [id]: key };
    const conflict = shortcutError(next);
    if (conflict) {
      notify(conflict, "error", t("键盘快捷键"));
      return;
    }
    setDraft(next);
    setRecording(undefined);
  }

  async function save() {
    setBusy(true);
    try {
      await onSave(draft);
    } catch (error) {
      notify(String(error), "error", t("键盘快捷键"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-page app-settings-page page-scroll">
      <header className="app-settings-header">
        <div className="button-row">
          <button
            className="icon-button"
            type="button"
            aria-label={t("返回应用设置")}
            title={t("返回应用设置")}
            onClick={onBack}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <h1>{t("键盘快捷键")}</h1>
        </div>
        <div className="button-row">
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => setDraft({})}
          >
            <RotateCcw size={16} />
            {t("恢复默认")}
          </button>
          <button
            className="button primary"
            type="button"
            disabled={busy}
            onClick={() => void save()}
          >
            <Check size={16} />
            {t("保存快捷键")}
          </button>
        </div>
      </header>
      <p className="shortcut-help" id="shortcut-help">
        {t("点击绑定后按下组合键，按 Esc 取消。")}
      </p>
      {shortcutGroups.map(({ name, actions }, index) => (
        <section
          className="settings-card"
          key={name}
          aria-labelledby={`shortcut-category-${index}`}
        >
          <div className="settings-card-heading">
            <h2 id={`shortcut-category-${index}`}>{t(name)}</h2>
          </div>
          {actions.map((action) => {
            const key = shortcutKey(action, draft);
            const active = recording === action.id;
            return (
              <div className="setting-row shortcut-row" key={action.id}>
                <span>{action.label}</span>
                <div className="button-row">
                  <button
                    className="button small shortcut-binding"
                    type="button"
                    aria-label={t("录制{0}快捷键", action.label)}
                    aria-describedby="shortcut-help"
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => {
                      setRecording(active ? undefined : action.id);
                    }}
                    onKeyDown={(event) => record(event, action.id)}
                    onBlur={() => setRecording(undefined)}
                  >
                    {active ? (
                      t("请按组合键…")
                    ) : key ? (
                      <kbd>{shortcutLabel(key, platform)}</kbd>
                    ) : (
                      t("未绑定")
                    )}
                  </button>
                  <button
                    className="button small"
                    type="button"
                    aria-label={t("取消绑定{0}", action.label)}
                    disabled={busy || !key}
                    onClick={() => {
                      setDraft({ ...draft, [action.id]: null });
                    }}
                  >
                    {t("清除")}
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </section>
  );
}
