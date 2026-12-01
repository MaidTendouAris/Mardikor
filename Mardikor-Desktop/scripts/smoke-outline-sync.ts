import { _electron as electron, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";
import { FileSnapshotChangedError } from "../electron/archive-io";
import type { SaveSnapshot } from "../shared/mdk";
import { selectOption } from "./select-option.mjs";

const root = path.resolve(".test-artifacts/outline-sync");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "run-"));
const manuscript = (id: string) => `markdown/${id}.md`;
const initialText = (id: string) => `# ${id}\n\n` + `${id} editable line\n\n`.repeat(150);
const env = { ...process.env, MARDIKOR_HEADLESS: "1" };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

function fixture(name: string, size: number, autosave = false) {
  const file = path.join(run, `${name}.mdk`);
  const profile = path.join(run, name);
  const paths = size === 5 ? ["a", "b", "c", "child", "d"] :
    Array.from({ length: size }, (_, i) => String(i + 1).padStart(3, "0"));
  mdk.writeImportedMdk(file, paths.map((id) => ({ path: manuscript(id), content: initialText(id) })), new Map());
  if (size === 5) {
    const document = (id: string) => `[[documents]]\nid="${id}-body"\npath="${manuscript(id)}"\n`;
    const node = (id: string, order: number, body: string, parent?: string) =>
      `[[nodes]]\nid="${id}"\nkind="document"\ndocument="${body}-body"\norder=${order}\n` +
      (parent ? `parent="${parent}"\n` : "");
    const outline = paths.map(document).join("") +
      node("a", 1024, "a") + node("b", 2048, "b") + node("c", 3072, "c") +
      node("child", 1024, "child", "a") + node("d", 1024, "d", "b") +
      '[[nodes]]\nid="aliases"\nkind="group"\ntitle="Aliases"\norder=4096\n' +
      Array.from({ length: 220 }, (_, i) => node(`alias-${i}`, (i + 1) * 1024, "a", "aliases")).join("");
    mdk.saveMdkTextFile(file, "contents.toml", outline);
  }
  new AppState(profile).preferences({
    autosave, autosaveInterval: 5, directorySyncThreshold: 200, externalOpenView: "write",
  });
  return { file, profile };
}

type Fixture = ReturnType<typeof fixture>;
type Gate = { mode?: "reply" | "before" | "fail"; release?: () => void; completed?: boolean; writes: SaveSnapshot[] };
type TestMain = typeof globalThis & { outlineGate: Gate };
function onDisk(file: string, id: string) {
  try {
    return mdk.openMdkProject(file).contents.entries.find((node) =>
      /^\d/.test(id) ? node.path === manuscript(id) : node.id === id,
    )?.position;
  } catch (error) {
    if (error instanceof FileSnapshotChangedError) return undefined;
    throw error;
  }
}
const row = (page: Page, id: string) => page.locator(
  /^\d/.test(id) ? `.project-tree-row[data-path="${manuscript(id)}"]` : `.project-tree-row[data-entry-id="${id}"]`,
);
async function drag(page: Page, id: string, target: string, inside = false) {
  const source = row(page, id), destination = row(page, target);
  await source.scrollIntoViewIfNeeded();
  const start = (await source.boundingBox())!, end = (await destination.boundingBox())!;
  const x = end.x + (inside ? 100 : 8), y = end.y + (inside ? 15 : 3);
  await page.mouse.move(start.x + 70, start.y + 15);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x + 85, start.y + 15);
    await page.mouse.move(x, y);
    await page.mouse.move(x + 1, y);
    if (inside) await expect(destination).toHaveClass(/drop-target/);
  } finally {
    await page.mouse.up();
  }
}
const status = (page: Page) => page.locator(".editor-statusbar");
const draft = (page: Page, file: string) => page.evaluate((target) => window.mardikor!.recovery(target), file);

async function launch({ file, profile }: Fixture) {
  const app = await electron.launch({ args: [".", file], env: { ...env, MARDIKOR_USER_DATA: profile } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => console.error(error));
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows().forEach((window) => {
      window.setSize(1450, 1050);
      window.webContents.setBackgroundThrottling(false);
    });
    type Invoke = (event: Electron.IpcMainInvokeEvent, command: string, ...args: unknown[]) => Promise<unknown>;
    const original = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Invoke> })
      ._invokeHandlers.get("mdk:invoke")!;
    const gate: Gate = { writes: [] };
    (globalThis as TestMain).outlineGate = gate;
    ipcMain.removeHandler("mdk:invoke");
    ipcMain.handle("mdk:invoke", async (event, command: string, ...args) => {
      const snapshot = (args[0] as unknown[])[1] as SaveSnapshot;
      if (command !== "saveSnapshot" || !snapshot?.outline)
        return original(event, command, ...args);
      gate.writes.push(snapshot);
      const mode = gate.mode;
      gate.mode = undefined;
      if (mode === "fail") throw new Error("ENOSPC: simulated outline write failure");
      const result = mode === "reply" ? await original(event, command, ...args) : undefined;
      if (mode) {
        await new Promise<void>((resolve) => { gate.release = resolve; });
        gate.release = undefined;
      }
      try {
        return mode === "reply" ? result : await original(event, command, ...args);
      } finally {
        gate.completed = true;
      }
    });
  });
  return {
    app, page,
    arm: (mode: Gate["mode"]) => app.evaluate((_electron, mode) => {
      const gate = (globalThis as TestMain).outlineGate;
      gate.mode = mode;
      gate.completed = false;
    }, mode),
    waitForWrite: () => expect.poll(() =>
      app.evaluate(() => !!(globalThis as TestMain).outlineGate.release), { timeout: 15000 }).toBe(true),
    release: () => app.evaluate(() => { (globalThis as TestMain).outlineGate.release?.(); }),
    writes: () => app.evaluate(() => (globalThis as TestMain).outlineGate.writes),
    destroy: async () => {
      if (!page.isClosed()) await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().forEach((window) => window.destroy());
      }).catch(() => {});
      await app.close();
    },
  };
}

const small = fixture("consecutive", 5);
const test = await launch(small);
try {
  const { page } = test;
  const left = page.getByRole("region", { name: "左栏编辑组" });
  const right = page.getByRole("region", { name: "右栏编辑组" });
  await row(page, "aliases").locator(".tree-expander").click();
  await page.getByRole("tab", { name: "源码", exact: true }).click();
  await page.getByRole("button", { name: "向右拆分编辑器" }).click();
  await selectOption(page, page.getByLabel("右栏文件", { exact: true }), manuscript("c"));
  await right.getByRole("tab", { name: "源码", exact: true }).click();
  await expect(row(page, "c")).toHaveClass(/selected/);
  const leftEditor = left.getByRole("textbox", { name: "源码编辑器" });
  const rightEditor = right.getByRole("textbox", { name: "源码编辑器" });
  for (const [editor, text] of [[leftEditor, "unsaved left"], [rightEditor, "unsaved right"]] as const) {
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(text);
  }
  await expect(left.locator(".view-lines")).toContainText("unsaved left");
  await expect(right.locator(".view-lines")).toContainText("unsaved right");
  const editorState = () => page.locator(".monaco-source").evaluateAll((editors) =>
    editors.map((element) => [
      element.getAttribute("data-file"),
      element.querySelector(".view-lines")?.getAttribute("style"),
      element.querySelector(".cursors-layer .cursor")?.getAttribute("style")?.match(/(?:top|left): [^;]+/g),
    ]));
  const editorBefore = await editorState();
  await test.arm("reply");
  await drag(page, "a", "b", true);
  await expect(row(page, "a")).toHaveAttribute("data-position", "1.1");
  await expect(row(page, "child")).toHaveAttribute("data-position", "1.1.1");
  await test.waitForWrite();
  expect(onDisk(small.file, "a")).toBe("1.1");
  expect(mdk.readMdkTextFile(small.file, manuscript("a")).content).not.toContain("unsaved left");
  await drag(page, "a", "c");
  await expect(row(page, "a")).toHaveAttribute("data-position", "2");
  await expect(row(page, "child")).toHaveAttribute("data-position", "2.1");
  await expect(row(page, "c")).toHaveClass(/selected/);
  await expect(row(page, "aliases").locator(".tree-expander")).toHaveAttribute("aria-label", "展开 Aliases");
  await expect.poll(editorState).toEqual(editorBefore);
  await expect.poll(async () => (await draft(page, small.file))?.positions?.find(({ id }) => id === "a")?.position).toBe("2");
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as typeof window & { outlinePositions?: string[] }).outlinePositions = seen;
    new MutationObserver(() => {
      const position = document.querySelector('.project-tree-row[data-entry-id="a"]')?.getAttribute("data-position");
      if (position) seen.push(position);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-position"] });
  });
  await page.keyboard.press("Control+s");
  await test.release();
  await expect.poll(() => onDisk(small.file, "a")).toBe("2");
  await expect(status(page)).toContainText("所有更改已保存");
  expect(await page.evaluate(() => (window as typeof window & { outlinePositions?: string[] }).outlinePositions)).not.toContain("1.1");
  expect(mdk.readMdkTextFile(small.file, manuscript("a")).content).toContain("unsaved left");
  expect(mdk.readMdkTextFile(small.file, manuscript("c")).content).toContain("unsaved right");
  expect((await test.writes()).map(({ outline }) => outline?.map(({ id, parent }) => [id, parent]))).toEqual([
    [["a", "b"]], [["a", null]],
  ]);
  expect(mdk.openMdkProject(small.file).contents.entries.filter((node) => node.path === manuscript("a"))).toHaveLength(221);
  console.log("Live drag, two saves in order, subtree and 220 aliases, pane and draft preservation passed.");

  await page.getByRole("button", { name: "contents.toml", exact: true }).click();
  const control = right.locator('.monaco-source[data-file="contents.toml"]');
  await expect(control).toBeVisible();
  await page.getByRole("tab", { name: "文稿目录", exact: true }).click();
  await control.getByRole("textbox", { name: "源码编辑器" }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("\n# unsaved control");
  await drag(page, "c", "b");
  await expect(page.locator('.toast[role="alert"]')).toContainText("请先保存或撤销 contents.toml 的源码更改。");
  await expect(row(page, "c")).toHaveAttribute("data-position", "3");
  await expect(control.locator(".view-lines")).toContainText("# unsaved control");
  expect((await test.writes()).length).toBe(2);
  console.log("Dirty contents.toml blocks visual reorder and keeps the raw edit.");
} finally {
  await test.destroy();
}

const close = fixture("close-save", 201);
const { settings: closeSettings } = mdk.openMdkProject(close.file);
closeSettings.export.mdk.generate_contents_markdown = true;
mdk.updateMdkSettings(close.file, closeSettings);
const deferred = await launch(close);
try {
  const { app, page } = deferred;
  await drag(page, "002", "001");
  await expect(row(page, "002")).toHaveAttribute("data-position", "1");
  await expect(page.locator(".pending-directory")).toContainText("目录有待同步变更");
  expect(onDisk(close.file, "002")).toBe("2");
  expect(await deferred.writes()).toEqual([]);
  await app.evaluate(({ BrowserWindow, dialog }) => {
    dialog.showMessageBoxSync = () => 0;
    BrowserWindow.getAllWindows()[0].close();
  });
  await expect.poll(() => onDisk(close.file, "002")).toBe("1");
  await expect.poll(() => page.isClosed()).toBe(true);
} finally {
  await deferred.destroy();
}
const reopened = await launch(close);
try {
  const { page } = reopened;
  await expect(row(page, "002")).toHaveAttribute("data-position", "1");
  await expect(status(page)).toContainText("所有更改已保存");
  console.log("201 manuscripts stay pending until Save and Close; reopening keeps the final order.");
  await page.getByRole("tab", { name: "整体目录", exact: true }).click();
  const search = page.getByRole("textbox", { name: "搜索工程目录" });
  await search.fill("contents.md");
  await page.locator('.project-tree-row[data-path="contents.md"]').click();
  await search.clear();
  const generated = page.locator('.monaco-source[data-file="contents.md"] .view-lines');
  await expect(generated).toContainText("[1 002]");
  await page.getByRole("tab", { name: "文稿目录", exact: true }).click();
  await drag(page, "003", "002");
  await expect(row(page, "003")).toHaveAttribute("data-position", "1");
  await page.getByRole("button", { name: /更新目录/ }).click();
  await expect(generated).toContainText("[1 003]");
  await expect(status(page)).toContainText("所有更改已保存");
  expect(onDisk(close.file, "003")).toBe("1");
  console.log("Update Contents refreshes the open generated contents.md in place.");
} finally {
  await reopened.destroy();
}

const auto = fixture("autosave", 201, true);
const automatic = await launch(auto);
try {
  const { page } = automatic;
  await drag(page, "002", "001");
  await expect(row(page, "002")).toHaveAttribute("data-position", "1");
  await expect.poll(() => onDisk(auto.file, "002"), { timeout: 15000 }).toBe("1");
  await expect(status(page)).toContainText("所有更改已保存");
  console.log("201 manuscripts persist at the ordinary autosave interval.");
} finally {
  await automatic.destroy();
}

const failure = fixture("failed-and-conflicting", 5);
const interrupted = await launch(failure);
try {
  const { page } = interrupted;
  await row(page, "aliases").locator(".tree-expander").click();
  await page.getByRole("tab", { name: "源码", exact: true }).click();
  await page.getByRole("textbox", { name: "源码编辑器" }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("local draft");
  await interrupted.arm("fail");
  await drag(page, "a", "c");
  await expect(row(page, "a")).toHaveAttribute("data-position", "2");
  await expect(page.getByText(/ENOSPC/)).toBeVisible();
  expect(onDisk(failure.file, "a")).toBe("1");
  await expect(status(page)).toContainText("有未保存的更改");
  await interrupted.arm("before");
  await drag(page, "a", "b", true);
  await expect(row(page, "a")).toHaveAttribute("data-position", "1.1");
  await interrupted.waitForWrite();
  mdk.saveMdkTextFile(failure.file, manuscript("c"), "# other writer");
  await interrupted.release();
  await expect(page.locator(".disk-change-bar")).toContainText("本地修改已保留");
  await expect.poll(() => interrupted.app.evaluate(() => (globalThis as TestMain).outlineGate.completed)).toBe(true);
  expect(onDisk(failure.file, "a")).toBe("1");
  const recovery = await draft(page, failure.file);
  expect(recovery?.positions?.find(({ id }) => id === "a")?.position).toBe("1.1");
  expect(recovery?.text?.content).toContain("local draft");
} finally {
  await interrupted.destroy();
}
const restored = await launch(failure);
try {
  const { page } = restored;
  await page.getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect(row(page, "a")).toHaveAttribute("data-position", "1.1");
  await expect(row(page, "child")).toHaveAttribute("data-position", "1.1.1");
  await page.getByRole("textbox", { name: "源码编辑器" }).focus();
  await page.keyboard.press("Control+End");
  await expect(page.locator(".monaco-source .view-lines")).toContainText("local draft");
  await expect(status(page)).toContainText("有未保存的更改");
  await expect(page.locator(".disk-change-bar")).toContainText("本地修改已保留");
  expect(mdk.readMdkTextFile(failure.file, manuscript("c")).content).toBe("# other writer");
  expect(onDisk(failure.file, "a")).toBe("1");
  console.log("Simulated ENOSPC and a real external revision change preserved the last directory and text draft across restart.");
} finally {
  await restored.destroy();
}
