import path from "node:path";
import type MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { inspectMarkdownExtensions } from "../shared/markdown-review";
import type { MarkdownExtensionEnv } from "../shared/markdown-extensions";
import { t } from "../shared/i18n";
import { resolveReference } from "../shared/references";

export function* markdownLinkTokens(tokens: Token[]): Generator<{ token: Token; url: string; media: boolean }> {
  for (const token of tokens) {
    const media = token.type === "image";
    const url = media ? token.attrGet("src") : token.type === "link_open" ? token.attrGet("href") : null;
    if (url !== null) yield { token, url, media };
    if (token.meta?.oldTokens) yield* markdownLinkTokens(token.meta.oldTokens);
    if (token.children) yield* markdownLinkTokens(token.children);
  }
}

type References = Record<string, { href: string; title: string }>;

export function rewriteResourceLinks(
  parser: MarkdownIt,
  file: string,
  source: string,
  rename: (path: string) => string | undefined,
  outputFile = file,
  markdownFeatures?: readonly string[],
  replaceFragment?: (path: string, fragment: string) => string | undefined,
) {
  const rewritten = (url: string) => {
    const target = resolveReference(file, url);
    if (target.kind !== "local") return url;
    let suffix=target.suffix;
    if (replaceFragment && target.suffix.startsWith("#")) {
      try {
        const fragment = replaceFragment(target.path, decodeURIComponent(target.suffix.slice(1)));
        if (fragment) suffix="#"+encodeURIComponent(fragment);
      } catch {
        // An invalid original URL remains available for the validator.
      }
    }
    const next = rename(target.path);
    if (!next && path.posix.dirname(outputFile) === path.posix.dirname(file)) return suffix===target.suffix?url:url.slice(0,url.lastIndexOf("#"))+suffix;
    return (
      path.posix
        .relative(path.posix.dirname(outputFile), next ?? target.path)
        .split("/")
        .map(encodeURIComponent)
        .join("/").replaceAll("(", "%28").replaceAll(")", "%29") + suffix
    );
  };
  let needsChange = false;
  const ignored: [number, number][] = [];
  const lines = [0];
  for (const eol of source.matchAll(/\r\n|\r|\n/g))
    lines.push(eol.index + eol[0].length);
  // MarkdownIt resolves inline and reference-style destinations, but doesn't
  // expose source offsets. Verify every candidate against its parsed tokens.
  function parsed(markdown: string, remap = false) {
    const env: MarkdownExtensionEnv & { references?: References } = { markdownFeatures, allReviewBranches: true };
    const simplify = (token: Token): unknown => [
      token.type,
      token.tag,
      token.markup,
      token.nesting,
      token.hidden,
      ["inline", "mdk_review", "mdk_mark"].includes(token.type) && token.children ? "" : token.content,
      token.info,
      token.type === "mdk_review" ? [token.meta.kind, token.meta.oldTokens?.map(simplify)] : token.type === "math_inline" ? undefined : token.meta,
      token.attrs?.map(([key, value]) => {
        if (
          !remap ||
          !(
            (key === "href" && token.type === "link_open") ||
            (key === "src" && token.type === "image")
          )
        )
          return [key, value];
        const next = rewritten(value);
        needsChange ||= value !== next;
        return [key, next];
      }),
      token.children?.map(simplify),
    ];
    const tokens = parser.parse(markdown, env).map((token) => {
      if (
        remap &&
        token.map &&
        (token.type === "fence" || token.type === "code_block")
      )
        ignored.push([
          lines[token.map[0]],
          lines[token.map[1]] ?? source.length,
        ]);
      return simplify(token);
    });
    const references = Object.entries(env.references ?? {}).map(
      ([label, ref]) => {
        const href = remap ? rewritten(ref.href) : ref.href;
        needsChange ||= href !== ref.href;
        return [label, href, ref.title];
      },
    );
    return JSON.stringify([tokens, references, env.unrenderedNotes?.map(simplify)]);
  }
  const expected = parsed(source, true);
  if (markdownFeatures?.length) for (const { start, end } of inspectMarkdownExtensions(source, markdownFeatures).protectedSpans) ignored.push([start, end]);
  if (!needsChange) return source;
  let next = source;
  const edits: { start: number; end: number; text: string }[] = [];
  for (const match of source.matchAll(/\](?:\(|:)[ \t\r\n]*/g)) {
    const start = match.index + match[0].length;
    if (ignored.some(([from, to]) => from <= start && start < to)) continue;
    const destination = parser.helpers.parseLinkDestination(
      source,
      start,
      source.length,
    );
    if (!destination.ok) continue;
    const url = parser.normalizeLink(destination.str);
    const replacement = rewritten(url);
    if (replacement !== url)
      edits.push({
        start,
        end: destination.pos,
        text: "<" + replacement + ">",
      });
  }
  for (const edit of edits.reverse())
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
  if (parsed(next) !== expected)
    throw new Error(t("无法安全更新 {0} 中的资源引用，已保留原路径。", file));
  return next;
}
