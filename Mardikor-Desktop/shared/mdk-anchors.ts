import type Token from "markdown-it/lib/token.mjs";
import { assignedUnicode151, outsideHeadingUnicode151 } from "./unicode-15-1";

// Normalization is stable for characters assigned in 15.1. Characters added
// later remain inert boundaries, as they would on the reference version.
export function normalizeUnicode151(text: string) {
  return text.replace(assignedUnicode151, (run) => run.normalize("NFC"));
}

export type HeadingPart = { kind: "text" | "math"; value: string };

export function headingParts(tokens: Token[]): HeadingPart[] {
  return tokens.flatMap<HeadingPart>((token) => {
    if (token.type === "mdk_review" && ["deletion", "comment"].includes(token.meta.kind)) return [];
    if (["mdk_review", "mdk_mark", "image"].includes(token.type)) return headingParts(token.children ?? []);
    if (token.type === "math_inline") return [{ kind: "math", value: token.content }];
    if (["text", "code_inline", "html_inline", "mdk_review_invalid"].includes(token.type))
      return [{ kind: "text", value: token.content }];
    return ["softbreak", "hardbreak"].includes(token.type) ? [{ kind: "text", value: " " }] : [];
  });
}

export function headingText(tokens: Token[]): string {
  return headingParts(tokens).map(({ value }) => value).join("");
}

export function legacyHeadingAnchor() {
  const fragments = new Set<string>(), counts = new Map<string, number>();
  return (title: string) => {
    const base = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s+/g, "-");
    let count = counts.get(base) ?? 0;
    let fragment = count ? base + "-" + count : base;
    while (fragments.has(fragment)) fragment = base + "-" + ++count;
    counts.set(base, count + 1);
    fragments.add(fragment);
    return fragment;
  };
}

export function explicitHeadingId(token: Token | undefined): string | undefined {
  return token?.meta?.authorId;
}

export function headingAnchorAllocator() {
  const whiteSpace =
    // oxlint-disable-next-line eslint/no-control-regex -- Unicode 15.1 White_Space includes TAB, LF, VT, FF, CR and NEL.
    /[\u0009-\u000d \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;
  const used = new Set<string>();
  return (text: string) => {
    const label = normalizeUnicode151(text)
      .replace(/[A-Z]/g, (value) => value.toLowerCase())
      .replace(whiteSpace, "-")
      .replace(outsideHeadingUnicode151, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
    const base = "h-" + (label || "section");
    let id = base;
    for (let suffix = 2; used.has(id); suffix++) id = base + "-" + suffix;
    used.add(id);
    return id;
  };
}

export function v2HeadingAnchors(tokens: Token[]) {
  const anchors = new Map<number, string>();
  const assign = headingAnchorAllocator();
  tokens.forEach((token, index) => {
    if (token.type !== "heading_open") return;
    anchors.set(index, assign(headingText(tokens[index + 1]?.children ?? [])));
  });
  return anchors;
}
