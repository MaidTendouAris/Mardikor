import { t } from "../../shared/i18n";

export const lineActions = ["heading", "quote", "bullet", "ordered", "task"] as const;
export type SourceFormat =
  | (typeof lineActions)[number]
  | "bold"
  | "italic"
  | "strike"
  | "inline"
  | "code"
  | "link"
  | "image"
  | "table"
  | "divider";

export function formatSource(action: SourceFormat, selection: string) {
  const placeholder =
    action === "divider"
      ? undefined
      : selection
        ? undefined
        : action === "heading"
          ? t("标题")
          : action === "image"
            ? t("图片说明")
            : action === "code" || action === "inline"
              ? t("代码")
              : t("内容");
  const value = selection || placeholder || "";
  const wrap = (mark: string) => mark + value + mark;
  function fence(minimum: number) {
    let size = minimum;
    for (const match of value.matchAll(/`+/g)) size = Math.max(size, match[0].length + 1);
    return "`".repeat(size);
  }
  function edit() {
    switch (action) {
      case "bold":
        return wrap("**");
      case "italic":
        return wrap("*");
      case "strike":
        return wrap("~~");
      case "inline": {
        const ticks = fence(1),
          pad = /^`|`$/.test(value) ? " " : "";
        return ticks + pad + value + pad + ticks;
      }
      case "code": {
        const ticks = fence(3);
        return ticks + "\n" + value + "\n" + ticks;
      }
      case "link":
        return "[" + value + "](https://)";
      case "image":
        return "![" + value + "](./image.png)";
      case "table":
        return (
          "| " +
          value.replaceAll("|", "\\|").replace(/\r?\n/g, " ") +
          " | " +
          t("标题") +
          " |\n| --- | --- |\n|   |   |"
        );
      case "divider":
        return "---";
      default:
        return value
          .split(/\r?\n/)
          .map((line, index) => {
            const prefix = {
              heading: "## ",
              quote: "> ",
              bullet: "- ",
              ordered: index + 1 + ". ",
              task: "- [ ] ",
            }[action];
            return prefix + (action === "heading" ? line.replace(/^#{1,6}\s+/, "") : line);
          })
          .join("\n");
    }
  }
  return { text: edit(), placeholder };
}
