import { Node, type Editor, type JSONContent } from "@tiptap/core";
import { t } from "../../shared/i18n";
import { attachExtensionControl, attachReviewControls, permanentHighlightDraft, structuredExtensionDraft } from "./rich-extension-controls";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type Token from "markdown-it/lib/token.mjs";
import { createMdkMarkdownParser } from "../../shared/markdown-parser";
import type { MarkdownExtensionEnv } from "../../shared/markdown-extensions";
import { mayContainMath, renderPreview } from "./preview";
import { loadPreviewMath } from "./preview-math";
import type { MdkSettings } from "../../shared/mdk";
import { markdownFeatures } from "../../shared/markdown-features";
import { enhancePreviewContent } from "./preview-content";

const parser = createMdkMarkdownParser(false);
const placeholder = "\ue000MDK-SOURCE:";
const extended = (token: Token): boolean =>
  token.type.startsWith("mdk_") ||
  token.type.startsWith("math_") ||
  token.type === "dl_open" ||
  !!token.meta?.literalAutolink ||
  !!token.children?.some(extended);

const inlineKinds = new Set(["mdk_review", "mdk_mark", "math_inline", "mdk_note_ref"]);

function editableParagraph(source: string, root: Token, inline: Token | undefined): JSONContent[] | undefined {
  // Only promote paragraphs whose inline spelling we can reproduce exactly.
  // Complex Markdown stays in a lossless rendered block with contextual controls.
  if (root.type !== "paragraph_open" || source !== inline?.content || /[\r\n]/.test(source)) return;
  const children = inline.children ?? [];
  const content: JSONContent[] = [];
  let offset = 0;
  let extension = false;
  for (let i = 0; i < children.length; i++) {
    const token = children[i];
    if (token.type === "text") {
      if (/[\\`*_[\]~&<>]/.test(token.content) || !source.startsWith(token.content, offset)) return;
      if (token.content) content.push({ type: "text", text: token.content });
      offset += token.content.length;
      continue;
    }
    const literal = token.type === "link_open" && token.meta?.literalAutolink;
    if (!literal && !inlineKinds.has(token.type)) return;
    const raw: unknown = token.meta?.raw;
    if (typeof raw !== "string" || token.meta.start !== offset || !source.startsWith(raw, offset)) return;
    if (literal) {
      if (children[i + 1]?.type !== "text" || children[i + 2]?.type !== "link_close") return;
      i += 2;
    }
    content.push({ type: "mdkInlineExtension", attrs: { source: raw, kind: token.type } });
    extension = true;
    offset += raw.length;
  }
  if (extension && offset === source.length) return content;
}

export function markdownSourceBlocks(source: string, features: readonly string[] | undefined) {
  const tokens = parser.parse(source.replace(/^\ufeff/, ""), {
    markdownFeatures: features,
    preserveNoteDefinitions: true,
  } satisfies MarkdownExtensionEnv);
  const lines = [source.startsWith("\ufeff") ? 1 : 0];
  for (const end of source.matchAll(/\r\n|\r|\n/g))
    lines.push(end.index + end[0].length);
  return tokens.filter(({ level, map }) => level === 0 && map).map(({ type, map }) => {
    const from = lines[map![0]];
    const to = lines[map![1]] ?? source.length;
    const text = source.slice(from, to).replace(/(?:\r\n|\r|\n)$/, "");
    return { type, from, to: from + text.length, text };
  });
}

export function richExtensionSource(
  source: string,
  features: readonly string[] | undefined,
) {
  if (!features?.length) return source;
  const env: MarkdownExtensionEnv = {
    markdownFeatures: features,
    preserveNoteDefinitions: true,
  };
  const tokens = parser.parse(source, env);
  const lines = [source.startsWith("\ufeff") ? 1 : 0];
  for (const end of source.matchAll(/\r\n|\r|\n/g))
    lines.push(end.index + end[0].length);
  let root: Token | undefined;
  const protectedRoots = new Map<Token, Token>();
  for (const token of tokens) {
    if (token.level === 0 && token.map) root = token;
    if (root && extended(token)) protectedRoots.set(root, token);
  }
  const spans = [...protectedRoots].map(([root, inline]) => ({
    root,
    inline: inline?.type === "inline" ? inline : undefined,
    from: lines[root.map![0]],
    to: lines[root.map![1]] ?? source.length,
  }));
  let result = source;
  for (const { root, inline, from, to } of spans.reverse()) {
    const raw = source.slice(from, to);
    const body = raw.replace(/(?:\r\n|\r|\n)$/, "");
    result =
      result.slice(0, from) +
      placeholder +
      encodeURIComponent(JSON.stringify({ source: body, kind: root.type, content: editableParagraph(body, root, inline) })) +
      "\n" +
      raw.slice(body.length) +
      result.slice(to);
  }
  return result;
}

export function richFootnoteNumbers(source: string, features: readonly string[] | undefined) {
  if (!features?.includes(markdownFeatures.footnotes) || !source.includes("[^")) return {};
  const env: MarkdownExtensionEnv = { markdownFeatures: features };
  parser.parse(source, env);
  return env.parsedFootnoteNumbers ?? {};
}

export function richSourceExtensions(
  settings: () => MdkSettings,
  features: () => readonly string[] | undefined,
  edit: (position: number, source: string) => void,
  replace: (position: number, source: string, value: string) => boolean,
  resolveResource: (source: string) => Promise<string>,
  noteNumbers: () => Record<string, number>,
  openFootnote: (label: string) => void,
) {
  const attributes = () => ({
    source: { default: "", rendered: false },
    kind: { default: "", rendered: false },
  });
  const block = Node.create({
    name: "mdkSourceBlock",
    group: "block",
    atom: true,
    selectable: true,
    addAttributes: attributes,
    renderHTML: ({ node }) => [
      "div",
      { "data-mdk-source-block": "" },
      node.attrs.source,
    ],
    markdownTokenName: "mdkSourceBlock",
    markdownTokenizer: {
      name: "mdkSourceBlock",
      level: "block",
      start(source) {
        const next = source.indexOf("\n" + placeholder);
        return next < 0 ? -1 : next + 1;
      },
      tokenize(source) {
        if (!source.startsWith(placeholder)) return;
        const raw = /^[^\n]+(?:\n|$)/.exec(source)![0];
        try {
          return {
            type: "mdkSourceBlock",
            raw,
            data: JSON.parse(decodeURIComponent(raw.trimEnd().slice(placeholder.length))),
          };
        } catch {
          return;
        }
      },
    },
    parseMarkdown: (token) => token.data.content
      ? { type: "paragraph", content: token.data.content }
      : { type: "mdkSourceBlock", attrs: { source: token.data.source, kind: token.data.kind } },
    renderMarkdown: (node) => node.attrs?.source ?? "",
    addNodeView() { return ({ node, editor, getPos }) => view(node, editor, getPos, false); },
  });
  const inline = Node.create({
    name: "mdkInlineExtension",
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    addAttributes: attributes,
    renderHTML: ({ node }) => ["span", { "data-mdk-inline-extension": "" }, node.attrs.source],
    renderMarkdown: (node) => node.attrs?.source ?? "",
    addNodeView() { return ({ node, editor, getPos }) => view(node, editor, getPos, true); },
  });

  function view(node: ProseMirrorNode, editor: Editor, getPos: () => number | undefined, inline: boolean) {
    const dom = document.createElement(inline ? "span" : "div");
    dom.className = inline ? "rich-extension-inline" : "rich-extension-block";
    dom.contentEditable = "false";
    const preview = document.createElement(inline ? "span" : "div");
    const controls = document.createElement(inline ? "span" : "div");
    controls.className = "rich-extension-controls";
    const { source, kind } = node.attrs as { source: string; kind: string };
    const editable = () => editor.isEditable;
    const apply = (value: string) => {
      const position = getPos();
      return position !== undefined && editable() && replace(position, source, value);
    };
    const editSource = () => {
      const position = getPos();
      if (position !== undefined && editable()) edit(position, source);
    };
    let live = true;
    let stop = () => {};
    const updatePreview = () => {
      stop();
      const current = settings();
      preview.innerHTML = renderPreview(
        source,
        current,
        "",
        undefined,
        "",
        undefined,
        !current.v2,
        undefined,
        { headingOffset: 0, priorHeadingLevels: [], visualFootnotes: noteNumbers() },
      );
      if (inline && preview.firstElementChild?.tagName === "P")
        preview.replaceChildren(...preview.firstElementChild.childNodes);
      attachReviewControls(preview, source, features(), controls, editable, apply);
      const mark = kind === "mdk_mark" && preview.querySelector<HTMLElement>(".mdk-permanent-mark");
      if (mark) attachExtensionControl(mark, controls, permanentHighlightDraft(source, (candidate) =>
        parser.parseInline(candidate, { markdownFeatures: features() })[0].children?.some(
          (token) => token.type === "mdk_mark" && token.meta.raw === candidate,
        ) ?? false), editable, apply);
      if (kind === "math_inline") {
        preview.title = t("编辑 TeX 原文");
        preview.onclick = editSource;
      }
      for (const image of preview.querySelectorAll<HTMLImageElement>(
        "img[data-mdk-ref]",
      ))
        void resolveResource(image.dataset.mdkRef ?? "")
          .then((value) => {
            if (live && value) image.src = value;
          })
          .catch(() => {
            /* The original alternative text remains visible. */
          });
      stop = enhancePreviewContent(preview);
    };
    if (source.includes("[^")) dom.addEventListener("mdk-footnotes-change", updatePreview);
    dom.addEventListener("click", (event) => {
      const link = (event.target as HTMLElement).closest<HTMLElement>("[data-rich-note-link]");
      const label = link?.dataset.richNoteLink;
      if (!label) return;
      const target = editor.view.dom.querySelector<HTMLElement>(`[data-rich-note="${CSS.escape(label)}"]`);
      if (target) {
        target.focus();
        target.scrollIntoView({ block: "center" });
      } else openFootnote(label);
    });
    updatePreview();
    if (mayContainMath(source))
      void loadPreviewMath().then((ready) => {
        if (live && ready) updatePreview();
      });
    dom.append(preview, controls);
    if (!inline) {
      const draft = structuredExtensionDraft(source, kind);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button small rich-extension-source";
      button.textContent = t(draft?.title ?? (kind === "math_block" ? "编辑 TeX 原文"
        : kind === "mdk_mermaid" ? "编辑 Mermaid 原文" : "编辑 Markdown"));
      if (draft) attachExtensionControl(button, controls, draft, editable, apply);
      else button.onclick = editSource;
      dom.append(button);
    }
    return {
      dom,
      stopEvent: (event: Event) => event.target instanceof Element &&
        !!event.target.closest(".rich-extension-edit, .rich-extension-trigger, .rich-extension-source, .rich-footnote-ref"),
      ignoreMutation: () => true,
      destroy() {
        live = false;
        stop();
      },
    };
  }
  return [block, inline];
}

function serialized(
  editor: Editor,
  doc: ProseMirrorNode,
  start: number,
  end: number,
) {
  const content = [];
  for (let index = start; index < end; index++)
    content.push(doc.child(index).toJSON());
  return editor.markdown!.serialize({ type: "doc", content });
}

// Parse individual source blocks when their spelling differs from the
// serialized form. Advance in document order so repeated text maps locally.
export function richSourceSelection(
  editor: Editor,
  source: string,
  features: readonly string[],
  from: number,
  to: number,
  page?: { pos: number; end: number },
) {
  const doc = editor.state.doc;
  const start = page?.pos ?? 0;
  const limit = page?.end ?? doc.content.size;
  if (from < start || to > limit) return;
  const blocks = markdownSourceBlocks(source, features);
  const manager = editor.markdown!;
  let marker = "MdkSourceCaret7x";
  while (source.includes(marker)) marker += "x";
  const normalized = (text: string) => text.replace(/\r\n?/g, "\n");
  const parseBlock = (text: string) => editor.schema.nodeFromJSON(
    manager.parse(normalized(richExtensionSource(text, features))),
  ).firstChild;
  const serializeBlock = (node: ProseMirrorNode) =>
    normalized(manager.serialize({ type: "doc", content: [node.toJSON()] })).trimEnd();
  const targetFrom = doc.resolve(from);
  const targetTo = doc.resolve(to);
  let blockIndex = 0;
  const mapped = new Map<number, number>();
  doc.forEach((node, offset, index) => {
    if (offset < start || offset >= limit || index > targetTo.index(0)) return;
    const canonical = serializeBlock(node);
    const block = blocks[blockIndex];
    if (!canonical && node.isTextblock && !node.content.size) {
      const position = index === doc.childCount - 1 || offset + node.nodeSize === limit
        ? source.length
        : block?.from ?? source.length;
      if (index === targetFrom.index(0)) mapped.set(from, position);
      if (index === targetTo.index(0)) mapped.set(to, position);
      return;
    }
    if (!block ||
      (canonical !== normalized(block.text).trimEnd() && !parseBlock(block.text)?.eq(node))) return;
    blockIndex++;
    for (const point of new Set([from, to])) {
      const resolved = doc.resolve(point);
      if (resolved.index(0) !== index) continue;
      if (!resolved.depth) {
        mapped.set(point, block.from);
        continue;
      }
      if (!resolved.parent.isTextblock || resolved.parent.type.spec.code) continue;
      const marked = serializeBlock(editor.state.tr.insertText(marker, point).doc.child(index));
      const markedAt = marked.indexOf(marker);
      if (markedAt < 0) continue;
      if (marked.replace(marker, "").trimEnd() === normalized(block.text).trimEnd()) {
        const offsets = [...block.text.matchAll(/\r\n|[\s\S]/g)];
        mapped.set(point, block.from + (offsets[markedAt]?.index ?? block.text.length));
        continue;
      }
      // Alternate emphasis delimiters, escapes and link spelling can move the
      // caret in the serialized block. Confirm a candidate by parsing it.
      const localPosition = point - offset;
      const inline = resolved.parent.childAfter(resolved.parentOffset);
      const prior = resolved.parent.childBefore(resolved.parentOffset);
      const candidates = new Set<number>();
      for (const { node: child, offset: childOffset } of [inline, prior]) {
        if (!child?.isText || !child.text) continue;
        const delta = resolved.parentOffset - childOffset;
        const left = child.text.slice(Math.max(0, delta - 16), delta);
        const right = child.text.slice(delta, delta + 16);
        for (const [needle, shift] of [[child.text, delta], [left, left.length], [right, 0]] as const) {
          if (!needle) continue;
          for (let at = block.text.indexOf(needle); at >= 0; at = block.text.indexOf(needle, at + 1)) {
            const point = at + shift;
            candidates.add(point);
            if (block.text[point - 1] === "\\") candidates.add(point - 1);
          }
        }
      }
      for (const at of candidates) {
        const probe = parseBlock(block.text.slice(0, at) + marker + block.text.slice(at));
        if (!probe || serializeBlock(probe) !== marked) continue;
        let position: number | undefined;
        probe.descendants((child, childOffset) => {
          const markerAt = child.text?.indexOf(marker) ?? -1;
          if (markerAt >= 0) position = 1 + childOffset + markerAt;
        });
        if (position === localPosition) {
          mapped.set(point, block.from + at);
          break;
        }
      }
    }
  });
  const first = mapped.get(from);
  const last = mapped.get(to);
  if (first !== undefined && last !== undefined && first <= last)
    return { start: first, end: last };
}

export function preserveRichSource(
  editor: Editor,
  source: string,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
) {
  const size = before.childCount;
  const nextSize = after.childCount;
  let start = 0,
    end = 0;
  while (
    start < Math.min(size, nextSize) &&
    before.child(start).eq(after.child(start))
  )
    start++;
  while (
    end < Math.min(size, nextSize) - start &&
    before.child(size - 1 - end).eq(after.child(nextSize - 1 - end))
  )
    end++;
  if (start === size && start === nextSize) return source;
  const normalize = (value: string) => value.replace(/\r\n?/g, "\n");
  const body = normalize(source);
  const offsets = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\r" && source[index + 1] === "\n") index++;
    offsets.push(index + 1);
  }
  const positions: ({ from: number; to: number } | undefined)[] = [];
  let cursor = source.startsWith("\ufeff") ? 1 : 0;
  for (let index = 0; index < size; index++) {
    const value = normalize(
      serialized(editor, before, index, index + 1),
    ).trimEnd();
    if (!value) {
      positions.push(undefined);
      continue;
    }
    let from = body.indexOf(value, cursor);
    while (
      from >= 0 &&
      ((from > 0 && /[^\n\ufeff]/.test(body[from - 1])) ||
        (body[from + value.length] ?? "\n") !== "\n")
    )
      from = body.indexOf(value, from + 1);
    if (from < 0) {
      positions.push(undefined);
      continue;
    }
    cursor = from + value.length;
    positions.push({ from, to: cursor });
  }
  const first = positions[start],
    last = positions[size - end - 1];
  const prior = positions.slice(0, start).findLast(Boolean);
  const next = positions.slice(size - end).find(Boolean);
  if (start < size - end && (!first || !last)) return;
  const offset =
    first && start < size - end
      ? first.from
      : (next?.from ?? prior?.to ?? (source.startsWith("\ufeff") ? 1 : 0));
  const limit = last && start < size - end ? last.to : offset;
  const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const text = normalize(serialized(editor, after, start, nextSize - end))
    .trimEnd()
    .replaceAll("\n", eol);
  const inserted = start === size - end;
  const prefix = inserted && !next && prior ? eol + eol : "";
  const suffix = inserted && next ? eol + eol : "";
  return (
    source.slice(0, offsets[offset]) +
    (text ? prefix + text + suffix : "") +
    source.slice(offsets[limit])
  );
}
