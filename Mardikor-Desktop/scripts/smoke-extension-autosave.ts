import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";

const root = path.resolve(".test-artifacts/markdown-extensions");
const run = await fs.mkdtemp(path.join(root, "autosave-"));
const file = path.join(run, "review.mdk");
const profile = path.join(run, "profile");
const body = "markdown/001.md";
const selected = "应核对单位";
const original =
  "# 观测\r\n\r\n" +
  selected +
  "\r\n\r\n" +
  "独立段落。\r\n\r\n".repeat(180).trimEnd();
const expected = original.replace(
  selected,
  "{==应核对单位==}{>>单位是否为米？<<}",
);
mdk.createMdkProject(file, "01");
mdk.saveMdkTextFile(file, body, original);
function preferences(autosave: boolean) {
  new AppState(profile).preferences({
    language: "zh-CN",
    autosave,
    autosaveInterval: 5,
    directorySyncThreshold: 200,
    pageLength: 2000,
  });
}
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
  await expect(page.locator(".document-title")).toContainText(body, {
    timeout: 30000,
  });
  return { app, page };
}
preferences(false);
const { app, page } = await launch();
try {
  await page.getByRole("tab", { name: "编辑", exact: true }).click();
  const paragraph = page
    .locator(".document-body")
    .getByText(selected, { exact: true });
  await paragraph.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "审阅批注", exact: true }).click();
  await page
    .getByRole("textbox", { name: "添加审阅批注", exact: true })
    .fill("单位是否为米？");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确定", exact: true })
    .click();
  await expect
    .poll(
      async () => {
        const draft = await page.evaluate(
          (file) => window.mardikor!.recovery(file),
          file,
        );
        return draft?.texts?.map(({ path }) => path).sort();
      },
      { timeout: 12000 },
    )
    .toEqual(["markdown/001.md", "mdk.toml"]);
  expect(mdk.readMdkTextFile(file, body).content).toBe(original);
  expect(mdk.openMdkProject(file).features?.optional).toEqual([]);
  await page.evaluate(() => window.mardikor!.setDirty(false));
} finally {
  await app.close();
}
preferences(true);
const reopened = await launch();
try {
  await reopened.page
    .getByRole("button", { name: "恢复草稿", exact: true })
    .click();
  await expect
    .poll(
      () => {
        const snapshot = mdk.openMdkProject(file);
        return {
          features: snapshot.features?.optional,
          body: mdk.readMdkTextFile(file, body).content,
        };
      },
      { timeout: 15000 },
    )
    .toEqual({ features: ["mdk.criticmarkup@1"], body: expected });
  await reopened.page
    .getByRole("tab", { name: "源码", exact: true })
    .first()
    .click();
  if ((await reopened.page.locator(".editor-group-slot").count()) === 1)
    await reopened.page
      .getByRole("button", { name: "向右拆分编辑器", exact: true })
      .click();
  await expect(reopened.page.locator(".editor-group-slot")).toHaveCount(2);
  console.log(
    "first insertion, paginated visual editor, two-file recovery, auto-save, and split editors verified",
  );
} finally {
  await reopened.app.close();
}
