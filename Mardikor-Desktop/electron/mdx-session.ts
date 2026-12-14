import {
  app,
  BrowserWindow,
  WebContentsView,
  dialog,
  session,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { TrustStatus } from "../shared/mdx-trust";
import type { WebBounds, WebMode } from "../shared/mdx-web";
import type { BuildInput } from "./mdx-bundler";
import { networkAllowed, networkProxy } from "./mdx-network";
const partition = (key: string) => "persist:mdx-web-" + key;
export async function clearMdxStorage(key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("无效的存储标识");
  const ses = session.fromPartition(partition(key));
  await ses.clearData();
}
const persistent = new Set<string>();
const mime: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
};
export function createWebSession(
  owner: BrowserWindow,
  grant: TrustStatus,
  fail: (message: string) => void,
) {
  if (grant.level < 3) throw Error("需要 Web 授权");
  const keep = grant.storage && !grant.protected;
  if (keep && persistent.has(grant.key))
    throw Error("该工程的持久存储正在另一窗口使用");
  const id = keep ? grant.key : randomUUID();
  const origin = "mdx-web://p-" + id;
  const ses = session.fromPartition(keep ? partition(id) : "web-" + id, {
    cache: false,
  });
  if (keep) persistent.add(id);
  let view: WebContentsView | undefined,
    detachedWindow: BrowserWindow | undefined,
    closingDetached = false,
    mode: WebMode = "embedded",
    embeddedBounds: { x: number; y: number; width: number; height: number } = {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    },
    embeddedVisible = false,
    worker: Worker | undefined,
    proxy: Awaited<ReturnType<typeof networkProxy>> | undefined;
  let files = new Map<string, Uint8Array>();
  let stopped = false,
    start = Date.now(),
    epoch = 0,
    lastPulse = start,
    busy = false,
    ready = false,
    memory = 0,
    cpu = 0,
    elapsed = 0,
    count = 0;
  let storage = 0;
  const nonce = randomUUID().replaceAll("-", "");
  const policy =
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; " +
    "script-src 'self' 'wasm-unsafe-eval'" +
    (grant.hosts.length ? " https:" : "") +
    "; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:" +
    (grant.hosts.length ? " https:" : "") +
    "; font-src 'self' data:" +
    (grant.hosts.length ? " https:" : "") +
    "; media-src 'self' data: blob:; " +
    "connect-src 'self'" +
    (grant.hosts.length ? " https: wss:" : "") +
    "; sandbox allow-scripts allow-same-origin";
  const guard = (e: Electron.Event) => e.preventDefault();
  ses.on("will-download", guard);
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    if (
      stopped ||
      !grant.device ||
      wc !== view?.webContents ||
      ![
        "media",
        "midi",
        "fullscreen",
        "clipboard-read",
        "clipboard-sanitized-write",
      ].includes(permission)
    )
      return callback(false);
    void dialog
      .showMessageBox(owner, {
        type: "warning",
        title: "MDX 设备请求",
        message: grant.root + "\n申请 " + permission,
        buttons: ["拒绝", "允许本次"],
        defaultId: 0,
        cancelId: 0,
      })
      .then(
        (r) => callback(!stopped && r.response === 1),
        () => callback(false),
      );
  });
  ses.webRequest.onBeforeRequest((details, cb) => {
    const local = details.url.startsWith(origin + "/");
    const external =
      details.resourceType !== "mainFrame" &&
      details.resourceType !== "subFrame" &&
      networkAllowed(details.url, grant.hosts);
    cb({
      cancel:
        stopped ||
        !(
          local ||
          external ||
          details.url.startsWith("blob:" + origin + "/") ||
          details.url.startsWith("data:")
        ),
    });
  });
  ses.protocol.handle("mdx-web", (req) => {
    const u = new URL(req.url);
    if (stopped || req.method !== "GET" || !req.url.startsWith(origin + "/"))
      return new Response(null, { status: 403 });
    const name = u.pathname.slice(1);
    const body = files.get(name);
    if (!body) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type":
          mime[name.split(".").pop()!] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Security-Policy": policy,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-DNS-Prefetch-Control": "off",
        "Cross-Origin-Opener-Policy": "same-origin",
      },
    });
  });
  const initialize = (async () => {
    if (grant.hosts.length) proxy = await networkProxy(grant.hosts);
    if (stopped) {
      proxy?.close();
      return;
    }
    await ses.setProxy({
      mode: "fixed_servers",
      proxyRules: proxy?.rules ?? "127.0.0.1:1",
      proxyBypassRules: "<-loopback>",
    });
  })();
  function normalizeBounds(bounds: WebBounds) {
    const zoom = owner.isDestroyed() ? 1 : owner.webContents.getZoomFactor() || 1;
    return {
      x: Math.max(0, Math.round(bounds.x * zoom)),
      y: Math.max(0, Math.round(bounds.y * zoom)),
      width: Math.max(0, Math.round(bounds.width * zoom)),
      height: Math.max(0, Math.round(bounds.height * zoom)),
    };
  }
  function applyEmbeddedBounds() {
    if (!view || stopped || mode !== "embedded" || owner.isDestroyed()) return;
    if (
      embeddedVisible &&
      embeddedBounds.width > 0 &&
      embeddedBounds.height > 0
    ) {
      view.setBounds(embeddedBounds);
      view.setVisible(true);
    } else {
      view.setVisible(false);
      view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
  }
  function syncDetachedBounds() {
    if (!view || !detachedWindow || detachedWindow.isDestroyed()) return;
    const [width, height] = detachedWindow.getContentSize();
    view.setBounds({ x: 0, y: 0, width: Math.max(0, width), height: Math.max(0, height) });
  }
  function detachFromOwner() {
    if (!view || owner.isDestroyed()) return;
    if (owner.contentView.children.includes(view))
      owner.contentView.removeChildView(view);
  }
  function closeDetachedWindow() {
    const win = detachedWindow;
    detachedWindow = undefined;
    if (!win || win.isDestroyed()) return;
    if (view && win.contentView.children.includes(view))
      win.contentView.removeChildView(view);
    closingDetached = true;
    try {
      win.destroy();
    } finally {
      closingDetached = false;
    }
  }
  function attachEmbedded() {
    mode = "embedded";
    closeDetachedWindow();
    if (!view || stopped || owner.isDestroyed()) return;
    if (!owner.contentView.children.includes(view))
      owner.contentView.addChildView(view);
    applyEmbeddedBounds();
  }
  function attachDetached() {
    mode = "detached";
    if (!view || stopped || owner.isDestroyed()) return;
    if (detachedWindow && !detachedWindow.isDestroyed()) {
      syncDetachedBounds();
      view.setVisible(true);
      if (detachedWindow.isMinimized()) detachedWindow.restore();
      if (!process.env.MARDIKOR_HEADLESS) detachedWindow.show();
      detachedWindow.focus();
      return;
    }
    detachFromOwner();
    const win = new BrowserWindow({
      parent: owner,
      title: "MDX · Web",
      width: 960,
      height: 780,
      show: !process.env.MARDIKOR_HEADLESS,
      autoHideMenuBar: true,
    });
    win.setMenu(null);
    win.contentView.addChildView(view);
    detachedWindow = win;
    view.setVisible(true);
    syncDetachedBounds();
    win.on("resize", syncDetachedBounds);
    win.on("close", () => {
      if (closingDetached || stopped) return;
      if (view && win.contentView.children.includes(view))
        win.contentView.removeChildView(view);
      if (detachedWindow === win) detachedWindow = undefined;
      mode = "embedded";
      if (view && !owner.isDestroyed()) {
        if (!owner.contentView.children.includes(view))
          owner.contentView.addChildView(view);
        applyEmbeddedBounds();
      }
    });
    win.on("closed", () => {
      if (detachedWindow === win) detachedWindow = undefined;
    });
  }
  function ensureView() {
    if (view) return view;
    view = new WebContentsView({
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: false,
        disableDialogs: true,
        backgroundThrottling: false,
        disableBlinkFeatures:
          "FileSystemAccess,WebBluetooth,WebUSB,WebSerial,HID",
      },
    });
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", guard);
    wc.on("will-frame-navigate", guard);
    wc.on("will-attach-webview", guard);
    wc.on("render-process-gone", () => abort("Web 进程已退出"));
    if (mode === "detached") attachDetached();
    else attachEmbedded();
    return view;
  }
  function shutdown() {
    if (stopped) return;
    stopped = true;
    epoch++;
    clearInterval(watch);
    void worker?.terminate();
    proxy?.close();
    detachFromOwner();
    closeDetachedWindow();
    const activeView = view;
    view = undefined;
    if (activeView && !activeView.webContents.isDestroyed()) {
      activeView.webContents.close();
    }
    for (const bytes of files.values()) bytes.fill(0);
    files.clear();
    ses.protocol.unhandle("mdx-web");
    ses.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
    ses.removeListener("will-download", guard);
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
    void ses.closeAllConnections().catch(() => {});
    ses.setDevicePermissionHandler(null);
    if (!keep) return ses.clearData().catch(() => {});
    else persistent.delete(id);
  }
  function abort(reason: string) {
    if (stopped) return;
    void shutdown();
    fail(reason);
  }
  const watch = setInterval(() => {
    const now = Date.now();
    if (
      (!ready && now - start > grant.timeout * 1000) ||
      now - lastPulse > grant.timeout * 1000
    )
      return abort("Web 运行超时");
    if (!view || view.webContents.isDestroyed()) return;
    const wc = view.webContents;
    const metric = app
      .getAppMetrics()
      .find((m) => m.pid === wc.getOSProcessId());
    memory = Math.ceil((metric?.memory?.workingSetSize ?? 0) / 1024);
    cpu = Math.round(metric?.cpu.percentCPUUsage ?? 0);
    if (memory > grant.memory) return abort("Web 内存超出预算");
    if (busy || wc.isLoadingMainFrame()) return;
    busy = true;
    void wc
      .executeJavaScript(
        '({ready:document.documentElement.dataset.ready==="true",failed:document.documentElement.dataset.failed==="true"})',
      )
      .then((v) => {
        lastPulse = Date.now();
        if (v?.failed) return abort("Web 组件运行异常");
        if (!ready && v?.ready) {
          ready = true;
          elapsed = Date.now() - start;
        }
      })
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  }, 500);
  return {
    shutdown,
    setBounds(bounds: WebBounds) {
      if (stopped) return;
      embeddedBounds = normalizeBounds(bounds);
      embeddedVisible = bounds.visible;
      applyEmbeddedBounds();
    },
    setMode(next: WebMode, bounds?: WebBounds) {
      if (stopped) return;
      if (bounds) {
        embeddedBounds = normalizeBounds(bounds);
        embeddedVisible = bounds.visible;
      }
      if (next === "detached") attachDetached();
      else attachEmbedded();
    },
    focus() {
      if (stopped) return;
      if (mode === "detached" && detachedWindow && !detachedWindow.isDestroyed()) {
        if (detachedWindow.isMinimized()) detachedWindow.restore();
        detachedWindow.show();
        detachedWindow.focus();
      } else if (view && !view.webContents.isDestroyed()) {
        view.webContents.focus();
      }
    },
    metrics: () => ({ memory, cpu, elapsed, modules: count, storage, mode }),
    async preview(
      input: BuildInput,
      localBuild?: () => Promise<Map<string, Uint8Array>>,
      options?: { mode?: WebMode; bounds?: WebBounds },
    ) {
      const generation = ++epoch;
      if (options?.bounds) {
        embeddedBounds = normalizeBounds(options.bounds);
        embeddedVisible = options.bounds.visible;
      }
      if (options?.mode) {
        mode = options.mode;
      }
      ready = false;
      start = lastPulse = Date.now();
      elapsed = 0;
      count = input.files.size;
      void worker?.terminate();
      const isolatedBuild = () => {
        const build = new Worker(path.join(__dirname, "mdx-build-worker.cjs"), {
          workerData: input,
          resourceLimits: { maxOldGenerationSizeMb: grant.memory },
        });
        worker = build;
        return new Promise<Map<string, Uint8Array>>((resolve, reject) => {
          build.once("error", reject);
          build.once("exit", () => reject(Error("打包已停止")));
          build.once("message", (result) =>
            result.files ? resolve(result.files) : reject(Error(result.error)),
          );
        }).finally(() => {
          void build.terminate();
          if (worker === build) worker = undefined;
        });
      };
      const output = await (localBuild ? localBuild() : isolatedBuild()).catch(
        (e) => {
          if (generation === epoch && !stopped) throw e;
          return new Map<string, Uint8Array>();
        },
      );
      await initialize;
      if (stopped || generation !== epoch) return;
      for (const bytes of files.values()) bytes.fill(0);
      files = output;
      for (const name of ["web-react.js", "web-math.css", "web-highlight.css"])
        files.set(name, fs.readFileSync(path.join(__dirname, name)));
      files.set(
        "watch.js",
        Buffer.from(
          'const root=document.documentElement;function failed(){root.dataset.failed="true"}addEventListener("error",failed);addEventListener("unhandledrejection",failed);',
        ),
      );
      files.set(
        "index.html",
        Buffer.from(
          '<!doctype html><html><head><meta charset=utf-8><title>MDX · Web</title><style>html{box-sizing:border-box;width:100%;min-height:100%}*,*::before,*::after{box-sizing:inherit}:where(body){margin:0;padding:24px 32px;font:16px/1.65 system-ui,sans-serif;background:#fff;color:#111827}:where(img,canvas){max-width:100%}:where(pre){white-space:pre-wrap}</style><link rel=stylesheet href="/web-math.css"><link rel=stylesheet href="/web-highlight.css">' +
            (files.has("main.css")
              ? '<link rel=stylesheet href="/main.css">'
              : "") +
            '<script src="/watch.js"></script><script src="/web-react.js"></script></head><body><div id="root"></div><script type=module src="/main.js"></script></body></html>',
        ),
      );
      const activeView = ensureView();
      if (mode === "detached") attachDetached();
      else attachEmbedded();
      try {
        await activeView.webContents.loadURL(
          origin + "/index.html?" + nonce + generation,
        );
      } catch (e) {
        if (generation === epoch && !stopped) throw e;
        return;
      }
      if (keep && !stopped && !activeView.webContents.isDestroyed())
        storage =
          Number(
            await activeView.webContents
              .executeJavaScript(
                "navigator.storage.estimate().then(x=>x.usage)",
              )
              .catch(() => 0),
          ) || 0;
    },
    async print() {
      if (!view || view.webContents.isDestroyed() || stopped || !ready)
        throw Error("请等待 Web 预览就绪");
      const wc = view.webContents;
      const previous = epoch;
      await wc.executeJavaScript(
        "Promise.all([document.fonts.ready, Promise.resolve(window.mdxReady), ...Array.from(document.images,i=>i.decode().catch(()=>{}))]).then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))",
      );
      if (stopped || previous !== epoch) throw Error("预览已改变");
      return wc.printToPDF({ printBackground: true, preferCSSPageSize: true });
    },
  };
}

export async function printProjection(owner: BrowserWindow, entry: string) {
  const frames = owner.webContents.mainFrame.framesInSubtree.filter(
    (f) => f.url === "mdx-view://runtime/index.html",
  );
  for (const frame of frames) {
    const html = await frame.executeJavaScript(
      "document.documentElement.dataset.entry===" +
        JSON.stringify(entry) +
        '&&document.documentElement.dataset.printReady==="true"?document.querySelector("style").outerHTML+document.querySelector("main").outerHTML:""',
    );
    if (!html) continue;
    const ses = session.fromPartition("print-" + randomUUID(), {
      cache: false,
    });
    const view = new BrowserWindow({
      show: false,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
      },
    });
    ses.protocol.handle(
      "mdx-web",
      () =>
        new Response("<!doctype html><meta charset=utf-8>" + html, {
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
            "Cache-Control": "no-store",
          },
        }),
    );
    try {
      await view.loadURL("mdx-web://print/snapshot");
      return await view.webContents.printToPDF({ printBackground: true });
    } finally {
      view.destroy();
      ses.protocol.unhandle("mdx-web");
      await ses.clearData();
    }
  }
  throw Error("请等待 L2 预览完成");
}
