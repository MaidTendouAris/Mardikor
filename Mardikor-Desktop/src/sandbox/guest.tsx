// This bundle runs only in the disposable worker owned by the opaque iframe.
import { safeStyle, svgAttrs, svgTags } from "./presentation";
import React from "react";
import * as jsx from "react/jsx-runtime";
// @ts-expect-error The reconciler package ships without its internal host-config types.
import Reconciler from "react-reconciler";
import type { RenderNode } from "../../shared/mdx-runtime";

type Props = Record<string, unknown>;
type NodeRecord = { id: number; tag: string; props: Props; text?: string; children: NodeRecord[] };
type Factory = (require: (name: string) => unknown, exports: Props, module: { exports: Props }) => void;
const noop = () => {};
const no = () => false;
const send = self.postMessage.bind(self);
let nodeBudget = 40000;
let uid = 0,
  priority = 0;
const create = (tag: string, props: Props): NodeRecord => ({ tag, props, id: ++uid, children: [] });
const tree = create("main", {});
const listeners = new Map<number, Props>();
function remove(p: NodeRecord, n: NodeRecord) {
  const i = p.children.indexOf(n);
  if (i !== -1) p.children.splice(i, 1);
}
function insert(p: NodeRecord, n: NodeRecord, before?: NodeRecord) {
  remove(p, n);
  const i = before ? p.children.indexOf(before) : -1;
  p.children.splice(i < 0 ? p.children.length : i, 0, n);
}
function render() {
  listeners.clear();
  function project(n: NodeRecord): RenderNode {
    if (listeners.size >= nodeBudget) throw Error("MDX node limit");
    listeners.set(n.id, n.props);
    const attrs: RenderNode["attrs"] = {};
    for (const [k, v] of Object.entries(n.props)) {
      if (k === "children") continue;
      if (k === "style") continue;
      if (typeof v === "string" || typeof v === "boolean" || typeof v === "number") attrs[k] = v;
      else if (/^on[A-Z]/.test(k) && typeof v === "function") attrs[k] = true;
    }
    return {
      id: n.id,
      tag: n.tag,
      text: n.text,
      attrs: svgTags.has(n.tag) ? svgAttrs(attrs) : attrs,
      style: safeStyle(n.props.style),
      children: n.children.map(project),
    };
  }
  send({ kind: "render", tree: project(tree) });
}
function failure(reason: unknown, componentStack?: string) {
  const error = reason instanceof Error ? reason : Error(String(reason));
  send({
    kind: "error",
    message: ((error.stack || error.message) + "\n" + (componentStack ?? "")).slice(0, 1600),
  });
}
const reconciler = Reconciler({
  rendererVersion: React.version,
  rendererPackageName: "mardikor-mdx",
  supportsMutation: true,
  isPrimaryRenderer: true,
  getRootHostContext: () => ({}),
  getChildHostContext: (context: object) => context,
  getPublicInstance: () => null,
  prepareForCommit: () => null,
  resetAfterCommit: render,
  createInstance: create,
  createTextInstance: (text: string) => ({ ...create("#text", {}), text }),
  appendInitialChild: insert,
  appendChild: insert,
  appendChildToContainer: insert,
  insertBefore: insert,
  insertInContainerBefore: insert,
  removeChild: remove,
  removeChildFromContainer: remove,
  clearContainer: (p: NodeRecord) => {
    p.children = [];
  },
  commitTextUpdate: (n: NodeRecord, _old: string, text: string) => {
    n.text = text;
  },
  commitUpdate: (n: NodeRecord, _tag: string, _prev: Props, next: Props) => {
    n.props = next;
  },
  shouldSetTextContent: no,
  finalizeInitialChildren: no,
  detachDeletedInstance: noop,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  setCurrentUpdatePriority: (p: number) => {
    priority = p;
  },
  getCurrentUpdatePriority: () => priority,
  resolveUpdatePriority: () => priority || 32,
  shouldAttemptEagerTransition: no,
  maySuspendCommit: no,
  maySuspendCommitOnUpdate: no,
  maySuspendCommitInSyncRender: no,
  preloadInstance: () => true,
  waitForCommitToBeReady: () => null,
  startSuspendingCommit: noop,
  NotPendingTransition: null,
  HostTransitionContext: React.createContext(null),
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => performance.now(),
});
class Boundary extends React.Component<{ children: React.ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    failure(error, info.componentStack ?? undefined);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
interface TabProps {
  children?: React.ReactNode;
  label?: string;
  value?: string;
  default?: boolean;
}
function TabItem({ children }: TabProps) {
  return <>{children}</>;
}
function Tabs({ children, defaultValue }: { children?: React.ReactNode; defaultValue?: string }) {
  const all = React.Children.toArray(children).filter((n): n is React.ReactElement<TabProps> =>
    React.isValidElement(n),
  );
  const initial =
    defaultValue ?? all.find((child) => child.props.default)?.props.value ?? all[0]?.props.value;
  return (
    <div data-tabs="1" data-initial={initial}>
      <div role="tablist">
        {all.map(({ props: p }) => (
          <button key={p.value} role="tab" data-item={p.value}>
            {p.label ?? p.value}
          </button>
        ))}
      </div>
      {all.map(({ props: p }) => (
        <div key={p.value} role="tabpanel" data-panel={p.value}>
          {p.children}
        </div>
      ))}
    </div>
  );
}
const builtins = new Map<string, unknown>([
  ["react", React],
  ["react/jsx-runtime", jsx],
  ["@theme/Tabs", Tabs],
  ["@theme/TabItem", TabItem],
]);
const runtime = self as unknown as {
  window: typeof self;
  start: (factories: Factory[], imports: [string, number][][], names: string[], limit: number) => void;
};
runtime.window = self;
self.addEventListener("unhandledrejection", (e) => failure((e as PromiseRejectionEvent).reason));
self.addEventListener("error", (e) => failure((e as ErrorEvent).error ?? (e as ErrorEvent).message));
self.onmessage = ({ data }) => {
  if (data.kind === "ping") {
    send({ kind: "pong", seq: data.seq });
    return;
  }
  if (data.kind !== "event") return;
  const callback = listeners.get(data.id)?.[data.event];
  if (typeof callback === "function") {
    try {
      callback({
        target: data.target,
        currentTarget: data.target,
        key: data.key,
        type: data.event.slice(2).toLowerCase(),
        preventDefault: noop,
        stopPropagation: noop,
      });
    } catch (e) {
      failure(e);
    }
  }
};
runtime.start = (factories, imports, names, limit) => {
  nodeBudget = limit;
  const cache = new Map<number, Props>();
  function load(i: number): Props {
    if (cache.has(i)) return cache.get(i)!;
    const module = { exports: {} as Props };
    cache.set(i, module.exports);
    const deps = new Map(imports[i]);
    const require = (spec: string) => {
      if (builtins.has(spec)) return builtins.get(spec);
      const target = deps.get(spec);
      if (target === undefined) throw Error("Unknown module: " + spec);
      return load(target);
    };
    try {
      factories[i](require, module.exports, module);
    } catch (e) {
      throw Error(names[i] + " · " + String(e));
    }
    if (/\.mdx$/i.test(names[i])) {
      const Component = module.exports.default as React.ComponentType;
      module.exports.default = (props: object) => (
        <section data-unit={i}>
          <Component {...props} />
        </section>
      );
    }
    cache.set(i, module.exports);
    return module.exports;
  }
  try {
    const App = load(0).default as React.ComponentType;
    const root = reconciler.createContainer(
      tree,
      1,
      null,
      false,
      null,
      "mdx",
      failure,
      noop,
      failure,
      noop,
    );
    reconciler.updateContainer(
      <Boundary>
        <App />
      </Boundary>,
      root,
      null,
      noop,
    );
  } catch (error) {
    failure(error);
  }
};
