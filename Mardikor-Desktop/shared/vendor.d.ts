declare module "markdown-it-task-lists" {
  import type MarkdownIt from "markdown-it";
  const plugin: Parameters<MarkdownIt["use"]>[0];
  export default plugin;
}
declare module "markdown-it-deflist" {
  import type MarkdownIt from "markdown-it";
  export default function deflist(parser: MarkdownIt): void;
}
