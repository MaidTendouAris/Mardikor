import { _electron as electron, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";
import type { Editor } from "@tiptap/core";

const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
const root = path.resolve(".test-artifacts/save-shortcuts");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "run-"));
const profile = path.join(run, "profile");
const file = path.join(run, "caret.mdk");
const entry = "markdown/001.md";
new AppState(profile).preferences({
  autosave: false,
  autosaveInterval: 5,
  directorySyncThreshold: 200,
  externalOpenView: "write",
});
mdk.createMdkProject(file, "00");
mdk.saveMdkTextFile(
  file,
  entry,
  "# 光标测试\n\n甲乙丙丁\n\n" +
    "用于触发可视化编辑分页的正文。".repeat(5).concat("\n\n").repeat(140),
);
const attachment = path.join(run, "attachment.bin");
const attachmentFile = await fs.open(attachment, "wx");
try {
  await attachmentFile.truncate(65 * 1024 * 1024);
} finally {
  await attachmentFile.close();
}
mdk.importMdkResource(file, attachment, "other");
await fs.unlink(attachment);

const env = {
  ...process.env,
  MARDIKOR_USER_DATA: profile,
  MARDIKOR_HEADLESS: "offscreen",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const launch = (target: string, data = profile) =>
  electron.launch({
    ...(executablePath
      ? { executablePath, args: ["--disable-gpu", target] }
      : { args: [".", target] }),
    env: { ...env, MARDIKOR_USER_DATA: data },
  });
const app = await launch(file);
const page = await app.firstWindow();
page.setDefaultTimeout(15000);
const body = page.locator(".document-body[contenteditable]");
const saved = () => mdk.readMdkTextFile(file, entry).content.slice(0, 150);
const workspace = page.locator(".editor-workspace");
const ribbon = page.getByRole("toolbar", { name: "正文格式", exact: true });
const undo = ribbon.getByRole("button", { name: "撤销", exact: true });
const redo = ribbon.getByRole("button", { name: "重做", exact: true });
type SaveGate = { arm: boolean; release?: () => void };
type TestMain = typeof globalThis & { saveGate: SaveGate };
type TestWindow = Window & { modalSaveProgress: number };
try {
  // Hold a real save open so the test can type between snapshot and commit.
  await app.evaluate(({ ipcMain }) => {
    type Invoke = (
      event: Electron.IpcMainInvokeEvent,
      command: string,
      ...args: unknown[]
    ) => unknown;
    const original = (
      ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Invoke> }
    )._invokeHandlers.get("mdk:invoke")!;
    const gate = ((globalThis as TestMain).saveGate = {
      arm: false,
    } as SaveGate);
    ipcMain.removeHandler("mdk:invoke");
    ipcMain.handle("mdk:invoke", async (event, command: string, ...args) => {
      if (command === "saveSnapshot" && gate.arm) {
        gate.arm = false;
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        gate.release = undefined;
        // Exercise the worker's delayed progress path even on a fast disk.
        const now = Date.now;
        const task = original(event, command, ...args);
        Date.now = () => now() + 1000;
        try {
          return await task;
        } finally {
          Date.now = now;
        }
      }
      return original(event, command, ...args);
    });
  });
  const arm = () =>
    app.evaluate(() => {
      (globalThis as TestMain).saveGate.arm = true;
    });
  const waitForSave = () =>
    expect
      .poll(
        () => app.evaluate(() => !!(globalThis as TestMain).saveGate.release),
        { timeout: 12000 },
      )
      .toBe(true);
  const release = () =>
    app.evaluate(() => {
      (globalThis as TestMain).saveGate.release?.();
    });
  const expectBackgroundSave = async () => {
    await expect(workspace).not.toHaveClass(/is-busy/);
    expect(await page.evaluate(() => (window as TestWindow).modalSaveProgress)).toBe(0);
  };
  const caret = () =>
    page.evaluate(() => {
      const selection = window.getSelection();
      return [selection?.anchorNode?.textContent, selection?.anchorOffset];
    });
  const focusLine = (select = false) =>
    body.evaluate((dom, select) => {
      const editor = (dom as HTMLElement & { editor: Editor }).editor;
      const line = Array.from(dom.querySelectorAll("p")).find((node) =>
        /^甲.*乙丙丁$/.test(node.textContent ?? ""),
      )!;
      const from = editor.view.posAtDOM(line.firstChild!, 0);
      dom.focus();
      editor.commands.setTextSelection(
        select ? { from, to: from + line.textContent!.length } : from + 1,
      );
    }, select);
  const checkHeldSave = async (
    key: string | null,
    before: string,
    extra: string,
    after: string,
    later?: string,
  ) => {
    await waitForSave();
    await expect(body).toHaveAttribute("contenteditable", "true");
    await expect(body).toBeFocused();
    await expect(undo).toBeEnabled();
    await expect(workspace.getByRole("tab", { name: "预览", exact: true })).toBeEnabled();
    await expect(page.locator(".save-label")).toHaveText("保存");
    await expect.poll(caret).toEqual([before, 2]);
    await page.keyboard.insertText(extra);
    if (key && later) {
      await page.keyboard.press(key);
      await page.keyboard.insertText(later);
      await arm();
    }
    await release();
    await expect.poll(saved).toContain(before);
    await expect(body).toBeFocused();
    const visible = later ? after.slice(0, 3) + later + after.slice(3) : after;
    await expect.poll(caret).toEqual([visible, later ? 4 : 3]);
    if (key && later) {
      await waitForSave();
      await release();
      await expect.poll(saved).toContain(after);
      expect(saved()).not.toContain(visible);
    }
    await expect
      .poll(() =>
        page.evaluate(
          async (file) =>
            (await window.mardikor!.recovery(file))?.text?.content,
          file,
        ),
      )
      .toContain(visible);
    await expectBackgroundSave();
  };
  await expect(page.locator(".paged-preview .document-body")).toBeVisible();
  await page.evaluate(() => {
    const target = window as TestWindow;
    target.modalSaveProgress = 0;
    window.mardikor!.onArchiveProgress((progress) => {
      if (progress) target.modalSaveProgress++;
    });
  });
  await focusLine();
  await page.keyboard.insertText("A");
  await arm();
  await page.keyboard.press("Control+s");
  await checkHeldSave("Control+s", "甲A乙丙丁", "B", "甲AB乙丙丁", "C");
  await expect(body).toContainText("甲ABC乙丙丁");

  for (const level of [1, 2, 3, 4, 5, 6]) {
    await page.keyboard.press(`Control+${level}`);
    await expect(
      body.locator(`h${level}`, { hasText: "甲ABC乙丙丁" }),
    ).toBeVisible();
    await expect(body).toBeFocused();
  }
  await page.keyboard.press("Control+0");
  await expect(body.locator("p", { hasText: "甲ABC乙丙丁" })).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect.poll(saved).toContain("甲ABC乙丙丁");

  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const editSettings = page.getByRole("region", { name: "编辑与保存" });
  await expect(editSettings.locator(".setting-row strong")).toHaveText([
    "双击文件时打开的视图",
    "恢复位置提示时长",
    "键盘快捷键",
    "每页目标字符数",
    "显示分页标记",
    "允许表格横向滚动",
    "标题大纲跟随窗格",
    "自动保存",
    "保存间隔",
    "目录实时同步阈值",
  ]);
  const configure = editSettings.getByRole("button", { name: "配置快捷键" });
  await configure.click();
  await expect(
    page.getByRole("heading", { name: "键盘快捷键", exact: true }),
  ).toBeVisible();
  const shortcutPage = page.locator(".app-settings-page");
  await expect(shortcutPage.getByRole("heading", { level: 2 })).toHaveText([
    "保存与窗格", "文本与标题", "段落与列表", "插入与链接", "表格操作", "Markdown 扩展",
  ]);
  const heading2 = shortcutPage.getByRole("region", { name: "文本与标题" })
    .getByRole("button", { name: "录制设为标题 2快捷键" });
  await heading2.click();
  await page.keyboard.press("Control+1");
  await expect(page.locator('.toast[role="alert"]')).toContainText("已同时分配");
  await expect(heading2).toBeFocused();
  await page.keyboard.press("Control+1");
  await expect(page.locator(".toast")).toContainText("×2");
  await page.keyboard.press("Control+Shift+h");
  await expect(heading2).toHaveText("Ctrl+Shift+H");
  await page
    .getByRole("button", { name: "取消绑定设为标题 1", exact: true })
    .click();
  const save = shortcutPage.getByRole("region", { name: "保存与窗格" })
    .getByRole("button", { name: "录制保存工程快捷键" });
  await save.click();
  await page.keyboard.press("Control+Shift+g");
  const bold = page.getByRole("button", {
    name: "录制加粗快捷键",
    exact: true,
  });
  await bold.click();
  await page.keyboard.press("Control+Shift+d");
  const imageBinding = page.getByRole("button", {
    name: "录制插入图片快捷键",
    exact: true,
  });
  await imageBinding.click();
  await page.keyboard.press("Control+Alt+i");
  await expect(imageBinding).toHaveText("Ctrl+Alt+I");
  const linkBinding = page.getByRole("button", {
    name: "录制插入或编辑链接快捷键",
    exact: true,
  });
  await linkBinding.click();
  await page.keyboard.press("Control+Alt+k");
  const paletteBinding = page.getByRole("button", {
    name: "录制Markdown 操作快捷键",
    exact: true,
  });
  await paletteBinding.click();
  await page.keyboard.press("Control+Shift+/");
  await expect(paletteBinding).toHaveText("Ctrl+Shift+/");
  await page
    .getByRole("button", { name: "取消绑定移除链接", exact: true })
    .click();
  await page.getByRole("button", { name: "保存快捷键", exact: true }).click();
  await page.getByRole("button", { name: "消息中心", exact: true }).click();
  const messages = page.getByRole("dialog", { name: "消息中心", exact: true });
  await expect(messages).toContainText("快捷键已保存");
  await expect(messages.locator("li").filter({ hasText: "已同时分配" })).toContainText("×2");
  await messages.getByRole("button", { name: "清空记录" }).click();
  await expect(messages).not.toContainText("已同时分配");
  await page.keyboard.press("Escape");
  await expect(messages).toBeHidden();
  await expect
    .poll(() => new AppState(profile).preferences().shortcuts)
    .toEqual({
      heading1: null,
      heading2: "Ctrl+Shift+H",
      save: "Ctrl+Shift+G",
      bold: "Ctrl+Shift+D",
      image: "Ctrl+Alt+I",
      link: "Ctrl+Alt+K",
      palette: "Ctrl+Shift+/",
      unlink: null,
    });
  const back = shortcutPage.locator(".app-settings-header")
    .getByRole("button", { name: "返回应用设置", exact: true });
  await shortcutPage.getByRole("region", { name: "表格操作" })
    .getByRole("button", { name: "录制默认对齐快捷键", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(back).toBeInViewport();
  await back.click();
  await expect(configure).toBeFocused();
  await page.getByRole("button", { name: "编辑器", exact: true }).click();
  await focusLine();
  await expect.poll(caret).toEqual(["甲ABC乙丙丁", 1]);
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Control+2");
  await expect(body.locator("p", { hasText: "甲ABC乙丙丁" })).toBeVisible();
  await expect.poll(caret).toEqual(["甲ABC乙丙丁", 1]);
  await page.keyboard.press("Control+Shift+h");
  await expect(body.locator("h2", { hasText: "甲ABC乙丙丁" })).toBeVisible();
  await expect.poll(caret).toEqual(["甲ABC乙丙丁", 1]);
  await page.keyboard.press("Control+0");
  await expect.poll(caret).toEqual(["甲ABC乙丙丁", 1]);
  await page.keyboard.insertText("D");
  await page.keyboard.press("Control+s");
  expect(saved()).not.toContain("甲DABC乙丙丁");
  await page.keyboard.press("Control+Shift+g");
  await expect.poll(saved).toContain("甲DABC乙丙丁");

  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await page.getByRole("switch", { name: /自动保存/ }).check();
  await page.getByRole("button", { name: "保存偏好", exact: true }).click();
  await expect
    .poll(() => new AppState(profile).preferences().autosave)
    .toBe(true);
  await page.getByRole("button", { name: "编辑器", exact: true }).click();
  await focusLine();
  await arm();
  await page.keyboard.insertText("E");
  await checkHeldSave(null, "甲EDABC乙丙丁", "F", "甲EFDABC乙丙丁");
  await expect.poll(saved, { timeout: 12000 }).toContain("甲EFDABC乙丙丁");
  await expectBackgroundSave();
  await undo.click();
  await expect(body).toContainText("甲EDABC乙丙丁");
  await redo.click();
  await expect(body).toBeFocused();
  await expect(body).toContainText("甲EFDABC乙丙丁");
  await page.keyboard.insertText("G");
  await expect(body).toContainText("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+Shift+g");
  await expect.poll(saved).toContain("甲EFGDABC乙丙丁");
  await focusLine(true);
  const selectedText = () =>
    page.evaluate(() => window.getSelection()?.toString());
  await expect.poll(selectedText).toBe("甲EFGDABC乙丙丁");
  await expect(body).toBeFocused();
  await page.keyboard.press("Control+b");
  await expect(body.locator("strong")).toHaveCount(0);
  await expect.poll(selectedText).toBe("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+Shift+d");
  await expect(body.locator("strong")).toHaveText("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+i");
  await expect(body.locator("em")).toHaveText("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+i");
  await page.keyboard.press("Control+Shift+d");
  await page.keyboard.press("Control+e");
  await expect(body.locator("code")).toHaveText("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+Alt+c");
  await expect(body.locator("pre")).toContainText("甲EFGDABC乙丙丁");
  await page.keyboard.press("Control+Shift+g");
  await expect.poll(saved).toMatch(/```\s+甲EFGDABC乙丙丁/);

  await page.getByRole("tab", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "源码编辑器", exact: true });
  const sourceLines = page.locator(".monaco-source .view-lines");
  await source.focus();
  await page.keyboard.press("Control+Home");
  await arm();
  await page.keyboard.insertText("# 源码自动保存");
  await waitForSave();
  await expect(source).toBeFocused();
  await page.keyboard.insertText("继续输入");
  await expect(sourceLines).toContainText("# 源码自动保存继续输入# 光标测试");
  const preview = page.getByRole("tab", { name: "预览", exact: true });
  await preview.click();
  await expect(preview).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "源码", exact: true }).click();
  await source.focus();
  await expect(sourceLines).toContainText("# 源码自动保存继续输入# 光标测试");
  await release();
  await expect.poll(saved).toContain("# 源码自动保存# 光标测试");
  await expectBackgroundSave();
  await expect.poll(saved, { timeout: 12000 }).toContain("# 源码自动保存继续输入# 光标测试");
  await expectBackgroundSave();
  await expect(source).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(sourceLines).not.toContainText("继续输入");
  await page.keyboard.press("Control+y");
  await expect(sourceLines).toContainText("# 源码自动保存继续输入# 光标测试");
  console.log(
    "Background saves with a large attachment preserved focus, in-flight edits, undo and redo in visual and source views. Heading and custom shortcuts passed.",
  );
} finally {
  await app
    .evaluate(() => {
      (globalThis as TestMain).saveGate?.release?.();
    })
    .catch(() => {});
  await page.evaluate(() => window.mardikor!.setDirty(false)).catch(() => {});
  await app.close();
}

const standalone = path.join(run, "键盘独立文稿.md");
await fs.writeFile(standalone, "# 键盘验证\n\n链接文字\n\n末尾正文");
async function checkStandalone(
  check: (page: Page) => Promise<void>,
  data = profile,
) {
  const restarted = await launch(standalone, data);
  const page = await restarted.firstWindow();
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await check(page);
    expect(errors).toEqual([]);
  } finally {
    await page.evaluate(() => window.mardikor!.setDirty(false)).catch(() => {});
    await restarted.close();
  }
}
const standaloneBody = (page: Page) =>
  page.locator('.document-body[contenteditable="true"]');
const actionMenu = (page: Page) =>
  page.getByRole("dialog", { name: "Markdown 操作", exact: true });
const actionSearch = (page: Page) =>
  actionMenu(page).getByRole("combobox", { name: "搜索 Markdown 操作" });

await checkStandalone(async (page) => {
  const body = standaloneBody(page);
  const ribbon = page.getByRole("toolbar", { name: "正文格式", exact: true });
  const link = page.getByRole("dialog", { name: "链接", exact: true });
  const image = page.getByRole("dialog", { name: "图片", exact: true });
  await expect(
    ribbon.getByRole("button", { name: "插入图片", exact: true }),
  ).toHaveAttribute("title", "插入图片 (Ctrl+Alt+I)");
  await expect(
    ribbon.getByRole("button", { name: "插入链接", exact: true }),
  ).toHaveAttribute("title", "插入链接 (Ctrl+Alt+K)");
  await expect(
    ribbon.getByRole("button", { name: "移除链接", exact: true }),
  ).toHaveAttribute("title", "移除链接");
  await body.getByText("链接文字", { exact: true }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const selection = () => page.evaluate(() => window.getSelection()?.toString());
  await expect.poll(selection).toBe("链接文字");
  await page.keyboard.press("Control+k");
  await expect(link).toHaveCount(0);
  await expect.poll(selection).toBe("链接文字");
  await page.keyboard.press("Control+Alt+k");
  await expect(link.getByLabel("链接文字", { exact: true })).toHaveValue(
    "链接文字",
  );
  await expect(link.getByLabel("链接地址", { exact: true })).toBeFocused();
  await page.keyboard.insertText("https://example.com/keyboard");
  await page.keyboard.press("Enter");
  const anchor = body.getByRole("link", { name: "链接文字", exact: true });
  await expect(anchor).toHaveAttribute("href", "https://example.com/keyboard");
  await expect(body).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Shift+k");
  await expect(anchor).toBeVisible();
  await expect(link).toHaveCount(0);
  await page.keyboard.press("Control+Alt+i");
  await expect(image).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(body).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("/");
  await expect(body.getByText("末尾正文/", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+/");
  await expect(actionMenu(page)).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(body).not.toBeFocused();
  await body.getByText("末尾正文/", { exact: true }).click();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "中",
    selectionStart: 1,
    selectionEnd: 1,
  });
  const protectedKeys = await body.evaluate((dom) =>
    [
      { key: "h", code: "KeyH", ctrlKey: true, shiftKey: true },
      { key: "?", code: "Slash", ctrlKey: true, shiftKey: true },
      { key: "7", code: "Digit7", ctrlKey: true, shiftKey: true },
      { key: "Enter", code: "Enter" },
    ].map((init) =>
      dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      ),
    ),
  );
  expect(protectedKeys).toEqual([true, true, true, true]);
  await expect(actionMenu(page)).toHaveCount(0);
  await cdp.send("Input.imeSetComposition", {
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
  });
  await cdp.detach();
  await body.getByText("末尾正文/", { exact: true }).click();
  await page.keyboard.press("Control+Shift+h");
  await expect(body.locator("h2")).toHaveText("末尾正文/");
  const altGraphPassed = await body.evaluate((dom) => {
    const event = new KeyboardEvent("keydown", {
      key: "i",
      code: "KeyI",
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
      modifierAltGraph: true,
    });
    return [event.getModifierState("AltGraph"), dom.dispatchEvent(event)];
  });
  expect(altGraphPassed).toEqual([true, true]);
  await expect(image).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+d");
  await page.keyboard.insertText("无选区加粗");
  await expect(body.locator("strong")).toHaveText("无选区加粗");
  await page.keyboard.press("Control+Shift+d");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+/");
  const search = actionSearch(page);
  await expect(search).toBeFocused();
  await page.keyboard.insertText("image");
  await expect(
    actionMenu(page)
      .getByRole("option", { name: /插入图片/ })
      .locator("kbd"),
  ).toHaveText("Ctrl+Alt+I");
  await search.fill("T");
  const acceptedDuringComposition = await search.evaluate((dom) => {
    dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    const accepted = dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    dom.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    return accepted;
  });
  expect(acceptedDuringComposition).toBe(true);
  await expect(actionMenu(page)).toBeVisible();
  await page.keyboard.press("Enter");
  const table = page.getByRole("dialog", { name: "插入表格", exact: true });
  await expect(table.getByLabel("行数")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("2");
  await page.keyboard.press("Enter");
  await expect(body).toBeFocused();
  await page.keyboard.insertText("项目");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("状态");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("复习");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("完成");
  await page.keyboard.press("Control+Shift+g");
  await expect
    .poll(() => fs.readFile(standalone, "utf8"))
    .toMatch(/\| 项目\s+\| 状态\s+\|[\s\S]*\| 复习\s+\| 完成\s+\|/);
  await expect(page.locator(".editor-statusbar")).toContainText("所有更改已保存");
});
await checkStandalone(async (page) => {
  await expect(standaloneBody(page).locator("th")).toHaveText(["项目", "状态"]);
  await expect(standaloneBody(page).locator("tr").nth(1)).toContainText("复习");
});

const legacy = path.join(run, "legacy-profile");
new AppState(legacy).preferences({
  autosave: false,
  autosaveInterval: 5,
  directorySyncThreshold: 200,
  externalOpenView: "write",
});
const legacyFile = path.join(legacy, "workspace.json");
const legacyState = JSON.parse(await fs.readFile(legacyFile, "utf8"));
legacyState.preferences.shortcuts = { heading2: "Ctrl+/", bold: null };
await fs.writeFile(legacyFile, JSON.stringify(legacyState));
await checkStandalone(async (page) => {
  const body = standaloneBody(page);
  await body.getByText("链接文字", { exact: true }).click();
  await page.keyboard.press("Control+/");
  await expect(body.locator("h2", { hasText: "链接文字" })).toBeVisible();
  await expect(actionMenu(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Markdown 操作", exact: true }),
  ).toHaveAttribute("title", "Markdown 操作");
}, legacy);
console.log(
  "Restarted bindings, slash recording, input composition and AltGraph, standalone table reopen, and legacy conflicts passed.",
);
