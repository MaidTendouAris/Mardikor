import { _electron as electron, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import { openMdkProject, readMdkTextFile, setMdkMode, writeImportedMdk } from "../electron/mdk";

const base = path.resolve(".test-artifacts/source-text");
await fs.mkdir(base, { recursive: true });
const root = await fs.mkdtemp(path.join(base, "run-"));
const archive = path.join(root, "source-files.mdk");
const standalone = path.join(root, "standalone.html");
const profile = path.join(root, "profile");
const state = new AppState(profile);
state.preferences({ ...state.preferences(), language: "zh-CN", autosave: false });
const env = { ...process.env, MARDIKOR_HEADLESS: "offscreen", MARDIKOR_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

const title = "markdown/start.md";
const textFile = "resources/other/许可证.txt";
const htmlFile = "resources/other/page.html";
const noExtension = "resources/other/NOTICE";
const legacyFile = "resources/other/旧编码.txt";
const binaryFile = "resources/image/pixel.png";
const sourceText = "\ufeff许可证\r\n第二行\r\n";
const sourceHtml = "<!doctype html>\n<script>document.title='should not execute'</script>\n<h1>HTML 源码</h1>\n";
const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("旧编码内容", "utf16le")]);
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1cAAAAASUVORK5CYII=", "base64");
const links = [["许可文本", textFile], ["HTML 附件", htmlFile], ["无后缀文本", noExtension], ["旧编码文件", legacyFile], ["图片附件", binaryFile]]
  .map(([label, file]) => "[" + label + "](../" + file + ")").join("\n\n");
writeImportedMdk(archive, [
  { path: title, content: "# 文本附件\n\n" + links },
  { path: "markdown/split.md", content: "# 第一节\n\n第一段。\n\n# 第二节\n\n第二段。" },
], new Map([
  [textFile, Buffer.from(sourceText)], [htmlFile, Buffer.from(sourceHtml)],
  [noExtension, Buffer.from("extensionless content")], [legacyFile, utf16], [binaryFile, bytes],
]));
setMdkMode(archive, "01");
await fs.writeFile(standalone, sourceHtml);

const launch = (file: string) => electron.launch({ args: [".", file], env, timeout: 30000 });
const save = (page: Page) => page.locator(".document-topbar").getByRole("button", { name: "保存", exact: true }).click();
async function openSource(page: Page, target: string) {
  await expect(page.locator(".document-title")).toContainText(target);
  await expect(page.getByRole("tab", { name: "源码", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".monaco-source[data-file=" + JSON.stringify(target) + "]")).toBeVisible();
  await expect(page.locator(".source-toolbar")).toHaveCount(0);
}
async function append(page: Page, value: string) {
  await page.getByRole("textbox", { name: "源码编辑器", exact: true }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(value);
}
const app = await launch(archive);
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const preview = async () => {
    await page.getByRole("tab", { name: "文稿目录", exact: true }).click();
    const path = page.locator('.project-tree-row[data-path="' + title + '"]');
    await path.click();
    await page.getByRole("tab", { name: "预览", exact: true }).click();
  };
  const follow = (name: string) => page.getByRole("link", { name, exact: true }).click();

  await page.getByRole("tab", { name: "预览", exact: true }).click();
  await follow("许可文本");
  await openSource(page, textFile);
  await expect(page.getByRole("tab", { name: "整体目录", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('.project-tree-row[data-path="' + textFile + '"]')).toHaveClass(/selected/);
  await append(page, "新增许可");
  await save(page);
  await expect.poll(() => readMdkTextFile(archive, textFile).content).toBe(sourceText + "新增许可");

  await preview();
  await follow("HTML 附件");
  await openSource(page, htmlFile);
  await expect(page.locator(".monaco-source .view-lines")).toContainText("<h1>HTML");
  await expect(page.locator(".monaco-source .view-lines span[class^='mtk']").first()).toBeVisible();
  expect(await page.title()).not.toBe("should not execute");
  await append(page, "<!-- 保存 HTML -->");
  await save(page);
  await expect.poll(() => readMdkTextFile(archive, htmlFile).content).toBe(sourceHtml + "<!-- 保存 HTML -->");

  await preview();
  await follow("无后缀文本");
  await openSource(page, noExtension);
  await expect(page.locator(".monaco-source .view-lines")).toContainText("extensionless content");
  expect(app.windows()).toHaveLength(1);

  await preview();
  await follow("旧编码文件");
  await openSource(page, legacyFile);
  const lines = page.locator(".monaco-source .view-lines");
  await expect(lines).toContainText("旧编码内容");
  await append(page, "不应写入");
  await expect(lines).not.toContainText("不应写入");
  await page.getByRole("button", { name: "消息中心", exact: true }).click();
  const center = page.getByRole("dialog", { name: "消息中心", exact: true });
  await expect(center).toContainText("UTF-16LE");
  await expect(center).toContainText("当前文件为只读");
  await expect(center).toContainText("第三方编辑器");
  await center.getByRole("button", { name: "关闭消息中心", exact: true }).click();

  await preview();
  const opened = app.waitForEvent("window");
  await follow("图片附件");
  const imageWindow = await opened;
  await expect(imageWindow.getByText("pixel.png", { exact: true }).first()).toBeVisible();
  expect(app.windows()).toHaveLength(2);
} finally {
  await app.close();
}
const reopened = await launch(archive);
try {
  const page = await reopened.firstWindow();
  await page.getByRole("tab", { name: "预览", exact: true }).click();
  await page.getByRole("link", { name: "HTML 附件", exact: true }).click();
  await openSource(page, htmlFile);
  await expect(page.locator(".monaco-source .view-lines")).toContainText("保存 HTML");
  await page.getByRole("tab", { name: "文稿目录", exact: true }).click();
  await page.locator('.project-tree-row[data-path="markdown/split.md"]')
    .getByRole("button", { name: /操作/ }).click();
  await page.getByRole("menuitem", { name: "按标题拆分", exact: true }).click();
  await page.getByRole("button", { name: "保存并拆分", exact: true }).click();
  await expect.poll(() => openMdkProject(archive).files.some(({ path }) => path === "markdown/split-2.md")).toBe(true);
} finally {
  await reopened.close();
}
const textApp = await launch(standalone);
try {
  const page = await textApp.firstWindow();
  await openSource(page, "standalone.html");
  await append(page, "<!-- 独立文件 -->");
  await save(page);
  await expect.poll(() => fs.readFile(standalone, "utf8")).toBe(sourceHtml + "<!-- 独立文件 -->");
} finally {
  await textApp.close();
}
console.log("UTF-8 attachments edit and save in Monaco; encoding warnings, binary viewer, reopen, and standalone HTML passed");
