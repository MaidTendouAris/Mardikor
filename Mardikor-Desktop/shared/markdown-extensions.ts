import type MarkdownIt from "markdown-it";
import { t } from "./i18n";
import type Token from "markdown-it/lib/token.mjs";
import type { RuleInline } from "markdown-it/lib/parser_inline.mjs";
import type { RuleBlock } from "markdown-it/lib/parser_block.mjs";
import deflist from "markdown-it-deflist";
import { parse, postprocess, preprocess } from "micromark";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import {
  markdownFeatures as feature,
  type MarkdownExtensionIssue,
  type ReviewSpan,
  type ReviewKind,
} from "./markdown-features";

export interface MarkdownExtensionEnv {
  markdownFeatures?: readonly string[];
  extensionIssues?: MarkdownExtensionIssue[];
  reviews?: ReviewSpan[];
  protectedSpans?: { start: number; end: number }[];
  unrenderedNotes?: Token[];
  preserveNoteDefinitions?: boolean;
  allReviewBranches?: boolean;
  docId?: string;
  legacyNoteAnchors?: boolean;
  footnoteNumbers?: Record<string, number>;
  visualFootnotes?: Record<string, number>;
  parsedFootnoteNumbers?: Record<string, number>;
}

interface InlineReview extends Omit<ReviewSpan, "start"> {
  start: number;
  oldTokens?: Token[];
}

const reviewMarkers = {
  "{++": ["addition", "++}"],
  "{--": ["deletion", "--}"],
  "{~~": ["replacement", "~~}"],
  "{==": ["highlight", "==}"],
  "{>>": ["comment", "<<}"],
} as const;

function enabled(env: MarkdownExtensionEnv, name: keyof typeof feature) {
  return env.markdownFeatures?.includes(feature[name]) ?? false;
}

function escaped(src: string, offset: number) {
  let start = offset;
  while (start > 0 && src[start - 1] === "\\") start--;
  return (offset - start) % 2 === 1;
}

function issue(
  env: MarkdownExtensionEnv,
  code: string,
  line: number,
  message: string,
  warning = false,
) {
  (env.extensionIssues ??= []).push({ code, line, message, warning });
}

const reviewRule: RuleInline = (state, silent) => {
  const { src, pos, posMax, env } = state;
  const marker = src.slice(pos, pos + 3);
  if (!Object.hasOwn(reviewMarkers, marker) || env.insideReview) return false;
  if (
    !enabled(env, "criticmarkup") &&
    !(marker === "{==" && enabled(env, "mark"))
  )
    return false;
  const [kind, close] = reviewMarkers[marker as keyof typeof reviewMarkers];
  let split = -1,
    end = -1,
    invalid = false;
  for (let i = pos + 3; i < posMax; i++) {
    if (src[i] === "\n" && kind !== "comment") break;
    if (src[i] === "\n" && kind === "comment") {
      invalid = true;
      continue;
    }
    if (escaped(src, i)) continue;
    if (kind !== "comment" && /[`[<!$]/.test(src[i])) {
      state.pos = i;
      state.md.inline.skipToken(state);
      if (state.pos > i + 1) {
        i = state.pos - 1;
        continue;
      }
    }
    if (kind !== "comment" && Object.hasOwn(reviewMarkers, src.slice(i, i + 3)))
      invalid = true;
    if (kind === "replacement" && src.startsWith("~>", i)) {
      if (split !== -1) invalid = true;
      split = i++;
      continue;
    }
    if (src.startsWith(close, i)) {
      end = i;
      break;
    }
  }
  state.pos = pos;
  invalid ||=
    end <= pos + 3 ||
    end + 3 > posMax ||
    (kind === "replacement" && (split <= pos + 3 || end <= split + 2));
  if (invalid && !enabled(env, "criticmarkup")) return false;
  const finish = end >= 0 && end + 3 <= posMax ? end + 3 : pos + 3;
  const raw = src.slice(pos, finish);
  if (!silent) {
    if (invalid) {
      const token = state.push("mdk_review_invalid", "", 0);
      token.content = raw;
    } else if (!enabled(env, "criticmarkup")) {
      state.pending += raw;
    } else {
      const body = src.slice(pos + 3, end);
      const original =
        kind === "replacement"
          ? src.slice(pos + 3, split)
          : kind === "deletion" || kind === "highlight"
            ? body
            : "";
      const suggested =
        kind === "replacement"
          ? src.slice(split + 2, end)
          : kind === "addition" || kind === "highlight"
            ? body
            : "";
      const token = state.push("mdk_review", "", 0);
      const meta: InlineReview = {
        kind,
        start: pos,
        end: finish,
        raw,
        original,
        suggested,
      };
      token.meta = meta;
      token.content = kind === "comment" ? body : suggested || original;
      const parseBranch = (value: string) => {
        const tokens: Token[] = [];
        state.md.inline.parse(
          value,
          state.md,
          { ...env, insideReview: true },
          tokens,
        );
        return tokens;
      };
      if (kind !== "comment") token.children = parseBranch(token.content);
      if (kind === "replacement" && env.allReviewBranches)
        meta.oldTokens = parseBranch(original);
    }
  }
  state.pos = finish;
  return true;
};

const markRule: RuleInline = (state, silent) => {
  const { src, pos, posMax, env } = state;
  if (
    !enabled(env, "mark") ||
    env.insideMark ||
    !src.startsWith("==", pos) ||
    src[pos - 1] === "=" ||
    (src[pos - 1] === "{" && !escaped(src, pos - 1)) ||
    /[\s=]/.test(src[pos + 2] ?? " ")
  )
    return false;
  for (let i = pos + 2; i + 1 < posMax && src[i] !== "\n"; i++) {
    if (escaped(src, i)) continue;
    if (src.startsWith("==", i) && src[i - 1] !== "=" && src[i + 2] !== "=") {
      if (/\s/.test(src[i - 1]) || src[i + 2] === "}") return false;
      if (!silent) {
        const token = state.push("mdk_mark", "", 0);
        token.content = src.slice(pos + 2, i);
        token.meta = { start: pos, raw: src.slice(pos, i + 2) };
        token.children = [];
        state.md.inline.parse(
          token.content,
          state.md,
          { ...env, insideMark: true },
          token.children,
        );
      }
      state.pos = i + 2;
      return true;
    }
    if (/[`[<!${]/.test(src[i])) {
      state.pos = i;
      state.md.inline.skipToken(state);
      i = state.pos - 1;
      state.pos = pos;
    }
  }
  return false;
};

const inlineMath: RuleInline = (state, silent) => {
  const { src, pos, posMax, env } = state;
  if (
    !enabled(env, "math") ||
    src[pos] !== "$" ||
    src[pos - 1] === "$" ||
    /[\s$]/.test(src[pos + 1] ?? " ")
  )
    return false;
  for (let end = pos + 1; end < posMax && src[end] !== "\n"; end++) {
    if (src[end] !== "$" || escaped(src, end)) continue;
    if (/[\s$]/.test(src[end - 1]) || /[0-9$]/.test(src[end + 1] ?? ""))
      return false;
    if (!silent) {
      const token = state.push("math_inline", "math", 0);
      token.content = src.slice(pos + 1, end);
      token.markup = "$";
      token.meta = { start: pos, raw: src.slice(pos, end + 1) };
    }
    state.pos = end + 1;
    return true;
  }
  return false;
};

function blockLine(state: Parameters<RuleBlock>[0], line: number) {
  return state.src.slice(
    state.bMarks[line] + state.tShift[line],
    state.eMarks[line],
  );
}
const blockMath: RuleBlock = (state, start, end, silent) => {
  if (!enabled(state.env, "math") || state.sCount[start] - state.blkIndent >= 4)
    return false;
  const first = blockLine(state, start).trimEnd();
  if (!first.startsWith("$$")) return false;
  const single =
    first.length > 4 &&
    first.endsWith("$$") &&
    !escaped(first, first.length - 2);
  if (!single && first !== "$$") return false;
  let next = start + 1;
  let content = first.slice(2, -2);
  if (!single) {
    while (
      next < end &&
      (state.isEmpty(next) || state.sCount[next] >= state.blkIndent)
    ) {
      if (
        state.sCount[next] - state.blkIndent < 4 &&
        blockLine(state, next).trimEnd() === "$$"
      )
        break;
      next++;
    }
    if (next === end || blockLine(state, next).trimEnd() !== "$$") {
      if (!silent)
        issue(
          state.env,
          "E_MATH_UNCLOSED",
          start + 1,
          "块公式缺少结束定界符 $$。",
        );
      return false;
    }
    content = state.getLines(start + 1, next++, state.blkIndent, false);
  }
  if (!silent) {
    const token = state.push("math_block", "math", 0);
    token.content = content;
    token.map = [start, next];
    token.markup = "$$";
    state.line = next;
  }
  return true;
};

const autolinkExtension = gfmAutolinkLiteral();
function literalLinks(src: string) {
  const links = new Map<number, { end: number; label: string; url: string }>();
  if (!/(?:https?:\/\/|www\.|@)/i.test(src)) return links;
  const events = postprocess(
    parse({ extensions: [autolinkExtension] })
      .text()
      .write(preprocess()(src, undefined, true)),
  );
  for (const [event, token, context] of events) {
    if (
      event !== "enter" ||
      ![
        "literalAutolinkHttp",
        "literalAutolinkWww",
        "literalAutolinkEmail",
      ].includes(token.type)
    )
      continue;
    const label = context.sliceSerialize(token);
    const prefix =
      token.type === "literalAutolinkWww"
        ? "http://"
        : token.type === "literalAutolinkEmail"
          ? "mailto:"
          : "";
    links.set(token.start.offset, {
      end: token.end.offset,
      label,
      url: prefix + label,
    });
  }
  return links;
}

function autolinks(parser: MarkdownIt) {
  const original = parser.inline.ruler.getRules("")[0];
  const cache = new WeakMap<object, ReturnType<typeof literalLinks>>();
  parser.inline.ruler.at("text", (state, silent) => {
    if (
      !enabled(state.env, "autolinks") ||
      (state as typeof state & { linkLevel: number }).linkLevel > 0
    )
      return original(state, silent);
    let links = cache.get(state);
    if (!links) {
      links = literalLinks(state.src);
      cache.set(state, links);
    }
    const link = links.get(state.pos);
    if (link && link.end <= state.posMax && parser.validateLink(link.url)) {
      if (!silent) {
        const open = state.push("link_open", "a", 1);
        open.attrSet("href", parser.normalizeLink(link.url));
        open.meta = { literalAutolink: true, start: state.pos, raw: state.src.slice(state.pos, link.end) };
        state.push("text", "", 0).content = link.label;
        state.push("link_close", "a", -1);
      }
      state.pos = link.end;
      return true;
    }
    const max = state.posMax;
    for (const start of links.keys()) {
      if (start > state.pos) {
        state.posMax = Math.min(start, max);
        break;
      }
    }
    const result = original(state, silent);
    state.posMax = max;
    return result;
  });
}

const footnoteLabel = /^[\p{L}\p{M}\p{N}_-]+$/u;
const footnoteStart = /^\[\^([^\]\n]+)\]/;
const noteRef: RuleInline = (state, silent) => {
  if (
    !enabled(state.env, "footnotes") ||
    state.src[state.pos] !== "[" ||
    state.src[state.pos + 1] !== "^"
  )
    return false;
  const match = footnoteStart.exec(state.src.slice(state.pos, state.posMax));
  if (!match || !footnoteLabel.test(match[1])) return false;
  if (!silent) {
    const token = state.push("mdk_note_ref", "", 0);
    token.content = match[0];
    token.meta = {
      label: match[1].normalize("NFC"),
      start: state.pos,
      raw: match[0],
    };
  }
  state.pos += match[0].length;
  return true;
};

const noteDefinition: RuleBlock = (state, start, end, silent) => {
  if (
    !enabled(state.env, "footnotes") ||
    state.parentType === ("mdk_note" as typeof state.parentType) ||
    state.sCount[start] - state.blkIndent >= 4
  )
    return false;
  const line = blockLine(state, start);
  const match = footnoteStart.exec(line);
  if (!match || !footnoteLabel.test(match[1]) || line[match[0].length] !== ":")
    return false;
  if (silent) return true;
  const [b, t, s] = [
    state.bMarks[start],
    state.tShift[start],
    state.sCount[start],
  ];
  const parent = state.parentType;
  const opening = state.push("mdk_note_definition", "", 1);
  opening.meta = { label: match[1].normalize("NFC") };
  const from = b + t + match[0].length + 1;
  const body = state.skipSpaces(from);
  state.bMarks[start] = from;
  state.tShift[start] = body - from;
  state.blkIndent += 4;
  state.sCount[start] = state.blkIndent;
  state.parentType = "mdk_note" as typeof parent;
  state.md.block.tokenize(state, start, end);
  if (state.line <= start) state.line = start + 1;
  opening.map = [start, state.line];
  state.parentType = parent;
  state.blkIndent -= 4;
  state.bMarks[start] = b;
  state.tShift[start] = t;
  state.sCount[start] = s;
  state.push("mdk_note_definition_close", "", -1);
  return true;
};

function walkInline(
  tokens: Token[],
  visit: (token: Token, line: number) => void,
  line = 1,
) {
  for (const token of tokens) {
    const current = token.map ? token.map[0] + 1 : line;
    visit(token, current);
    if (
      token.children &&
      !(token.type === "mdk_review" && token.meta.kind === "deletion")
    )
      walkInline(token.children, visit, current);
  }
}

function finishNotes(
  tokens: Token[],
  env: MarkdownExtensionEnv,
  create: (type: string, tag: string, nest: 0 | 1 | -1) => Token,
) {
  const notes = new Map<
    string,
    { token: Token; body: Token[]; number?: number; references: Token[] }
  >();
  const duplicate = new Set<string>();
  const remaining: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "mdk_note_definition") {
      remaining.push(token);
      continue;
    }
    const start = i + 1;
    while (
      i + 1 < tokens.length &&
      tokens[++i].type !== "mdk_note_definition_close"
    ) {
      /* Collect definition body. */
    }
    const { label } = token.meta;
    const body = tokens.slice(start, i);
    const previous = notes.get(label);
    if (previous) {
      if (!duplicate.has(label))
        issue(
          env,
          "E_FOOTNOTE_DUPLICATE",
          previous.token.map![0] + 1,
          `脚注重复定义：${label}`,
        );
      issue(
        env,
        "E_FOOTNOTE_DUPLICATE",
        token.map![0] + 1,
        `脚注重复定义：${label}`,
      );
      duplicate.add(label);
      (env.unrenderedNotes ??= []).push(...body);
    } else notes.set(label, { token, body, references: [] });
  }
  const ordered: (typeof notes extends Map<string, infer N> ? N : never)[] = [];
  const edges = new Map<string, Set<string>>();
  const scan = (parts: Token[], owner?: string) =>
    walkInline(parts, (token, line) => {
      if (token.type !== "mdk_note_ref") return;
      const { label } = token.meta;
      const note = notes.get(label);
      if (!note || duplicate.has(label)) {
        if (!note)
          issue(env, "E_FOOTNOTE_MISSING", line, `脚注缺少定义：${label}`);
        return;
      }
      if (owner) {
        let targets = edges.get(owner);
        if (!targets) edges.set(owner, (targets = new Set()));
        targets.add(label);
      }
      if (note.number === undefined) {
        ordered.push(note);
        note.number = env.footnoteNumbers?.[":" + label] ?? ordered.length;
      }
      note.references.push(token);
      token.meta = {
        label,
        number: note.number,
        reference: note.references.length,
      };
    });
  scan(remaining);
  for (let i = 0; i < ordered.length; i++)
    scan(ordered[i].body, ordered[i].token.meta.label);
  for (const [label, note] of notes) {
    if (note.number !== undefined) continue;
    walkInline(note.body, (token, line) => {
      if (token.type !== "mdk_note_ref") return;
      const target = token.meta.label;
      if (!notes.has(target))
        issue(env, "E_FOOTNOTE_MISSING", line, `脚注缺少定义：${target}`);
      let targets = edges.get(label);
      if (!targets) edges.set(label, (targets = new Set()));
      targets.add(target);
    });
  }
  const visiting = new Set<string>(),
    checked = new Set<string>();
  const visit = (label: string) => {
    if (checked.has(label) || !notes.has(label)) return;
    if (visiting.has(label)) {
      issue(
        env,
        "E_FOOTNOTE_CYCLE",
        notes.get(label)!.token.map![0] + 1,
        `脚注循环引用：${label}`,
      );
      return;
    }
    visiting.add(label);
    for (const target of edges.get(label) ?? []) visit(target);
    visiting.delete(label);
    checked.add(label);
  };
  for (const label of notes.keys()) visit(label);
  env.parsedFootnoteNumbers = Object.fromEntries(
    ordered.map((note) => [":" + note.token.meta.label, note.number!]),
  );
  const occupied = new Set(
    tokens.flatMap((token) =>
      token.meta?.authorId ? [token.meta.authorId as string] : [],
    ),
  );
  const ids = env.legacyNoteAnchors
    ? env.docId
      ? `fn-${env.docId}-`
      : "fn"
    : env.docId
      ? `mdk-note-${env.docId}-`
      : "mdk-note-";
  if (ordered.length) remaining.push(create("mdk_notes_open", "ol", 1));
  for (const note of ordered) {
    let id = ids + note.number;
    const backlinkId = (index: number) =>
      env.legacyNoteAnchors
        ? id.replace(/^fn/, "fnref") + (index ? `:${index}` : "")
        : `${id}-ref-${index + 1}`;
    while (
      occupied.has(id) ||
      note.references.some((_, i) => occupied.has(backlinkId(i)))
    )
      id += "-";
    const number = note.number;
    const refIds = note.references.map((token, i) => {
      const refId = backlinkId(i);
      Object.assign(token.meta, { id, refId });
      return refId;
    });
    const open = create("mdk_note_open", "li", 1);
    open.attrSet("id", id);
    open.meta = { number };
    remaining.push(open, ...note.body);
    const backlinks = create("mdk_note_backlinks", "", 0);
    backlinks.meta = refIds;
    remaining.push(backlinks, create("mdk_note_close", "li", -1));
  }
  if (ordered.length) remaining.push(create("mdk_notes_close", "ol", -1));
  (env.unrenderedNotes ??= []).push(
    ...[...notes.values()]
      .filter((note) => note.number === undefined)
      .flatMap((note) => note.body),
  );
  return remaining;
}

export const headingIdSuffix = /[\t ]+\{#([\p{L}][\p{L}\p{M}\p{N}_.:-]*)\}$/u;

export function installMarkdownExtensions(
  parser: MarkdownIt,
  defaults: readonly string[] = [],
  legacyNotes = false,
) {
  parser.core.ruler.before("normalize", "mdk_features", (state) => {
    state.env.markdownFeatures ??= defaults;
    state.env.legacyNoteAnchors = legacyNotes;
  });
  autolinks(parser);
  parser.inline.ruler.before("text", "mdk_review", reviewRule);
  parser.inline.ruler.before("text", "mdk_mark", markRule);
  parser.inline.ruler.before("text", "mdk_math", inlineMath);
  parser.inline.ruler.before("link", "mdk_note_ref", noteRef);
  parser.block.ruler.before(
    legacyNotes ? "footnote_def" : "reference",
    "mdk_note_definition",
    noteDefinition,
    { alt: ["paragraph", "reference"] },
  );
  parser.block.ruler.before("fence", "mdk_math", blockMath, {
    alt: ["paragraph", "blockquote", "list"],
  });
  parser.use(deflist);
  const rules = parser.block.ruler.getRules("");
  const definitionRule = rules[rules.length - 2];
  parser.block.ruler.at(
    "deflist",
    (state, start, end, silent) => {
      if (!enabled(state.env, "definitions")) return false;
      const isDefinition = (line: number) =>
        line < end &&
        state.sCount[line] >= state.blkIndent &&
        state.sCount[line] - state.blkIndent < 4 &&
        /^:[\t ]+\S/.test(blockLine(state, line));
      if (silent)
        return (
          /^:[\t ]+\S/.test(blockLine(state, start)) &&
          definitionRule(state, start, end, true)
        );
      if (isDefinition(start)) return false;
      let lastTerm = start;
      while (
        lastTerm + 1 < end &&
        !state.isEmpty(lastTerm + 1) &&
        !isDefinition(lastTerm + 1)
      ) {
        const next = lastTerm + 1;
        if (
          state.sCount[next] !== state.sCount[start] ||
          /^(?:#{1,6}(?:\s|$)|[>]|[*+~-](?:\s|$)|\d+[.)](?:\s|$)|[:`]|\[.+\]:|={2,}|-{2,})/.test(
            blockLine(state, next),
          )
        )
          return false;
        lastTerm = next;
      }
      const definition = state.isEmpty(lastTerm + 1)
        ? lastTerm + 2
        : lastTerm + 1;
      if (!isDefinition(definition)) return false;
      const firstToken = state.tokens.length;
      if (!definitionRule(state, lastTerm, end, false)) return false;
      for (const token of state.tokens.slice(firstToken))
        if (
          token.type === "inline" &&
          token.map?.[0] === token.map?.[1] &&
          token.map
        )
          token.map = [token.map[0], token.map[0] + 1];
      const list = state.tokens[firstToken];
      if (list.map) list.map[0] = start;
      const titles: Token[] = [];
      for (let line = start; line < lastTerm; line++) {
        const open = new state.Token("dt_open", "dt", 1);
        const inline = new state.Token("inline", "", 0);
        const close = new state.Token("dt_close", "dt", -1);
        open.level = close.level = list.level + 1;
        inline.level = open.level + 1;
        open.map = inline.map = [line, line + 1];
        inline.content = blockLine(state, line).trim();
        inline.children = [];
        titles.push(open, inline, close);
      }
      state.tokens.splice(firstToken + 1, 0, ...titles);
      return true;
    },
    { alt: ["paragraph", "reference"] },
  );
  // Convert only root quotes with an exact first line marker. Keep the body tokens.
  parser.core.ruler.before("inline", "mdk_block_extensions", (state) => {
    const { env, tokens, src } = state;
    const lines = src.split("\n");
    const ids = new Map<string, Token[]>();
    let alertLevel = -1;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (enabled(env, "headings") && token.type === "heading_open") {
        const inline = tokens[i + 1];
        const match = headingIdSuffix.exec(inline.content);
        if (match && match[1].normalize("NFC") === match[1]) {
          token.meta = { ...token.meta, authorId: match[1] };
          inline.content = inline.content.slice(0, match.index);
          const list = ids.get(match[1]) ?? [];
          list.push(token);
          ids.set(match[1], list);
        }
      }
      if (
        enabled(env, "mermaid") &&
        token.type === "fence" &&
        token.info.trim() === "mermaid"
      )
        token.type = "mdk_mermaid";
      if (
        enabled(env, "alerts") &&
        token.type === "blockquote_open" &&
        token.level === 0 &&
        token.map
      ) {
        const match =
          /^ {0,3}>[\t ]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][\t ]*$/i.exec(
            lines[token.map[0]],
          );
        const inline = tokens[i + 2];
        if (
          match &&
          tokens[i + 1]?.type === "paragraph_open" &&
          inline?.type === "inline"
        ) {
          const newline = inline.content.indexOf("\n");
          token.type = "mdk_alert_open";
          token.tag = "aside";
          token.meta = { kind: match[1].toUpperCase() };
          alertLevel = token.level;
          if (newline < 0) tokens.splice(i + 1, 3);
          else {
            inline.content = inline.content.slice(newline + 1);
            if (inline.map) inline.map = [inline.map[0] + 1, inline.map[1]];
          }
        }
      }
      if (token.type === "blockquote_close" && token.level === alertLevel) {
        token.type = "mdk_alert_close";
        token.tag = "aside";
        alertLevel = -1;
      }
    }
    for (const [id, matches] of ids) {
      if (matches.length === 1 && !id.startsWith("h-")) continue;
      for (const token of matches) {
        delete token.meta.authorId;
        issue(
          env,
          "E_HEADING_ID",
          token.map![0] + 1,
          `标题 ID 重复或使用保留前缀：${id}`,
        );
      }
    }
  });
  parser.core.ruler.after("inline", "mdk_finish_extensions", (state) => {
    const env: MarkdownExtensionEnv = state.env;
    const offsets = [0];
    for (const ending of state.src.matchAll(/\n/g))
      offsets.push(ending.index + 1);
    const physicalLines = state.src.split("\n");
    let rowMap: [number, number] | undefined;
    let rowCursor = 0;
    for (const block of state.tokens) {
      if (block.type === "tr_open" && block.map) {
        rowMap = block.map;
        rowCursor = offsets[rowMap[0]];
      }
      if (block.type === "tr_close") rowMap = undefined;
      if (block.type === "mdk_note_definition" && block.map) {
        const [start, end] = block.map;
        const first = /^( {0,3}\[\^[^\]]+\]:)/.exec(physicalLines[start] ?? "");
        if (first)
          (env.protectedSpans ??= []).push({
            start: offsets[start],
            end: offsets[start] + first[0].length,
          });
        for (let line = start + 1; line < end; line++) {
          const indent = /^(?: {4}| {0,3}\t)/.exec(physicalLines[line] ?? "");
          if (indent)
            (env.protectedSpans ??= []).push({
              start: offsets[line],
              end: offsets[line] + indent[0].length,
            });
        }
      }
      if (
        [
          "math_block",
          "mdk_mermaid",
          "fence",
          "code_block",
          "html_block",
        ].includes(block.type) &&
        block.map
      )
        (env.protectedSpans ??= []).push({
          start: offsets[block.map[0]],
          end: offsets[block.map[1]] ?? state.src.length,
        });
      const map = block.map ?? rowMap;
      if (!block.children || !map) continue;
      const from = offsets[map[0]];
      const to = offsets[map[1]] ?? state.src.length;
      let cursor = rowMap ? rowCursor : from;
      walkInline(block.children, (token) => {
        if (token.type === "mdk_review_invalid") {
          issue(
            env,
            "E_CRITIC_MARKUP",
            map[0] + 1,
            `修订定界符不完整或存在嵌套：${token.content}`,
          );
          return;
        }
        if (
          token.type !== "mdk_review" &&
          token.type !== "math_inline" &&
          token.type !== "mdk_note_ref"
        )
          return;
        if (typeof token.meta?.raw !== "string") return;
        const { kind, raw, original, suggested, start } =
          token.meta as InlineReview;
        const prior = block.content.slice(0, start).split("\n");
        const row = prior.length - 1;
        const physical = offsets[map[0] + row] ?? from;
        const lineEnd = offsets[map[0] + row + 1] ?? to;
        const logicalLine = block.content.split("\n")[row];
        const alignment = state.src.indexOf(
          logicalLine,
          Math.max(physical, rowMap ? rowCursor : physical),
        );
        const aligned =
          alignment >= physical && alignment < lineEnd
            ? alignment + prior[row].length
            : -1;
        const found =
          aligned >= cursor && state.src.startsWith(raw, aligned)
            ? aligned
            : state.src.indexOf(raw, Math.max(cursor, physical));
        if (found < 0 || found + raw.length > to) return;
        cursor = found + raw.length;
        if (
          token.type === "math_inline" ||
          token.type === "mdk_note_ref" ||
          kind === "comment"
        )
          (env.protectedSpans ??= []).push({ start: found, end: cursor });
        if (token.type === "mdk_review")
          (env.reviews ??= []).push({
            kind,
            raw,
            original,
            suggested,
            start: found,
            end: cursor,
          });
      });
      if (rowMap)
        rowCursor = Math.max(
          cursor,
          state.src.indexOf(block.content, rowCursor) + block.content.length,
        );
    }
    if (enabled(env, "footnotes") && !env.preserveNoteDefinitions)
      state.tokens = finishNotes(
        state.tokens,
        env,
        (type, tag, nest) => new state.Token(type, tag, nest),
      );
  });
  const escape = parser.utils.escapeHtml;
  parser.renderer.rules.mdk_alert_open = (
    tokens,
    index,
    options,
    _env,
    renderer,
  ) => {
    const token = tokens[index];
    const kind = token.meta.kind as string;
    token.attrSet("class", `mdk-alert mdk-${kind.toLowerCase()}`);
    return (
      renderer.renderToken(tokens, index, options) +
      `<strong class="container-label">${kind}</strong>\n`
    );
  };
  parser.renderer.rules.mdk_review_invalid = (tokens, index) =>
    escape(tokens[index].content);
  parser.renderer.rules.mdk_review = (
    tokens,
    index,
    options,
    env,
    renderer,
  ) => {
    const token = tokens[index];
    const kind: ReviewKind = token.meta.kind;
    if (kind === "comment")
      return `<span class="mdk-review-comment" title="${escape(token.content)}">〔${escape(token.content)}〕</span>`;
    const body = renderer.renderInline(token.children ?? [], options, env);
    const tag =
      kind === "deletion" ? "del" : kind === "highlight" ? "mark" : "ins";
    const old =
      kind === "replacement"
        ? `<del class="mdk-review-deletion">${escape(token.meta.original)}</del>`
        : "";
    return `${old}<${tag} class="mdk-review-${kind}">${body}</${tag}>`;
  };
  parser.renderer.rules.mdk_mark = (tokens, index, options, env, renderer) =>
    `<mark class="mdk-permanent-mark">${renderer.renderInline(tokens[index].children ?? [], options, env)}</mark>`;
  parser.renderer.rules.mdk_note_definition = (tokens, index, _options, env: MarkdownExtensionEnv) => {
    if (!env.visualFootnotes) return "";
    const label = tokens[index].meta.label;
    const number = env.visualFootnotes[":" + label] ?? label;
    return `<aside class="rich-footnote-definition" data-rich-note="${escape(label)}" tabindex="-1"><strong>[${escape(String(number))}]</strong>
`;
  };
  parser.renderer.rules.mdk_note_definition_close = (_tokens, _index, _options, env: MarkdownExtensionEnv) =>
    env.visualFootnotes ? "</aside>\n" : "";
  parser.renderer.rules.mdk_note_ref = (tokens, index, _options, env: MarkdownExtensionEnv) => {
    const token = tokens[index];
    const { id, refId, number, label } = token.meta;
    const visual = env.visualFootnotes?.[":" + label];
    if (visual !== undefined)
      return `<sup class="footnote-ref"><button type="button" class="rich-footnote-ref" data-rich-note-link="${escape(label)}" aria-label="${escape(t("跳到脚注 {0}", visual))}">[${visual}]</button></sup>`;
    return id
      ? `<sup class="footnote-ref" id="${escape(refId)}"><a href="#${escape(id)}">[${number}]</a></sup>`
      : escape(token.content);
  };
  parser.renderer.rules.mdk_notes_open = () =>
    '<section class="footnotes"><ol>\n';
  parser.renderer.rules.mdk_notes_close = () => "</ol></section>\n";
  parser.renderer.rules.mdk_note_backlinks = (tokens, index) =>
    (tokens[index].meta as string[])
      .map(
        (id, i) =>
          ` <a class="footnote-backref" href="#${escape(id)}" aria-label="返回脚注引用 ${i + 1}">↩${i + 1}</a>`,
      )
      .join("");
  parser.renderer.rules.mdk_mermaid = (tokens, index) =>
    `<pre class="mdk-mermaid-source" data-mdk-mermaid><code>${escape(tokens[index].content)}</code></pre>`;
  for (const type of ["math_inline", "math_block"])
    parser.renderer.rules[type] = (tokens, index) =>
      `<code class="mdk-math-source">${escape(tokens[index].content)}</code>`;
}
