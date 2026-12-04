import { _electron as electron, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import {
  createMdkProject,
  importMdkResource,
  readMdkTextFile,
  saveMdkTextFile,
} from "../electron/mdk";

const root = path.resolve(".test-artifacts");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "visual-rendering-"));
const cover = path.join(run, "cover.png");
await fs.copyFile(path.resolve("assets/icon.png"), cover);
const markdown = path.join(run, "图文.md");
const project = path.join(run, "图文工程.mdk");
const projectBody = "markdown/001.md";
const sample = (image: string) =>
  ["# 图文示例", "图前的段落。", `![独立插图](${image})`, "图后的段落。"].join(
    "\r\n\r\n",
  );
const standalone = sample("cover.png");
await fs.writeFile(markdown, standalone);
createMdkProject(project, "00");
const image = importMdkResource(project, cover, "image");
const bookmarked = sample("../" + image.path);
const paged =
  bookmarked +
  "\r\n\r\n" +
  Array.from({ length: 250 }, (_, index) => "附录段落 " + (index + 1)).join(
    "\r\n\r\n",
  );
saveMdkTextFile(project, projectBody, paged);

const profile = path.join(run, "profile");
const state = new AppState(profile);
state.preferences({
  ...state.preferences(),
  language: "zh-CN",
  autoCheckUpdates: false,
  autosave: false,
  externalOpenView: "write",
  pageLength: 2000,
});
const env = {
  ...process.env,
  MARDIKOR_USER_DATA: profile,
  MARDIKOR_HEADLESS: "offscreen",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true });
async function verify(file: string, long: boolean) {
  const app = await electron.launch({ args: [".", file], env, timeout: 30000 });
  const page = await app.firstWindow();
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  try {
    await expect(tab(page, "编辑")).toHaveAttribute("aria-selected", "true");
    const body = page.locator(".document-body[contenteditable=true]");
    const figure = body.getByRole("img", { name: "独立插图", exact: true });
    const caption = body.getByText("图后的段落。", { exact: true });
    await expect(body.getByRole("heading", { name: "图文示例" })).toBeVisible();
    await expect(body.getByText("图前的段落。", { exact: true })).toBeVisible();
    await expect(caption).toBeVisible();
    await expect(figure).toBeVisible();
    await expect
      .poll(() =>
        figure.evaluate((node: HTMLImageElement) => node.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(
      page.locator(".paged-editor-slice .document-body"),
    ).toHaveCount(Number(long));

    await caption.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("刚输入的文字");
    const dirty = page.locator(".editor-statusbar");
    await expect(dirty).toContainText("有未保存的更改");
    const removed = page.getByRole("button", {
      name: /撤销文件更改|还原到上次保存/,
    });
    await expect(removed).toHaveCount(0);
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(body.getByText("刚输入的文字")).toHaveCount(0);
    await expect(caption).toBeVisible();
    await expect(figure).toBeVisible();

    await caption.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("切到源码前的未保存修改");
    await tab(page, "源码").click();
    await expect(dirty).toContainText("有未保存的更改");
    await expect(removed).toHaveCount(0);
    await tab(page, "编辑").click();
    await expect(body).toContainText("图后的段落。切到源码前的未保存修改");
    await expect(figure).toBeVisible();
    expect(
      long
        ? readMdkTextFile(file, projectBody).content
        : await fs.readFile(file, "utf8"),
    ).toBe(long ? paged : standalone);
    expect(errors).toEqual([]);
  } finally {
    await page.evaluate(() => window.mardikor?.setDirty(false)).catch(() => {});
    await app.close();
  }
}
await verify(markdown, false);
await verify(project, true);
console.log(
  "Visual editor displays standalone images and surrounding text in Markdown and paginated MDK. Toolbar undo works and whole-file revert is absent from both views.",
);
