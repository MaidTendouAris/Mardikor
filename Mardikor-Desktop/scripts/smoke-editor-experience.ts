import { _electron as electron, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";
import { markdownFeatures } from "../shared/markdown-features";

const root = path.resolve(".test-artifacts");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "editor-experience-"));
const file = path.join(run, "editor.mdk");
const profile = path.join(run, "profile");
const first = "markdown/001.md";
const second = "markdown/second.md";
const eol = "\r\n";
const initial = [
  "# 第一篇",
  "__重复__ 正文。",
  "__重复__ 正文。",
  "等待自动保存时继续编辑。",
].join(eol + eol);
const secondText = [
  "# 第二篇",
  "脚注测试。",
  "提示测试。",
  "公式测试。",
  "链接测试。",
  "图表测试。",
  "术语测试。",
  "高亮测试。",
].join(eol + eol);
mdk.createMdkProject(file, "01");
mdk.addMdkEntry(file, "second.md");
mdk.saveMdkTextFile(file, first, initial);
mdk.saveMdkTextFile(file, second, secondText);
const state = new AppState(profile);
expect(state.preferences().resumePromptSeconds).toBe(60);
state.preferences({
  ...state.preferences(),
  language: "zh-CN",
  autosave: true,
  autosaveInterval: 5,
  autoCheckUpdates: false,
});
state.windowSize({ width: 1480, height: 920, maximized: false });
const env = {
  ...process.env,
  MARDIKOR_USER_DATA: profile,
  MARDIKOR_HEADLESS: "offscreen",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const read = (document: string) => mdk.readMdkTextFile(file, document).content;
const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const resume = (page: Page) => button(page, "从上次关闭的位置开始");
const chooseDocument = (page: Page, document: string) =>
  page.locator(`.project-tree-row[data-path="${document}"]`).click();
const assertView = (page: Page, name: string) =>
  expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
const accept = (page: Page) =>
  page
    .getByRole("dialog")
    .getByRole("button", { name: "确定", exact: true })
    .click();
const selection = (page: Page) =>
  page.evaluate(() => {
    const selection = window.getSelection();
    return {
      text: selection?.anchorNode?.textContent,
      offset: selection?.anchorOffset,
      collapsed: selection?.isCollapsed,
    };
  });
async function session(use: (page: Page) => Promise<void>) {
  const app = await electron.launch({ args: [".", file], env, timeout: 30000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  try {
    await expect(page.locator(".document-title")).toContainText(first);
    await use(page);
  } catch (error) {
    console.error(
      await page.locator(".toast").allTextContents(),
      await page.locator(".document-body").allTextContents(),
    );
    throw error;
  } finally {
    await page.evaluate(() => window.mardikor?.setDirty(false)).catch(() => {});
    await app.close();
  }
}

await session(async (page) => {
  await tab(page, "编辑").click();
  const document = page.locator(".document-body[contenteditable=true]");
  const paragraphs = document.locator("p").filter({ hasText: /重复.*正文。/ });
  await paragraphs.nth(1).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => selection(page))
    .toMatchObject({ offset: 1, collapsed: true });
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "审阅批注", exact: true }).click();
  await page
    .getByRole("textbox", { name: "添加审阅批注", exact: true })
    .fill("只批注第二处");
  await accept(page);
  const review = initial.replace(
    /(__重复__ 正文。\r\n\r\n)__重复__/,
    "$1__重{>>只批注第二处<<}复__",
  );
  const typing = document.getByText("等待自动保存时继续编辑。", {
    exact: true,
  });
  await typing.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const beforeSave = await selection(page);
  expect(beforeSave).toMatchObject({
    offset: 2,
    collapsed: true,
    text: "等待自动保存时继续编辑。",
  });
  await expect(page.locator(".editor-statusbar")).toContainText(
    "所有更改已保存",
    { timeout: 15000 },
  );
  expect(read(first)).toBe(review);
  expect(mdk.openMdkProject(file).features?.optional).toContain(
    markdownFeatures.criticmarkup,
  );
  await expect(document).toBeFocused();
  expect(await selection(page)).toEqual(beforeSave);
  await page.keyboard.insertText("继续");
  await expect(typing).toHaveCount(0);
  await expect(
    document.getByText("等待继续自动保存时继续编辑。", { exact: true }),
  ).toBeVisible();

  await tab(page, "文稿目录").click();
  await chooseDocument(page, second);
  await assertView(page, "编辑");

  for (const [paragraph, tool] of [
    ["第二篇", "显式标题 ID"],
    ["脚注测试。", "具名脚注"],
    ["提示测试。", "GitHub 提示块"],
    ["公式测试。", "TeX 公式"],
    ["链接测试。", "GFM 自动链接"],
    ["图表测试。", "Mermaid 图表"],
    ["术语测试。", "术语定义列表"],
  ]) {
    await document.getByText(paragraph, { exact: true }).click();
    await page.keyboard.press("End");
    await button(page, tool).click();
    if (["显式标题 ID", "TeX 公式", "Mermaid 图表"].includes(tool))
      await accept(page);
    // Keep the next action independent of declaration writes already in flight.
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  const tools = [
    "查看和启用扩展",
    "审阅意见与修订",
    "审阅批注",
    "具名脚注",
    "GitHub 提示块",
    "TeX 公式",
    "GFM 自动链接",
    "Mermaid 图表",
    "显式标题 ID",
    "术语定义列表",
    "高亮正文",
    "保存审阅稿",
    "导出干净 Markdown",
  ];
  await button(page, "应用设置").click();
  await expect(
    page.getByRole("spinbutton", { name: "恢复位置提示时长" }),
  ).toHaveValue("60");
  await button(page, "配置快捷键").click();
  const extensionSettings = page.getByRole("region", {
    name: "Markdown 扩展",
    exact: true,
  });
  for (const tool of tools)
    await expect(
      extensionSettings.getByRole("button", {
        name: `录制${tool}快捷键`,
        exact: true,
      }),
    ).toHaveText("未绑定");
  const record = extensionSettings.getByRole("button", {
    name: "录制高亮正文快捷键",
    exact: true,
  });
  await record.click();
  await record.press("Control+Alt+H");
  await button(page, "保存快捷键").click();
  await expect
    .poll(
      () =>
        new AppState(profile).preferences().shortcuts?.["extension-highlight"],
    )
    .toBe("Ctrl+Alt+H");
  await button(page, "返回应用设置").click();
  await button(page, "编辑器").click();
  await assertView(page, "编辑");
  await document.getByText("高亮测试。", { exact: true }).click();
  await expect
    .poll(() => selection(page))
    .toMatchObject({ text: "高亮测试。", collapsed: true });
  await page.keyboard.press("End");
  await expect
    .poll(() => selection(page))
    .toMatchObject({ text: "高亮测试。", offset: 5, collapsed: true });
  await page.keyboard.press("Control+Alt+H");
  await expect(
    document.locator("mark").filter({ hasText: "重点" }),
  ).toBeVisible();

  await tab(page, "源码").click();
  await chooseDocument(page, first);
  await assertView(page, "源码");
  const source = page.getByRole("textbox", { name: "源码编辑器" });
  await source.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Alt+H");
  await page.keyboard.press("Control+s");
  await expect
    .poll(() => read(first))
    .toBe(review.replace("等待自动保存", "等待继续自动保存") + "==重点==");
  for (const text of [
    "# 第二篇 {#section}",
    "脚注测试。[^note]",
    "[^note]: 脚注内容",
    "> [!NOTE]",
    "公式测试。$x^2$",
    "https://example.org",
    "```mermaid",
    "术语" + eol + ": 释义",
    "高亮测试。==重点==",
  ])
    expect(read(second)).toContain(text);
  expect(mdk.openMdkProject(file).features?.optional).toHaveLength(9);

  await tab(page, "阅读").click();
  await chooseDocument(page, second);
  await assertView(page, "阅读");
  await tab(page, "工程设置").click();
  await chooseDocument(page, first);
  await assertView(page, "预览");
  await expect(page.locator(".document-title")).toContainText(first);
});

await session(async (page) => {
  await page.clock.install();
  await page.reload();
  await expect(resume(page)).toBeVisible();
  await page.clock.fastForward(58000);
  await expect(resume(page)).toBeVisible();
  await page.clock.fastForward(3000);
  await expect(resume(page)).toHaveCount(0);
  await button(page, "应用设置").click();
  await page.getByRole("spinbutton", { name: "恢复位置提示时长" }).fill("1");
  await button(page, "保存偏好").click();
  await expect
    .poll(() => new AppState(profile).preferences().resumePromptSeconds)
    .toBe(1);
});
await session(async (page) => {
  await expect(resume(page)).toBeVisible();
  await expect(resume(page)).toHaveCount(0, { timeout: 3000 });
  await button(page, "应用设置").click();
  await page.getByRole("spinbutton", { name: "恢复位置提示时长" }).fill("0");
  await button(page, "保存偏好").click();
  await expect
    .poll(() => new AppState(profile).preferences().resumePromptSeconds)
    .toBe(0);
});
await session(async (page) => {
  await page.clock.install();
  await page.reload();
  await expect(resume(page)).toBeVisible();
  await page.clock.fastForward(120000);
  await expect(resume(page)).toBeVisible();
  await button(page, "关闭恢复位置提示").click();
  await expect(resume(page)).toHaveCount(0);
});
console.log(
  "Caret through autosave, all nine toolbar insertions at a caret, custom shortcuts in both editors, inherited views and resume timeout/dismissal verified.",
);
