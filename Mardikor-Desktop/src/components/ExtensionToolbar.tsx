import { useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  FileCheck2, FileDown, Heading, Highlighter, Link2, List, ListChecks,
  MessageSquareWarning, Puzzle, Sigma, Superscript, Workflow, X,
} from "lucide-react";
import { t } from "../../shared/i18n";
import {
  markdownFeatures as features,
  type ReviewChoice,
} from "../../shared/markdown-features";
import {
  cleanMarkdown,
  inspectMarkdownExtensions,
} from "../../shared/markdown-review";
import type { Ask } from "../App";
import { desktop } from "../services/desktop";
import {
  extensionShortcuts, shortcutHint, type ExtensionShortcutId, type ShortcutOverrides,
} from "../../shared/shortcuts";
import { markdownSourceBlocks } from "../services/rich-extension-source";
import { Select } from "./Select";

const syntax = {
  "extension-comment": [features.criticmarkup, ""],
  "extension-footnote": [features.footnotes, ""],
  "extension-alert": [features.alerts, "> [!NOTE]\n> 提示内容"],
  "extension-math": [features.math, "$x^2$"],
  "extension-autolink": [features.autolinks, "https://example.org"],
  "extension-mermaid": [features.mermaid, "```mermaid\nflowchart LR\n    A[草稿] --> B[定稿]\n```"],
  "extension-heading-id": [features.headings, ""],
  "extension-definition": [features.definitions, "术语\n: 释义"],
  "extension-highlight": [features.mark, "==重点=="],
} as const;

const insertions = extensionShortcuts.flatMap((action) =>
  action.id in syntax ? [{ ...action, token: syntax[action.id as keyof typeof syntax][0] }] : [],
);

const extensionIcons = {
  "extensions-manage": Puzzle,
  "extensions-review": ListChecks,
  "extension-footnote": Superscript,
  "extension-alert": MessageSquareWarning,
  "extension-math": Sigma,
  "extension-autolink": Link2,
  "extension-mermaid": Workflow,
  "extension-heading-id": Heading,
  "extension-definition": List,
  "extension-highlight": Highlighter,
  "extension-review-copy": FileCheck2,
  "extension-clean-copy": FileDown,
} as const;

export interface ExtensionToolbarHandle {
  commentAt: (range: Selection | undefined) => void;
  run: (id: ExtensionShortcutId, repeat: boolean) => boolean;
}

type Selection = { start: number; end: number };
type Choice = "required" | "optional" | "off";

export function ExtensionToolbar({
  ref,
  shortcutOverrides,
  source,
  file,
  path,
  enabled,
  required,
  manuscripts,
  unknown,
  standalone,
  readOnly,
  variant,
  ask,
  selection,
  apply,
  declare,
  notify,
}: {
  ref: Ref<ExtensionToolbarHandle>;
  shortcutOverrides?: ShortcutOverrides;
  source: string;
  file: string;
  path: string;
  enabled: readonly string[];
  required: readonly string[];
  manuscripts: readonly string[];
  unknown: readonly string[];
  standalone: boolean;
  readOnly: boolean;
  variant: "ribbon" | "fallback";
  ask: Ask;
  selection: () => Selection | undefined;
  apply: (expected: string, next: string, feature?: string) => Promise<void>;
  declare: (feature: string, group: Choice) => Promise<void>;
  notify: (message: string, error?: boolean) => void;
}) {
  const [panel, setPanel] = useState<"features" | "review">();
  const panelAnchor = useRef<HTMLButtonElement>(null);
  const featureButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const panelTitle =
    panel === "review" ? t("审阅意见与修订") : t("Markdown 扩展声明");
  function showPanel(next: "features" | "review") {
    if (next === panel) {
      setPanel(undefined);
      return;
    }
    if (!panel) returnFocus.current = document.activeElement as HTMLElement | null;
    panelAnchor.current = next === "features" ? featureButton.current : reviewButton.current;
    setPanel(next);
  }
  const report = useMemo(
    () =>
      panel === "review"
        ? inspectMarkdownExtensions(source, enabled)
        : undefined,
    [panel, source, enabled],
  );
  const perform = (work: () => Promise<void>) => {
    void work().catch((error) => notify(String(error), true));
  };
  async function insert(token: string, sample: string, select = selection) {
    let range = select();
    if (!range) throw new Error(t("请在正文的可编辑位置放置光标，再使用扩展工具。"));
    const selected = source.slice(range.start, range.end);
    const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    let text = sample;
    let appendix = "";
    const blockAt = (point: number) => markdownSourceBlocks(source, enabled)
      .find(({ from, to }) => point >= from && point <= to);
    if (token === features.criticmarkup) {
      if (/[\r\n]/.test(selected)) throw new Error(t("请选择同一行内的一段正文。"));
      const comment = await ask({ title: t("添加审阅批注"), input: true, description: selected || undefined });
      if (!comment?.trim()) return;
      text = (selected ? `{==${selected}==}` : "") + `{>>${comment.replaceAll("<<}", "\\<<}")}<<}`;
    } else if (token === features.mark && selected) {
      text = `==${selected}==`;
    } else if (token === features.footnotes) {
      const prefix = "note";
      let label = prefix;
      for (let i = 2; source.includes(`[^${label}]`); i++) label = prefix + "-" + i;
      range = { start: range.end, end: range.end };
      text = `[^${label}]`;
      appendix = `[^${label}]: 脚注内容`;
    } else if (token === features.headings) {
      const heading = blockAt(range.start);
      if (heading?.type !== "heading_open")
        throw new Error(t("请将光标放在要设置 ID 的标题上。"));
      const setext = /(?:\r\n|\r|\n)[ \t]{0,3}(?:=+|-+)[ \t]*$/.exec(heading.text);
      const line = heading.text.slice(0, setext?.index ?? heading.text.length);
      const closing = setext ? "" : /[ \t]+#+[ \t]*$/.exec(line)?.[0] ?? "";
      const title = line.slice(0, line.length - closing.length).trimEnd();
      const existing = /[ \t]+\{#([\p{L}][\p{L}\p{M}\p{N}_.:-]*)\}$/u.exec(title);
      const id = await ask({ title: t("设置标题 ID"), initial: existing?.[1] ?? "section", input: true });
      if (id === null) return;
      const value = id.trim().normalize("NFC");
      if (!/^[\p{L}][\p{L}\p{M}\p{N}_.:-]*$/u.test(value))
        throw new Error(t("标题 ID 必须以字母开头，仅可包含字母、数字、组合符号和 _ . : -。"));
      text = " {#" + value + "}";
      range = { start: heading.from + (existing?.index ?? title.length), end: heading.from + title.length };
    } else if (token === features.math || token === features.mermaid) {
      const input = await ask({
        title: token === features.math ? t("编辑 TeX 原文") : t("编辑 Mermaid 原文"),
        initial: token === features.math && selected ? `$${selected}$` : sample,
        input: true,
        multiline: true,
      });
      if (!input?.trim()) return;
      text = input;
    }
    const block = token === features.alerts || token === features.mermaid ||
      token === features.definitions || (token === features.math && /^\s*\$\$(?:\r?\n|$)/.test(text));
    text = text.replace(/\r\n?|\n/g, eol);
    if (block) {
      const at = blockAt(range.end)?.to ?? range.end;
      range = { start: at, end: at };
      const bom = source.startsWith("\ufeff") ? 1 : 0;
      const before = source.slice(bom, at);
      const after = source.slice(at);
      text = (before ? eol.repeat(before.endsWith(eol + eol) ? 0 : before.endsWith(eol) ? 1 : 2) : "") +
        text.trimEnd() +
        (after.startsWith(eol + eol) ? "" : after.startsWith(eol) ? eol : eol + eol);
    }
    if (token === features.autolinks) {
      const before = source[range.start - 1];
      const after = source[range.end];
      text = (before && /[^\s\ufeff]/.test(before) ? " " : "") + text +
        (after && /\S/.test(after) ? " " : "");
    }
    let next = source.slice(0, range.start) + text + source.slice(range.end);
    if (appendix) next += (next.endsWith(eol + eol) ? "" : next.endsWith(eol) ? eol : eol + eol) + appendix + eol;
    if (token === features.criticmarkup) {
      const { reviews } = inspectMarkdownExtensions(next, [...enabled, token]);
      if (
        (selected && !reviews.some((item) => item.start === range.start && item.kind === "highlight")) ||
        !reviews.some((item) => item.end === range.start + text.length && item.kind === "comment")
      )
        throw new Error(t("当前位置无法插入有效的行内批注，请调整光标或选区。"));
    }
    await apply(source, next, token);
  }
  async function writeCopy(clean: boolean) {
    const pending =
      clean &&
      inspectMarkdownExtensions(source, enabled).reviews.some(({ kind }) =>
        ["addition", "deletion", "replacement"].includes(kind),
      );
    let choice: ReviewChoice | undefined;
    if (pending) {
      const value = await ask({
        title: "选择干净稿的修订分支",
        choices: [
          { value: "suggested", label: "采用建议稿" },
          { value: "original", label: "保留原稿" },
        ],
      });
      if (!value) return;
      choice = value as ReviewChoice;
    }
    const content = clean ? cleanMarkdown(source, enabled, choice) : source;
    const output = await desktop().dialog(
      "save-markdown",
      clean ? "干净稿.md" : "审阅稿.md",
    );
    if (output) {
      if (clean)
        await desktop().invoke("saveMarkdownCopy", file, output, content, path);
      else await desktop().invoke("saveMarkdownCopy", file, output, content);
      notify(clean ? "已导出干净稿。" : "已保存审阅稿。");
    }
  }
  const items = extensionShortcuts.map(({ id, label }) => {
    const insertion = id in syntax ? syntax[id as keyof typeof syntax] : undefined;
    return {
      id, label, shortcut: shortcutHint(id, shortcutOverrides), disabled: !!insertion && (readOnly || variant === "fallback"),
      run: () => {
        if (insertion) perform(() => insert(insertion[0], insertion[1]));
        else if (id === "extensions-manage" || id === "extensions-review")
          showPanel(id === "extensions-manage" ? "features" : "review");
        else perform(() => writeCopy(id === "extension-clean-copy"));
      },
    };
  });
  useImperativeHandle(ref, () => ({
    commentAt(range) {
      if (!readOnly && variant !== "fallback")
        perform(() => insert(features.criticmarkup, "", () => range));
    },
    run(id, repeat) {
      const item = items.find((item) => item.id === id);
      if (!item || item.disabled) return false;
      if (!repeat) item.run();
      return true;
    },
  }));

  return (
    <Popover.Root
      open={!!panel}
      onOpenChange={(open) => {
        if (!open) setPanel(undefined);
      }}
    >
      <Popover.Anchor virtualRef={panelAnchor} />
      <section className="ribbon-group extension-tools" aria-label={t("Markdown 扩展")}>
        <div>
          {items.map(({ id, disabled, label, shortcut, run }) => {
            if (id === "extension-comment" || (variant === "fallback" && id in syntax)) return null;
            const Icon = extensionIcons[id];
            const opens = id === "extensions-manage" ? "features" : id === "extensions-review" ? "review" : undefined;
            return (
              <button
                key={id}
                ref={opens === "features" ? featureButton : opens === "review" ? reviewButton : undefined}
                type="button"
                className={`icon-button ${opens && panel === opens ? "selected" : ""}`}
                aria-label={label}
                aria-haspopup={opens ? "dialog" : undefined}
                aria-expanded={opens ? panel === opens : undefined}
                title={shortcut ? `${label} (${shortcut})` : label}
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={run}
              >
                <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
              </button>
            );
          })}
        </div>
        {variant === "ribbon" && <small>{t("Markdown 扩展")}</small>}
      </section>
      {panel && (
        <Popover.Portal>
          <Popover.Content
            className={"markdown-extension-panel" + (panel === "features" ? " extension-declarations" : "")}
            aria-label={panelTitle}
            align="start"
            side="bottom"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              returnFocus.current?.focus({ preventScroll: true });
            }}
            sideOffset={6}
            collisionPadding={8}
          >
            <header>
              <h2>{panelTitle}</h2>
              <Popover.Close className="icon-button" aria-label={t("关闭")}>
                <X size={16} />
              </Popover.Close>
            </header>
            {panel === "features" && (
              <div className="extension-declarations-body">
                <p className="extension-scope">
                  {standalone
                    ? t("设置当前 Markdown 的解析方式。")
                    : t("声明应用于工程内的 Markdown，包括未编排的草稿。")}
                </p>
                <ul className="extension-declaration-list">
                  {insertions.map(({ token, label }) => (
                    <li key={token} className="extension-declaration-row">
                      <div className="extension-declaration-name">
                        <strong>{label}</strong>
                        <code>{token}</code>
                      </div>
                      <Select
                        aria-label={label}
                        disabled={readOnly}
                        value={
                          required.includes(token)
                            ? "required"
                            : enabled.includes(token)
                              ? "optional"
                              : "off"
                        }
                        onValueChange={(value) => perform(() => declare(token, value as Choice))}
                      >
                        <option value="off">{t("未启用")}</option>
                        <option value="optional">{t(standalone ? "启用" : "可选")}</option>
                        {!standalone && <option value="required">{t("必需")}</option>}
                      </Select>
                    </li>
                  ))}
                </ul>
                {!standalone && (
                  <details className="extension-manuscripts">
                    <summary>{t("受影响的文稿（{0}）", manuscripts.length)}</summary>
                    <ul>
                      {manuscripts.map((document) => <li key={document}><code>{document}</code></li>)}
                    </ul>
                  </details>
                )}
                {unknown.length > 0 && (
                  <div className="extension-unknown">
                    <strong>{t("未知能力保留在工程中")}</strong>
                    <ul>{unknown.map((token) => <li key={token}><code>{token}</code></li>)}</ul>
                  </div>
                )}
              </div>
            )}
            {panel === "review" &&
              (!report?.reviews.length && !report?.issues.length ? (
                <p>没有审阅意见或修订。</p>
              ) : (
                <ol>
                  {report?.issues.map(({ line, message, code }) => (
                    <li key={line + code + message}>
                      第 {line} 行 {message}
                    </li>
                  ))}
                  {report?.reviews.map((item) => (
                    <li key={item.start}>
                      <code>{item.raw}</code>
                      {["addition", "deletion", "replacement"].includes(
                        item.kind,
                      ) && (
                        <>
                          <button
                            className="button small"
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              perform(() =>
                                apply(
                                  source,
                                  source.slice(0, item.start) +
                                    item.suggested +
                                    source.slice(item.end),
                                ),
                              )
                            }
                          >
                            接受
                          </button>
                          <button
                            className="button small"
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              perform(() =>
                                apply(
                                  source,
                                  source.slice(0, item.start) +
                                    item.original +
                                    source.slice(item.end),
                                ),
                              )
                            }
                          >
                            拒绝
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ol>
              ))}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
