import { _electron as electron, expect, type Locator, type FrameLocator } from "@playwright/test";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { AppState } from "../electron/state";
import { execFileSync, spawnSync } from "node:child_process";
import AdmZip from "adm-zip";
import {
  createMdkProject,
  createTextFile,
  addMdkEntry,
  saveMdkEntry,
  readMdkTextFile,
  saveMdkTextFile,
} from "../electron/mdk";

const base = path.resolve(".test-artifacts");
await fs.mkdir(base, { recursive: true });
const dir = await fs.mkdtemp(path.join(base, "mdx-smoke-"));
const doc = await fs.readFile("../docs/MDX Desktop Integration Proposal.md", "utf8");
const content = doc.split("\x60\x60\x60mdx")[1].split("\x60\x60\x60")[0].trim();
const file = path.join(dir, "demo.mdx");
const source = "\uFEFF" + content.replace("\n", "\r\n");
await fs.writeFile(file, source);
await fs.writeFile(path.join(dir, "_preparation.mdx"), "Ready");
const sample = path.join(dir, "sample");
await fs.cp("../docs/examples/mdx", sample, { recursive: true });
const demo = path.join(sample, "Mardikor-MDX-测试.mdx");
async function expectFittedFrame(frame: FrameLocator, state: string) {
  const read = () =>
    frame.locator("body > main").evaluate((root) => {
      const doc = document.documentElement;
      return {
        client: doc.clientHeight,
        scroll: doc.scrollHeight,
        content: Math.ceil(root.getBoundingClientRect().height),
        images: [...document.images].every((image) => image.complete && image.naturalWidth > 0),
      };
    });
  // Wait for decoded images and the asynchronous resize reply, including contraction.
  await expect
    .poll(
      async () => {
        const { client, scroll, content, images } = await read();
        return images && content > 0 && scroll <= client && Math.abs(client - content) <= 1;
      },
      { message: "MDX iframe fit after " + state, timeout: 10000 },
    )
    .toBe(true);
  const size = await read();
  expect(size.content).toBeGreaterThan(0);
  expect(size.scroll).toBeLessThanOrEqual(size.client);
  console.log("MDX layout", state, size);
  return size.client;
}

async function check(target: string, mode?: string) {
  const profile = path.join(dir, "profile-" + (mode ?? "mdx"));
  new AppState(profile).preferences({
    autosave: false,
    autosaveInterval: 5,
    directorySyncThreshold: 200,
    externalOpenView: mode ? "preview" : "write",
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MARDIKOR_USER_DATA: profile,
    MARDIKOR_HEADLESS: "offscreen",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
  const app = await electron.launch({
    executablePath,
    args: executablePath ? [target] : [".", target],
    env,
    timeout: 30000,
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(msg.text().slice(0, 160));
  });
  page.setDefaultTimeout(12000);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 1000));
    await page.locator(".document-topbar").waitFor();
    const publish = async (format: "pdf" | "epub") => {
      const destination = path.join(dir, (mode ?? "standalone") + "." + format);
      const plan = await page.evaluate(
        async ({ target, format }) => {
          const api = window.mardikor!;
          const info = await api.invoke("publicationInfo", target);
          if (info.standalone)
            await api.invoke("configurePublication", target, info.configuration, info.revision);
          const snapshot = { revision: info.revision };
          return api.invoke("planPublication", target, format, undefined, undefined, snapshot);
        },
        { target, format },
      );
      expect(plan.report.issues.filter((i) => i.severity === "error")).toEqual([]);
      await app.evaluate(({ dialog }, destination) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
      }, destination);
      await page.evaluate(
        async ({ target, format, plan }) => {
          const api = window.mardikor!;
          const output = await api.dialog(format === "pdf" ? "save-pdf" : "save-epub");
          await api.invoke(
            "exportPublication",
            target,
            output!,
            format,
            plan.fingerprint,
            undefined,
            undefined,
            { revision: plan.revision },
          );
        },
        { target, format, plan },
      );
      expect((await fs.stat(destination)).size).toBeGreaterThan(500);
      if (format === "epub") {
        const epub = new AdmZip(destination);
        const text = epub
          .getEntries()
          .filter((entry) => entry.entryName.endsWith(".xhtml"))
          .map((entry) => entry.getData().toString())
          .join("");
        expect(text).toContain("Read me");
        expect(text).toContain("macOS");
        expect(text).toContain("Windows");
      }
      console.log(mode ?? "MDX", format, "passed");
    };
    const wheel = async (target: Locator, bounds = false) => {
      const percent = page.locator(".zoom-control button").nth(1);
      const spin = (delta: number, count = 1, meta = false) =>
        target.evaluate(
          (el, { delta, count, meta }) => {
            for (let i = 0; i < count; i++) {
              if (
                el.dispatchEvent(
                  new WheelEvent("wheel", {
                    bubbles: true,
                    cancelable: true,
                    ctrlKey: !meta,
                    metaKey: meta,
                    deltaY: delta,
                  }),
                )
              )
                return false;
            }
            return true;
          },
          { delta, count, meta },
        );
      await expect(percent).toHaveText("100%");
      expect(await spin(-100)).toBe(true);
      await expect(percent).toHaveText("110%");
      if (bounds) {
        expect(await spin(-100, 10)).toBe(true);
        await expect(percent).toHaveText("160%");
        expect(await spin(100, 12, true)).toBe(true);
        await expect(percent).toHaveText("60%");
      }
      await percent.click();
      await expect(percent).toHaveText("100%");
    };
    const openChild = async (link: Locator) => {
      const [child] = await Promise.all([
        app.waitForEvent("window", { timeout: 12000 }),
        link.press("Enter"),
      ]);
      await expect(child.locator(".document-topbar")).toBeVisible({ timeout: 12000 });
      return child;
    };
    const run = async () => {
      const actions = page.locator(".document-tabs .document-view-actions");
      await expect(actions.locator('[aria-label="MDX 运行配置"] + [aria-label="查找"]')).toHaveCount(1);
      await expect(
        page.locator(
          ".mdx-page [aria-label='MDX 运行配置'],.document-reader [aria-label='MDX 运行配置']",
        ),
      ).toHaveCount(0);
      const trigger = actions.getByRole("combobox", { name: "MDX 运行配置" });
      await expect(trigger).toHaveText("安全静态预览");
      await trigger.click();
      await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.progress = "";
        root.dataset.flashed = "";
        const observer = new MutationObserver((records) => {
          for (const record of records)
            for (const child of record.addedNodes)
              if (child instanceof Element) {
                if (child.matches(".mdx-progress") || child.querySelector(".mdx-progress"))
                  root.dataset.progress = "seen";
                if (
                  (child.matches(".mdx-problems") || child.querySelector(".mdx-problems")) &&
                  child.textContent?.includes("部分预览")
                )
                  root.dataset.flashed = "seen";
              }
          if (document.querySelector(".mdx-stage[data-phase=ready]")) observer.disconnect();
        });
        observer.observe(document.body, { subtree: true, childList: true });
      });
      await page.locator(".mdx-mode-popup [data-value=sandbox]").click();
      await expect(trigger).toHaveText("沙箱交互运行");
      const frame = page.locator("iframe.mdx-runtime");
      await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
      await expect(frame).toHaveAttribute("src", "mdx-view://runtime/index.html");
      await expect(frame).toBeVisible({ timeout: 10000 });
      await expect(page.locator(".mdx-stage")).toHaveAttribute("data-phase", "ready");
      await expect(page.locator("html")).toHaveAttribute("data-progress", "seen");
      await expect(page.locator("html")).toHaveAttribute("data-flashed", "");
      return frame.contentFrame();
    };
    if (mode === "plain") {
      await wheel(page.locator(".preview-body").first());
      const child = await openChild(page.getByRole("link", { name: "Open chapter" }));
      await expect(child.locator('[data-fragment="h-目标"]')).toBeInViewport({ timeout: 10000 });
      await expect
        .poll(() => child.locator(".mdx-page").evaluate((el) => el.scrollTop))
        .toBeGreaterThan(100);
      const count = app.windows().length;
      await child.getByRole("link", { name: "Back to top" }).press("Enter");
      await expect(child.locator('[data-fragment="h-开头"]')).toBeInViewport();
      expect(app.windows()).toHaveLength(count);
      await child.close();
      await page.getByRole("tab", { name: "源码", exact: true }).click();
      await expect(page.locator(".source-toolbar [data-mdx-action]:disabled")).toHaveCount(9);
      await expect(page.locator("[data-mdx-action=include]")).toHaveAttribute("title", /仅 MDX/);
      await expect(
        page.locator(".document-view-actions .mdx-mode,.document-view-actions select"),
      ).toHaveCount(0);
      const editor = page.getByRole("textbox", { name: "源码编辑器", exact: true }).first();
      await editor.focus();
      await page.keyboard.press("Control+End");
      await page.locator(".source-toolbar").getByRole("button", { name: "加粗" }).click();
      await expect(page.locator(".view-lines")).toContainText("**内容**");
      await page.keyboard.press("Control+z");
      await expect(page.locator(".view-lines")).not.toContainText("**内容**");
      await page.getByRole("tab", { name: "编辑", exact: true }).click();
      await wheel(page.locator(".ProseMirror").first());
      console.log("Markdown toolbar, wheel zoom and independent anchored window passed");
      return;
    }
    if (mode === "layout") {
      const preview = page.locator(".mdx-content");
      const yaml = page.locator(".mdx-frontmatter");
      await expect(yaml).toHaveCount(1);
      await expect(preview.locator(".mdx-task-item")).toHaveCount(4);
      await expect(preview.locator(".mdx-task-item .mdx-task-item")).toHaveCount(2);
      const tasks = await preview.locator(".mdx-task-item").evaluateAll((items) =>
        items.map((item) => {
          const box = item.querySelector(":scope > input")!.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(item.querySelector(":scope > p")!);
          const first = text.getClientRects()[0];
          return {
            list: getComputedStyle(item).listStyleType,
            delta: Math.abs(box.y + box.height / 2 - first.y - first.height / 2),
            inline: box.right <= first.left,
          };
        }),
      );
      for (const row of tasks) {
        expect(row.list).toBe("none");
        expect(row.inline).toBe(true);
        expect(row.delta).toBeLessThanOrEqual(4);
      }
      const notes = preview.locator(".mdx-footnote-def");
      await expect(notes).toHaveCount(3);
      expect(
        await notes.evaluateAll((items) =>
          items.every(
            (n) =>
              n.tagName === "DIV" &&
              getComputedStyle(n).backgroundColor === "rgba(0, 0, 0, 0)" &&
              !n.closest("aside"),
          ),
        ),
      ).toBe(true);
      await expect(notes.locator(".mdx-footnote-back")).toHaveCount(4);
      const ref = preview.locator(".mdx-footnote-ref button").first();
      await expect(ref).toHaveText("1");
      await expect(ref).toHaveCSS("border-top-width", "0px");
      await expect(ref).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const head = preview.locator(".preview-code-tools").filter({ hasText: "mdx" });
      await expect(head).toBeVisible();
      expect(
        await head.evaluate((bar) => {
          const label = bar.querySelector("span")!.getBoundingClientRect();
          const copy = bar.querySelector("button")!.getBoundingClientRect();
          return (
            Math.abs(label.y + label.height / 2 - copy.y - copy.height / 2) < 2 &&
            copy.left > label.right
          );
        }),
      ).toBe(true);
      await expect(preview.locator("img.mdx-diagram")).toHaveCount(1);
      await yaml.locator("summary").click();
      await expect(yaml.locator(".mdx-properties").first()).toContainText("资料复核组");
      await expect(yaml.locator("dd dl")).toContainText("BS-04");
      await yaml.getByRole("button", { name: "原始 YAML" }).click();
      await expect(yaml.locator("pre")).toContainText("资料复核组");
      const frame = await run();
      await expect(yaml).toBeVisible();
      await expect(yaml.locator("pre")).toBeVisible();
      await yaml.getByRole("button", { name: "属性视图" }).click();
      await expect(yaml.locator("dd dl")).toBeVisible();
      await yaml.locator("summary").click();
      const row = frame.locator("table").first().locator("tbody tr").first();
      await expect(row.locator("td").nth(1)).toHaveCSS("text-align", "right");
      await expect(row.locator("td").nth(3)).toHaveCSS("text-align", "center");
      const nestedQuote = frame.locator("blockquote blockquote").first();
      await expect(nestedQuote).toHaveCSS("border-left-style", "solid");
      expect(
        await nestedQuote.evaluate((q) => parseFloat(getComputedStyle(q).borderLeftWidth)),
      ).toBeGreaterThan(0);
      await expect(frame.locator("li:has(> input[type=checkbox])").first()).toHaveCSS(
        "list-style-type",
        "none",
      );
      await expect(frame.locator("pre code").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(frame.locator("[data-footnotes] > h2")).toHaveText(["脚注", "脚注", "脚注"]);
      await expect(frame.locator("[data-footnote-backref]")).toHaveCount(4);
      await expect(frame.locator("img.mdx-diagram")).toHaveAttribute("src", /^data:image\/svg\+xml/);
      await expectFittedFrame(frame, "handbook");
      const archive = frame.getByRole("tab", { name: "归档", exact: true });
      await archive.press("Enter");
      await expect(archive).toHaveAttribute("aria-selected", "true");
      const closed = await expectFittedFrame(frame, "archive tab");
      const summary = frame.locator("summary").filter({ hasText: "封存袋" });
      await summary.press("Enter");
      await expect(frame.getByText("SEAL-162", { exact: true })).toBeVisible();
      const opened = await expectFittedFrame(frame, "open");
      expect(opened).toBeGreaterThan(closed);
      await summary.press("Enter");
      await expect(frame.getByText("SEAL-162", { exact: true })).toBeHidden();
      expect(await expectFittedFrame(frame, "collapse")).toBe(closed);
      await frame.getByRole("tab", { name: "复核台", exact: true }).press("Enter");
      await expectFittedFrame(frame, "restore tab");
      const initialWidth = await frame.locator("html").evaluate((n) => n.clientWidth);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 880));
      await expect
        .poll(() => frame.locator("html").evaluate((n) => n.clientWidth))
        .toBeLessThan(initialWidth);
      await expectFittedFrame(frame, "narrow window");
      expect(errors).toEqual([]);
      console.log("Static and interactive handbook DOM assertions passed");
      return;
    }
    if (mode === "probe") {
      await expect(page.getByRole("button",{name:"MDX 权限"})).toContainText("L1");
      await page.getByRole("button",{name:"MDX 权限"}).click();
      await expect(page.locator(".mdx-permissions")).toContainText("probe.tsx");
      await page.locator(".mdx-permissions").getByRole("button",{name:"关闭"}).click();
      await page.locator(".mdx-frontmatter summary").click();
      await expect(page.locator(".mdx-frontmatter pre")).toHaveText("- raw-only");
      await expect(page.locator(".mdx-property-toggle")).toHaveCount(0);
      const settings = page.locator(".mdx-settings");
      const timeout = settings.getByLabel("脚本执行超时（秒）");
      const configure = async () => {
        await page.locator('button[title="应用设置"]').click();
        if (!(await settings.isVisible()))
          await page.getByRole("button", { name: "MDX 沙箱配置" }).click();
        await expect(settings).toBeVisible();
      };
      const saveSettings = async () => {
        const save = settings.getByRole("button", { name: "保存配置" });
        await save.click();
        await expect(settings.getByRole("status")).toHaveCount(0);
        await settings.getByLabel("返回应用设置").click();
        await page.locator('button.nav-item[title="编辑器"]').click();
      };
      await configure();
      await timeout.fill("61");
      await expect(settings.getByRole("button", { name: "保存配置" })).toBeDisabled();
      await timeout.fill("5");
      await settings.getByRole("combobox", { name: "默认运行模式" }).click();
      await page.locator(".mdx-mode-popup [data-value=sandbox]").click();
      await settings.getByLabel("允许安全行内样式").uncheck();
      await settings.getByLabel("允许基础 SVG 图形").uncheck();
      await settings.getByLabel("模块数量（含入口）").fill("1");
      await saveSettings();
      await expect(page.locator("iframe.mdx-runtime")).toHaveCount(0);
      await page.locator('.document-view-actions [aria-label="MDX 运行配置"]').click();
      await page.locator(".mdx-mode-popup [data-value=sandbox]").click();
      await expect(page.locator(".mdx-stage[data-phase=failed] [role=alert]")).toContainText(
        "模块数量上限",
      );
      expect(new AppState(profile).preferences().mdxSandbox).toMatchObject({
        interactive: true,
        styles: false,
        svg: false,
        timeout: 5,
        modules: 1,
      });
      await configure();
      await expect(timeout).toHaveValue("5");
      await settings.getByLabel("模块数量（含入口）").fill("65");
      await saveSettings();
      const restricted = page.frameLocator("iframe.mdx-runtime");
      await expect(restricted.locator("output")).toHaveText("TSX-42 isolated blocked");
      await expect(restricted.locator("svg")).toHaveCount(0);
      await expect(restricted.locator("div[aria-label=card]")).not.toHaveCSS("display", "grid");
      await configure();
      await settings.getByRole("button", { name: "恢复默认配置" }).click();
      await expect(timeout).toHaveValue("15");
      await expect(settings.getByLabel("允许基础 SVG 图形")).toBeChecked();
      await expect(settings.locator(".mdx-mode")).toHaveText("安全静态预览");
      await timeout.fill("5");
      await saveSettings();
      expect(new AppState(profile).preferences().mdxSandbox).toMatchObject({
        interactive: false,
        styles: true,
        svg: true,
        timeout: 5,
        modules: 65,
      });
      await page.locator('.document-view-actions [aria-label="MDX 运行配置"]').click();
      await page.locator(".mdx-mode-popup [data-value=static]").click();
      const frame = await run();
      await expect(frame.locator("output")).toHaveText("TSX-42 isolated blocked");
      const panel = frame.locator("div[aria-label=card]");
      await expect(panel).toHaveCSS("display", "grid");
      await expect(panel).toHaveCSS("gap", "8px");
      await expect(panel).toHaveCSS("padding-top", "12px");
      await expect(panel).toHaveCSS("background-color", "rgb(232, 240, 255)");
      await expect(panel).toHaveCSS("font-weight", "600");
      await expect(panel).toHaveCSS("position", "static");
      await expect(panel).toHaveCSS("background-image", "none");
      expect(await panel.evaluate((el) => (el as HTMLElement).style.color)).toBe("");
      const svg = frame.locator("svg");
      await expect(svg).toHaveAttribute("viewBox", "0 0 32 32");
      await expect(svg.locator("title")).toHaveText("Gauge");
      await expect(svg.locator("g circle")).toHaveAttribute("stroke-width", "2");
      await expect(svg.locator("path")).toHaveAttribute("fill", "#2563eb");
      await expect(svg.locator("path")).not.toHaveAttribute("stroke", /.+/);
      expect(await svg.evaluate((el) => el instanceof SVGSVGElement && el.getBBox().width > 0)).toBe(
        true,
      );
      await expect(
        svg.locator("foreignObject, script, use, a, image, [href], [onclick], [onload]"),
      ).toHaveCount(0);
      await expect(svg).not.toContainText("unsafe");
      await expect(frame.locator("pre code")).toContainText("invalid-diagram");
      await expect(frame.locator("img.mdx-diagram")).toHaveCount(0);
      expect(
        await frame.locator("body").evaluate(() => {
          let parentBlocked = false,
            storageBlocked = false;
          try {
            void window.parent.document;
          } catch {
            parentBlocked = true;
          }
          try {
            void document.cookie;
            void localStorage.length;
          } catch {
            storageBlocked = true;
          }
          return [
            parentBlocked,
            storageBlocked,
            !window.mardikor,
            typeof (window as unknown as { require?: unknown }).require === "undefined",
          ];
        }),
      ).toEqual([true, true, true, true]);
      await expectFittedFrame(frame, "TSX and SVG");
      const snapshotPdf=path.join(dir,"projection.pdf");
      await app.evaluate(({dialog},out)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:out})},snapshotPdf);
      await page.getByRole("button",{name:"运行态快照 PDF"}).click();
      await expect(page.getByText("已保存当前文稿运行态 PDF")).toBeVisible();
      expect((await fs.readFile(snapshotPdf)).subarray(0,5).toString()).toBe("%PDF-");
      await frame.getByRole("button", { name: "Throw" }).press("Enter");
      await expect(page.getByRole("alert").filter({ hasText: "probe.tsx:" })).toContainText(
        "Component failure",
      );
      await page.locator(".document-view-actions [aria-label='MDX 运行配置']").click();
      await page.locator(".mdx-mode-popup [data-value=static]").click();
      await expect(page.locator("iframe.mdx-runtime")).toHaveCount(0);
      const restarted = await run();
      await expect(restarted.locator("output")).toHaveText("TSX-42 isolated blocked");
      await restarted.getByRole("button", { name: "Hang" }).press("Enter");
      await expect(page.getByRole("alert").filter({ hasText: "MDX timeout" })).toBeVisible({
        timeout: 12000,
      });
      await expect(page.locator(".mdx-content")).toContainText("Probe");
      await page.locator('.project-tree-row[data-path="probe.tsx"]').click();
      await expect(page.locator('.project-tree-row.selected[data-path="probe.tsx"]')).toBeInViewport();
      await page.getByRole("button",{name:"预览引用文稿"}).click();
      const modeControl=page.locator('.active-editor-group [aria-label="MDX 运行配置"]');
      await modeControl.waitFor();
      if((await modeControl.innerText()).includes("安全静态预览")){
        await modeControl.click();
        await page.locator('.mdx-mode-popup [data-value=sandbox]').click();
      }
      const preview=page.frameLocator("iframe.mdx-runtime");
      await expect(preview.locator("output")).toHaveText("TSX-42 isolated blocked");
      const code=page.locator('.monaco-source[data-file="probe.tsx"]').getByRole("textbox",{name:"源码编辑器",exact:true});
      await code.press("Control+a");
      await page.keyboard.insertText("export default function Probe(){return <output>Hot buffer</output>}");
      await expect(preview.locator("output")).toHaveText("Hot buffer");
      expect(await fs.readFile(path.join(dir,"probe.tsx"),"utf8")).not.toContain("Hot buffer");
      await code.press("Control+z");
      await app.evaluate(({app})=>app.exit(0));
      console.log("Associated source and unsaved side preview passed");
      console.log("Local TSX, hooks, network/parent/storage isolation and watchdog passed");
      return;
    }
    if (mode === "sample") {
      const edit = page.getByRole("tab", { name: "编辑", exact: true });
      await expect(edit).toBeDisabled();
      await expect(edit).toHaveAttribute("title", /MDX/);
      await expect(page.locator(".mdx-problems strong")).toContainText("16");
      const diagnostics = page.locator(".mdx-problems");
      await expect(diagnostics).not.toContainText(/未支持的模块导入：react|需要原项目运行环境/);
      await expect(diagnostics).toContainText("沙箱交互运行");
      const yaml = page.locator(".mdx-frontmatter");
      const summary = yaml.locator("summary");
      await expect(yaml).toHaveJSProperty("open", false);
      await expect(summary).toContainText("文档属性");
      await expect(summary).not.toContainText("白沙湾交接班");
      await expect(summary.locator(".mdx-property-chip")).toHaveText(["mdx", "javascript", "desktop"]);
      await expect(summary).toContainText("BS-04");
      await summary.click();
      await expect(yaml.locator("dt")).toHaveText(["title", "description", "author", "tags", "station"]);
      await expect(yaml.locator("dd .mdx-property-chip")).toHaveCount(5);
      await yaml.getByRole("button", { name: "原始 YAML" }).click();
      await expect(yaml.locator("pre")).toContainText("author: [白沙湾观测组, 资料复核组]");
      await yaml.getByRole("button", { name: "属性视图" }).click();
      await expect(yaml.locator("dl")).toBeVisible();
      await summary.click();
      await page.locator(".document-view-actions [aria-label='MDX 运行配置']").click();
      const options = page.locator(".mdx-mode-popup");
      await expect(options.locator("[data-state=checked]")).toHaveText("安全静态预览");
      const colors = await options.evaluate((panel) => {
        const root = document.documentElement;
        const previous = root.dataset.appTheme;
        const canvas = document.createElement("canvas").getContext("2d")!;
        try {
          return ["light", "dark", "warm"].map((theme) => {
            root.dataset.appTheme = theme;
            const bg = getComputedStyle(panel).backgroundColor;
            // base.css transitions button colors. Read the settled theme, not the prior frame.
            for (const animation of panel.getAnimations({ subtree: true })) animation.finish();
            const selected = getComputedStyle(panel.querySelector("[data-state=checked]")!);
            const other = getComputedStyle(panel.querySelector("[data-state=unchecked]")!);
            const active = selected.backgroundColor;
            const [alpha, activeAlpha] = [bg, active].map((value) => {
              canvas.clearRect(0, 0, 1, 1);
              canvas.fillStyle = value;
              canvas.fillRect(0, 0, 1, 1);
              return canvas.getImageData(0, 0, 1, 1).data[3] / 255;
            });
            return { theme, bg, alpha, active, activeAlpha, distinct: selected.color !== other.color };
          });
        } finally {
          if (previous === undefined) delete root.dataset.appTheme;
          else root.dataset.appTheme = previous;
        }
      });
      expect(new Set(colors.map((c) => c.bg)).size).toBe(3);
      expect(new Set(colors.map((c) => c.active)).size).toBe(3);
      for (const c of colors) {
        expect(c.alpha).toBe(1);
        expect(c.activeAlpha).toBe(1);
        expect(c.active).not.toBe(c.bg);
        expect(c.distinct).toBe(true);
      }
      await page.keyboard.press("Escape");
      await expect(options).toHaveCount(0);
      console.log("Document properties and theme highlights", colors);
      await wheel(page.locator(".mdx-content"));
      const blocks = page.locator(".mdx-unsupported-block");
      await expect(blocks).toHaveCount(9);
      await expect(page.locator("code.mdx-unsupported-inline")).toHaveCount(7);
      await page.getByRole("tab", { name: "自动计算", exact: true }).press("Enter");
      await page
        .locator(".mdx-content summary")
        .filter({ hasText: "展开查看第二层诊断" })
        .press("Enter");
      await expect(blocks.first()).toBeVisible();
      const positions = await blocks.evaluateAll((items) =>
        items
          .map((el) => {
            const { top, bottom } = el.getBoundingClientRect();
            return { tag: el.tagName, display: getComputedStyle(el).display, top, bottom };
          })
          .filter((r) => r.bottom > r.top),
      );
      expect(positions).toHaveLength(9);
      positions.forEach(({ tag, display, top }, i) => {
        expect(tag).toBe("PRE");
        expect(display).toBe("block");
        if (i) expect(top).toBeGreaterThan(positions[i - 1].bottom);
      });
      await expect(page.locator("code.mdx-unsupported-inline").first()).toHaveCSS("display", "inline");
      const sourceTab = page.getByRole("tab", { name: "源码", exact: true });
      await page.getByRole("tab", { name: "预览", exact: true }).press("ArrowLeft");
      await expect(sourceTab).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(".document-view-actions [aria-label='MDX 运行配置']")).toHaveCount(0);
      await expect(page.locator(".document-view-actions .mdx-insert")).toHaveCount(0);
      await expect(page.locator(".source-toolbar [data-mdx-action]")).toHaveCount(9);
      await expect(page.locator("[data-mdx-action=add]")).toBeDisabled();
      await expect(page.locator("[data-mdx-action=tabs]")).toBeEnabled();
      await wheel(page.locator(".monaco-editor").first(), true);
      await page.getByRole("textbox", { name: "源码编辑器", exact: true }).first().press("Control+Home");
      const lines = page.locator(".monaco-editor .view-lines .view-line");
      const projectToast = page.locator(".toast").filter({ hasText: "工程诊断" });
      await expect(
        lines
          .filter({ hasText: /import\s+Tabs/ })
          .first()
          .getByText("import", { exact: true }),
      ).toBeVisible();
      await expect(projectToast).toHaveCount(0);
      await page.getByRole("tab", { name: "预览", exact: true }).click();
      await page.locator(".mdx-problems button").filter({ hasText: "react" }).first().click();
      // Inspect Monaco's on-screen tokens after the diagnostic brings the ESM block into view.
      await expect
        .poll(() =>
          lines.evaluateAll((elements) => {
            const [imports, exports] = ["import { useState } from 'react'", "export function mean"].map(
              (text) => {
                const line = elements.find((el) =>
                  el.textContent?.replaceAll("\u00a0", " ").includes(text),
                );
                return new Map(
                  Array.from(line?.querySelectorAll("span[class*=mtk]") ?? [], (span) => [
                    span.textContent?.trim(),
                    getComputedStyle(span).color,
                  ]),
                );
              },
            );
            const keyword = imports.get("import");
            return (
              !!keyword &&
              keyword === exports.get("export") &&
              keyword === exports.get("function") &&
              imports.has("useState") &&
              keyword !== imports.get("useState") &&
              imports.has("'react'") &&
              imports.get("'react'") !== imports.get("useState")
            );
          }),
        )
        .toBe(true);
      await expect(
        page.locator(".monaco-editor :is(.squiggly-warning,.squiggly-error,.unicodeHighlight)"),
      ).toHaveCount(0);
      await expect(projectToast).toHaveCount(0);
      await expect(page.locator(".monaco-editor .mdx-hint-line").first()).toBeVisible();
      await expect(page.locator(".monaco-editor .diagnostic-range")).toHaveCount(0);
      console.log("MDX syntax tokens and quiet source diagnostics passed");
      await page.getByRole("button", { name: "切换源码与预览分栏" }).click();
      await expect(page.locator(".document-view-actions [aria-label='MDX 运行配置']")).toHaveCount(1);
      const editor = page.getByRole("textbox", { name: "源码编辑器", exact: true }).first();
      await editor.focus();
      await page.keyboard.press("Control+End");
      await page.locator("[data-mdx-action=details]").click();
      await expect(page.getByText("有未保存的更改", { exact: true })).toHaveCount(1);
      await page.keyboard.press("Control+z");
      await expect(page.getByText("有未保存的更改", { exact: true })).toHaveCount(0);
      await page.getByRole("tab", { name: "预览", exact: true }).click();
      const frame = await run();
      await expect(page.locator(".mdx-frontmatter")).toBeVisible();
      await expect(page.locator(".toast").filter({ hasText: "工程诊断" })).toHaveCount(0);
      await expect(frame.locator("body")).toContainText("共 4 次采样");
      await expectFittedFrame(frame, "tide");
      await wheel(frame.locator("body"), true);
      await expectFittedFrame(frame, "zoom reset");
      await expect(frame.locator("body")).toContainText("峰值时刻为 10:00，第五次读数为 未记录");
      await expect(frame.locator("body")).toContainText("复核标记为 四项齐全");
      await expect(frame.locator("meter")).toHaveAttribute("value", "120");
      await expect(frame.locator("details[open]").filter({ hasText: "LIVE-120" })).toBeVisible();
      const auto = frame.getByRole("tab", { name: "自动计算" });
      await auto.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await auto.press("Enter");
      await expect(auto).toHaveAttribute("aria-selected", "true");
      const listClosed = await expectFittedFrame(frame, "automatic calculation");
      const panel = frame.getByRole("tabpanel").filter({ hasText: "AUTO-04" }).first();
      await expect(panel).toContainText("平均值 120 cm，极差 78 cm");
      await panel.locator("summary").press("Enter");
      await expect(panel.locator("details span")).toHaveCount(4);
      await expect(panel.locator("details")).toContainText("10:00 · 162 cm");
      await expect(panel.locator("details span").last()).toBeVisible();
      expect(await expectFittedFrame(frame, "sample list")).toBeGreaterThan(listClosed);
      await frame.getByRole("button", { name: "下一条" }).evaluate(el=>el.scrollIntoView({block:"center"}));
      await frame.getByRole("button", { name: "下一条" }).press("Enter");
      await expect(frame.locator("output")).toHaveText("08:00 · 126 cm");
      await frame.getByRole("button", { name: "复位" }).press("Enter");
      await expect(frame.locator("output")).toHaveText("06:00 · 84 cm");
      await expect(panel.locator("details span").last()).toBeVisible();
      await expectFittedFrame(frame, "component reset");
      await expect(
        frame.locator(".code-head").filter({ hasText: "mdx" }).getByRole("button", { name: "复制" }),
      ).toHaveCount(1);
      await expect(frame.locator("img:not(.mdx-diagram)")).toHaveCount(2);
      await expect(frame.locator("img.mdx-diagram")).toHaveCount(1);
      await expect
        .poll(() =>
          frame
            .locator("img")
            .evaluateAll((items) => items.every((i) => (i as HTMLImageElement).naturalWidth > 0)),
        )
        .toBeTruthy();
      await frame.getByText("定位签名", { exact: true }).last().press("Enter");
      await expect(frame.locator("details[open]").filter({ hasText: "R-04" })).toHaveCount(1);
      await expect(page.getByText("有未保存的更改", { exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
      await page.locator(".document-view-actions [aria-label='查找']").click();
      await page.getByLabel("查找文字").fill("END-BS04");
      await page.getByLabel("查找文字").press("Enter");
      await expect
        .poll(() => frame.locator("body").evaluate(() => CSS.highlights.get("active")?.size))
        .toBe(1);
      await page.getByLabel("查找文字").press("Escape");
      await sourceTab.click();
      await expect(lines.first()).toBeVisible();
      await expect(projectToast).toHaveCount(0);
      await page.getByRole("button", { name: "切换源码与预览分栏" }).click();
      await expect(page.locator(".source-workspace.split-preview")).toHaveCount(0);
      await editor.focus();
      await page.keyboard.press("Control+End");
      // A single paste is one undo unit. Keep the system clipboard untouched.
      await editor.evaluate((input, text) => {
        const transfer = new DataTransfer();
        transfer.setData("text/plain", text);
        input.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
        );
      }, "\n\n~~~jsx\n<FencedTilde value={1}/>\n~~~\n\n```tsx\n<FencedTicks value={2}/>\n```\n\n全角　`<InlineCode value={3}/>`\n\nimport X from 'lodash'");
      await expect(projectToast).toHaveAttribute("data-level", "error");
      await editor.focus();
      await page.keyboard.press("Control+End");
      await expect(page.locator(".monaco-editor .squiggly-error").first()).toBeVisible();
      await expect(page.locator(".monaco-editor .unicodeHighlight")).toHaveCount(0);
      for (const name of ["FencedTilde", "FencedTicks", "InlineCode"]) {
        const example = lines.filter({ hasText: name });
        await expect(example).toBeVisible();
        expect(
          await example
            .locator('span[class*="mtk"]')
            .evaluateAll(
              (spans, word) => spans.some((s) => s.textContent?.includes(word + "\u00a0value=")),
              name,
            ),
        ).toBe(true);
      }
      await page.keyboard.press("Control+z");
      await expect(lines.filter({ hasText: "lodash" })).toHaveCount(0);
      await expect(projectToast).toHaveCount(0);
      await expect(page.getByText("有未保存的更改", { exact: true })).toHaveCount(0);
      console.log("Interactive MDX fixture, code fences and external module errors passed");
      return;
    }
    if (mode) {
      await expect(page.getByLabel("新建 MDX 文稿")).toHaveCount(mode === "00" ? 1 : 0);
      if (mode === "00") {
        await publish("epub");
        const modules=page.locator('.project-tree-row[data-path="mdx/components/Chart.tsx"]');
        await modules.click();
        await expect(modules).toHaveClass(/selected/);
        await expect(page.locator(".module-outline")).toContainText("Chart");
        await page.locator('.project-tree-row[data-path="markdown/001.md"]').first().click();
        await page.getByRole("tab",{name:"预览",exact:true}).click();
        await publish("pdf");
        const windowCount = app.windows().length;
        const chapterLink = page.getByRole("link", { name: "Go to chapter" });
        const returnLink = page.getByRole("link", { name: "Return to 001" });
        const fragmentSource = page.locator(".monaco-source[data-file='markdown/_preparation.mdx']");
        const editor = fragmentSource.getByRole("textbox", { name: "源码编辑器", exact: true });
        const dirty = page.getByText("有未保存的更改", { exact: true });
        await chapterLink.click();
        await expect(page.locator(".document-title")).toContainText("chapter.mdx");
        await expect(page.locator(".mdx-content")).toContainText("Read me");
        await page.locator(".mdx-inclusion").click();
        await expect(fragmentSource).toBeVisible();
        await expect(page.locator('.project-tree-row.selected[data-path="markdown/_preparation.mdx"]')).toBeInViewport();
        await expect(fragmentSource.locator(".view-lines")).toContainText("Read me");
        await editor.press("Control+End");
        await page.keyboard.insertText("-draft");
        await expect(dirty).toHaveCount(1);
        await page.locator('.project-tree-row[data-path="markdown/chapter.mdx"]').first().click();
        await page.getByRole("tab", { name: "预览", exact: true }).click();
        await expect(page.locator(".mdx-content")).toContainText("Read me-draft");
        await returnLink.click();
        await expect(page.locator(".document-title")).toContainText("001.md");
        await expect(page.locator('.reading-preview [data-fragment="h-返回位置"]')).toBeInViewport();
        await page.getByRole("tab", { name: "阅读", exact: true }).click();
        await chapterLink.click();
        const reader = page.locator(".document-reader");
        await expect(reader.locator(".mdx-content")).toContainText("Read me", { timeout: 10000 });
        await expect(reader.locator(".mdx-frontmatter")).toHaveCount(0);
        await wheel(reader.locator(".mdx-content"));
        await returnLink.click();
        const anchor = reader.locator('[data-source-path="markdown/001.md"] [data-fragment="h-返回位置"]');
        await expect(anchor).toBeInViewport();
        await chapterLink.click();
        await expect(reader.locator(".mdx-content")).toContainText("Read me");
        const frame = await run();
        await expect(frame.locator("body")).toContainText("Read me-draft");
        await expect(reader.locator(".mdx-frontmatter")).toHaveCount(0);
        await frame.getByRole("link", { name: "Return to 001" }).press("Enter");
        await expect(anchor).toBeInViewport();
        await chapterLink.click();
        await frame.locator("button.source").first().press("Enter");
        await expect(fragmentSource).toBeVisible();
        await expect(fragmentSource.locator(".view-lines")).toContainText("Read me-draft");
        await expect(dirty).toHaveCount(1);
        expect(readMdkTextFile(target, "markdown/_preparation.mdx").content).toBe("Read me");
        await editor.press("Control+a");
        await page.keyboard.insertText("Read me");
        await expect(dirty).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "源码", exact: true })).toHaveAttribute("aria-selected", "true");
        const denied = await page.evaluate(() =>
          window.mardikor!.openDocumentWindow({ path: "markdown/chapter.mdx" }).then(() => false, () => true),
        );
        expect(denied).toBe(true);
        expect(app.windows()).toHaveLength(windowCount);
        expect(errors).toEqual([]);
      }
      console.log("MDK", mode, "passed");
      return;
    }
    const preview = page.locator(".mdx-content").first();
    await preview.waitFor();
    await expect(page.locator(".source-workspace.split-preview")).toBeVisible();
    await expect(page.getByRole("tab", { name: "编辑", exact: true })).toBeDisabled();
    await expect(preview).toContainText("Ready");
    const fragmentWindow = await openChild(page.locator(".mdx-inclusion").first());
    await expect(fragmentWindow.getByRole("tab", { name: "源码", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(fragmentWindow.locator(".view-lines").first()).toContainText("Ready");
    await fragmentWindow.close();
    await expect(preview).toContainText("Ready");
    const command = (id: string) => page.locator("[data-mdx-action=" + id + "]");
    const sourceBox = page.getByRole("textbox", { name: "源码编辑器", exact: true }).first();
    const undoAction = async () => {
      await sourceBox.press("Control+z");
      await expect(page.getByText("有未保存的更改", { exact: true })).toHaveCount(0);
      await expect(command("tabs")).toBeEnabled();
    };
    const chooseLine = async (word: string) => {
      await sourceBox.press("Control+Home");
      const line = content.split(/\r?\n/).findIndex((text) => text.includes(word));
      expect(line).toBeGreaterThan(0);
      for (let i = 0; i < line; i++) await page.keyboard.press("ArrowDown");
    };
    await sourceBox.press("Control+End");
    await command("tabs").click();
    await expect(preview.getByRole("tablist")).toHaveCount(2);
    await undoAction();
    await command("include").click();
    const include = page.locator('input[aria-label="引用文稿"]');
    await include.fill("./_preparation.mdx");
    await include.press("Enter");
    await expect(preview.locator(".mdx-inclusion")).toHaveCount(2);
    await undoAction();
    for (const action of ["add", "rename", "later", "earlier", "remove", "default"]) {
      await chooseLine(["earlier", "default"].includes(action) ? "⌘S" : "Ctrl+S");
      await expect(command(action)).toBeEnabled();
      if (action === "later") await expect(command("earlier")).toBeDisabled();
      await command(action).click();
      if (action === "rename") {
        const label = page.locator('input[aria-label="重命名标签"]');
        await label.fill("Win32");
        await label.press("Enter");
        await expect(preview.getByRole("tab", { name: "Win32" })).toHaveCount(1);
      }
      if (action === "add" || action === "remove")
        await expect(preview.getByRole("tab")).toHaveCount(action === "add" ? 3 : 1);
      if (action === "earlier" || action === "later")
        await expect(preview.getByRole("tab").first()).toHaveText("macOS");
      if (action === "default")
        await expect(page.locator(".view-lines").first()).toContainText('defaultValue="mac"');
      await undoAction();
    }
    const running = await run();
    const sandboxChild = await openChild(running.locator("button.source").first());
    await expect(sandboxChild.locator(".monaco-source[data-file='_preparation.mdx']")).toBeVisible();
    await sandboxChild.close();
    const iframe = await page.locator("iframe.mdx-runtime").elementHandle();
    await page.evaluate(() => {
      const stage = document.querySelector(".mdx-stage")!;
      const observer = new MutationObserver(() => {
        if (stage.querySelector(".mdx-progress.compact")) stage.setAttribute("data-compact", "yes");
        if (!stage.querySelector('iframe[data-shown="true"]') || stage.querySelector(".mdx-problems"))
          stage.setAttribute("data-lost", "yes");
      });
      observer.observe(stage, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-shown"],
      });
    });
    await sourceBox.press("Control+End");
    await sourceBox.evaluate((input) => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "\n\nRecompiled");
      input.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
    });
    await expect(running.locator("body")).toContainText("Recompiled");
    await expect(page.locator(".mdx-stage")).toHaveAttribute("data-compact", "yes");
    await undoAction();
    await expect(running.locator("body")).not.toContainText("Recompiled");
    expect(await iframe?.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.locator(".mdx-stage[data-lost]")).toHaveCount(0);
    await page.locator(".document-view-actions .mdx-mode").click();
    await page.locator(".mdx-mode-popup [data-value=static]").click();
    await expect(preview).toContainText("Ready");
    console.log("Nine MDX toolbar actions, fragment windows and continuous rendering passed");
    await fs.writeFile(path.join(dir, "_preparation.mdx"), "Reloaded");
    await expect(preview).toContainText("Reloaded", { timeout: 10000 });
    await expect(preview.getByRole("tab", { name: "Windows" })).toHaveAttribute("aria-selected", "true");
    await preview.getByRole("tab", { name: "macOS" }).click();
    await expect(preview.getByRole("tabpanel")).toContainText("⌘S");
    await preview.locator("summary").click();
    await expect(preview.locator("details[open]")).toHaveCount(1);
    const editor = page.getByRole("textbox", { name: "源码编辑器", exact: true }).first();
    await editor.focus();
    await page.keyboard.press("Control+End");
    const stamp = await preview.elementHandle();
    await page.keyboard.insertText("<Broken>");
    await expect(page.locator(".mdx-page .mdx-problems")).toContainText("旧预览（源码存在语法错误）");
    await expect(page.locator("[data-mdx-action=details]")).toBeDisabled();
    await expect(page.locator(".monaco-editor .squiggly-error").first()).toBeVisible();
    await expect(page.locator(".toast[data-level=error]")).toContainText("工程诊断");
    await expect(preview.getByRole("tabpanel")).toContainText("⌘S");
    await page.keyboard.press("Control+z");
    await expect(page.locator(".mdx-page .mdx-problems")).toHaveCount(0);
    await expect(page.locator(".document-title")).not.toContainText("未保存");
    await expect(preview.locator("details[open]")).toHaveCount(1);
    expect(await stamp?.evaluate((e) => e.isConnected)).toBe(true);
    await page.locator("[data-mdx-action=details]").click();
    await expect(preview.locator("details")).toHaveCount(2);
    await page.keyboard.press("Control+z");
    await expect(preview.locator("details")).toHaveCount(1);
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("\n\nextra");
    await expect(preview).toContainText("extra");
    await page.locator(".document-topbar").getByRole("button", { name: /保存/ }).click();
    await expect.poll(() => fs.readFile(file, "utf8")).toBe(source + "\n\nextra");
    await expect(preview.locator("details[open]")).toHaveCount(1);
    await expect(preview.getByRole("tabpanel")).toContainText("⌘S");
    await editor.focus();
    await page.keyboard.press("Control+f");
    await page.getByLabel("查找设置").click();
    await page.getByLabel("全部文档", { exact: true }).check();
    await page.getByLabel("查找设置").click();
    await page.getByLabel("查找文字").fill("Reloaded");
    await page.getByLabel("查找文字").press("Enter");
    await expect(page.locator(".monaco-source[data-file='_preparation.mdx']")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => CSS.highlights.get("mardikor-document-find")?.size))
      .toBeGreaterThan(0);
    await page.getByLabel("查找文字").press("Escape");
    // The outgoing preview also contains the included text. Wait for Monaco
    // to switch models before sending any keystrokes to the fragment.
    await expect(page.locator(".monaco-editor .view-lines").first()).toHaveText("Reloaded");
    await expect(page.locator(".mdx-inclusion")).toHaveCount(0);
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" plus");
    await expect(page.locator(".mdx-content")).toContainText("Reloaded plus");
    await page.keyboard.press("Control+s");
    await expect
      .poll(() => fs.readFile(path.join(dir, "_preparation.mdx"), "utf8"))
      .toBe("Reloaded plus");
    await publish("pdf");
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.locator(".source-pane").evaluate((el) => {
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xc/yWQAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      );
      transfer.items.add(new File([bytes], "sample.png", { type: "image/png" }));
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
    });
    await expect
      .poll(() => fs.readFile(path.join(dir, "_preparation.mdx"), "utf8"))
      .toContain("resources/image/");
    await expect(preview.locator("img")).toHaveCount(1);
    expect(errors).toEqual([]);
    console.log(
      "MDX external open, split, tabs, disclosure, undo, mixed line endings and fragment save passed",
    );
  } catch (e) {
    console.log(
      errors,
      (await page.locator(".mdx-problems").allTextContents()).map((s) => s.slice(0, 260)),
      (await page.locator("body").innerText()).slice(-320),
    );
    console.log(String(e).slice(0, 900));
    await app.evaluate(({ app }) => app.exit(1)).catch(() => {});
    throw e;
  } finally {
    if (app.process().exitCode === null) await app.close();
  }
}
await check(path.join(sample, "静态对照.mdx"), "layout");
const plain = path.join(dir, "plain.md");
await fs.writeFile(plain, "# Plain\n\n[Open chapter](./chapter.mdx#h-目标)\n\nEnd");
await fs.writeFile(
  path.join(dir, "chapter.mdx"),
  "# 开头\n\n" + "line\n\n".repeat(48) + "## 目标\n\n[Back to top](#h-开头)\n\n" + "line\n\n".repeat(20),
);
await check(plain, "plain");
await check(file);
let requests = 0;
const server = createServer((_, res) => {
  requests++;
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end("unexpected");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/probe";
  const probe = path.join(dir, "probe.mdx");
  await fs.writeFile(
    probe,
    "---\n- raw-only\n---\n\nimport Probe from './probe.tsx'\n\n# Probe\n\n<Probe />\n\n~~~mermaid\ninvalid-diagram\n~~~",
  );
  await fs.writeFile(path.join(dir, "answer.ts"), "export const answer:number=42");
  await fs.writeFile(
    path.join(dir, "probe.tsx"),
    [
      'import {useState,useMemo,useEffect} from "react"',
      'import {answer} from "./answer.ts"',
      "export default function Probe(){",
      ' const [status,setStatus]=useState<string>("pending")',
      " const [bad,setBad]=useState(false)",
      ' if(bad)throw Error("Component failure")',
      " const value=useMemo(()=>answer,[])",
      " useEffect(()=>{fetch(" +
        JSON.stringify(url) +
        ').then(()=>setStatus("network"),()=>setStatus("blocked"))},[])',
      ' const safe=!window.mardikor && !window.document && !window.parent && !window.localStorage && typeof process==="undefined"',
      ' return <div aria-label="card" style={{display:"grid",gridTemplateColumns:"repeat(2, 1fr)",gap:8,padding:12,backgroundColor:"#e8f0ff",fontWeight:600,position:"fixed",color:"expression(1)",backgroundImage:"url(' +
        url +
        ')"}}>',
      ' <svg viewBox="0 0 32 32" width={32} height={32} onLoad={()=>{}}><title>Gauge</title>',
      ' <g><circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth={2} onClick={()=>{}} /></g>',
      ' <path d="M1 2L11 22L21 8Z" fill="#2563eb" stroke="url(' + url + ')" href="' + url + '" />',
      ' <foreignObject><div>unsafe</div></foreignObject><script>unsafe</script><use href="' +
        url +
        '"/><a href="' +
        url +
        '"><text>unsafe</text></a></svg>',
      ' <output>TSX-{value} {safe?"isolated":"leak"} {status}</output><button onClick={()=>setBad(true)}>Throw</button><button onClick={()=>{while(true){}}}>Hang</button></div>',
      "}",
    ].join("\n"),
  );
  await check(probe, "probe");
  expect(requests).toBe(0);
} finally {
  server.close();
}
await check(demo, "sample");
for (const mode of ["00", "01", "02"]) {
  const archive = path.join(dir, mode + ".mdk");
  createMdkProject(archive, mode);
  if (mode === "00") {
    const result = addMdkEntry(archive, "chapter.mdx");
    createTextFile(archive, "markdown/_preparation.mdx", "Read me");
    createTextFile(archive,"mdx/components/Chart.tsx","export function Chart(){return <b>Chart</b>}");
    createTextFile(archive,"mdx/lib/tool.ts","export const answer=42");
    saveMdkEntry(
      archive,
      result.contents.entries[0].id,
      "# First\n\n[Go to chapter](./chapter.mdx)\n\n" + "Example line\n\n".repeat(40) + "## 返回位置\n",
    );
    saveMdkEntry(
      archive,
      result.contents.entries[1].id,
      "---\ntitle: Reader example\n---\n\n" +
        content +
        "\n\n[Return to 001](./001.md#h-返回位置)\n",
    );
    const manifest = readMdkTextFile(archive, "mdk.toml").content;
    saveMdkTextFile(
      archive,
      "mdk.toml",
      manifest + '\n[metadata]\ntitle="Sample"\nlanguage="zh-CN"\nidentifier="urn:example:mdx"\n',
    );
    const cli = path.resolve("build-output/cli/package/bin/mardikor.cjs");
    const command = (...args: string[]) =>
      execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    const unpacked = path.join(dir, "unpacked"),
      packed = path.join(dir, "packed.mdk");
    command("unpack", archive, unpacked);
    command("pack", packed, unpacked);
    expect(JSON.parse(command("validate", packed, "--json")).valid).toBeTruthy();
    expect(command("list", packed)).toContain("chapter.mdx");
    expect(command("read", packed, result.contents.entries[1].id)).toContain("<Preparation />");
    expect(spawnSync(process.execPath, [cli, "clean", packed, "markdown/chapter.mdx"]).status).not.toBe(
      0,
    );
    console.log("CLI pack, unpack, validate, list, read and clean guard passed");
  }
  await check(archive, mode);
}
