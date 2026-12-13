import { markdownFeatures } from "../../shared/markdown-features";
import { appLocale, t } from "../../shared/i18n";
import { useEffect, useState } from "react";
import { markdownHeadings, type MarkdownHeading } from "../../shared/markdown";
import { previewTextLimit } from "./document-size";
import { mayContainMath, type renderPreview } from "./preview";

export type MarkdownTask =
  | { kind: "extensions"; text: string }
  | { kind: "headings"; text: string; v2?: boolean; features?: readonly string[]; standalone?: boolean }
  | { kind: "pages"; text: string; length: number; v2?: boolean; features?: readonly string[]; standalone?: boolean }
  | { kind: "preview"; args: Parameters<typeof renderPreview> };

const idlePreviewWorkers = {
  plain: new Map<Worker, number>(),
  math: new Map<Worker, number>(),
};
const previewWorkerIdleMs = 10_000;

export function markdownTask<T>(
  task: MarkdownTask,
  result: (data: T) => void,
  failure: (message: string) => void = () => {},
) {
  let cancelled = false;
  let worker: Worker | undefined;
  const math =
    task.kind === "preview" &&
    (!task.args[1]?.v2 || task.args[1].markdownFeatures?.includes(markdownFeatures.math)) &&
    mayContainMath(task.args[0]);
  // Nearby preview pages share parsers. Longer document-wide work can still
  // be stopped immediately and releases its worker on completion.
  const idle =
    task.kind === "preview" && task.args[8]
      ? idlePreviewWorkers[math ? "math" : "plain"]
      : undefined;
  const idleLimit = math ? 1 : 3;
  const dispose = (reuse = false) => {
    if (!worker) return;
    const finished = worker;
    worker = undefined;
    finished.onmessage = null;
    finished.onmessageerror = null;
    finished.onerror = null;
    if (reuse && idle && idle.size < idleLimit) {
      idle.set(
        finished,
        window.setTimeout(() => {
          idle.delete(finished);
          finished.terminate();
        }, previewWorkerIdleMs),
      );
    } else finished.terminate();
  };
  const entry = math
    ? import("./markdown-math.worker?worker&inline")
    : import("./markdown.worker?worker&inline");
  void entry
    .then(({ default: MarkdownWorker }) => {
      if (cancelled) return;
      const cached = idle?.entries().next().value;
      if (idle && cached) {
        const [ready, timer] = cached;
        window.clearTimeout(timer);
        idle.delete(ready);
        worker = ready;
      } else worker = new MarkdownWorker();
      worker.onmessage = ({ data }) => {
        dispose(!data.error);
        if (cancelled) return;
        if (data.error) failure(data.error);
        else result(data.result);
      };
      worker.onerror = (event) => {
        dispose();
        if (!cancelled) failure(event.message || t("Markdown 处理失败。"));
      };
      worker.onmessageerror = () => {
        dispose();
        if (!cancelled) failure(t("Markdown 处理失败。"));
      };
      worker.postMessage({ ...task, locale: appLocale() });
    })
    .catch((error) => {
      dispose();
      if (!cancelled) failure(String(error));
    });
  return () => {
    cancelled = true;
    dispose();
  };
}

const empty: MarkdownHeading[] = [];
export function useMarkdownHeadings(path: string, text: string, v2 = false, features?: readonly string[], standalone = false) {
  const [value, setValue] = useState<{
    path: string;
    text: string;
    v2: boolean;
    headings: MarkdownHeading[];
  }>();
  useEffect(() => {
    if (text && /\.mdx$/i.test(path) && text.length <= previewTextLimit) {
      let stopped = false,
        worker: Worker | undefined;
      const timer = setTimeout(
        () =>
          void import("./mdx.worker?worker&inline").then(({ default: OutlineWorker }) => {
            if (stopped) return;
            worker = new OutlineWorker();
            worker.onmessage = ({ data }) => {
              if (!stopped) setValue({ path, text, v2, headings: data.result ?? empty });
              worker?.terminate();
            };
            worker.postMessage({ path, outline: text, locale: appLocale() });
          }),
        180,
      );
      return () => {
        stopped = true;
        clearTimeout(timer);
        worker?.terminate();
      };
    }
    if (text.length <= 4_000) {
      setValue({
        path,
        text,
        v2,
        headings: text ? markdownHeadings(text, v2, features, standalone) : empty,
      });
      return;
    }
    if (text.length > previewTextLimit) {
      setValue({ path, text, v2, headings: empty });
      return;
    }
    let cancel: (() => void) | undefined;
    const timeout = setTimeout(() => {
      cancel = markdownTask<MarkdownHeading[]>(
        { kind: "headings", text, v2, features, standalone },
        (headings) => setValue({ path, text, v2, headings }),
      );
    }, 180);
    return () => {
      clearTimeout(timeout);
      cancel?.();
    };
  }, [path, text, v2, features, standalone]);
  return {
    headings: value?.path === path && value.v2 === v2 ? value.headings : empty,
    fresh:
      value?.path === path &&
      value.v2 === v2 &&
      value.text === text &&
      text.length <= previewTextLimit,
  };
}
