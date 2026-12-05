import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import { openMdkProject, readMdkTextFile, writeImportedMdk } from "../electron/mdk";
import { markdownFeatures } from "../shared/markdown-features";
import { selectOption } from "./select-option.mjs";

const base = path.resolve(".test-artifacts/markdown-import");
await fs.mkdir(base, { recursive: true });
const root = await fs.mkdtemp(path.join(base, "run-"));
const archive = path.join(root, "project.mdk");
const existing = "markdown/guide.md";
const first = path.join(root, "guide.MARKDOWN");
const second = path.join(root, "notes.md");
const body = "\ufeff# 导入的第一篇\r\n\r\n原始正文";
const notes = "# 导入的第二篇\n\n第二篇正文。\n";
const unknown = "example.custom@1";
writeImportedMdk(archive, [{ path: existing, content: "# 原有文稿" }], new Map(), [markdownFeatures.math, unknown]);
await fs.writeFile(first, body);
await fs.writeFile(second, notes);
const profile = path.join(root, "profile");
const state = new AppState(profile);
state.preferences({ ...state.preferences(), language: "zh-CN", autosave: false });
const env = { ...process.env, MARDIKOR_HEADLESS: "offscreen", MARDIKOR_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

const app = await electron.launch({ args: [".", archive], env, timeout: 30000 });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await expect(page.locator(".document-title")).toContainText(existing);
  const original = openMdkProject(archive).revision;
  const importButton = page.getByRole("button", { name: "导入 Markdown", exact: true });
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  await importButton.click();
  await expect(importButton).toBeEnabled();
  expect(openMdkProject(archive).revision).toBe(original);
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, [first, second]);
  await importButton.click();
  const imported = "markdown/guide（1）.md";
  await expect(page.locator(".document-title")).toContainText(imported);
  await expect(page.getByRole("tab", { name: "预览", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".project-tree-row[data-path='" + imported + "']")).toHaveClass(/selected/);
  expect(openMdkProject(archive).contents.entries.map(({ path }) => path)).toEqual([existing, imported, "markdown/notes.md"]);
  expect(readMdkTextFile(archive, imported).content).toBe(body);
  expect(readMdkTextFile(archive, "markdown/notes.md").content).toBe(notes);
  expect(await fs.readFile(first, "utf8")).toBe(body);
  expect(await fs.readFile(second, "utf8")).toBe(notes);

  await page.getByRole("tab", { name: "编辑", exact: true }).click();
  const open = page.getByRole("button", { name: "查看和启用扩展", exact: true });
  await open.press("Enter");
  const panel = page.getByRole("dialog", { name: "Markdown 扩展声明", exact: true });
  await expect(panel.getByRole("combobox")).toHaveCount(9);
  await expect(panel.locator("select")).toHaveCount(0);
  await expect(panel.getByText("受影响的文稿（3）")).toBeVisible();
  await expect(panel.getByText(unknown, { exact: true })).toBeVisible();
  const math = panel.getByRole("combobox", { name: "TeX 公式", exact: true });
  await expect(math).toHaveClass(/custom-select-trigger/);
  await expect(math).toHaveAttribute("data-value", "optional");
  await selectOption(page, math, "required");
  await expect(math).toHaveAttribute("data-value", "required");
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((node) => getComputedStyle(node).fontFamily))
    .toBe(await page.locator("body").evaluate((node) => getComputedStyle(node).fontFamily));
  await panel.screenshot({ path: path.join(root, "extension-declarations.png") });
  await math.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(math).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(open).toBeFocused();
  await page.locator(".document-topbar").getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => openMdkProject(archive).features?.required).toContain(markdownFeatures.math);
  expect(openMdkProject(archive).features?.optional).toContain(unknown);
  console.log("Markdown import preserves bytes and directory order; declaration selects and focus behave like the app", root);
} finally {
  await app.close();
}
