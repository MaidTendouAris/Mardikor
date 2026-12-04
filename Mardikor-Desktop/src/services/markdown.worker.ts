import { detectMarkdownFeatures } from "../../shared/markdown-review";
import { markdownHeadings } from "../../shared/markdown";
import { renderPreview } from "./preview";
import { paginateMarkdown } from "./document-pages";
import type { MarkdownTask } from "./markdown-tasks";
import { setAppLocale, type AppLocale } from "../../shared/i18n";

self.onmessage = ({
  data,
}: MessageEvent<MarkdownTask & { locale: AppLocale }>) => {
  setAppLocale(data.locale);
  try {
    const result =
      data.kind === "extensions" ? detectMarkdownFeatures(data.text) :
      data.kind === "headings"
        ? markdownHeadings(data.text, data.v2, data.features, data.standalone)
        : data.kind === "pages"
          ? paginateMarkdown(data.text, data.length, data.v2, data.features, data.standalone)
          : renderPreview(...data.args);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
