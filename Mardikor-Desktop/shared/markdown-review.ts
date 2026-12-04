import type Token from "markdown-it/lib/token.mjs";
import { createMdkMarkdownParser } from "./markdown-parser";
import {
  allMarkdownFeatures,
  markdownFeatures,
  type ReviewChoice,
} from "./markdown-features";
import type { MarkdownExtensionEnv } from "./markdown-extensions";

const parser = createMdkMarkdownParser(false);

export function inspectMarkdownExtensions(
  source: string,
  features: readonly string[] = allMarkdownFeatures,
) {
  const env: MarkdownExtensionEnv = { markdownFeatures: features };
  parser.parse(source, env);
  const offsets = source.startsWith("\ufeff") ? [1] : [0];
  for (let index = offsets[0]; index < source.length; index++) {
    if (source[index] === "\r" && source[index + 1] === "\n") index++;
    offsets.push(index + 1);
  }
  return {
    reviews: (env.reviews ?? [])
      .map(({ start, end, ...review }) => ({
        ...review,
        start: offsets[start],
        end: offsets[end],
      }))
      .sort((a, b) => a.start - b.start),
    issues: env.extensionIssues ?? [],
    protectedSpans: (env.protectedSpans ?? []).map(({ start, end }) => ({
      start: offsets[start],
      end: offsets[end],
    })),
  };
}

const extensionTokens: Record<string, string> = {
  mdk_review: markdownFeatures.criticmarkup,
  mdk_note_ref: markdownFeatures.footnotes,
  mdk_note_definition: markdownFeatures.footnotes,
  mdk_alert_open: markdownFeatures.alerts,
  math_inline: markdownFeatures.math,
  math_block: markdownFeatures.math,
  mdk_mermaid: markdownFeatures.mermaid,
  dl_open: markdownFeatures.definitions,
  mdk_mark: markdownFeatures.mark,
};
export function detectMarkdownFeatures(source: string) {
  const found = new Set<string>();
  function collect(tokens: Token[]) {
    for (const token of tokens) {
      const feature = extensionTokens[token.type] ??
        (token.meta?.authorId ? markdownFeatures.headings :
         token.meta?.literalAutolink ? markdownFeatures.autolinks : undefined);
      if (feature) found.add(feature);
      if (token.children) collect(token.children);
    }
  }
  collect(parser.parse(source, {
    markdownFeatures: allMarkdownFeatures,
    preserveNoteDefinitions: true,
  } satisfies MarkdownExtensionEnv));
  return allMarkdownFeatures.filter((feature) => found.has(feature));
}

export function cleanMarkdown(
  source: string,
  features: readonly string[],
  choice?: ReviewChoice,
) {
  if (!features.includes(markdownFeatures.criticmarkup)) return source;
  if (choice !== undefined && choice !== "suggested" && choice !== "original")
    throw new Error("无效的修订分支。");
  const { reviews, issues } = inspectMarkdownExtensions(source, features);
  const invalid = issues.find(({ code }) => code === "E_CRITIC_MARKUP");
  if (invalid) throw new Error(`第 ${invalid.line} 行：${invalid.message}`);
  const pending = reviews.some(
    ({ kind }) => kind !== "highlight" && kind !== "comment",
  );
  if (!choice && pending) throw new Error("请明确选择采用建议稿或保留原稿。");
  let result = source;
  for (const review of reviews.reverse())
    result =
      result.slice(0, review.start) +
      (choice === "original" ? review.original : review.suggested) +
      result.slice(review.end);
  return result;
}
