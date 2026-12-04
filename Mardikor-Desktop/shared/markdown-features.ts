export const markdownFeatures = {
  criticmarkup: "mdk.criticmarkup@1",
  footnotes: "mdk.footnotes@1",
  alerts: "mdk.alerts@1",
  math: "mdk.math@1",
  autolinks: "mdk.gfm-autolinks@1",
  mermaid: "mdk.mermaid@1",
  headings: "mdk.heading-ids@1",
  definitions: "mdk.definition-lists@1",
  mark: "mdk.mark@1",
} as const;

export const allMarkdownFeatures: readonly string[] =
  Object.values(markdownFeatures);
export function supportsMarkdownFeature(token: string) {
  return allMarkdownFeatures.includes(token);
}

export type ReviewChoice = "suggested" | "original";
export type ReviewKind =
  "addition" | "deletion" | "replacement" | "highlight" | "comment";
export interface ReviewSpan {
  kind: ReviewKind;
  start: number;
  end: number;
  raw: string;
  original: string;
  suggested: string;
}

export interface MarkdownExtensionIssue {
  code: string;
  message: string;
  line: number;
  warning?: boolean;
}
