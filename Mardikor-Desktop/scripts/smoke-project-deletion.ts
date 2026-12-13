import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";

const root = path.resolve(".test-artifacts/project-deletion");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "run-"));
const file = path.join(run, "delete.mdk");
const profile = path.join(run, "profile");
const linked = "markdown/target.md";
const asset = "resources/other/data.txt";
const extra = "meta/notes.txt";
const state = new AppState(profile);
state.preferences({ ...state.preferences(), language: "zh-CN", autosave: false });
mdk.createMdkProject(file, "00");
mdk.addMdkEntry(file, "target.md");
mdk.createTextFile(file, asset, "attachment");
mdk.createTextFile(file, extra, "extra");
mdk.saveMdkTextFile(file, "markdown/001.md", "# 保留\n\n[文稿](target.md#h-001) [附件](../" + asset + ")");
const env = { ...process.env, MARDIKOR_USER_DATA: profile, MARDIKOR_HEADLESS: "offscreen" };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
const app = await electron.launch({
  ...(executablePath ? { executablePath, args: ["--disable-gpu", file] } : { args: [".", file] }),
  env,
  timeout: 30000,
});
try {
  const page = await app.firstWindow();
  const files = () => mdk.openMdkProject(file).files.map((item) => item.path);
  const tree = page.locator(".project-tree");
  const row = (name: string) => tree.locator(".project-tree-row[data-path=" + JSON.stringify(name) + "]");
  const menu = tree.getByRole("menu");
  const openDocumentDeletion = async () => {
    await row(linked).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "删除文稿", exact: true }).click();
  };
  await openDocumentDeletion();
  const single = page.getByRole("dialog", { name: "删除文稿？", exact: true });
  const singleResult = single.locator(".delete-reference-check").getByRole("status");
  await expect(singleResult).toHaveCount(0);
  await single.getByRole("button", { name: "检查引用", exact: true }).click();
  await expect(singleResult).toContainText("发现 1 处正文引用");
  await expect(singleResult).toContainText(linked);
  await single.locator(".modal-actions").getByRole("button", { name: "取消", exact: true }).click();
  expect(files()).toContain(linked);
  await openDocumentDeletion();
  await single.getByRole("button", { name: "删除", exact: true }).click();
  await expect(row(linked)).toHaveCount(0);
  expect(files()).not.toContain(linked);

  await page.getByRole("tab", { name: "整体目录", exact: true }).click();
  const query = page.getByRole("textbox", { name: "搜索工程目录" });
  await query.fill("mdk.toml");
  await row("mdk.toml").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
  await tree.getByRole("button", { name: "关闭目录菜单" }).click();
  await page.getByRole("button", { name: "多选", exact: true }).click();
  for (const name of ["mdk.toml", asset, extra]) {
    await query.fill(name.split("/").at(-1)!);
    await row(name).getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "删除所选项（2）", exact: true }).click();
  const batch = page.getByRole("dialog", { name: "删除所选项？", exact: true });
  await expect(batch).toContainText("将删除 2 项");
  await batch.getByRole("button", { name: "检查引用", exact: true }).click();
  const batchResult = batch.locator(".delete-reference-check").getByRole("status");
  await expect(batchResult).toContainText("发现 1 处正文引用");
  await expect(batchResult).toContainText(asset);
  await batch.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(files).not.toContain(asset);
  expect(files()).not.toContain(extra);
  expect(files()).toContain("mdk.toml");
  expect(mdk.validateMdk(file).issues.some(({ code }) => code === "mdk.content.missing")).toBe(true);

  for (const [mode, label] of [["00", "通用工程"], ["01", "书籍工程"], ["02", "漫画工程"]]) {
    const output = path.join(run, mode + ".mdk");
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, output);
    await page.getByRole("button", { name: "工程", exact: true }).click();
    await page.getByRole("radio", { name: new RegExp(label) }).check();
    await page.getByRole("button", { name: "创建新工程", exact: true }).click();
    await expect(page.locator(".document-title")).toContainText("markdown/新建文档.md");
    const project = mdk.openMdkProject(output);
    expect(project.mode).toBe(mode);
    expect(project.contents.entries[0]?.path).toBe("markdown/新建文档.md");
    expect(mdk.readMdkTextFile(output, "markdown/新建文档.md").content).toBe("# 新建文档\n\n");
  }
  console.log("Document deletion, optional reference warnings, batch selection, protected files and all three project creation modes passed.");
} finally {
  await app.close();
}
