import {
  validSandbox,
  sandboxDefaults,
  type MdxBundle,
  type MdxJump,
  type RenderNode,
} from "../../shared/mdx-runtime";
import { safeStyle, svgAttrs, svgTags } from "./presentation";
import styles from "./frame.css?raw";
declare const __MDX_GUEST__: string;
const root = document.querySelector("main")!;
const sheet = document.createElement("style");
sheet.nonce = (document.currentScript as HTMLScriptElement).nonce;
sheet.textContent = styles;
let copyLabel = "",
  copiedLabel = "";
document.head.append(sheet);
const tags = new Set(
  "a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input ins kbd label li main mark meter nav ol option output p pre progress q rp rt ruby s samp section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr".split(
    " ",
  ),
);
const attr =
  /^(?:alt|title|lang|dir|role|colSpan|rowSpan|start|value|max|min|low|high|optimum|step|placeholder|checked|disabled|readOnly|open|hidden|aria-[a-z-]+|data-(?:mdx-line|unit|tabs|initial|item|panel|footnotes|footnote-ref|footnote-backref))$/;
let port: MessagePort, guest: Worker | undefined, bundle: MdxBundle;
let config = sandboxDefaults;
let run = 0,
  awaitingHeight = false;
const post = (kind: string, fields: object = {}) => port.postMessage({ kind, run, ...fields });
let timer = 0,
  ping = 0,
  pong = 0,
  painted = false,
  lastJump: MdxJump = {};
let pendingMeasure = 0;
function measureHeight() {
  const doc = document.documentElement;
  if (!doc.clientWidth) return;
  const rootHeight = root.getBoundingClientRect().height;
  const height = Math.ceil(Math.max(rootHeight, doc.scrollHeight, document.body.scrollHeight));
  // The document's scrollHeight is at least the current viewport. Send the intrinsic
  // content height as well so a collapsed disclosure can shrink the outer iframe.
  const contentHeight = Math.ceil(Math.max(rootHeight, document.body.scrollHeight));
  if (!painted) return;
  post("height", { height, contentHeight, viewport: doc.clientHeight });
  if (awaitingHeight && Array.from(document.images).every((img) => img.complete)) {
    awaitingHeight = false;
    document.documentElement.dataset.entry=bundle.modules[0]?.name;
    document.documentElement.dataset.printReady="true";
    post("ready");
  }
}
// Chromium may defer animation frames while the isolated document is hidden or offscreen.
// The first size must be sent even before the host reveals the iframe.
function scheduleHeight() {
  if (!port) return;
  if (awaitingHeight) measureHeight();
  if (pendingMeasure) return;
  pendingMeasure = requestAnimationFrame(() => {
    pendingMeasure = 0;
    measureHeight();
  });
}
function stop() {
  awaitingHeight = false;
  clearInterval(timer);
  guest?.terminate();
  guest = undefined;
}
function fail(error: unknown) {
  stop();
  const message = String(error)
    .slice(0, 1800)
    .replace(/blob:[^\s)]+?:(\d+):(\d+)/g, (_url, row, column) => {
      // Each factory has one wrapper line before the transformed module body.
      let line = Number(row) - __MDX_GUEST__.split("\n").length - 1;
      for (const mod of bundle.modules) {
        if (line <= 0) break;
        const count = mod.code.split("\n").length;
        if (line <= count)
          return mod.name + (mod.name.endsWith(".mdx") ? " (compiled)" : "") + ":" + line + ":" + column;
        line -= count + 2;
      }
      return "React";
    });
  post("error", { message });
}
const child = (n: HTMLElement) => Array.from(n.children) as HTMLElement[];
function choose(group: HTMLElement, value: string) {
  scheduleHeight();
  group.dataset.chosen = value;
  for (const button of child(group.firstElementChild as HTMLElement)) {
    const active = button.dataset.item === value;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
  for (const panel of child(group).slice(1)) panel.hidden = panel.dataset.panel !== value;
}
function show(el: HTMLElement, smooth = false) {
  for (let p: HTMLElement | null = el; p; p = p.parentElement) {
    if (p instanceof HTMLDetailsElement) p.open = true;
    if (p.dataset.panel && p.parentElement?.hasAttribute("data-tabs"))
      choose(p.parentElement, p.dataset.panel);
  }
  requestAnimationFrame(() => post("reveal", { top: el.getBoundingClientRect().top + scrollY, smooth }));
}
function anchor(section: HTMLElement, hash: string) {
  let id = hash;
  try {
    id = decodeURIComponent(hash);
  } catch {
    return;
  }
  const target = Array.from(section.querySelectorAll<HTMLElement>("[data-anchor]")).find(
    (n) => n.dataset.anchor === id && n.closest("[data-unit]") === section,
  );
  if (target) show(target, true);
}
let nodes = 0;
function applyStyle(el: HTMLElement | SVGElement, style: RenderNode["style"]) {
  if (!style || !config.styles) return;
  for (const [key, value] of Object.entries(safeStyle(style) ?? {}))
    el.style.setProperty(
      key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()),
      value,
    );
}
function renderNode(n: RenderNode, unit = 0, scope = 0, depth = 0, inSvg = false): Node {
  if (++nodes > config.nodes || depth > 160 || !Number.isSafeInteger(n.id) || typeof n.tag !== "string")
    throw Error("Invalid MDX tree");
  if (n.tag === "#text") return document.createTextNode(typeof n.text === "string" ? n.text : "");
  if (inSvg || n.tag === "svg") {
    // Never fall through to HTML or its event/navigation handlers inside SVG.
    if (!config.svg || !svgTags.has(n.tag)) return document.createTextNode("");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", n.tag);
    for (const [key, value] of Object.entries(svgAttrs(n.attrs))) svg.setAttribute(key, value);
    applyStyle(svg, n.style);
    for (const sub of n.children) svg.append(renderNode(sub, unit, scope, depth + 1, true));
    return svg;
  }
  const el = document.createElement(tags.has(n.tag) ? n.tag : "span");
  applyStyle(el, n.style);
  const a = n.attrs;
  if (typeof a["data-unit"] === "number" && bundle.modules[a["data-unit"]]) {
    unit = a["data-unit"];
    scope = n.id;
    if (unit !== 0) {
      const b = document.createElement("button");
      b.className = "source";
      b.textContent = "↗ " + bundle.modules[unit].name;
      b.onclick = (e) => {
        if (e.isTrusted) post("source", { unit });
      };
      el.append(b);
    }
  }
  const mod = bundle.modules[unit];
  for (const [key, val] of Object.entries(a)) {
    if (typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean") continue;
    if (attr.test(key) && val !== false) el.setAttribute(key, String(val));
  }
  if (a["aria-describedby"] === "footnote-label")
    el.setAttribute("aria-describedby", "m" + scope + "-footnote-label");
  if (a.className === "sr-only") el.className = "sr-only";
  if (typeof a.id === "string") {
    el.dataset.anchor = a.id;
    el.id = "m" + scope + "-" + a.id;
  }
  if (el instanceof HTMLInputElement)
    el.type =
      typeof a.type === "string" && /^(checkbox|radio|number|range|text)$/.test(a.type)
        ? a.type
        : "text";
  if (el instanceof HTMLImageElement) {
    const path = mod.images.find(([ref]) => ref === a.src)?.[1];
    const url = bundle.images.find(([k]) => k === path)?.[1];
    if (url && url.startsWith("data:image/")) el.src = url;
  }
  if (el instanceof HTMLAnchorElement && typeof a.href === "string") {
    const href = a.href;
    el.href = "#";
    el.onclick = (e) => {
      e.preventDefault();
      if (href.startsWith("#")) anchor(el.closest<HTMLElement>("[data-unit]")!, href.slice(1));
      else if (e.isTrusted) {
        const index = mod.links.findIndex(([url]) => url === href);
        if (index < 0) return;
        const local = mod.links[index][1];
        if (local.startsWith("#")) anchor(el.closest<HTMLElement>("[data-unit]")!, local.slice(1));
        else post("link", { unit, index });
      }
    };
  }
  // MDX emits literal data attributes as strings, even for numeric HAST properties.
  const line = Number(a["data-mdx-line"]);
  if (Number.isSafeInteger(line) && line > 0)
    el.ondblclick = (e) => {
      if (e.isTrusted) {
        e.stopPropagation();
        post("source", { unit, line });
      }
    };
  for (const [event, type] of [
    ["onClick", "click"],
    ["onChange", "change"],
    ["onInput", "input"],
    ["onKeyDown", "keydown"],
    ["onToggle", "toggle"],
  ]) {
    if (a[event] !== true) continue;
    el.dataset.key = String(n.id);
    el.addEventListener(type, (e) => {
      const target = e.target as HTMLInputElement;
      guest?.postMessage({
        kind: "event",
        event,
        id: n.id,
        key: (e as KeyboardEvent).key,
        target: { checked: target.checked, value: target.value },
      });
    });
  }
  if (n.tag === "details") el.dataset.initialOpen = String(!!a.open);
  if (n.tag === "details" || n.tag === "input") el.dataset.key = String(n.id);
  for (const sub of n.children) el.append(renderNode(sub, unit, scope, depth + 1));
  const index = Number(a["data-mdx-block"]);
  if (n.tag === "pre" && Number.isSafeInteger(index)) {
    const block = mod.blocks[index];
    if (block && el.textContent === block.text) {
      if (block.diagram?.url.startsWith("data:image/svg+xml;")) {
        const image = document.createElement("img");
        image.className = "mdx-diagram";
        image.alt = block.diagram.alt;
        image.width = block.diagram.width;
        image.height = block.diagram.height;
        image.src = block.diagram.url;
        image.ondblclick = el.ondblclick;
        return image;
      }
      const wrapper = document.createElement("div");
      const tools = document.createElement("div");
      tools.className = "code-head";
      tools.textContent = block.language;
      const button = document.createElement("button");
      button.dataset.copy = String(n.id);
      button.textContent = copyLabel;
      button.onclick = (e) => {
        e.stopPropagation();
        if (painted && e.isTrusted) post("copy", { unit, index, id: n.id });
      };
      tools.append(button);
      wrapper.append(tools, el);
      return wrapper;
    }
  }
  if (a["data-tabs"] && el.firstElementChild) {
    el.dataset.key = String(n.id);
    const buttons = child(el.firstElementChild as HTMLElement);
    for (const [i, b] of buttons.entries()) {
      b.onclick = () => choose(el, b.dataset.item!);
      b.onkeydown = (e) => {
        const to =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : e.key === "ArrowRight"
                ? (i + 1) % buttons.length
                : e.key === "ArrowLeft"
                  ? (i + buttons.length - 1) % buttons.length
                  : -1;
        if (to >= 0) {
          e.preventDefault();
          buttons[to].click();
          buttons[to].focus();
        }
      };
    }
    choose(el, String(a["data-initial"]));
  }
  return el;
}
function jump(info: MdxJump) {
  lastJump = info;
  CSS.highlights.clear();
  const sections = Array.from(root.querySelectorAll<HTMLElement>("[data-unit]")).filter(
    (s) => !info.path || bundle.modules[Number(s.dataset.unit)]?.name === info.path,
  );
  const section = sections[0];
  if (!section) return;
  if (info.fragment) anchor(section, info.fragment);
  if (info.heading !== undefined) {
    const target = Array.from(section.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")).filter(
      (h) => h.closest("[data-unit]") === section,
    )[info.heading];
    if (target) show(target);
  }
  if (info.line) {
    const target = Array.from(section.querySelectorAll<HTMLElement>("[data-mdx-line]"))
      .filter((el) => el.closest("[data-unit]") === section && Number(el.dataset.mdxLine) <= info.line!)
      .at(-1);
    if (target) show(target);
  }
  if (info.query) {
    const hits: Range[] = [];
    for (const s of sections) {
      const walker = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
      let text: Node | null;
      while ((text = walker.nextNode()) && hits.length < 5000) {
        if (text.parentElement?.closest("[data-unit]") !== s) continue;
        const content = text.textContent!.toLowerCase(),
          needle = info.query.toLowerCase();
        for (
          let i = content.indexOf(needle);
          i >= 0 && hits.length < 5000;
          i = content.indexOf(needle, i + needle.length)
        ) {
          const range = new Range();
          range.setStart(text, i);
          range.setEnd(text, i + needle.length);
          hits.push(range);
        }
      }
    }
    CSS.highlights.set("mdx", new Highlight(...hits));
    const active = hits[info.occurrence ?? -1];
    if (active) {
      CSS.highlights.set("active", new Highlight(active));
      show(active.startContainer.parentElement!);
    }
  }
}
function draw(tree: RenderNode) {
  const focus = document.activeElement as HTMLElement | null;
  const focusKey = focus?.dataset.key;
  const cursor = focus instanceof HTMLInputElement ? focus.selectionStart : null;
  const opened = new Map(
    Array.from(root.querySelectorAll("details"), (n) => [
      n.dataset.key,
      { initial: n.dataset.initialOpen, open: n.open },
    ]),
  );
  const tabs = new Map(
    Array.from(root.querySelectorAll<HTMLElement>("[data-tabs]"), (n) => [
      n.dataset.key,
      n.dataset.chosen,
    ]),
  );
  nodes = 0;
  const updating = !painted && root.hasChildNodes();
  root.replaceChildren(renderNode(tree));
  if (updating && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    root.animate([{ opacity: 0.8 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
  for (const n of root.querySelectorAll("details")) {
    const old = opened.get(n.dataset.key);
    if (old && old.initial === n.dataset.initialOpen) n.open = old.open;
  }
  for (const group of root.querySelectorAll<HTMLElement>("[data-tabs]")) {
    const value = tabs.get(group.dataset.key);
    if (value && child(group).some((p) => p.dataset.panel === value)) choose(group, value);
  }
  if (focusKey) {
    const next = root.querySelector<HTMLElement>('[data-key="' + focusKey + '"]');
    next?.focus({ preventScroll: true });
    if (next instanceof HTMLInputElement && next.type === "text" && cursor !== null)
      next.setSelectionRange(cursor, cursor);
  }
  if (!painted) {
    painted = true;
    awaitingHeight = true;
  } else if (lastJump.query) jump(lastJump);
  scheduleHeight();
}
function start(data: MdxBundle) {
  stop();
  bundle = data;
  ping = pong = 0;
  painted = false;
  const names = data.modules.map((m) => m.name);
  const deps = data.modules.map((m) => m.imports.map(([spec, key]) => [spec, names.indexOf(key)]));
  const modules = data.modules
    .map((m) => "function(require,exports,module){\n" + m.code + "\n}")
    .join(",\n");
  // Document code is never parsed as HTML and is never executed by the frame.
  const script =
    __MDX_GUEST__ +
    "\nself.start([" +
    modules +
    "]," +
    JSON.stringify(deps) +
    "," +
    JSON.stringify(names) +
    "," +
    JSON.stringify(config.nodes) +
    ");";
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
  const worker = new Worker(url);
  guest = worker;
  URL.revokeObjectURL(url);
  guest.onerror = (e) =>
    guest === worker && fail(e.message + " · " + url + ":" + e.lineno + ":" + e.colno);
  const timeout = config.timeout * 1000;
  let startTime = performance.now(),
    lastBeat = startTime;
  guest.onmessage = ({ data }) => {
    if (guest !== worker) return;
    if (data?.kind === "pong" && data.seq === ping) {
      pong = ping;
      lastBeat = performance.now();
    }
    if (data?.kind === "error") fail(data.message);
    if (data?.kind === "render")
      try {
        draw(data.tree);
      } catch (error) {
        fail(error);
      }
  };
  timer = window.setInterval(() => {
    if ((!painted && performance.now() - startTime > timeout) || performance.now() - lastBeat > timeout)
      fail("MDX timeout");
    if (ping === pong) guest?.postMessage({ kind: "ping", seq: ++ping });
  }, 350);
}
window.addEventListener("message", function init(e) {
  if (e.source !== window.parent || e.data !== "mdx:init" || e.ports.length !== 1) return;
  window.removeEventListener("message", init);
  port = e.ports[0];
  port.onmessage = ({ data }) => {
    if (data.kind === "run" && validSandbox(data.settings)) {
      run = data.run;
      config = data.settings;
      try {
        document.documentElement.dataset.printReady="false";
        start(data.bundle);
      } catch (error) {
        fail(error);
      }
    }
    if (data.kind === "resume") run = data.run;
    if (data.kind === "measure") scheduleHeight();
    if (data.kind === "stop") stop();
    if (data.kind === "jump") jump(data.jump);
    if ((data.kind === "copied" || data.kind === "copy-failed") && Number.isSafeInteger(data.id)) {
      const button = root.querySelector<HTMLButtonElement>('[data-copy="' + data.id + '"]');
      if (button) {
        button.textContent = data.kind === "copied" ? copiedLabel : "×";
        setTimeout(() => {
          button.textContent = copyLabel;
        }, 1500);
      }
    }
    if (data.kind === "theme") {
      copyLabel = data.copy;
      copiedLabel = data.copied;
      const style = document.documentElement.style;
      for (const name of ["ink", "border", "soft", "accent", "quote", "leading", "paragraph"])
        style.setProperty("--" + name, data[name]);
      style.fontFamily = data.font;
      style.fontSize = data.size;
      scheduleHeight();
    }
  };
  const observer = new ResizeObserver(scheduleHeight);
  observer.observe(root);
  observer.observe(document.body);
  root.addEventListener("toggle", scheduleHeight, true);
  root.addEventListener("load", scheduleHeight, true);
  root.addEventListener("error", scheduleHeight, true);
  window.addEventListener("resize", scheduleHeight);
  window.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (Number.isFinite(e.deltaY) && e.deltaY) post("zoom", { delta: e.deltaY });
    },
    { passive: false },
  );
  post("connected");
});
window.addEventListener("pagehide", stop);
