import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import * as mdk from "../electron/mdk";
const dir = fs.mkdtempSync(path.resolve(".test-artifacts/web-"));
const project = path.join(dir, "web.mdk");
mdk.createMdkProject(project, "00");
mdk.addMdkEntry(project, "web.mdx");
const files: Record<string, string> = {
  "markdown/web.mdx":
    "import Chart from '@components/Chart'\n\n# Demo\n\n<Chart/>\n\n$E=mc^2$",
  "mdx/components/Chart.tsx": `import React,{useEffect,useRef} from 'react'
 import {createPortal} from 'react-dom'
 import {init} from 'echarts'
 import styles from '@styles/card.module.css'
 export default function Chart(){
   const ref=useRef<HTMLDivElement>(null);
   useEffect(()=>{
     const e=init(ref.current);
     e.setOption({animation:false,xAxis:{data:['A','B']},yAxis:{},series:[{type:'bar',data:[2,4]}]});
     window.mdxReady=import('three').then(({Vector3})=>{document.querySelector('output').textContent='Vector '+new Vector3(3,4,0).length()})
   },[])
   return <section className={styles.card}><div ref={ref} style={{width:360,height:200}}/>{createPortal(<output className="font-bold">waiting</output>,document.body)}</section>
 }`,
  "mdx/components/Provider.tsx":
    "export default {h1:({children})=><h1 data-provider='yes'>{children}</h1>}",
  "mdx/styles/card.module.css": ".card{border-top:5px solid green}",
  "mdx/styles/base.css":
    '@import "tailwindcss";body{color:#123456;max-width:760px;margin:0 auto}',
  "mdx/mdx.config.toml":
    'provider_components="mdx/components/Provider.tsx"\nglobal_styles=["mdx/styles/base.css"]\n[plugins]\nmath=true\ncode_highlight=true',
  "mdx/import-map.json": JSON.stringify({
    imports: { echarts: "./vendor/echarts.mjs", three: "./vendor/three.mjs" },
  }),
  "mdx/vendor/echarts.mjs": fs.readFileSync(
    "node_modules/echarts/dist/echarts.esm.min.mjs",
    "utf8",
  ),
  "mdx/vendor/three.mjs": fs.readFileSync(
    "node_modules/three/build/three.core.min.js",
    "utf8",
  ),
};
for (const [p, s] of Object.entries(files)) mdk.saveMdkTextFile(project, p, s);
const env = {
  ...process.env,
  MARDIKOR_USER_DATA: path.join(dir, "profile"),
  MARDIKOR_HEADLESS: "offscreen",
};
const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
const app = await electron.launch({
  executablePath,
  args: executablePath ? [project] : [".", project],
  env,
});
try {
  const page = await app.firstWindow();
  app.process().stdout?.on("data", (x) => console.log(String(x).slice(0, 400)));
  app.process().stderr?.on("data", (x) => console.log(String(x).slice(0, 450)));
  page.on("pageerror", (e) => console.log("Host", e.message));
  app.on("window", (p) => {
    p.on("pageerror", (e) => console.log("Web", e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 240));
    });
  });
  await app.evaluate(
    ({ dialog }, out) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: out });
      dialog.showMessageBox = async (_w, opt) => {
        console.log("MDX dialog", opt?.message, opt?.detail);
        return { response: 0, checkboxChecked: false };
      };
    },
    path.join(dir, "snapshot.pdf"),
  );
  await page.locator('.project-tree-row[data-path="markdown/web.mdx"]').click();
  await page.getByRole("tab", { name: "预览", exact: true }).click();
  const grant = page.getByRole("button", { name: "MDX 权限" });
  const modeSelect = page.locator('.document-view-actions [aria-label="MDX 运行配置"]');
  await expect(grant).toContainText("L1");
  await expect(modeSelect).toHaveText("安全静态预览");
  await modeSelect.click();
  await page.locator(".mdx-mode-popup [data-value=web]").click();
  await expect(grant).toContainText("L3");
  await expect(modeSelect).toHaveText("完整 Web 运行");
  await expect
    .poll(
      () =>
        app
          .windows()
          .find((p) => p.url().startsWith("mdx-web://"))
          ?.url(),
      { timeout: 20000 },
    )
    .toBeTruthy();
  const web = app.windows().find((p) => p.url().startsWith("mdx-web://"))!;
  await expect(web.locator("output")).toHaveText("Vector 5");
  // Default mode is embedded inside the preview pane (no extra BrowserWindow)
  expect(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);
  // Base fallback <style> must not clobber user main.css body rules (e.g. margin: 0 auto)
  const bodyLayout = await web.evaluate(() => {
    const rect = document.body.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      rightGap: Math.round(window.innerWidth - rect.right),
      width: Math.round(rect.width),
      viewport: window.innerWidth,
    };
  });
  expect(bodyLayout.viewport).toBeGreaterThan(200);
  if (bodyLayout.viewport > 780) {
    expect(Math.abs(bodyLayout.left - bodyLayout.rightGap)).toBeLessThanOrEqual(4);
  }
  // Toggle to standalone window and back to embedded without losing page state
  await page.getByRole("button", { name: "独立窗口" }).click();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    )
    .toBe(2);
  await expect(web.locator("output")).toHaveText("Vector 5");
  await page.getByRole("button", { name: "嵌入预览" }).click();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    )
    .toBe(1);
  await expect(web.locator("output")).toHaveText("Vector 5");
  await expect(web.locator("canvas")).toHaveCount(1);
  await expect(web.locator("section")).toHaveCSS(
    "border-top-color",
    "rgb(0, 128, 0)",
  );
  await expect(web.locator("output")).toHaveCSS("font-weight", "700");
  await expect(web.locator(".katex")).toHaveCount(1);
  await expect(web.locator("h1")).toHaveAttribute("data-provider", "yes");
  expect(
    await web.evaluate(() => [
      typeof window.mardikor,
      typeof process,
      typeof require,
      window.opener === null,
    ]),
  ).toEqual(["undefined", "undefined", "undefined", true]);
  expect(
    await web.evaluate(async () =>
      Promise.all(
        ["http://127.0.0.1", "https://example.org", "file:///etc/hosts"].map(
          (u) =>
            fetch(u).then(
              () => true,
              () => false,
            ),
        ),
      ),
    ),
  ).toEqual([false, false, false]);
  const capabilities = await web.evaluate(async () => {
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm = await WebAssembly.instantiate(bytes);
    const url = URL.createObjectURL(
      new Blob(["postMessage(6*7)"], { type: "text/javascript" }),
    );
    const worker = new Worker(url);
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Worker timeout")), 3000);
      worker.onmessage = (e) => {
        clearTimeout(timer);
        resolve(e.data);
      };
      worker.onerror = () => reject(Error("Worker blocked"));
    });
    worker.terminate();
    URL.revokeObjectURL(url);
    const audio = new OfflineAudioContext(1, 128, 44100);
    const output = await audio.startRendering();
    return [!!wasm.instance, reply, output.length];
  });
  expect(capabilities).toEqual([true, 42, 128]);
  console.log("L3 WASM, Web Worker and offline Web Audio passed");
  await page.getByRole("button", { name: "运行态快照 PDF" }).click();
  await expect
    .poll(() => fs.existsSync(path.join(dir, "snapshot.pdf")))
    .toBeTruthy();
  expect(
    fs.readFileSync(path.join(dir, "snapshot.pdf")).subarray(0, 5).toString(),
  ).toBe("%PDF-");
  await page.getByRole("button", { name: "强制停止并回到 L1" }).click();
  await expect(grant).toContainText("L1");
  await expect.poll(() => web.isClosed()).toBe(true);
  await grant.click();
  await page.getByRole("tab", { name: "L3 Web 功能" }).click();
  await page.getByLabel("工程独立持久存储").check();
  await page.getByLabel("允许联网", { exact: true }).check();
  await page.getByLabel("允许的域名").fill("example.com");
  await page.getByRole("button", { name: "应用配置" }).click();
  await modeSelect.click();
  await page.locator(".mdx-mode-popup [data-value=web]").click();
  await expect
    .poll(() => app.windows().some((w) => w.url().startsWith("mdx-web://")), {
      timeout: 20000,
    })
    .toBe(true);
  const network = app.windows().find((w) => w.url().startsWith("mdx-web://"))!;
  await expect(network.locator("output")).toHaveText("Vector 5");
  expect(
    await network.evaluate(async () => {
      localStorage.setItem("mdx-web-test", "persisted");
      return Promise.all(
        [
          "https://example.org/",
          "https://127.0.0.1/",
          "https://localhost/",
          "https://192.168.1.1/",
          "http://example.com/",
        ].map((u) =>
          fetch(u).then(
            () => true,
            () => false,
          ),
        ),
      );
    }),
  ).toEqual([false, false, false, false, false]);
  const stored = await app.evaluateHandle(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().startsWith("mdx-web://"))!.session,
  );
  expect(await stored.evaluate((s) => s.isPersistent())).toBe(true);
  await page.getByRole("button", { name: "清空存储并停止" }).click();
  await expect.poll(() => network.isClosed()).toBe(true);
  await expect(grant).toContainText("L1");
  console.log(
    "L3 isolated storage, HTTPS allowlist, localhost and private network blocks passed",
  );
  await page.evaluate(
    async ({ project, revision }) => {
      await window.mardikor!.envelope(project, {
        kind: "set-access",
        snapshot: { revision },
        passphrase: "mdx-smoke-temporary",
      });
    },
    { project, revision: mdk.fileRevision(project) },
  );
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await window.mardikor!.mdxTrust({ action: "status" })).status
            ?.protected,
      ),
    )
    .toBe(true);
  await grant.click();
  await page.getByRole("tab", { name: "L3 Web 功能" }).click();
  await expect(
    page.getByLabel("记住此工程或目录", { exact: false }),
  ).toBeDisabled();
  await expect(page.getByLabel("工程独立持久存储")).toBeDisabled();
  await page.locator(".mdx-permissions").getByRole("button", { name: "关闭" }).click();
  await modeSelect.click();
  await page.locator(".mdx-mode-popup [data-value=web]").click();
  await expect
    .poll(
      () =>
        app
          .windows()
          .find((p) => p.url().startsWith("mdx-web://"))
          ?.url(),
      { timeout: 20000 },
    )
    .toBeTruthy();
  const secured = app.windows().find((p) => p.url().startsWith("mdx-web://"))!;
  await expect(secured.locator("output")).toHaveText("Vector 5");
  expect(secured.url()).not.toBe(web.url());
  const partition = await app.evaluateHandle(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().startsWith("mdx-web://"))!.session,
  );
  expect(await partition.evaluate((s) => s.isPersistent())).toBe(false);
  await secured.evaluate(() => localStorage.setItem("probe", "memory only"));
  await page.evaluate((p) => window.mardikor!.lockEnvelope(p), project);
  await expect.poll(() => secured.isClosed()).toBe(true);
  await expect
    .poll(() =>
      partition.evaluate((s) => s.protocol.isProtocolHandled("mdx-web")),
    )
    .toBe(false);
  expect(
    await page.evaluate(
      async () => (await window.mardikor!.mdxTrust({ action: "list" })).records,
    ),
  ).toEqual([]);
  console.log("MDKP memory-only session and lock cleanup passed");
  console.log(
    "L3 ECharts Three.js CSS Tailwind math portal offline origin PDF and stop passed",
  );
} catch (e) {
  console.log(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()),
    ),
  );
  console.log((await app.firstWindow()).url());
  throw e;
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}
