import { Node, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type Token from "markdown-it/lib/token.mjs";
import { createMdkMarkdownParser } from "../../shared/markdown-parser";
import type { MarkdownExtensionEnv } from "../../shared/markdown-extensions";
import { enablePreviewMath, mayContainMath, renderPreview } from "./preview";
import type { MdkSettings } from "../../shared/mdk";
import { markdownFeatures } from "../../shared/markdown-features";
import { enhanceDiagrams } from "./preview-diagrams";

const parser = createMdkMarkdownParser(false);
const placeholder = "\ue000MDK-SOURCE:";
const extended = (token: Token): boolean =>
  token.type.startsWith("mdk_") ||
  token.type.startsWith("math_") ||
  token.type === "dl_open" ||
  !!token.children?.some(extended);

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
  const protectedRoots = new Set<Token>();
  for (const token of tokens) {
    if (token.level === 0 && token.map) root = token;
    if (root && extended(token)) protectedRoots.add(root);
  }
  const spans = [...protectedRoots].map(({ map }) => ({
    from: lines[map![0]],
    to: lines[map![1]] ?? source.length,
  }));
  let result = source;
  for (const { from, to } of spans.reverse()) {
    const raw = source.slice(from, to);
    const body = raw.replace(/(?:\r\n|\r|\n)$/, "");
    result =
      result.slice(0, from) +
      placeholder +
      encodeURIComponent(body) +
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

export function richSourceBlock(
  settings: () => MdkSettings,
  edit: (source: string) => void,
  resolveResource: (source: string) => Promise<string>,
  noteNumbers: () => Record<string, number>,
  openFootnote: (label: string) => void,
) {
  return Node.create({
    name: "mdkSourceBlock",
    group: "block",
    atom: true,
    selectable: true,
    addAttributes: () => ({ source: { default: "", rendered: false } }),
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
            text: decodeURIComponent(raw.trimEnd().slice(placeholder.length)),
          };
        } catch {
          return;
        }
      },
    },
    parseMarkdown: (token) => ({
      type: "mdkSourceBlock",
      attrs: { source: token.text },
    }),
    renderMarkdown: (node) => node.attrs?.source ?? "",
    addNodeView() {
      return ({ node, editor }) => {
        const dom = document.createElement("div");
        dom.className = "rich-extension-block";
        dom.contentEditable = "false";
        const preview = document.createElement("div");
        const source = String(node.attrs.source);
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
          stop = enhanceDiagrams(preview);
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
          void Promise.all([
            import("@vscode/markdown-it-katex"),
            import("katex"),
          ]).then(([math, katex]) => {
            if (!live) return;
            enablePreviewMath(math.default, katex.default);
            updatePreview();
          });
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button small";
        button.textContent = "编辑扩展原文";
        button.title = "保留 Markdown 原文的扩展块";
        button.addEventListener("click", () => {
          if (editor.isEditable) edit(source);
        });
        dom.append(preview, button);
        return {
          dom,
          ignoreMutation: () => true,
          destroy: () => {
            live = false;
            stop();
          },
        };
      };
    },
  });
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
