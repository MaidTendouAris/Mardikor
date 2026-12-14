import { createElement, Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { appLocale, t } from "../../shared/i18n";
import type { MdxNode, MdxResult } from "../../shared/mdx";
import type { SourceLocation } from "../../shared/mdk";
import { mdxLimits } from "../../shared/mdx-runtime";
import { resolveReference } from "../../shared/references";
import { desktop } from "../services/desktop";
import { MdxFrontmatter } from "./MdxFrontmatter";
import { MdxProgress, MdxRuntime } from "./MdxRuntime";
import type { FindMatches, SearchHit } from "../services/document-find";
import { handlePreviewCodeClick, followPreviewLink } from "../services/document-links";
import MdxWorker from "../services/mdx.worker?worker&inline";
import "../styles/mdx.css";

export type Buffers = Record<string, { content: string; encoding?: string }>;
export function useMdx(
  file: string,
  path: string,
  buffers: Buffers,
  revision?: string,
  standalone = false,
  source?: string,
  paths?:Set<string>,
) {
  interface Preview {
    file: string;
    path: string;
    result?: MdxResult;
    groups?: import('../../shared/mdx').TabRange[];
    diagnostics?: MdxResult["issues"];
    error?: string;
    stale?: boolean;
    buffers: Buffers;
    source: string;
    revision?: string;
  }
  const [state, setState] = useState<Preview>();
  const worker = useRef<Worker | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    if (!path) return;
    const session = new MdxWorker();
    worker.current = session;
    return () => {
      session.terminate();
      worker.current = null;
    };
  }, [file, path]);
  useEffect(() => {
    if (!path) return;
    const session = worker.current!;
    const sequence = ++generation.current;
    const text = buffers[path]?.content ?? source ?? "";
    const snapshot = { file, path, buffers, source: text, revision };
    const send = (sources: [string, string | undefined][]) => {
      if (sequence === generation.current)
        session.postMessage({ sequence, sources, paths,path, packaged: !standalone, locale: appLocale() });
    };
    const start = setTimeout(
      () =>
        send([
          [path, text],
          ...Object.entries(buffers)
            .filter(([key]) => key !== path && key.endsWith(".mdx"))
            .map(([key, item]): [string, string | undefined] => [
              key,
              item.encoding && item.encoding !== "UTF-8" ? undefined : item.content,
            ]),
        ]),
      120,
    );
    session.onerror = (e) => {
      if (sequence === generation.current) setState({ ...snapshot, error: e.message });
    };
    session.onmessage = async ({ data }) => {
      if (sequence !== generation.current || sequence !== data.sequence) return;
      if (data.read) {
        const values: [string, string | undefined][] = [];
        for (const name of data.read as string[]) {
          if (sequence !== generation.current) return;
          try {
            const current = await desktop().invoke("readText", file, name);
            values.push([
              name,
              current.encoding && current.encoding !== "UTF-8" ? undefined : current.content,
            ]);
          } catch {
            values.push([name, undefined]);
          }
        }
        send(values);
      } else {
        const result = data.result as MdxResult | undefined;
        if (result && source === undefined && data.checks?.length) {
          // Check availability through the same authorized reader, without compiling or executing modules.
          const readable = new Map<string, boolean>();
          let bytes = result.bytes;
          for (const [name, location] of data.checks as [string, SourceLocation][]) {
            if (
              !readable.has(name) &&
              readable.size + result.calls < mdxLimits.calls &&
              bytes < mdxLimits.bytes
            ) {
              try {
                const content =
                  buffers[name]?.content ?? (await desktop().invoke("readMdxModule", file, name));
                bytes += new TextEncoder().encode(content).length;
                readable.set(name, true);
              } catch {
                readable.set(name, false);
              }
              if (sequence !== generation.current) return;
            }
            if (!readable.has(name) || bytes > mdxLimits.bytes) {
              result.issues.push({
                severity: "warning",
                status: "unverified",
                code: "mdk.limit.exceeded",
                path: location.path,
                location,
                message: t("超出 MDX 模块检查预算。"),
              });
              break;
            }
            if (!readable.get(name))
              result.issues.push({
                severity: "error",
                scope: "content",
                status: "fail",
                code: "mdk.content.missing",
                message: t("引用模块缺失或无法读取：{0}", name),
                path: location.path,
                location,
              });
          }
        }
        const syntax = result?.issues.some((i) => i.code === "app.mardikor.mdx.syntax");
        setState((old) =>
          syntax &&
          old?.file === file &&
          old.path === path &&
          old.result &&
          !old.result.issues.some((i) => i.code === "app.mardikor.mdx.syntax")
            ? { ...old, stale: true, diagnostics: result?.issues }
            : { ...snapshot, result, groups: data.groups, error: data.error, diagnostics: result?.issues },
        );
      }
    };
    return () => {
      clearTimeout(start);
      generation.current++;
    };
  }, [file, path, buffers, revision, standalone, source,paths]);
  return state?.file === file && state.path === path ? state : undefined;
}

function Disclosure({
  initial,
  children,
  ...props
}: React.ComponentProps<"details"> & { initial?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.open = !!initial;
  }, [initial]);
  return (
    <details {...props} ref={ref}>
      {children}
    </details>
  );
}

function useMdxFind(
  root: React.RefObject<HTMLElement | null>,
  result: MdxResult | undefined,
  hit?: SearchHit,
  matches?: FindMatches,
) {
  const source = hit ?? matches?.document;
  const from = hit?.start ?? matches?.offsets[0];
  const query =
    source && from !== undefined
      ? source.content.slice(from, hit?.end ?? from + (matches?.length ?? 0))
      : "";
  const occurrence = hit ? (matches?.offsets.indexOf(hit.start) ?? 0) : -1;
  useEffect(() => {
    if (!root.current || !query || !result || !source) return;
    const all: Range[] = [];
    const walker = document.createTreeWalker(root.current, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode()) && all.length < 5000) {
      const owner = n.parentElement?.closest<HTMLElement>("[data-mdx-path]");
      if (!owner || owner.dataset.mdxPath !== source.path) continue;
      const value = n.textContent!.toLowerCase(),
        key = query.toLowerCase();
      for (
        let i = value.indexOf(key);
        i >= 0 && all.length < 5000;
        i = value.indexOf(key, i + key.length)
      ) {
        const range = new Range();
        range.setStart(n, i);
        range.setEnd(n, i + key.length);
        all.push(range);
      }
    }
    const paint = (key: string, ranges: Range[]) => {
      const group = CSS.highlights.get(key) ?? new Highlight();
      CSS.highlights.set(key, group);
      for (const range of ranges) group.add(range);
      return () => {
        for (const range of ranges) group.delete(range);
      };
    };
    const clear = paint("mardikor-document-find-matches", all);
    const active = all[occurrence];
    const clearActive = paint("mardikor-document-find", active ? [active] : []);
    if (active) reveal(active.startContainer.parentElement);
    return () => {
      clear();
      clearActive();
    };
  }, [source, query, occurrence, result]);
  return { query, occurrence, path: source?.path };
}

function Diagram({ value }: { value: string }) {
  const [diagram, setDiagram] = useState<{ url: string; alt: string }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setDiagram(undefined);
    setError("");
    void import("../services/mermaid-renderer")
      .then((m) => m.renderDiagramImage(value))
      .then(
        (image) => {
          if (alive) setDiagram(image);
        },
        (reason) => {
          if (alive) setError(String(reason));
        },
      );
    return () => {
      alive = false;
    };
  }, [value]);
  return diagram ? (
    <img className="mdx-diagram" alt={diagram.alt} src={diagram.url} />
  ) : (
    <pre>
      {error && (
        <strong>
          {error}
          {"\n"}
        </strong>
      )}
      <code>{value}</code>
    </pre>
  );
}

function MdxImage({ file, path, node }: { file: string; path: string; node: MdxNode }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let alive = true;
    setUrl(undefined);
    const ref = resolveReference(path, node.url!, true);
    if (ref.kind === "local")
      void desktop()
        .invoke("readResource", file, ref.path)
        .then(
          (data) => {
            if (alive) setUrl(data.startsWith("data:image/") ? data : "");
          },
          () => {
            if (alive) setUrl("");
          },
        );
    else setUrl("");
    return () => {
      alive = false;
    };
  }, [file, path, node.url]);
  return url ? (
    <img src={url} alt={node.alt ?? ""} title={node.title} />
  ) : (
    <span>
      {node.alt} {url === "" ? t("无法读取图片") : "…"}
    </span>
  );
}

function Tabs({ tabs, render }: { tabs: MdxNode[]; render: (n: MdxNode) => ReactNode }) {
  const initial = Math.max(
    0,
    tabs.findIndex((n) => n.selected),
  );
  const [index, select] = useState(initial);
  const id = useId();
  const current = index < tabs.length ? index : initial;
  return (
    <div className="mdx-tabs">
      <div role="tablist">
        {tabs.map((tab, i) => (
          <button
            type="button"
            role="tab"
            key={tab.value}
            aria-selected={current === i}
            tabIndex={current === i ? 0 : -1}
            id={id + "-tab" + i}
            aria-controls={id + "-panel" + i}
            onClick={() => select(i)}
            onKeyDown={(e) => {
              const next =
                e.key === "ArrowRight"
                  ? (i + 1) % tabs.length
                  : e.key === "ArrowLeft"
                    ? (i + tabs.length - 1) % tabs.length
                    : e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? tabs.length - 1
                        : -1;
              if (next >= 0) {
                e.preventDefault();
                select(next);
                document.getElementById(id + "-tab" + next)?.focus();
              }
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div
          role="tabpanel"
          hidden={current !== i}
          key={tab.value}
          id={id + "-panel" + i}
          aria-labelledby={id + "-tab" + i}
        >
          {render(tab)}
        </div>
      ))}
    </div>
  );
}

function reveal(target?: HTMLElement | null) {
  if (!target) return;
  for (let parent: HTMLElement | null = target; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
    if (parent.hidden && parent.getAttribute("role") === "tabpanel")
      document.getElementById(parent.getAttribute("aria-labelledby")!)?.click();
  }
  requestAnimationFrame(() => target.scrollIntoView({ block: "center", behavior:"smooth" }));
}

export function MdxPreview({
  state,
  file,
  path,
  onSource,
  onOpen,
  onError,
  standalone = false,
  reader = false,
  heading,
  fragment,
  ready,
  mermaid = standalone,
  sourceLine,
  interactive,
  findHit,
  findMatches,
  onRoot,
}: {
  interactive?: boolean;
  findHit?: SearchHit;
  findMatches?: FindMatches;
  onRoot?: () => void;
  mermaid?: boolean;
  sourceLine?: { line: number };
  state: ReturnType<typeof useMdx>;
  file: string;
  path: string;
  standalone?: boolean;
  reader?: boolean;
  onSource?: (path: string, location?: SourceLocation) => void;
  onOpen?: (path: string, fragment?: string) => void;
  onError?: (message: string) => void;
  heading?: { index: number; key: number };
  fragment?: string;
  ready?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const result = state?.result;
  const stale = !!state?.stale;
  const issues = state?.diagnostics ?? [];
  const syntax = issues.some((i) => i.code === "app.mardikor.mdx.syntax");
  const find = useMdxFind(root, stale ? undefined : result, findHit, findMatches);
  if (stale) {
    onSource = undefined;
    onOpen = undefined;
    heading = undefined;
    sourceLine = undefined;
    fragment = undefined;
  }
  const anchor = (instance: number | undefined, name: string) =>
    id + "-m" + (instance ?? 0) + "-" + name;
  const notify = useRef(ready);
  notify.current = ready;
  useEffect(() => {
    if (!result) return;
    if (!interactive) notify.current?.();
    if (heading)
      reveal(root.current?.querySelectorAll<HTMLElement>('[data-mdx-heading="0"]')[heading.index]);
    else if (fragment)
      try {
        reveal(document.getElementById(anchor(0, decodeURIComponent(fragment))));
      } catch {
        /* Invalid fragment */
      }
  }, [result, heading, fragment]);
  useEffect(() => {
    if (!sourceLine || !result) return;
    if (!root.current) return;
    const elements = [...root.current.querySelectorAll<HTMLElement>("[data-source-line]")].filter(
      (element) => element.dataset.mdxPath === path,
    );
    const target =
      elements.filter((el) => Number(el.dataset.sourceLine) <= sourceLine.line).at(-1) ?? elements[0];
    reveal(target);
  }, [sourceLine, result, path]);
  if (!result && interactive && !state?.error) return <MdxProgress />;
  if (!result)
    return (
      <p className="editor-loading" role="status">
        {state?.error ?? t("正在排版文稿…")}
      </p>
    );
  const refs = new Map<string, number>();
  const refIndex = new Map<MdxNode, number>();
  const noteNumbers = new Map<string, number>();
  const notesPerInstance = new Map<number, number>();
  const keys = new Map<MdxNode, string>();
  // Allocate before rendering. Tabs render their panels later, and the same
  // fragment can occur more than once, each with independent state and notes.
  function indexNodes(children: MdxNode[]) {
    const counts = new Map<string, number>();
    for (const node of children) {
      if (node.type === "footnoteReference" && node.identifier) {
        if (!noteNumbers.has(node.identifier)) {
          const instance = node.instance ?? 0;
          const number = (notesPerInstance.get(instance) ?? 0) + 1;
          notesPerInstance.set(instance, number);
          noteNumbers.set(node.identifier, number);
        }
        const count = (refs.get(node.identifier) ?? 0) + 1;
        refs.set(node.identifier, count);
        refIndex.set(node, count);
      }
      if (node.type === "tabs" || node.type === "details" || node.type === "include") {
        const name = node.type + ":" + (node.type === "include" ? node.value : "");
        const count = counts.get(name) ?? 0;
        counts.set(name, count + 1);
        keys.set(node, name + ":" + count);
      }
      if (node.children) indexNodes(node.children);
    }
  }
  indexNodes(result.nodes);
  const render = (node: MdxNode, key: number): ReactNode => {
    const { children = [], location, type, value } = node;
    const noteLabel =
      node.identifier && (noteNumbers.get(node.identifier) ?? node.label?.replace(/^m\d+-/, ""));
    const body = () => children.map(render);
    const props = {
      key: keys.get(node) ?? key,
      "data-mdx-path": location?.path,
      "data-source-line": location?.line,
      onDoubleClick:
        location && onSource
          ? (e: React.MouseEvent) => {
              e.stopPropagation();
              onSource(location.path, location);
            }
          : undefined,
    };
    switch (type) {
      case "text":
        return value;
      case "problem":
        return node.block ? (
          <pre {...props} className="mdx-unsupported mdx-unsupported-block">
            <code>{value}</code>
          </pre>
        ) : (
          <code {...props} className="mdx-unsupported mdx-unsupported-inline">
            {value}
          </code>
        );
      case "tabs":
        return (
          <Tabs
            key={props.key + ":" + children.map((tab) => [tab.value, tab.selected].join(":")).join("|")}
            tabs={children}
            render={(tab) => tab.children?.map(render)}
          />
        );
      case "include":
        return (
          <section {...props} className="mdx-include">
            {onSource && (
              <button
                type="button"
                className="mdx-inclusion"
                title={t("打开片段源码")}
                onClick={() => onSource(value!)}
              >
                ↗ {value}
              </button>
            )}
            {body()}
          </section>
        );
      case "details":
        return (
          <Disclosure {...props} initial={node.selected}>
            {body()}
          </Disclosure>
        );
      case "summary":
        return <summary {...props}>{body()}</summary>;
      case "heading":
        return createElement(
          "h" + node.depth,
          {
            ...props,
            "data-mdx-heading": node.instance,
            "data-fragment": node.instance === 0 ? node.anchor : undefined,
            id: node.anchor ? anchor(node.instance, node.anchor) : undefined,
          },
          body(),
        );
      case "image":
        return <MdxImage key={key} file={file} path={path} node={node} />;
      case "link":
        return (
          <a
            {...props}
            href="#"
            data-mdk-link={node.url}
            title={node.title}
            onClick={(e) => {
              if (stale) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              if (node.url?.startsWith("#")) {
                e.preventDefault();
                e.stopPropagation();
                try {
                  reveal(
                    document.getElementById(
                      anchor(node.instance, decodeURIComponent(node.url.slice(1))),
                    ),
                  );
                } catch {
                  /* Invalid fragment */
                }
              } else if (onOpen) {
                e.stopPropagation();
                const target = resolveReference(path, node.url ?? "");
                if (target.kind === "local" && (!standalone || /\.mdx?$/i.test(target.path))) {
                  e.preventDefault();
                  const hash = target.suffix.split("#")[1];
                  if (target.path !== path) onOpen(target.path, hash);
                  else if (hash) {
                    try {
                      reveal(document.getElementById(anchor(0, decodeURIComponent(hash))));
                    } catch {
                      /* Invalid fragment */
                    }
                  }
                } else followPreviewLink(e, path, standalone, onOpen, onError ?? (() => {}));
              }
            }}
          >
            {body()}
          </a>
        );
      case "code":
        return mermaid && node.lang === "mermaid" ? (
          <Diagram key={key} value={value ?? ""} />
        ) : (
          <div
            {...props}
            className="preview-code-block"
            onClick={(e) => {
              if (handlePreviewCodeClick(e, onError ?? (() => {}))) e.stopPropagation();
            }}
          >
            <div className="preview-code-tools">
              <span className="mdx-code-lang">{node.lang}</span>
              <button type="button" aria-label={t("复制")} data-code-action="copy" />
            </div>
            <pre>
              <code>{value}</code>
            </pre>
          </div>
        );
      case "inlineCode":
        return <code {...props}>{value}</code>;
      case "list":
        return node.ordered ? (
          <ol {...props} start={node.start}>
            {body()}
          </ol>
        ) : (
          <ul {...props}>{body()}</ul>
        );
      case "listItem":
        return (
          <li {...props} className={node.checked == null ? undefined : "mdx-task-item"}>
            {node.checked != null && <input type="checkbox" checked={node.checked} readOnly disabled />}
            {body()}
          </li>
        );
      case "table":
        return (
          <table {...props}>
            <thead>
              <tr>
                {children[0]?.children?.map((cell, j) => (
                  <th
                    key={j}
                    style={{
                      textAlign: (node.align?.[j] ?? undefined) as React.CSSProperties["textAlign"],
                    }}
                  >
                    {cell.children?.map(render)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {children.slice(1).map((row, i) => (
                <tr key={i}>
                  {row.children?.map((cell, j) => (
                    <td
                      key={j}
                      style={{
                        textAlign: (node.align?.[j] ?? undefined) as React.CSSProperties["textAlign"],
                      }}
                    >
                      {cell.children?.map(render)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case "footnoteReference":
        return (
          <sup
            className="mdx-footnote-ref"
            key={key}
            id={id + "-ref-" + node.identifier + "-" + refIndex.get(node)}
          >
            <button
              type="button"
              className="rich-footnote-ref"
              aria-label={t("跳到脚注 {0}", String(noteLabel ?? ""))}
              onClick={() => reveal(document.getElementById(id + node.identifier))}
            >
              {noteLabel}
            </button>
          </sup>
        );
      case "footnoteDefinition":
        return (
          <div {...props} className="mdx-footnote-def" id={id + node.identifier}>
            <span className="mdx-footnote-label">{noteLabel}</span> {body()}
            {Array.from({ length: refs.get(node.identifier!) ?? 1 }, (_, i) => (
              <button
                type="button"
                key={i}
                className="mdx-footnote-back"
                aria-label={t("返回脚注引用") + (i ? " " + (i + 1) : "")}
                onClick={() =>
                  reveal(document.getElementById(id + "-ref-" + node.identifier + "-" + (i + 1)))
                }
              >
                ↩{i ? i + 1 : ""}
              </button>
            ))}
          </div>
        );
      case "thematicBreak":
        return <hr key={key} />;
      case "break":
        return <br key={key} />;
      case "delete":
      case "emphasis":
      case "paragraph":
      case "strong":
      case "blockquote":
        return createElement(
          { delete: "del", emphasis: "em", paragraph: "p", strong: "strong", blockquote: "blockquote" }[
            type
          ],
          props,
          body(),
        );
      default:
        return <Fragment key={key}>{body()}</Fragment>;
    }
  };
  const fallback = (
    <div ref={root} className="mdx-content">
      {!stale && issues.length > 0 && (
        <div className="mdx-problems" role="status">
          <strong>
            {syntax ? t("MDX 语法错误") : t("部分预览")} · {issues.length}
          </strong>
          {issues.map(({ path: target, location, message }, i) => (
            <button type="button" key={i} onClick={() => onSource?.(target ?? path, location)}>
              {target} {location && location.line + ":" + location.column} · {message}
            </button>
          ))}
          {onRoot &&
            issues.some(
              (i) => i.code === "mdk.content.missing" || i.code === "app.mardikor.mdx.invalid",
            ) && (
              <button type="button" onClick={onRoot}>
                {t("指定文档根目录")}
              </button>
            )}
        </div>
      )}
      {result.nodes.map(render)}
    </div>
  );
  return (
    <>
      {!reader && result.frontmatter !== undefined && (
        <MdxFrontmatter key={path} source={result.frontmatter} />
      )}
      {stale && (
        <div className="mdx-problems" role="status">
          <strong>{t("旧预览（源码存在语法错误）")}</strong>{" "}
          {issues.find((i) => i.code === "app.mardikor.mdx.syntax")?.message}
        </div>
      )}
      {interactive && (!syntax || stale) ? (
        <MdxRuntime
          key={file + ":" + path}
          file={file}
          path={path}
          standalone={standalone}
          mermaid={mermaid}
          source={state.source}
          buffers={state.buffers}
          revision={state.revision}
          ready={ready}
          onSource={onSource}
          onOpen={onOpen}
          onRoot={onRoot}
          jump={stale ? {} : { ...find, heading: heading?.index, line: sourceLine?.line, fragment }}
        >
          {fallback}
        </MdxRuntime>
      ) : (
        fallback
      )}
    </>
  );
}

export function MdxReader({
  source,
  buffers,
  ...props
}: Omit<React.ComponentProps<typeof MdxPreview>, "state"> & { source: string; buffers: Buffers }) {
  const state = useMdx(props.file, props.path, buffers, undefined, false, source);
  return <MdxPreview reader {...props} state={state} />;
}
