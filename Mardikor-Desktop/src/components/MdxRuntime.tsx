import { Select } from "./Select";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { appLocale, t } from "../../shared/i18n";
import {
  mdxFrameUrl,
  sandboxDefaults,
  type SandboxSettings,
  mdxLimits,
  type MdxModule,
  type MdxBundle,
  type MdxJump,
} from "../../shared/mdx-runtime";
import { sourceLocation } from "../../shared/diagnostic-location";
import type { SourceLocation } from "../../shared/mdk";
import { desktop } from "../services/desktop";
import { resolveReference } from "../../shared/references";
import type { Buffers } from "./MdxPreview";

export const MdxEnvironment = createContext<{
  paths?:Set<string>;
  settings: SandboxSettings;
  zoom: number;
  wheel?: (delta: number) => void;
}>({ settings: sandboxDefaults, zoom: 100 });

export type MdxRunMode = "static" | "sandbox" | "web" | "local";

export function MdxOptions({
  active,
  change,
  label = t("MDX 运行配置"),
  disabled,
}: {
  active: boolean;
  change: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      aria-label={label}
      title={label}
      className="mdx-mode"
      popupClassName="mdx-mode-popup"
      value={active ? "sandbox" : "static"}
      onValueChange={(next) => change(next === "sandbox")}
      disabled={disabled}
    >
      <option value="static">{t("安全静态预览")}</option>
      <option value="sandbox">{t("沙箱交互运行")}</option>
    </Select>
  );
}

export function MdxModeSelect({
  mode,
  change,
  allowWeb = true,
  allowLocal = false,
  label = t("MDX 运行配置"),
  disabled,
}: {
  mode: MdxRunMode;
  change: (next: MdxRunMode) => void;
  allowWeb?: boolean;
  allowLocal?: boolean;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      aria-label={label}
      title={label}
      className="mdx-mode"
      popupClassName="mdx-mode-popup"
      value={mode}
      onValueChange={(next) => change(next as MdxRunMode)}
      disabled={disabled}
    >
      <option value="static">{t("安全静态预览")}</option>
      <option value="sandbox">{t("沙箱交互运行")}</option>
      <option value="web" disabled={!allowWeb}>
        {t("完整 Web 运行")}
      </option>
      <option value="local" disabled={!allowWeb || !allowLocal}>
        {t("本地工具链")}
      </option>
    </Select>
  );
}

type Phase = "preparing" | "rendering" | "ready" | "failed";
export function MdxProgress({
  phase = "checking",
  compact = false,
}: {
  phase?: Phase | "checking";
  compact?: boolean;
}) {
  return (
    <div className={"mdx-progress" + (compact ? " compact" : "")} role="status">
      <progress aria-label={t("处理 MDX")} />
      {phase === "checking"
        ? t("正在解析与检查 MDX 模块…")
        : phase === "rendering"
          ? t("正在初始化安全沙箱…")
          : t("正在编译组件与预渲染图表…")}
    </div>
  );
}

async function compileBundle(
  entry: string,
  file: string,
  buffers: Buffers,
  source: string,
  standalone: boolean,
  mermaid: boolean,
  settings: SandboxSettings,
  signal: AbortSignal,paths?:Set<string>,
) {
  const { default: Compiler } = await import("../services/mdx-compile.worker?worker&inline");
  signal.throwIfAborted();
  const worker = new Compiler();
  const modules = new Map<string, MdxModule>(),
    images = new Map<string, string>(),
    texts = new Map<string, string>();
  const visiting = new Set<string>();
  const depths = new Map<string, number>();
  let bytes = 0,
    imageBytes = 0;
  try {
    async function load(name: string): Promise<number> {
      signal.throwIfAborted();
      if (visiting.has(name)) throw Error(t("文稿循环引用") + " · " + [...visiting, name].join(" → "));
      // A shared dependency may also occur on a deeper import path.
      const depth = depths.get(name);
      if (depth !== undefined) {
        if (visiting.size + depth > settings.depth) throw Error(t("超出沙箱导入深度或模块数量上限。"));
        return depth;
      }
      if (visiting.size > settings.depth || modules.size >= settings.modules)
        throw Error(t("超出沙箱导入深度或模块数量上限。"));
      visiting.add(name);
      const content =
        name === entry
          ? source
          : (buffers[name]?.content ?? (await desktop().invoke("readMdxModule", file, name)));
      signal.throwIfAborted();
      bytes += new TextEncoder().encode(content).length;
      if (bytes > mdxLimits.bytes) throw Error(t("MDX 展开超过 8 MiB。"));
      texts.set(name, content);
      const result = await new Promise<MdxModule>((resolve, reject) => {
        worker.onerror = (e) => reject(Error(e.message));
        worker.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data.result));
        signal.addEventListener(
          "abort",
          () => {
            worker.terminate();
            reject(signal.reason);
          },
          { once: true },
        );
        worker.postMessage({ entry, name,paths,source: content, packaged: !standalone, locale: appLocale() });
      });
      modules.set(name, result);
      let maxDepth = 0;
      for (const [, dependency] of result.imports)
        maxDepth = Math.max(maxDepth, 1 + (await load(dependency)));
      for (const [, resource] of result.images) {
        if (images.has(resource)) continue;
        signal.throwIfAborted();
        if (images.size >= settings.images) throw Error(t("超出沙箱图片数量上限。"));
        const data = await desktop().invoke("readResource", file, resource);
        imageBytes += data.length;
        if (imageBytes > 64 * 1024 * 1024 || !data.startsWith("data:image/"))
          throw Error(t("无法读取图片") + " · " + resource);
        images.set(resource, data);
      }
      visiting.delete(name);
      depths.set(name, maxDepth);
      return maxDepth;
    }
    await load(entry);
    // Resolve diagrams only from parsed source fences. The guest never submits SVG or
    // Mermaid source to the host. Invalid or oversized diagrams keep their code fallback.
    if (mermaid) {
      let count = images.size;
      for (const mod of modules.values()) {
        for (const block of mod.blocks) {
          signal.throwIfAborted();
          if (block.language !== "mermaid" || count >= settings.images) continue;
          try {
            const { renderDiagramImage } = await import("../services/mermaid-renderer");
            signal.throwIfAborted();
            const image = await renderDiagramImage(block.text);
            if (imageBytes + image.url.length > 64 * 1024 * 1024) continue;
            block.diagram = image;
            imageBytes += image.url.length;
            count++;
          } catch {
            signal.throwIfAborted();
          }
        }
      }
    }
    return {
      mermaid,
      config: JSON.stringify(settings),
      bundle: { modules: [...modules.values()], images: [...images] } satisfies MdxBundle,
      texts,
    };
  } finally {
    worker.terminate();
  }
}

interface RuntimeProps {
  path: string;
  file: string;
  standalone: boolean;
  mermaid: boolean;
  buffers: Buffers;
  source: string;
  revision?: string;
  jump: MdxJump;
  children: ReactNode;
  ready?: () => void;
  onSource?: (path: string, location?: SourceLocation) => void;
  onOpen?: (path: string, fragment?: string) => void;
  onRoot?: () => void;
}
export function MdxRuntime(props: RuntimeProps) {
  const { path, file, buffers, source, standalone, revision } = props;
  const { settings, wheel, zoom, paths } = useContext(MdxEnvironment);
  const mermaid = props.mermaid && settings.mermaid;
  const onWheel = useRef(wheel);
  onWheel.current = wheel;
  const [phase, setPhase] = useState<Phase>("preparing");
  const activeRun = useRef(0);
  const shown = useRef(false);
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function finish(error?: string) {
    clearTimeout(deadline.current);
    if (error) live.current = committed.current = null;
    shown.current = !error;
    setPhase(error ? "failed" : "ready");
    setFailure(error ?? "");
  }
  const latest = useRef(props);
  latest.current = props;
  const ref = useRef<HTMLIFrameElement>(null);
  const [port, setPort] = useState<MessagePort>();
  const [failure, setFailure] = useState("");
  const live = useRef<Awaited<ReturnType<typeof compileBundle>> | null>(null);
  const committed = useRef<typeof live.current>(null);
  const [loaded, load] = useState(0);
  const jump = JSON.stringify(props.jump);
  useEffect(() => {
    if (!loaded || !ref.current) return;
    const frame = ref.current;
    const channel = new MessageChannel();
    const host = channel.port1;
    function theme() {
      const css = getComputedStyle(frame);
      host.postMessage({
        kind: "theme",
        copy: t("复制"),
        copied: t("已复制"),
        ink: css.color,
        accent:
          css.getPropertyValue("--reading-link") || css.getPropertyValue("--preview-link") || "#2563eb",
        border: css.getPropertyValue("--reading-border") || "#e6ebf6",
        soft: css.getPropertyValue("--reading-inset") || "#f3f6fc",
        quote:
          css.getPropertyValue("--reading-quote") ||
          css.getPropertyValue("--preview-quote") ||
          "#74829a",
        paragraph: css.getPropertyValue("--preview-paragraph-spacing") || ".9em",
        leading: String(parseFloat(css.lineHeight) / parseFloat(css.fontSize) || 1.75),
        font: css.fontFamily,
        size: css.fontSize,
      });
    }
    const watcher = new MutationObserver(theme);
    for (const element of [
      document.documentElement,
      document.body,
      frame.closest(".preview-body"),
      frame.closest(".document-reader"),
    ])
      if (element) watcher.observe(element, { attributes: true, attributeFilter: ["class", "style"] });
    host.onmessage = ({ data }) => {
      const current = latest.current;
      if (data.kind === "connected") {
        setPort(host);
        theme();
        return;
      }
      if (data.kind === "zoom" && Number.isFinite(data.delta) && data.delta !== 0) {
        onWheel.current?.(data.delta);
        return;
      }
      if (data.run !== activeRun.current) return;
      const compiled = live.current;
      if (!compiled) return;
      if (
        data.kind === "height" &&
        [data.height, data.contentHeight, data.viewport].every(Number.isFinite)
      ) {
        const height = data.height === data.viewport ? data.contentHeight : data.height;
        const size = Math.max(60, Math.min(2000000, height)) + "px";
        if (frame.style.height !== size) frame.style.height = size;
      }
      if (data.kind === "ready") {
        committed.current = compiled;
        finish();
        requestAnimationFrame(() => current.ready?.());
      }
      if (data.kind === "error") {
        finish(path + " · " + String(data.message).slice(0, 1800));
      }
      if (data.kind === "reveal" && Number.isFinite(data.top)) {
        const root = frame.closest(".mdx-page,.reader-viewport");
        if (root) {
          const bounds = frame.getBoundingClientRect();
          const scale = bounds.height / Math.max(1, frame.offsetHeight);
          root.scrollBy({
            top:
              bounds.top - root.getBoundingClientRect().top + data.top * scale - root.clientHeight / 3,
            behavior: data.smooth ? "smooth" : "auto",
          });
        }
      }
      const mod = compiled.bundle.modules[data.unit];
      if (!mod || !Number.isSafeInteger(data.unit)) return;
      if (data.kind === "copy" && Number.isSafeInteger(data.index)) {
        // No clipboard payload from document code. Resolve the fence in the compiled source.
        const block = mod.blocks[data.index];
        if (block)
          void desktop()
            .edit("copy-text", block.text.replace(/\n$/, ""))
            .then(
              () => host.postMessage({ kind: "copied", id: data.id }),
              () => host.postMessage({ kind: "copy-failed", id: data.id }),
            );
      }
      if (data.kind === "source" && mod.name.endsWith(".mdx")) {
        const line = Number(data.line);
        const text = compiled.texts.get(mod.name)?.split(/\r\n?|\n/)[line - 1];
        current.onSource?.(
          mod.name,
          text !== undefined ? sourceLocation(mod.name, text, line) : undefined,
        );
      }
      if (data.kind === "link" && Number.isSafeInteger(data.index)) {
        const url = mod.links[data.index]?.[1];
        if (!url) return;
        const target = resolveReference(path, url);
        if (target.kind === "local" && /\.mdx?$/i.test(target.path)) {
          const fragment = target.suffix.split("#")[1];
          if (target.path === path) host.postMessage({ kind: "jump", jump: { fragment } });
          else current.onOpen?.(target.path, fragment);
        }
      }
    };
    frame.contentWindow?.postMessage("mdx:init", "*", [channel.port2]);
    return () => {
      watcher.disconnect();
      host.close();
      live.current = null;
    };
  }, [loaded, path]);
  useEffect(() => {
    const controller = new AbortController();
    const run = ++activeRun.current;
    setPhase("preparing");
    setFailure("");
    deadline.current = setTimeout(() => {
      controller.abort();
      port?.postMessage({ kind: "stop" });
      finish(path + " · MDX timeout");
    }, settings.timeout * 1000);
    if (port)
      void compileBundle(path, file, buffers, source, standalone, mermaid, settings, controller.signal,paths)
        .then((compiled) => {
          if (controller.signal.aborted) return;
          const previous = live.current;
          if (
            shown.current &&
            previous &&
            previous === committed.current &&
            previous.config === compiled.config &&
            previous.mermaid === mermaid &&
            previous.texts.size === compiled.texts.size &&
            Array.from(previous.texts).every(([key, value]) => compiled.texts.get(key) === value) &&
            previous.bundle.images.length === compiled.bundle.images.length &&
            previous.bundle.images.every(
              ([key, value], i) =>
                key === compiled.bundle.images[i][0] && value === compiled.bundle.images[i][1],
            )
          ) {
            port.postMessage({ kind: "resume", run });
            finish();
            return;
          }
          setPhase("rendering");
          live.current = compiled;
          port.postMessage({ kind: "run", run, bundle: compiled.bundle, settings });
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            finish(String(error));
            port.postMessage({ kind: "stop" });
          }
        });
    return () => {
      clearTimeout(deadline.current);
      controller.abort();
    };
  }, [port, path, file, buffers, source, standalone, revision, mermaid, settings,paths]);
  useEffect(() => {
    if (phase === "ready") port?.postMessage({ kind: "jump", jump: JSON.parse(jump) });
  }, [port, jump, phase]);
  useEffect(() => {
    port?.postMessage({ kind: "measure" });
  }, [zoom, port]);
  const pending = phase === "preparing" || phase === "rendering";
  return (
    <div className="mdx-stage" data-phase={phase} aria-busy={pending}>
      {pending && <MdxProgress phase={phase} compact={shown.current} />}
      {phase === "failed" && (
        <div className="mdx-problems" role="alert">
          {t("交互运行失败，已回退到静态预览。")} {failure}
          {props.onRoot && <button onClick={props.onRoot}>{t("指定文档根目录")}</button>}
        </div>
      )}
      <iframe
        className="mdx-runtime"
        title={t("沙箱交互运行")}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        src={mdxFrameUrl}
        ref={ref}
        onLoad={() => load((n) => n + 1)}
        data-shown={shown.current}
        inert={phase !== "ready"}
      />
      {phase === "failed" && props.children}
    </div>
  );
}
