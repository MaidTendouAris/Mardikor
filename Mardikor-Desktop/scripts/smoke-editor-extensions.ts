import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { selectOption } from "./select-option.mjs";
import { allMarkdownFeatures } from "../shared/markdown-features";
import { cleanMarkdown } from "../shared/markdown-review";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";

const root = path.resolve(".test-artifacts/markdown-extensions");
const run = await fs.mkdtemp(path.join(root, "editor-"));
const file = path.join(run, "review.mdk");
await fs.copyFile(path.join(root, "all.mdk"), file);
const internal = "markdown/review.md";
const read = () => mdk.readMdkTextFile(file, internal).content;
const sample = read()
  .trimEnd()
  .replace(/\r\n|\n/g, "\r\n");
const first = "## 第一节\r\n\r\n添加批注的 e\u0301 文本 📝\r\n\r\n";
const second = "## 第二节\r\n\r\n可另行修改的段落";
const joined = `${sample}\r\n\r\n${first}${second}`;
mdk.saveMdkTextFile(file, internal, joined);
const profile = path.join(run, "profile");
new AppState(profile).preferences({
  language: "zh-CN",
  autosave: false,
  autosaveInterval: 30,
  directorySyncThreshold: 200,
});
const env = {
  ...process.env,
  MARDIKOR_USER_DATA: profile,
  MARDIKOR_HEADLESS: "offscreen",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
async function launch() {
  const app = await electron.launch({ args: [".", file], env, timeout: 30000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await expect(page.locator(".document-title")).toContainText(internal);
  return { app, page };
}
const { app, page } = await launch();
let edited: string;
try {
  await page.getByRole("tab", { name: "预览", exact: true }).click();
  await expect(page.locator(".mdk-mermaid-figure img")).toBeVisible();
  await expect(page.locator("math")).toBeVisible();
  await page.getByRole("tab", { name: "源码", exact: true }).click();
  const sourceTools = page
    .locator(".source-toolbar")
    .getByRole("region", { name: "Markdown 扩展", exact: true })
    .getByRole("button", { name: "查看和启用扩展", exact: true });
  await expect(sourceTools).toBeVisible();
  await sourceTools.click();
  await expect(
    page.getByRole("dialog", { name: "Markdown 扩展声明", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sourceTools).toHaveAttribute("aria-expanded", "false");
  const source = page.getByRole("textbox", { name: "源码编辑器", exact: true });
  await source.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "审阅批注", exact: true }).click({ delay: 130 });
  await page.getByRole("textbox", { name: "添加审阅批注", exact: true }).fill("源码右键批注");
  await page.getByRole("dialog").getByRole("button", { name: "确定", exact: true }).click();
  const sourceLines = page.locator(".monaco-source .view-lines");
  await expect(sourceLines).toContainText("{>>源码右键批注<<}");
  await source.focus();
  await page.keyboard.press("Control+z");
  await expect(sourceLines).not.toContainText("源码右键批注");
  await page.getByRole("tab", { name: "编辑", exact: true }).click();
  const ribbon = page.getByRole("toolbar", { name: "正文格式", exact: true });
  const extensionArea = ribbon.getByRole("region", { name: "Markdown 扩展", exact: true });
  const extensionTool = extensionArea.getByRole("button", {
    name: "查看和启用扩展",
    exact: true,
  });
  await expect(extensionArea.getByRole("button")).toHaveCount(12);
  await expect(extensionArea.getByRole("button", { name: "审阅批注", exact: true })).toHaveCount(0);
  const wide = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 800));
  const scrollbox = page.locator(".rich-toolbar-container");
  await expect.poll(() => scrollbox.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  await expect.poll(() => ribbon.evaluate((element) => {
    const tops = [...element.querySelectorAll(":scope > section")].map((group) => group.getBoundingClientRect().top);
    return Math.max(...tops) - Math.min(...tops);
  })).toBeLessThan(2);
  await scrollbox.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => scrollbox.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await app.evaluate(({ BrowserWindow }, [width, height]) =>
    BrowserWindow.getAllWindows()[0].setSize(width, height), wide);
  const tableTool = ribbon.getByRole("button", {
    name: "表格工具",
    exact: true,
  });
  const canvas = page.locator(".document-canvas");
  await expect(extensionTool).toBeVisible();
  await expect(tableTool).toBeVisible();
  const canvasVerticalBounds = async () => {
    const bounds = await canvas.boundingBox();
    return bounds && [bounds.y, bounds.height];
  };
  const originalCanvas = await canvasVerticalBounds();
  await extensionTool.press("Enter");
  const settings = page.getByRole("dialog", {
    name: "Markdown 扩展声明",
    exact: true,
  });
  await expect(settings).toBeVisible();
  await expect.poll(canvasVerticalBounds).toEqual(originalCanvas);
  await settings
    .getByRole("button", { name: "关闭", exact: true })
    .press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(extensionTool).toBeFocused();
  await extensionTool.click();
  await expect(settings).toBeVisible();
  await tableTool.click();
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("toolbar", { name: "表格工具", exact: true }),
  ).toBeVisible();
  await tableTool.click();
  await expect(
    page.getByRole("toolbar", { name: "表格工具", exact: true }),
  ).toHaveCount(0);
  const body = page.locator(".document-body[contenteditable=true]");
  await expect(body.locator(".mdk-review-comment")).toContainText(
    "是否注明基准面",
  );
  const paragraph = body.getByText("添加批注的 é 文本 📝", { exact: true });
  await paragraph.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await paragraph.click({ button: "right", position: { x: 8, y: 8 } });
  await page.getByRole("menuitem", { name: "审阅批注", exact: true }).click();
  await page
    .getByRole("textbox", { name: "添加审阅批注" })
    .fill("请核对这段。");
  await page.getByRole("dialog").getByRole("button", { name: "确定" }).click();
  await expect(body.locator(".mdk-review-comment")).toHaveCount(2);
  const move = page.getByRole("button", {
    name: "移动章节：第一节",
    exact: true,
  });
  await move.click();
  await page.getByRole("menuitem", { name: "下移一节", exact: true }).click();
  await expect(body.locator("h2")).toHaveText(["第二节", "第一节"]);
  await body.focus();
  await page.keyboard.press("Control+z");
  await expect(body.locator("h2")).toHaveText(["第一节", "第二节"]);
  const other = body.getByText("可另行修改的段落", { exact: true });
  await other.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("已改");
  await expect(other).toHaveCount(0);
  await expect(
    body.getByText("可另行修改的段落已改", { exact: true }),
  ).toBeVisible();
  await page
    .locator(".document-topbar")
    .getByRole("button", { name: /保存/ })
    .click();
  await expect
    .poll(read)
    .toBe(
      joined
        .replace(
          "添加批注的 é 文本 📝",
          "{==添加批注的 é 文本 📝==}{>>请核对这段。<<}",
        )
        .replace(second, second + "已改"),
    );
  edited = read();
  for (const [choice, label] of [
    ["suggested", "采用建议稿"],
    ["original", "保留原稿"],
  ] as const) {
    const target = path.join(run, `clean-${choice}.md`);
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: target,
      });
    }, target);
    await extensionArea.getByRole("button", { name: "导出干净 Markdown", exact: true }).click();
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect
      .poll(() => fs.readFile(target, "utf8").catch(() => ""))
      .toBe(cleanMarkdown(edited, allMarkdownFeatures, choice));
    expect(read()).toBe(edited);
  }
  await extensionArea.getByRole("button", { name: "审阅意见与修订", exact: true }).click();
  const review = page.getByRole("dialog", {
    name: "审阅意见与修订",
    exact: true,
  });
  await expect(review).toBeVisible();
  await expect.poll(canvasVerticalBounds).toEqual(originalCanvas);
  await review.getByRole("button", { name: "接受", exact: true }).click();
  await body.focus();
  await page.keyboard.press("Control+z");
  await expect(body.locator(".mdk-review-replacement")).toContainText("五天");
  console.log(
    "visual review, outline move, undo, exact CRLF and no final newline saved",
  );
} finally {
  await page.evaluate(() => window.mardikor?.setDirty(false));
  await app.close();
}
const reopened = await launch();
try {
  await reopened.page.getByRole("tab", { name: "预览", exact: true }).click();
  await expect(
    reopened.page
      .locator(".mdk-review-comment")
      .filter({ hasText: "请核对这段。" }),
  ).toBeVisible();
  expect(read()).toBe(edited);
  await reopened.page.getByRole("tab", { name: "阅读", exact: true }).click();
  await selectOption(
    reopened.page,
    reopened.page.getByRole("combobox", { name: "阅读文稿", exact: true }),
    "node-2",
  );
  await reopened.page
    .locator(
      'article[data-entry-id="node-2"] a[data-mdk-link="review.md#survey"]',
    )
    .click();
  await expect(
    reopened.page.locator(
      'article[data-entry-id="node-1"] [data-author-fragment="survey"]',
    ),
  ).toBeVisible();
  console.log(
    "saved project reopened, clean exports match source projection, and the reader resolves a cross-document explicit heading link",
  );
} finally {
  await reopened.app.close();
}

const markdownFile = path.join(run, "standalone-review.md");
const standaloneSource =
  sample +
  "\r\n\r\n:::warning\r\n旧提示容器。\r\n:::\r\n\r\n独立文稿可编辑段落";
await fs.writeFile(markdownFile, standaloneSource, "utf8");
async function launchStandalone() {
  const app = await electron.launch({
    args: [".", markdownFile],
    env: { ...env, MARDIKOR_USER_DATA: path.join(run, "standalone-profile") },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => console.error(error));
  await expect(page.locator(".document-title")).toContainText(
    "standalone-review.md",
  );
  return { app, page };
}
new AppState(path.join(run, "standalone-profile")).preferences({
  language: "zh-CN",
  autosave: false,
  autosaveInterval: 30,
  directorySyncThreshold: 200,
});
const standalone = await launchStandalone();
const standaloneEdited = standaloneSource + "已改";
try {
  await standalone.page
    .getByRole("tab", { name: "编辑", exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
  const other = standalone.page
    .locator(".document-body")
    .getByText("独立文稿可编辑段落", { exact: true });
  await other.click();
  await standalone.page.keyboard.press("End");
  await standalone.page.keyboard.insertText("已改");
  await standalone.page
    .locator(".document-topbar")
    .getByRole("button", { name: /保存/ })
    .click();
  await expect
    .poll(() => fs.readFile(markdownFile, "utf8"))
    .toBe(standaloneEdited);
} catch (error) {
  console.error(
    (await standalone.page.locator("body").innerText()).slice(0, 3000),
  );
  throw error;
} finally {
  await standalone.page
    .evaluate(() => window.mardikor?.setDirty(false))
    .catch(() => {});
  await standalone.app.close();
}
const standaloneReopened = await launchStandalone();
try {
  await standaloneReopened.page
    .getByRole("tab", { name: "预览", exact: true })
    .click();
  await expect(
    standaloneReopened.page.locator(".mdk-review-comment"),
  ).toContainText("是否注明基准面");
  await expect(standaloneReopened.page.locator(".mdk-warning")).toContainText(
    "旧提示容器",
  );
  await expect(
    standaloneReopened.page.locator(".mdk-mermaid-figure img"),
  ).toBeVisible();
  await expect(standaloneReopened.page.locator("math")).toBeVisible();
  expect(await fs.readFile(markdownFile, "utf8")).toBe(standaloneEdited);
  console.log(
    "standalone Markdown preserves CRLF, review source and legacy containers across edit, save and reopen",
  );
} finally {
  await standaloneReopened.app.close();
}
