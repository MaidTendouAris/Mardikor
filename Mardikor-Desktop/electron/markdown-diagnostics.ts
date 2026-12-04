import type Token from "markdown-it/lib/token.mjs";
import type { ValidationIssue } from "../shared/mdk";
import { sourceLocation } from "../shared/diagnostic-location";
import { markdownDestinations } from "./conversion-links";

// markdown-it supplies block boundaries. The source lexer also resolves reference
// definitions and retains the original offsets of escaped or encoded destinations.
export function locateMarkdownIssues(
  path: string,
  source: string,
  tokens: Token[],
  problems: Map<Token, ValidationIssue[]>,
  normalize: (url: string) => string,
) {
  if (!problems.size) return;
  const lines = source.split(/\r\n|\n|\r/);
  const starts = [0];
  for (const newline of source.matchAll(/\r\n|\n|\r/g))
    starts.push(newline.index + newline[0].length);
  function lineAt(offset: number) {
    let lo = 0,
      hi = starts.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (starts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  const destinations = new Map<
    string,
    ReturnType<typeof markdownDestinations>
  >();
  const cursor = new Map<string, number>();
  if (
    [...problems.keys()].some(
      (token) => token.type === "image" || token.type === "link_open",
    )
  ) {
    for (const item of markdownDestinations(source)) {
      const key = (item.media ? "image:" : "link:") + normalize(item.url);
      const group = destinations.get(key);
      if (group) group.push(item);
      else destinations.set(key, [item]);
    }
  }
  function walk(list: Token[], inherited?: [number, number]) {
    for (const token of list) {
      const block = token.map ?? inherited;
      const errors = problems.get(token);
      const url =
        token.type === "image"
          ? token.attrGet("src")
          : token.type === "link_open"
            ? token.attrGet("href")
            : null;
      if (block && block[0] < lines.length) {
        let line = block[0],
          column = 1,
          end = lines[line].length + 1;
        if (url !== null) {
          const key = (token.type === "image" ? "image:" : "link:") + url;
          const candidates = destinations.get(key);
          if (candidates) {
            let index = cursor.get(key) ?? 0;
            while (
              index < candidates.length &&
              candidates[index].origin < starts[line]
            )
              index++;
            const item = candidates[index];
            if (item && item.origin < (starts[block[1]] ?? source.length)) {
              cursor.set(key, index + 1);
              line = lineAt(item.start);
              column = item.start - starts[line] + 1;
              end = Math.min(
                item.end - starts[line] + 1,
                lines[line].length + 1,
              );
            }
          }
        } else if (errors && token.content) {
          for (let row = line; row < block[1] && row < lines.length; row++) {
            const start = lines[row].indexOf(token.content);
            if (start < 0) continue;
            line = row;
            column = start + 1;
            end = column + token.content.length;
            break;
          }
        }
        if (errors) {
          const location = sourceLocation(
            path,
            lines[line],
            line + 1,
            column,
            end,
          );
          for (const issue of errors) issue.location = location;
        }
      }
      if (token.meta?.oldTokens) walk(token.meta.oldTokens, block);
      if (token.children) walk(token.children, block);
    }
  }
  walk(tokens);
}
