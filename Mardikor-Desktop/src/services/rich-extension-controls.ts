import { t } from "../../shared/i18n";
import { inspectMarkdownExtensions } from "../../shared/markdown-review";

type Message = Parameters<typeof t>[0];
type Field = { label: Message; value: string; multiline?: boolean; choices?: string[] };
type Draft = {
  title: Message;
  fields: Field[];
  write: (values: string[]) => string | undefined;
  actions?: { label: Message; value: string }[];
};

const reviewTitles = {
  addition: "编辑修订增补",
  deletion: "编辑修订删除",
  replacement: "编辑替换建议",
  highlight: "编辑审阅高亮",
  comment: "编辑审阅批注",
} as const;

type Review = ReturnType<typeof inspectMarkdownExtensions>["reviews"][number];

function reviewDraft(review: Review, features?: readonly string[]): Draft {
  const { kind, raw, original, suggested } = review;
  const body = raw.slice(3, -3);
  const replacement = kind === "replacement";
  const fields: Field[] = replacement
    ? [{ label: "原稿文字", value: original }, { label: "建议文字", value: suggested }]
    : [{ label: kind === "comment" ? "批注内容" : "正文文字", value: body }];
  const actions: Draft["actions"] = kind === "comment"
    ? [{ label: "删除批注", value: "" }]
    : kind === "highlight"
      ? [{ label: "移除审阅高亮", value: original }]
      : [{ label: "接受", value: suggested }, { label: "拒绝", value: original }];
  return {
    title: reviewTitles[kind],
    fields,
    actions,
    write(values) {
      if (values.some((value) => !value.trim())) return;
      const candidate = raw.slice(0, 3) + values.join("~>") + raw.slice(-3);
      const parsed = inspectMarkdownExtensions(candidate, features).reviews;
      if (parsed.length === 1 && parsed[0].kind === kind && parsed[0].raw === candidate &&
          (!replacement || (parsed[0].original === values[0] && parsed[0].suggested === values[1])))
        return candidate;
    },
  };
}

export function permanentHighlightDraft(source: string, valid: (candidate: string) => boolean): Draft {
  return {
    title: "编辑永久高亮",
    fields: [{ label: "正文文字", value: source.slice(2, -2) }],
    actions: [{ label: "移除永久高亮", value: source.slice(2, -2) }],
    write([value]) {
      const candidate = "==" + value + "==";
      if (valid(candidate)) return candidate;
    },
  };
}

export function structuredExtensionDraft(source: string, tokenType: string | undefined): Draft | undefined {
  const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const trailing = /(?:\r\n|\r|\n)+$/.exec(source)?.[0] ?? "";
  const body = source.slice(0, source.length - trailing.length);
  const lines = body.split(/\r\n|\r|\n/);
  const endings = body.match(/\r\n|\r|\n/g) ?? [];
  if (tokenType === "mdk_alert_open") {
    const header = /^( {0,3}>[ \t]*\[!)(NOTE|TIP|IMPORTANT|WARNING|CAUTION)(\][ \t]*)$/i.exec(lines[0]);
    const quoted = lines.slice(1).map((line) => /^( {0,3}>[ \t]?)(.*)$/.exec(line));
    if (header && quoted.every((line) => line !== null))
      return {
        title: "编辑提示块",
        fields: [
          { label: "提示类型", value: header[2].toUpperCase(), choices: ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] },
          { label: "提示内容", value: quoted.map((line) => line![2]).join("\n"), multiline: true },
        ],
        write([kind, value]) {
          const title = header[1] + (kind === header[2].toUpperCase() ? header[2] : kind) + header[3];
          const paragraphs = value || quoted.length
            ? value.split("\n").map((line, index) => (endings[index] ?? eol) + (quoted[index]?.[1] ?? "> ") + line)
            : [];
          return title + paragraphs.join("") + trailing;
        },
      };
  }
  if (tokenType === "mdk_note_definition") {
    const header = /^( {0,3}\[\^[^\]]+\]:[ \t]*)(.*)$/.exec(lines[0]);
    if (header && lines.length === 1)
      return {
        title: "编辑脚注内容",
        fields: [{ label: "脚注内容", value: header[2] }],
        write([value]) { return value.trim() ? header[1] + value + trailing : undefined; },
      };
  }
  if (tokenType === "dl_open" && lines.length === 2) {
    const definition = /^( {0,3}:[ \t]+)(.*)$/.exec(lines[1]);
    if (definition)
      return {
        title: "编辑定义",
        fields: [{ label: "术语", value: lines[0] }, { label: "释义", value: definition[2] }],
        write([term, value]) {
          return term.trim() && value.trim() ? term + eol + definition[1] + value + trailing : undefined;
        },
      };
  }
}

function button(label: Message) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "button small";
  control.textContent = t(label);
  return control;
}

const formTriggers = new WeakMap<HTMLFormElement, HTMLElement>();

export function attachExtensionControl(
  trigger: HTMLElement,
  host: HTMLElement,
  draft: Draft,
  editable: () => boolean,
  apply: (text: string) => boolean,
) {
  const activate = () => {
    if (!editable()) return;
    const open = host.closest(".document-body")?.querySelector<HTMLFormElement>(".rich-extension-edit");
    if (open && formTriggers.get(open) === trigger) {
      open.querySelector<HTMLElement>("input, textarea, select")?.focus();
      return;
    }
    if (open) {
      formTriggers.get(open)?.setAttribute("aria-expanded", "false");
      open.remove();
    }
    const form = document.createElement("form");
    form.className = "rich-extension-edit";
    formTriggers.set(form, trigger);
    trigger.setAttribute("aria-expanded", "true");
    form.setAttribute("aria-label", t(draft.title));
    const title = document.createElement("strong");
    title.textContent = t(draft.title);
    form.append(title);
    const fields = draft.fields.map(({ value, label, choices, multiline }) => {
      const input = choices ? document.createElement("select")
        : multiline ? document.createElement("textarea") : document.createElement("input");
      if (input instanceof HTMLSelectElement)
        for (const choice of choices ?? []) input.add(new Option(choice, choice));
      input.value = value;
      const wrapper = document.createElement("label");
      wrapper.textContent = t(label);
      wrapper.append(input);
      form.append(wrapper);
      return input;
    });
    const message = document.createElement("span");
    message.setAttribute("role", "status");
    const actions = document.createElement("div");
    actions.className = "rich-extension-edit-actions";
    const confirm = button("确定");
    confirm.type = "submit";
    const cancel = button("取消");
    const remove = () => { form.remove(); trigger.setAttribute("aria-expanded", "false"); };
    const close = () => { remove(); trigger.focus({ preventScroll: true }); };
    cancel.onclick = close;
    actions.append(confirm, cancel);
    const commit = (value: string) => {
      if (apply(value)) remove();
    };
    for (const action of draft.actions ?? []) {
      const control = button(action.label);
      control.onclick = () => commit(action.value);
      actions.append(control);
    }
    form.append(message, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = draft.write(fields.map((input) => input.value));
      if (value === undefined) message.textContent = t("内容无法保存，请检查文字或修订定界符。");
      else commit(value);
    });
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    });
    host.append(form);
    if (host.parentElement?.classList.contains("rich-extension-inline")) {
      const overflow = form.getBoundingClientRect().right - document.documentElement.clientWidth + 8;
      if (overflow > 0) form.style.insetInlineStart = "-" + overflow + "px";
    }
    fields[0].focus();
  };
  trigger.classList.add("rich-extension-trigger");
  trigger.setAttribute("aria-label", t(draft.title));
  trigger.setAttribute("aria-expanded", "false");
  trigger.title = t(draft.title);
  if (!(trigger instanceof HTMLButtonElement)) {
    trigger.setAttribute("role", "button");
    trigger.tabIndex = 0;
    trigger.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate();
      }
    });
  }
  trigger.addEventListener("click", (event) => {
    if ((event.target as Element).closest("a, button") && event.target !== trigger) return;
    activate();
  });
}

export function attachReviewControls(
  preview: HTMLElement,
  source: string,
  features: readonly string[] | undefined,
  host: HTMLElement,
  editable: () => boolean,
  apply: (source: string) => boolean,
) {
  if (!source.includes("{") || !preview.querySelector("[class*='mdk-review-']")) return;
  const { reviews } = inspectMarkdownExtensions(source, features);
  const rendered = preview.querySelectorAll<HTMLElement>(
    ".mdk-review-addition, .mdk-review-deletion:not(:has(+ .mdk-review-replacement)), .mdk-review-replacement, .mdk-review-highlight, .mdk-review-comment",
  );
  if (reviews.length !== rendered.length) return;
  reviews.forEach((review, index) => {
    const trigger = rendered[index];
    attachExtensionControl(trigger, host, reviewDraft(review, features), editable,
      (value) => apply(source.slice(0, review.start) + value + source.slice(review.end)));
    const original = trigger.previousElementSibling;
    if (review.kind === "replacement" && original?.classList.contains("mdk-review-deletion")) {
      original.classList.add("rich-extension-trigger");
      original.setAttribute("title", t("编辑替换建议"));
      original.addEventListener("click", () => trigger.click());
    }
  });
}
