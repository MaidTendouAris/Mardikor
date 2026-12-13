import { _electron as electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { AppState } from "../electron/state";
import { writeImportedMdk } from "../electron/mdk";

if (process.platform !== "win32") throw new Error("This smoke test requires Windows.");
const packaged = process.env.MARDIKOR_TEST_EXECUTABLE;
const binary = packaged ?? (createRequire(import.meta.url)("electron") as string);
const launchArgs = packaged ? [] : [process.cwd()];
const root = path.resolve(".test-artifacts", "prelaunch");
await fs.mkdir(root, { recursive: true });
const fixture = await fs.mkdtemp(path.join(root, "run-"));
const notes = path.join(fixture, "第一份文稿.mdk");
const otherNotes = path.join(fixture, "第二份文稿.md");
const video = path.join(fixture, "第一段视频.mp4");
const otherVideo = path.join(fixture, "第二段视频.mp4");
const loginArgument = "--background-prelaunch";
const run = promisify(execFile);
const intervals = [25, 25, 50];
const closedApps = new WeakSet<ElectronApplication>();
const source = (page: Page) => page.locator(".monaco-source .view-lines");
const player = (page: Page) => page.locator("video");
await fs.writeFile(otherNotes, "# 第二份\n\n独立正文\n");
writeImportedMdk(notes, [{
  path: "markdown/课文.md",
  content: "# 测试正文\n\n" + "这是预启动测试样稿。\n\n".repeat(150),
}], new Map());
for (const [file, size, freq] of [[video, "640x360", "440"], [otherVideo, "480x270", "660"]]) {
  await run("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=" + size + ":rate=30",
    "-f", "lavfi", "-i", "sine=frequency=" + freq + ":sample_rate=48000",
    "-t", "8", "-threads", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-movflags", "+faststart", file,
  ]);
}

async function start(args: string[], startAtLogin = false, backgroundPrelaunch = false) {
  const profile = await fs.mkdtemp(path.join(fixture, "profile-"));
  const state = new AppState(profile);
  expect(state.preferences()).toMatchObject({ startAtLogin: false, backgroundPrelaunch: false });
  state.preferences({
    ...state.preferences(), language: "zh-CN", externalOpenView: "source",
    autosave: false, autoCheckUpdates: false, startAtLogin, backgroundPrelaunch,
  });
  const env = {
    ...process.env, MARDIKOR_USER_DATA: profile, MARDIKOR_HEADLESS: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  const started = performance.now();
  const app = await electron.launch({ executablePath: binary, args: [...launchArgs, ...args], env, timeout: 30000 });
  app.on("close", () => closedApps.add(app));
  function open(...files: string[]) {
    const child = spawn(binary, [...launchArgs, ...files], { env, stdio: "ignore", windowsHide: true });
    return new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error("Secondary instance exited: " + code));
      });
    });
  }
  return { app, open, started, profile };
}

async function browsers(app: ElectronApplication) {
  return app.evaluate(async ({ BrowserWindow }) => Promise.all(BrowserWindow.getAllWindows().map(async (window) => ({
    id: window.id,
    title: window.getTitle(),
    visible: window.isVisible(),
    media: window.webContents.getURL().endsWith("/media-viewer.html"),
    hasMedia: await window.webContents.session.protocol.isProtocolHandled("mardikor-media"),
  }))));
}

async function matchingPage(app: ElectronApplication, title: string) {
  let id: number | undefined;
  await expect.poll(async () => {
    id = (await browsers(app)).find((window) => window.title.includes(title) && window.visible)?.id;
    return Boolean(id);
  }, { message: `Visible window title: ${title}`, intervals, timeout: 15000 }).toBe(true);
  let page: Page | undefined;
  await expect.poll(async () => {
    for (const candidate of app.windows()) {
      const window = await app.browserWindow(candidate);
      if ((await window.evaluate((native) => native.id)) === id) { page = candidate; break; }
    }
    return Boolean(page);
  }, { intervals, timeout: 15000 }).toBe(true);
  return { page: page!, id: id! };
}

async function readySlots(app: ElectronApplication) {
  await expect.poll(async () => {
    const windows = await browsers(app);
    return windows.filter((window) => !window.visible && window.title === "Mardikor").length;
  }, { intervals, timeout: 15000 }).toBe(2);
  const windows = await browsers(app);
  const workspaceSlot = windows.find((window) => !window.visible && !window.media)!;
  const mediaSlot = windows.find((window) => !window.visible && window.media)!;
  let workspace: Page | undefined;
  await expect.poll(async () => {
    for (const page of app.windows()) {
      if (!page.url().endsWith("/index.html")) continue;
      if (await page.evaluate(async () => !!document.querySelector("#app button") &&
        (await window.mardikor?.startup())?.prewarming).catch(() => false)) {
        workspace = page;
        return true;
      }
    }
    return false;
  }, { intervals, timeout: 15000 }).toBe(true);
  // Give both hidden renderers time to initialize and acknowledge readiness.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(mediaSlot.hasMedia).toBe(true);
  expect(await app.evaluate(async ({ BrowserWindow }, id) => {
    const session = BrowserWindow.fromId(id)!.webContents.session;
    return (await session.fetch("mardikor-media://stream/unassigned")).status;
  }, mediaSlot.id)).toBe(404);
  expect(await workspace!.locator(".monaco-source").count()).toBe(0);
  return { workspaceSlot, mediaSlot };
}

async function firstFrame(page: Page) {
  await player(page).waitFor({ state: "visible", timeout: 10000 }).catch(async (error) => {
    const info = await page.evaluate(() => ({ title: document.title, body: document.body.innerText }));
    throw new Error(JSON.stringify(info), { cause: error });
  });
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    if (!video || video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth) return false;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.drawImage(video, 0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3] === 255;
  }, undefined, { polling: 20, timeout: 15000 });
}

async function editable(page: Page) {
  await source(page).waitFor({ state: "visible", timeout: 15000 });
  await expect(source(page)).toContainText("测试正文");
  await expect(page.getByRole("textbox", { name: "源码编辑器", exact: true })).toBeEditable();
}

async function playing(app: ElectronApplication, page: Page, id: number) {
  const bounds = (await player(page).boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const started = performance.now();
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => app.evaluate(({ BrowserWindow }, windowId) =>
    BrowserWindow.fromId(windowId)?.webContents.isCurrentlyAudible(), id),
  { intervals: [10, 10, 20], timeout: 10000 }).toBe(true);
  return Math.round(performance.now() - started);
}

async function close(app: ElectronApplication) {
  if (!closedApps.has(app)) await app.close();
}

async function exerciseColdFallback() {
  const { app } = await start([loginArgument, notes, video], true);
  try {
    const document = await matchingPage(app, path.basename(notes));
    const media = await matchingPage(app, path.basename(video));
    const slots = await readySlots(app);
    expect(document.id).toBeLessThan(slots.workspaceSlot.id);
    expect(media.id).toBeLessThan(slots.mediaSlot.id);
    await Promise.all([editable(document.page), firstFrame(media.page)]);
    console.log("Files requested before the slots were ready used the cold opening path.");
  } finally {
    await close(app);
  }
}

async function exerciseWindows() {
  const { app, open, profile } = await start([loginArgument], true);
  try {
    const slots = await readySlots(app);
    expect(await browsers(app)).toHaveLength(2);
    const secondInstance = open(notes, otherNotes, video, otherVideo);
    const first = await matchingPage(app, path.basename(notes));
    const second = await matchingPage(app, path.basename(otherNotes));
    const clip = await matchingPage(app, path.basename(video));
    const otherClip = await matchingPage(app, path.basename(otherVideo));
    await secondInstance;
    expect(first.id).toBe(slots.workspaceSlot.id);
    expect(clip.id).toBe(slots.mediaSlot.id);
    expect(new Set([first.id, second.id, clip.id, otherClip.id]).size).toBe(4);
    await editable(first.page);
    await expect(source(second.page)).toContainText("独立正文");
    const confirmEdit = async (page: Page) => {
      await page.getByRole("textbox", { name: "源码编辑器", exact: true }).focus();
      await page.keyboard.press("Control+Home");
      await page.keyboard.insertText("本窗草稿");
      await expect(source(page)).toContainText("本窗草稿");
    };
    await confirmEdit(first.page);
    await expect(source(second.page)).not.toContainText("本窗草稿");
    await first.page.keyboard.press("Control+z");
    await expect(source(first.page)).not.toContainText("本窗草稿");
    const profiles = new AppState(profile);
    expect(profiles.preferences().startAtLogin).toBe(true);
    for (const { page } of [clip, otherClip]) {
      await (await app.browserWindow(page)).evaluate((window) => window.focus());
      await firstFrame(page);
    }
    expect(await player(clip.page).evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(640);
    expect(await player(otherClip.page).evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(480);
    const info = await clip.page.evaluate(() => window.mardikorMedia!.info());
    expect(info?.src).toBeTruthy();
    expect(await app.evaluate(async ({ BrowserWindow }, { id, src }) => {
      const session = BrowserWindow.fromId(id)!.webContents.session;
      return (await session.fetch(src)).status;
    }, { id: otherClip.id, src: info!.src! })).toBe(404);
    await player(clip.page).evaluate((el: HTMLVideoElement) => { el.currentTime = 2; });
    expect(await player(otherClip.page).evaluate((el: HTMLVideoElement) => el.currentTime)).toBe(0);
    expect(await app.evaluate(({ BrowserWindow }) => {
      const sessions = BrowserWindow.getAllWindows().map((window) => window.webContents.session);
      return new Set(sessions).size === sessions.length;
    })).toBe(true);
    console.log("Silent boot, single-use slots, document undo, playback and session isolation passed.");
  } finally {
    await close(app);
  }
}

async function exerciseTray() {
  const { app, open, profile } = await start([]);
  try {
    const home = await app.firstWindow();
    await home.getByRole("button", { name: "应用设置", exact: true }).click();
    const background = home.getByRole("switch", { name: "后台预启动", exact: true });
    const login = home.getByRole("switch", { name: "登录 Windows 时启动", exact: true });
    await expect(background).not.toBeChecked();
    await expect(login).not.toBeChecked();
    let loginRegistry = false;
    if (packaged && process.env.MARDIKOR_TEST_LOGIN_REGISTRY === "1") {
      const readRun = () => run("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", "Mardikor.Prelaunch"])
        .then(({ stdout }) => stdout.trim()).catch(() => "");
      const query = () => app.evaluate(({ app }) => app.getLoginItemSettings({
        path: app.getPath("exe"), args: ["--background-prelaunch"],
      }));
      const old = await query();
      expect(old.launchItems.some((item) => item.name === "Mardikor.Prelaunch")).toBe(false);
      expect(await readRun()).toBe("");
      try {
        await login.check();
        await home.getByRole("button", { name: "保存偏好" }).click();
        await expect.poll(() => new AppState(profile).preferences().startAtLogin).toBe(true);
        const item = (await query()).launchItems.find((item) => item.name === "Mardikor.Prelaunch");
        const command = (await readRun()).split(/REG_SZ\s+/u)[1];
        const exe = path.normalize(binary);
        const commands = [`"${exe}" ${loginArgument}`];
        if (!exe.includes(" ")) commands.push(`${exe} ${loginArgument}`);
        expect(commands).toContain(command);
        expect(item).toMatchObject({ scope: "user", enabled: true });
        loginRegistry = true;
      } finally {
        await login.uncheck();
        await home.getByRole("button", { name: "保存偏好" }).click();
        await expect.poll(readRun).toBe("");
      }
    }
    await app.evaluate(({ Tray }) => {
      const original = Tray.prototype.setContextMenu;
      Tray.prototype.setContextMenu = function (menu) {
        Object.assign(globalThis, { prelaunchTestTrayMenu: menu, prelaunchTestTray: this });
        original.call(this, menu);
      };
    });
    await background.check();
    await home.getByRole("button", { name: "保存偏好" }).click();
    const slots = await readySlots(app);
    await app.evaluate(({ BrowserWindow }) => {
      const home = BrowserWindow.getAllWindows().find((window) => window.isVisible());
      home?.close();
    });
    await expect.poll(async () => (await browsers(app)).every((window) => !window.visible)).toBe(true);
    await open();
    const foreground = await matchingPage(app, "Mardikor");
    expect(foreground.id).toBe(slots.workspaceSlot.id);
    const closed = foreground.page.waitForEvent("close");
    await (await app.browserWindow(foreground.page)).evaluate((window) => window.close());
    await closed;
    await expect.poll(async () => (await browsers(app)).every((window) => !window.visible)).toBe(true);
    async function trayAction(label: string) {
      await app.evaluate((_electron, label) => {
        const menu = Reflect.get(globalThis, "prelaunchTestTrayMenu") as Electron.Menu;
        menu.items.find((item) => item.label === label)!.click();
      }, label);
    }
    await trayAction("打开 Mardikor");
    await matchingPage(app, "Mardikor");
    await open(otherNotes, video);
    await matchingPage(app, path.basename(otherNotes));
    const clip = await matchingPage(app, path.basename(video));
    await trayAction("停止预启动");
    await expect.poll(async () => (await browsers(app)).length).toBe(3);
    expect((await browsers(app)).every((window) => window.visible)).toBe(true);
    await (await app.browserWindow(clip.page)).evaluate((window) => window.focus());
    await firstFrame(clip.page);
    await expect.poll(() => app.evaluate(() =>
      Reflect.get(globalThis, "prelaunchTestTray").isDestroyed())).toBe(true);
    expect(new AppState(profile).preferences().backgroundPrelaunch).toBe(true);
    const exiting = app.waitForEvent("close", { timeout: 15000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.close()))
      .catch(() => {});
    await exiting;
    console.log("Tray open/stop, manual launch, preference preservation and last-window exit passed.");
    if (loginRegistry) console.log("Native Windows login registration and removal passed.");
    return loginRegistry;
  } finally {
    await close(app);
  }
}

async function measure(warm: boolean, kind: "document" | "video") {
  const { app, open, started } = await start(warm ? [loginArgument] : [kind === "document" ? notes : video], warm);
  try {
    const slots = warm ? await readySlots(app) : undefined;
    const memoryMiB = warm ? (await app.evaluate(({ app }) =>
      app.getAppMetrics().reduce((total, item) => total + item.memory.workingSetSize, 0))) / 1024 : 0;
    const time = warm ? performance.now() : started;
    const file = kind === "document" ? notes : video;
    const dispatch = warm ? open(file) : undefined;
    const { page, id } = await matchingPage(app, path.basename(file));
    if (kind === "document") await editable(page);
    else await firstFrame(page);
    const openMs = Math.round(performance.now() - time);
    await dispatch;
    if (slots) expect(id).toBe(kind === "document" ? slots.workspaceSlot.id : slots.mediaSlot.id);
    const audibleMs = kind === "video" ? await playing(app, page, id) : undefined;
    return { openMs, audibleMs, memoryMiB: Math.round(memoryMiB) };
  } finally {
    await close(app);
  }
}

await exerciseColdFallback();
await exerciseWindows();
const loginRegistry = await exerciseTray();
const samples = [];
const count = Number(process.env.MARDIKOR_PRELAUNCH_SAMPLES ?? "0");
for (let index = 0; index < count; index++) {
  for (const kind of ["document", "video"] as const) {
    for (const warm of index % 2 === 0 ? [false, true] : [true, false]) {
      samples.push({ index, kind, warm, ...await measure(warm, kind) });
      console.log(samples.at(-1));
    }
  }
}
const report = path.join(fixture, "results.json");
await fs.writeFile(report, JSON.stringify({ binary, loginRegistry, samples }, null, 2) + "\n");
console.log(report);
