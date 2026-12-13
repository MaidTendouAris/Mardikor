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
  await expect(page.locator(".source-toolbar")).toBeVisible();
  await expect(page.locator(".source-toolbar [data-mdx-action]:disabled")).toHaveCount(9);
  const source = page.getByRole("textbox", { name: "源码编辑器", exact: true });
  await source.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "审阅批注", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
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
  const mdkComment = body.locator(".mdk-review-comment").filter({ hasText: "是否注明基准面" });
  await mdkComment.click();
  const commentForm = body.getByRole("form", { name: "编辑审阅批注" });
  await commentForm.getByLabel("批注内容").fill("分页中的批注");
  await commentForm.getByRole("button", { name: "确定" }).click();
  await expect(body.locator(".mdk-review-comment").filter({ hasText: "分页中的批注" })).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(mdkComment).toBeVisible();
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
  const [linked] = await Promise.all([
    reopened.app.waitForEvent("window"),
    reopened.page.locator('article[data-entry-id="node-2"] a[data-mdk-link="review.md#survey"]').click(),
  ]);
  await expect(linked.locator('.preview-body [data-author-fragment="survey"]')).toBeInViewport({timeout:10000});
  await expect(reopened.page.locator('article[data-entry-id="node-2"]')).toBeVisible();
  await linked.close();
  console.log(
    "saved project reopened, clean exports match source projection, and the reader resolves a cross-document explicit heading link",
  );
} finally {
  await reopened.app.close();
}

const markdownFile = path.join(run, "standalone-review.md");
const visualReview = "可直接编辑{==重点==}{>>重复意见<<}，建议{~~三天~>五天~~}，{++新增++}和{--旧稿--}，==永久标记==。";
const complexReview = "**加粗文字**后有{>>复杂批注<<}和代码 `{++字面++}`。";
const standaloneSource =
  sample +
  "\r\n\r\n:::warning\r\n旧提示容器。\r\n:::\r\n\r\n" +
  [visualReview, visualReview, complexReview, "> [!NOTE]\r\n> 原提示正文",
    "[^visual]: 原脚注正文", "测试术语\r\n: 原释义", "独立文稿可编辑段落"].join("\r\n\r\n");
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
const standaloneEdited = standaloneSource
  .replace(
    visualReview + "\r\n\r\n" + visualReview,
    visualReview + "\r\n\r\n" + ("前缀" + visualReview
      .replace("{>>重复意见<<}", "{>>第二条已改<<}")
      .replace("{~~三天~>五天~~}", "{~~三天~>六天~~}")
      .replace("==永久标记==", "==核对单位==")),
  )
  .replace("{>>复杂批注<<}", "{>>可就地修改<<}")
  .replace("> [!NOTE]\r\n> 原提示正文", "> [!WARNING]\r\n> 新提示正文")
  .replace("[^visual]: 原脚注正文", "[^visual]: 新脚注正文")
  .replace(": 原释义", ": 新释义") + "已改";
try {
  await standalone.page
    .getByRole("tab", { name: "编辑", exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
  const visualBody = standalone.page.locator(".document-body");
  const reviewParagraphs = visualBody.locator("p").filter({
    has: standalone.page.locator(".rich-extension-inline .mdk-review-comment", { hasText: "重复意见" }),
  });
  await expect(reviewParagraphs).toHaveCount(2);
  const secondReview = reviewParagraphs.nth(1);
  await secondReview.click({ position: { x: 11, y: 8 } });
  await standalone.page.keyboard.press("Home");
  await standalone.page.keyboard.insertText("前缀");
  await expect(secondReview).toContainText("前缀可直接编辑");
  async function editVisual(
    trigger: ReturnType<typeof visualBody.getByRole>,
    title: string,
    field: string,
    value: string,
  ) {
    await trigger.click();
    const form = visualBody.getByRole("form", { name: title });
    await form.getByLabel(field, { exact: true }).fill(value);
    await form.getByRole("button", { name: "确定", exact: true }).click();
    await expect(form).toHaveCount(0);
  }
  await editVisual(secondReview.getByRole("button", { name: "编辑审阅批注" }),
    "编辑审阅批注", "批注内容", "第二条已改");
  const editedParagraph = visualBody.locator("p").filter({
    has: standalone.page.locator(".mdk-review-comment", { hasText: "第二条已改" }),
  });
  await expect(editedParagraph).toHaveCount(1);
  await editVisual(editedParagraph.getByRole("button", { name: "编辑替换建议" }),
    "编辑替换建议", "建议文字", "六天");
  for (const [title, action] of [["编辑修订增补", "接受"], ["编辑修订删除", "拒绝"], ["编辑替换建议", "接受"], ["编辑审阅高亮", "移除审阅高亮"]] as const) {
    const trigger = editedParagraph.getByRole("button", { name: title, exact: true });
    await trigger.click();
    await visualBody.getByRole("form", { name: title }).getByRole("button", { name: action, exact: true }).click();
    await expect(trigger).toHaveCount(0);
    await standalone.page.keyboard.press("Control+z");
    await expect(trigger).toBeVisible();
  }
  await editVisual(editedParagraph.getByRole("button", { name: "编辑永久高亮" }),
    "编辑永久高亮", "正文文字", "核对单位");
  await editVisual(visualBody.locator(".mdk-review-comment").filter({ hasText: "复杂批注" }),
    "编辑审阅批注", "批注内容", "可就地修改");
  const alertBlock = visualBody.locator(".rich-extension-block").filter({ hasText: "原提示正文" });
  await alertBlock.getByRole("button", { name: "编辑提示块" }).click();
  const alertForm = visualBody.getByRole("form", { name: "编辑提示块" });
  await alertForm.getByLabel("提示类型").selectOption("WARNING");
  await alertForm.getByLabel("提示内容").fill("新提示正文");
  await alertForm.getByRole("button", { name: "确定" }).click();
  await expect(visualBody.locator(".mdk-alert.mdk-warning")).toContainText("新提示正文");
  await editVisual(visualBody.locator(".rich-extension-block").filter({ hasText: "原脚注正文" })
    .getByRole("button", { name: "编辑脚注内容" }), "编辑脚注内容", "脚注内容", "新脚注正文");
  await editVisual(visualBody.locator(".rich-extension-block").filter({ hasText: "原释义" })
    .getByRole("button", { name: "编辑定义" }), "编辑定义", "释义", "新释义");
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
    standaloneReopened.page.locator(".mdk-review-comment").filter({ hasText: "是否注明基准面" }),
  ).toBeVisible();
  await expect(standaloneReopened.page.locator(".mdk-review-comment").filter({ hasText: "第二条已改" })).toBeVisible();
  await expect(standaloneReopened.page.locator(".mdk-review-replacement").filter({ hasText: "六天" })).toBeVisible();
  await expect(standaloneReopened.page.locator(".mdk-warning").filter({ hasText: "旧提示容器" })).toContainText(
    "旧提示容器",
  );
  await expect(
    standaloneReopened.page.locator(".mdk-mermaid-figure img"),
  ).toBeVisible();
  await expect(standaloneReopened.page.locator("math")).toBeVisible();
  expect(await fs.readFile(markdownFile, "utf8")).toBe(standaloneEdited);
  console.log(
    "inline review and highlight, structured extension fields, repeated comments, undo, and exact CRLF across save and reopen",
  );
} finally {
  await standaloneReopened.app.close();
}
