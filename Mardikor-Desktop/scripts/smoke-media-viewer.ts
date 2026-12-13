import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { _electron as electron, expect, type Locator } from "@playwright/test";
import { AppState } from "../electron/state";
import {
  createMdkProject,
  importMdkResource,
  saveMdkTextFile,
} from "../electron/mdk";

// A two-second 32×24 VP8 color clip keeps this test independent of FFmpeg.
const webm = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMtEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggMX7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhA7msoDgkLCBILqBGJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMi4wMDAwMDAwMDAAH0O2dUGa54EAo76BAACAEAMAnQEqIAAYAABHCIWFiJmEiAICAnWqA/gD+gIIWS6QcP79bvP/5G/j50b/yOP//Eqe44nj//xGgKOwgQD6APEBAAUQrAAYDFFPkNuUcEN7AP7tTd/xpjz8D0A73/9b+S/t/Jf3AfzD1qAAo6+BAfQA0QEABRCsABgAKlf0DAC1zAD+7U3f8aY8/A9AO9//W/kv7fyX9wH8w9agAKOvgQLuANEBAAUQrAAYACpX9AwAtcwA/u1N3/GmPPwPQDvf/1v5L+38l/cB/MPWoACjr4ED6ADRAQAFEKwAGAAqV/QMALXMAP7tTd/xpjz8D0A73/9b+S/t/Jf3AfzD1qAAo6+BBOIA0QEABRCsABgAKlf0DAC1zAD+7U3f8aY8/A9AO9//W/kv7fyX9wH8w9agAKOvgQXcANEBAAUQrAAYACpX9AwAtcwA/u1N3/GmPPwPQDvf/1v5L+38l/cB/MPWoACjroEG1gDRAQAFEBAUYAB5X9AwAQQ4AP79bvP/+Rv4+dG/8jj//4lT3HE8f/+I0AAcU7trkbuPs4EAt4r3gQHxggF38IED",
  "base64",
);

function wav() {
  const bytes = Buffer.alloc(44 + 12 * 8000 * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let offset = 44, i = 0; offset < bytes.length; offset += 2, i++)
    bytes.writeInt16LE(Math.round(Math.sin(i * Math.PI / 40) * 1024), offset);
  return bytes;
}

const root = path.resolve(".test-artifacts");
await fs.mkdir(root, { recursive: true });
const directory = await fs.mkdtemp(path.join(root, "media-viewer-"));
const profile = path.join(directory, "profile");
const state = new AppState(profile);
state.windowSize({ width: 1720, height: 980, maximized: false });
state.preferences({
  ...state.preferences(),
  language: "zh-CN",
  autoCheckUpdates: false,
  autosave: false,
});
const project = path.join(directory, "media.mdk");
const standalone = path.join(directory, "standalone.md");
const pngFile = path.join(directory, "测试图片.png");
const audioFile = path.join(directory, "sound.wav");
const videoFile = path.join(directory, "video.webm");
const unsupportedFile = path.join(directory, "unsupported.wmv");
const opaqueFile = path.join(directory, "run 100%#1");
const textFile = path.join(directory, "attachment.html");
const emptyFile = path.join(directory, "empty");
const savedFile = path.join(directory, "saved.png");
const png = await fs.readFile("assets/icon.png");
await Promise.all([
  fs.writeFile(pngFile, png),
  fs.writeFile(audioFile, wav()),
  fs.writeFile(videoFile, webm),
  fs.writeFile(unsupportedFile, "Not a supported video stream"),
  fs.writeFile(
    opaqueFile,
    Buffer.from([0, 0xff, 0x4d, 0x44, 0x4b, 0xd, 0xa, 0x80]),
  ),
  fs.writeFile(
    textFile,
    '<script id="attachment-code">throw new Error("must stay text")</script>',
  ),
  fs.writeFile(emptyFile, ""),
  fs.writeFile(
    standalone,
    "# Standalone\n\n预览正文\n\n[跳到标题](#standalone)\n\n![图片](测试图片.png)\n\n[独立文稿音频](sound.wav)\n\n[独立文稿视频](video.webm)\n",
  ),
]);
createMdkProject(project, "00");
const image = importMdkResource(project, pngFile, "image").path;
const audio = importMdkResource(project, audioFile, "audio").path;
const video = importMdkResource(project, videoFile, "video").path;
const unsupported = importMdkResource(project, unsupportedFile, "video").path;
const opaque = importMdkResource(project, opaqueFile, "other").path;
const html = importMdkResource(project, textFile, "other").path;
const empty = importMdkResource(project, emptyFile, "other").path;
saveMdkTextFile(
  project,
  "markdown/001.md",
  [
    "# Media",
    "普通文字",
    `![测试图片](../${image})`,
    `[音频样本](../${audio})`,
    `[视频样本](../${video})`,
    `[不支持的视频](../${unsupported})`,
    `[原始采样记录](../${opaque.split("/").map(encodeURIComponent).join("/")})`,
    `[HTML 附件](../${html})`,
    `[零字节附件](../${empty})`,
  ].join("\n\n"),
);

const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
const env = {
  ...process.env,
  MARDIKOR_USER_DATA: profile,
  MARDIKOR_HEADLESS: "offscreen",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const app = await electron.launch({
  ...(executablePath
    ? { executablePath, args: ["--mute-audio", project] }
    : { args: [".", "--mute-audio", project] }),
  env,
});
const editor = await app.firstWindow();
editor.setDefaultTimeout(15000);
const menu = editor.getByRole("menu", { name: /^(正文右键菜单|预览右键菜单|媒体播放菜单)$/ });
const menuItem = (name: string) =>
  menu.getByRole("menuitem", { name, exact: true });
const pageErrors: string[] = [];
editor.on("pageerror", (error) => pageErrors.push(error.message));

async function renderedColor(target: Locator, pseudo = "") {
  return target.evaluate((el, part) => {
    const context = document.createElement("canvas").getContext("2d")!;
    context.fillStyle = getComputedStyle(el, part || null).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, pseudo);
}

async function expectGray(target: Locator, pseudo = "") {
  await expect.poll(async () => {
    const [r, g, b, alpha] = await renderedColor(target, pseudo);
    return alpha > 240 && Math.max(r, g, b) - Math.min(r, g, b) <= 1;
  }).toBe(true);
}

async function expectRed(target: Locator, pseudo = "") {
  await expect.poll(async () => {
    const [r, g, b, alpha] = await renderedColor(target, pseudo);
    return alpha > 120 && r > Math.max(g, b) + 4;
  }).toBe(true);
}

async function expectVideoChrome(scene: Locator) {
  const overlay = scene.locator(".media-playback-overlay");
  await expect(scene).toHaveCSS("outline-style", "none");
  await expect(scene).toHaveCSS("border-top-width", "0px");
  assert.equal(await scene.locator(".media-player-surface").evaluate(el =>
    getComputedStyle(el, "::after").content), "none");
  await expectRed(overlay);
  await expect(overlay).toHaveCSS("background-image", "none");
  await expect(overlay).toHaveCSS("backdrop-filter", "blur(20px) saturate(1.25)");
  await expectRed(overlay.locator(".player-slider-track").first(), "::before");
  const player = (await scene.boundingBox())!;
  const bar = (await overlay.boundingBox())!;
  assert.ok(bar.width >= player.width * 0.9 && bar.width <= player.width);
  assert.ok(Math.abs(bar.x - player.x - (player.width - bar.width) / 2) < 1);
}

async function expectFirstFrame(video: Locator) {
  await video.scrollIntoViewIfNeeded();
  await expect.poll(() => video.evaluate((media: HTMLVideoElement) => {
    if (media.readyState < media.HAVE_CURRENT_DATA || !media.videoWidth) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.drawImage(media, 8, 8, 1, 1, 0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    return [media.paused, media.currentTime, media.played.length, alpha === 255 && red > green + 20 && red > blue + 20];
  })).toEqual([true, 0, 0, true]);
  await expect(video.locator("..").locator(".media-video-caption")).toHaveCount(0);
}

const clipboardImageSize = () => app.evaluate(async ({ clipboard }) => {
  const item = (await clipboard.read()).find(({ types }) => types.includes("image/png"));
  if (!item) return null;
  const png = Buffer.from(await (await item.getType("image/png")).arrayBuffer());
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
});

async function expectCapturedFrame(image: Locator) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([32, 24]);
}

async function openMenu(target: Locator, label: string) {
  await editor.bringToFront();
  await target.scrollIntoViewIfNeeded();
  await editor.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await target.click({ button: "right" });
  await expect(
    menuItem(label),
    `Media context menu for ${(await target.getAttribute("href")) ?? label}`,
  ).toBeVisible();
}

async function openViewer(target: Locator, label: string) {
  await openMenu(target, label);
  const [viewer] = await Promise.all([
    app.waitForEvent("window"),
    menuItem(label).click(),
  ]);
  viewer.setDefaultTimeout(15000);
  viewer.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(viewer.locator(".media-viewer")).toBeVisible();
  return viewer;
}

try {
  await editor.getByRole("tab", { name: "编辑", exact: true }).click();
  const text = editor
    .locator(".document-body p")
    .filter({ hasText: "普通文字" });
  await text.click();
  await editor.keyboard.press("Home");
  await editor.keyboard.press("Shift+End");
  await text.click({ button: "right" });
  await expect(menuItem("复制为 Markdown")).toBeEnabled();
  await expect(menuItem("查看图片")).toHaveCount(0);
  await editor.keyboard.press("Escape");

  const imageTarget = editor.locator(".document-body img[data-mdk-ref]");
  const viewer = await openViewer(imageTarget, "查看图片");
  await expect(viewer.getByRole("img", { name: "测试图片.png" })).toBeVisible();
  await expect(viewer.locator(".media-viewer-filename p")).toContainText(
    /\d+ × \d+/,
  );
  assert.equal(await viewer.evaluate(() => !!window.mardikor), false);
  assert.equal(await editor.evaluate(() => !!window.mardikorMedia), false);
  const stage = viewer.getByRole("region", { name: "图片查看器" });
  const previewImage = viewer.getByRole("img", { name: "测试图片.png" });
  await expect(stage).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(stage).toHaveCSS("background-image", "none");
  await expect(
    viewer.getByRole("button", { name: "适应窗口" }),
  ).toHaveAttribute("aria-pressed", "true");
  const before = (await previewImage.boundingBox())!;
  const stageBounds = (await stage.boundingBox())!;
  // Start from the black padding with the whole picture already fitted.
  await viewer.mouse.move(stageBounds.x + 25, stageBounds.y + 25);
  await viewer.mouse.down({ button: "left" });
  await viewer.mouse.move(stageBounds.x + 155, stageBounds.y + 83, {
    steps: 4,
  });
  await viewer.mouse.up({ button: "left" });
  const after = (await previewImage.boundingBox())!;
  assert.ok(Math.abs(after.x - before.x - 130) < 1);
  assert.ok(Math.abs(after.y - before.y - 58) < 1);
  await stage.click({ button: "right" });
  await viewer
    .getByRole("menu", { name: "图片查看菜单" })
    .getByRole("menuitem", { name: "重置视图" })
    .click();
  await expect(previewImage).toHaveAttribute(
    "style",
    /translate\(0px, 0px\) rotate\(0deg\)/,
  );
  await viewer.getByRole("button", { name: "最大化", exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "还原", exact: true }),
  ).toBeVisible();
  await viewer.getByRole("button", { name: "还原", exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "最大化", exact: true }),
  ).toBeVisible();
  const nativeViewer = await app.browserWindow(viewer);
  await viewer.getByRole("button", { name: "最小化", exact: true }).click();
  await expect
    .poll(() => nativeViewer.evaluate((window) => window.isMinimized()))
    .toBe(true);
  await nativeViewer.evaluate((window) => window.restore());
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI) {
    await viewer.screenshot({ path: path.join(directory, "viewer.png") });
  }
  const fit = await viewer.locator("output").textContent();
  await viewer.getByRole("button", { name: "放大图片" }).click();
  await expect(viewer.locator("output")).not.toHaveText(fit!);
  await viewer.getByRole("button", { name: "实际大小" }).click();
  await expect(viewer.locator("output")).toHaveText("100%");
  await viewer.getByRole("button", { name: "向右旋转" }).click();
  await expect(viewer.locator(".media-viewer-stage img")).toHaveAttribute(
    "style",
    /rotate\(90deg\)/,
  );
  await viewer.getByRole("button", { name: "水平翻转" }).click();
  await expect(
    viewer.getByRole("button", { name: "水平翻转" }),
  ).toHaveAttribute("aria-pressed", "true");
  await viewer.getByRole("button", { name: "复制图片" }).click();
  await expect(
    viewer
      .getByRole("status", { name: "" })
      .filter({ hasText: "图片已复制。" }),
  ).toBeVisible();
  assert.ok(await app.evaluate(({ clipboard }) => clipboard.has("image/png")));
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, savedFile);
  await viewer.getByRole("button", { name: "另存原文件" }).click();
  await expect(
    viewer.getByText("已保存原文件。", { exact: true }),
  ).toBeVisible();
  assert.deepEqual(await fs.readFile(savedFile), png);
  await viewer.getByRole("button", { name: "全屏显示", exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "退出全屏", exact: true }),
  ).toBeVisible();
  await expect(viewer.locator(".media-viewer-titlebar")).toBeHidden();
  await viewer.getByRole("button", { name: "退出全屏", exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "全屏显示", exact: true }),
  ).toBeVisible();
  const viewerClosed = viewer.waitForEvent("close");
  await viewer.getByRole("button", { name: "关闭窗口", exact: true }).click().catch((error) => {
    if (!viewer.isClosed()) throw error;
  });
  await viewerClosed;
  await imageTarget.click({ button: "right" });
  await expect(menuItem("编辑图片")).toBeVisible();
  await expect(menuItem("移除图片")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /粘贴/ })).toHaveCount(0);
  await editor.keyboard.press("Escape");

  const audioViewer = await openViewer(
    editor.locator(".document-body a").filter({ hasText: "音频样本" }),
    "播放音频",
  );
  const player = audioViewer.locator("audio");
  await expect
    .poll(() => player.evaluate((el: HTMLAudioElement) => el.duration))
    .toBe(12);
  assert.equal(await player.evaluate((el: HTMLAudioElement) => el.volume), 0.3);
  await expect(player).not.toHaveAttribute("controls", "");
  const audioBar = audioViewer.getByRole("group", { name: "媒体播放控件" });
  const audioPlay = audioBar.getByRole("button", { name: "播放", exact: true });
  const audioProgress = audioBar.getByRole("slider", { name: "播放进度" });
  const audioVolume = audioBar.getByRole("slider", { name: "音量" });
  const audioLoop = audioBar.getByRole("button", { name: "循环播放" });
  await expect(audioVolume).toBeVisible();
  const toggleStyle = await audioPlay.evaluate(button => ({
    target: button.getBoundingClientRect().width,
    face: parseFloat(getComputedStyle(button, "::before").width),
  }));
  assert.ok(toggleStyle.target >= 40 && toggleStyle.face >= 34 && toggleStyle.face <= toggleStyle.target);
  await expectGray(audioPlay, "::before");
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "30%");
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI) {
    await audioViewer.screenshot({ path: path.join(directory, "audio-window.png") });
  }
  const nativeAudio = await app.browserWindow(audioViewer);
  const audioBounds = await nativeAudio.evaluate((win) => win.getBounds());
  const pin = audioViewer.getByRole("button", { name: "窗口置顶" });
  await pin.click();
  await expect.poll(() => nativeAudio.evaluate((win) => win.isAlwaysOnTop())).toBe(true);
  await audioViewer.getByRole("button", { name: "取消置顶" }).click();
  await expect.poll(() => nativeAudio.evaluate((win) => win.isAlwaysOnTop())).toBe(false);
  await audioViewer.getByRole("button", { name: "迷你播放器" }).click();
  await expect(audioViewer.locator(".media-viewer")).toHaveAttribute("data-compact", "true");
  // Windows rounds DIP bounds through physical pixels on scaled monitors.
  await expect.poll(() => nativeAudio.evaluate((win) => win.getBounds().width)).toBeLessThanOrEqual(444);
  await expect.poll(() => nativeAudio.evaluate((win) => win.isAlwaysOnTop())).toBe(true);
  await expect(audioPlay).toBeVisible();
  await expect(audioVolume).toBeVisible();
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await audioViewer.screenshot({ path: path.join(directory, "audio-mini.png") });
  await audioViewer.getByRole("button", { name: "恢复常规窗口" }).click();
  await expect.poll(async () => {
    const bounds = await nativeAudio.evaluate((win) => win.getBounds());
    return Math.max(...(["width", "height", "x", "y"] as const).map(key => Math.abs(bounds[key] - audioBounds[key])));
  }).toBeLessThanOrEqual(4);
  await expect.poll(() => nativeAudio.evaluate((win) => win.isAlwaysOnTop())).toBe(false);
  const restored = await nativeAudio.evaluate((win) => win.getBounds());
  for (let i = 0; i < 3; i++) {
    await audioViewer.getByRole("button", { name: "迷你播放器" }).click();
    await audioViewer.getByRole("button", { name: "恢复常规窗口" }).click();
    await expect.poll(() => nativeAudio.evaluate((win) => win.getBounds())).toEqual(restored);
  }
  const timeline = (await audioProgress.locator(".player-slider-track").boundingBox())!;
  await audioViewer.mouse.move(timeline.x + timeline.width / 4, timeline.y + 2);
  await audioViewer.mouse.down();
  await audioViewer.mouse.move(timeline.x + timeline.width / 2, timeline.y + 2, { steps: 8 });
  await expect(audioProgress).toHaveAttribute("data-dragging", "true");
  assert.equal(await player.evaluate((el: HTMLAudioElement) => el.currentTime), 0);
  await audioViewer.mouse.up();
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(6, 1);
  await audioProgress.press("Home");
  await audioViewer.mouse.move(4, 4);
  await audioVolume.press("ArrowRight");
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "31%");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.volume)).toBe(0.31);
  await audioBar.getByRole("button", { name: "静音", exact: true }).click();
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "0%");
  await audioBar.getByRole("button", { name: "取消静音", exact: true }).click();
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "31%");
  await audioBar.getByRole("combobox", { name: "播放速度" }).click();
  await audioViewer.getByRole("option", { name: "1.5×", exact: true }).click();
  await expect
    .poll(() => player.evaluate((el: HTMLAudioElement) => el.playbackRate))
    .toBe(1.5);
  await audioLoop.click();
  await expect(audioLoop).toHaveAttribute("aria-pressed", "true");
  assert.equal(await player.evaluate((el: HTMLAudioElement) => el.loop), true);
  await audioProgress.press("End");
  await audioProgress.press("ArrowLeft");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(11.99);
  await audioProgress.press("Home");
  await app.evaluate(({ powerSaveBlocker }) => {
    const start = powerSaveBlocker.start.bind(powerSaveBlocker);
    powerSaveBlocker.start = (kind) => {
      const id = start(kind);
      Object.assign(globalThis, { playbackBlocker: id });
      return id;
    };
  });
  const activeBlocker = () => app.evaluate(({ powerSaveBlocker }) => {
    const id = (globalThis as typeof globalThis & { playbackBlocker?: number }).playbackBlocker;
    return id !== undefined && powerSaveBlocker.isStarted(id);
  });
  await audioPlay.click();
  const audioPause = audioBar.getByRole("button", { name: "暂停", exact: true });
  await expect(audioPause).toBeVisible();
  await expect.poll(activeBlocker).toBe(true);
  await expect.poll(() => audioViewer.evaluate(() => navigator.mediaSession.playbackState)).toBe("playing");
  await expect
    .poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeGreaterThan(0);
  await audioPause.click();
  await expect(audioPlay).toBeVisible();
  await expect.poll(activeBlocker).toBe(false);
  await expect.poll(() => audioViewer.evaluate(() => navigator.mediaSession.playbackState)).toBe("paused");

  const audioScene = audioViewer.locator(".media-player");
  await audioScene.press("5");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(6);
  await audioScene.press("m");
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "0%");
  await audioScene.press("m");
  await audioScene.press("j");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(0);
  await audioBar.getByRole("button", { name: "前进 10 秒" }).click();
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(10);
  await audioBar.getByRole("button", { name: "显示剩余时间" }).click();
  await expect(audioBar.locator(".media-playback-time")).toContainText("−0:02");
  await audioScene.press("2");
  await audioBar.getByRole("button", { name: "设置复读起点 A" }).click();
  await audioScene.press("3");
  await audioScene.press("b");
  await expect(audioScene.locator(".media-repeat-range")).toHaveAttribute("data-complete", "true");
  await expect(audioLoop).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(2.4);
  await player.evaluate((el: HTMLAudioElement) => {
    el.addEventListener("seeking", () => { el.dataset.looped = String(el.currentTime); }, { once: true });
  });
  await audioScene.press("k");
  await expect(player).toHaveAttribute("data-looped", "2.4");
  await audioScene.press("k");
  await audioBar.getByRole("button", { name: "取消 A–B 复读" }).click();
  await expect(audioScene.locator(".media-repeat-range")).toHaveCount(0);
  await audioProgress.press("Home");
  await audioScene.press("ArrowRight");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(5);
  await audioScene.press("ArrowLeft");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(0);
  await audioScene.press("ArrowUp");
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "36%");
  await audioScene.press("ArrowDown");
  await expect(audioVolume).toHaveAttribute("aria-valuetext", "31%");
  await audioScene.focus();
  await audioViewer.keyboard.down("ArrowLeft");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.playbackRate)).toBe(2);
  await expect(audioScene.getByText("2 倍速播放", { exact: true })).toBeVisible();
  await audioViewer.keyboard.up("ArrowLeft");
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => [el.playbackRate, el.paused])).toEqual([1.5, true]);
  await audioScene.press("Space");
  await expect(audioPause).toBeVisible();
  await audioViewer.locator(".media-viewer-titlebar").hover();
  await expect(audioScene).toHaveAttribute("data-controls-visible", "false");
  await expect(audioScene.locator(".media-playback-overlay")).toHaveCSS("opacity", "1");
  await expect(audioVolume).toBeVisible();
  await audioScene.press("Space");
  await expect(audioPlay).toBeVisible();
  await audioViewer.evaluate(() => {
    let bass: BiquadFilterNode | undefined;
    let analyser: AnalyserNode | undefined;
    const filter = AudioContext.prototype.createBiquadFilter;
    const pan = AudioContext.prototype.createStereoPanner;
    AudioContext.prototype.createBiquadFilter = function () {
      const node = filter.call(this);
      bass ??= node;
      return node;
    };
    AudioContext.prototype.createStereoPanner = function () {
      const node = pan.call(this);
      const sample = this.createAnalyser();
      const connect = node.connect.bind(node);
      analyser = sample;
      Object.defineProperty(node, "connect", { value(destination: AudioNode) {
        connect(sample);
        return sample.connect(destination);
      } });
      return node;
    };
    Object.assign(window, {
      mediaEffectSample() {
        if (!analyser || !bass) return { bass: 0, peak: 0 };
        const signal = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(signal);
        return { bass: bass.gain.value, peak: Math.max(...signal.map(Math.abs)) };
      },
    });
  });
  const effectSample = () => audioViewer.evaluate(() =>
    (window as typeof window & { mediaEffectSample: () => { bass: number; peak: number } }).mediaEffectSample());
  await audioScene.locator(".media-player-surface").click({ button: "right" });
  await audioViewer.getByRole("menuitem", { name: "音频音效调节", exact: true }).click();
  const audioEffects = audioViewer.getByRole("dialog", { name: "音频音效调节", exact: true });
  await audioEffects.getByRole("button", { name: "人声", exact: true }).click();
  await expect(audioEffects.getByRole("slider", { name: "中音", exact: true })).toHaveValue("4");
  await audioEffects.getByRole("button", { name: "重置", exact: true }).click();
  await audioEffects.getByRole("slider", { name: "低音", exact: true }).fill("6");
  await expect(audioEffects).toContainText("6 dB");
  await audioEffects.getByRole("button", { name: "关闭对话框", exact: true }).click();
  await audioScene.press("Space");
  await expect.poll(async () => (await effectSample()).bass).toBeGreaterThan(5.8);
  await expect.poll(async () => (await effectSample()).peak).toBeGreaterThan(0.001);
  await audioScene.press("Space");
  await audioScene.press("f");
  await expect(audioBar.getByRole("button", { name: "退出全屏", exact: true })).toBeVisible();
  await audioScene.press("Escape");
  await expect(audioBar.getByRole("button", { name: "全屏", exact: true })).toBeVisible();
  await audioScene.locator(".media-player-surface").click({ button: "right" });
  await audioViewer.getByRole("menuitem", { name: "音频统计信息", exact: true }).click();
  await expect(audioViewer.getByRole("dialog", { name: "音频统计信息", exact: true })).toContainText("31%");
  await audioViewer.getByRole("button", { name: "关闭对话框", exact: true }).click();
  await expect(audioScene.locator(".media-player-surface")).toHaveCSS("cursor", "default");
  await expect(audioScene.locator(".media-music-cover .media-record")).toBeVisible();
  await audioScene.locator(".media-player-surface").click({ button: "right" });
  await audioViewer.getByRole("menuitem", { name: "歌词", exact: true }).click();
  const lyricsPanel = audioViewer.getByRole("dialog", { name: "歌词" });
  await lyricsPanel.locator("input[type=file]").setInputFiles({
    name: "sound.lrc", mimeType: "text/plain",
    buffer: Buffer.from(Array.from({ length: 12 }, (_, index) =>
      `[00:${String(index).padStart(2, "0")}.00]第 ${index} 行歌词`).join("\n")),
  });
  const lyricSize = lyricsPanel.getByRole("combobox", { name: "歌词字号" });
  const lyrics = audioViewer.getByRole("region", { name: "歌词" });
  await expect(lyricSize).toHaveValue("");
  await lyricSize.selectOption({ label: "12 px" });
  await expect(lyrics).toHaveCSS("--lyrics-size", "12px");
  await lyricSize.selectOption({ label: "64 px" });
  await expect(lyrics).toHaveCSS("--lyrics-size", "64px");
  await lyricSize.selectOption({ label: "适应窗口" });
  await expect(lyrics).toHaveCSS("--lyrics-size", "");
  await lyricSize.selectOption({ label: "24 px" });
  await lyricsPanel.getByRole("button", { name: "关闭对话框" }).click();
  await expect(lyrics.locator(".media-lyric-line")).toHaveCount(12);
  await expect(lyrics.locator(".media-lyrics-scroll")).toHaveCSS("mask-image", /^linear-gradient/);
  await player.evaluate((el: HTMLAudioElement) => { el.currentTime = 7; });
  const activeLyric = lyrics.locator("[aria-current=true]");
  await expect(activeLyric).toHaveText(/第 7 行歌词/);
  await expect(activeLyric).toHaveCSS("font-size", "24px");
  await expect.poll(() => activeLyric.evaluate((row) => {
    const item = row.getBoundingClientRect();
    const view = row.parentElement!.getBoundingClientRect();
    return Math.abs(item.top + item.height / 2 - view.top - view.height / 2);
  })).toBeLessThan(2);
  const adjacentLyric = lyrics.locator(".media-lyric-line").nth(8);
  await adjacentLyric.hover();
  const seekLyric = adjacentLyric.getByRole("button", { name: "跳转至 0:08" });
  await expect(seekLyric).toHaveCSS("opacity", "1");
  await seekLyric.click();
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(8);
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await audioViewer.screenshot({ path: path.join(directory, "lyrics.png") });

  const videoViewer = await openViewer(
    editor.locator(".document-body a").filter({ hasText: "视频样本" }),
    "查看视频",
  );
  const videoPlayer = videoViewer.locator("video");
  await expectFirstFrame(videoPlayer);
  await expectRed(videoViewer.locator(".media-viewer-titlebar"));
  await expect
    .poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.videoWidth))
    .toBe(32);
  assert.equal(
    await videoPlayer.evaluate((el: HTMLVideoElement) => el.duration),
    2,
  );
  assert.equal(await videoPlayer.evaluate((el: HTMLVideoElement) => el.volume), 0.3);
  await expect(videoPlayer).not.toHaveAttribute("controls", "");
  await videoPlayer.evaluate((el: HTMLVideoElement) => {
    const track = el.addTextTrack("subtitles", "测试字幕");
    track.addCue(new VTTCue(0, 2, "Caption"));
  });
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.textTracks[0].mode)).toBe("showing");
  await videoPlayer.click({ button: "right" });
  await videoViewer.getByRole("menuitem", { name: "字幕与音轨", exact: true }).click();
  const trackPanel = videoViewer.getByRole("dialog", { name: "字幕与音轨" });
  const subtitleSize = trackPanel.getByRole("combobox", { name: "字幕字号" });
  await expect(subtitleSize).toHaveValue("");
  await subtitleSize.selectOption({ label: "12 px" });
  await expect(videoPlayer).toHaveCSS("--media-subtitle-size", "12px");
  await subtitleSize.selectOption({ label: "64 px" });
  await expect(videoPlayer).toHaveCSS("--media-subtitle-size", "64px");
  await subtitleSize.selectOption({ label: "适应窗口" });
  await expect(videoPlayer).toHaveCSS("--media-subtitle-size", "");
  await trackPanel.getByRole("combobox", { name: "字幕", exact: true }).selectOption("");
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.textTracks[0].mode)).toBe("disabled");
  await trackPanel.getByRole("button", { name: "关闭对话框" }).click();
  const videoBar = videoViewer.getByRole("group", { name: "媒体播放控件" });
  const videoScene = videoViewer.locator(".media-player");
  const videoVolume = videoBar.getByRole("slider", { name: "音量" });
  const videoSpeed = videoBar.getByRole("combobox", { name: "播放速度" });
  const videoOverlay = videoScene.locator(".media-playback-overlay");
  await videoViewer.locator(".media-viewer-titlebar").hover();
  await expect(videoOverlay).toHaveCSS("visibility", "hidden");
  await expectRed(videoScene.locator(".media-video-play"));
  await expect(videoScene.locator(".media-video-play")).toHaveCSS("color", "rgb(255, 255, 255)");
  await videoScene.press("ArrowUp");
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.volume)).toBe(0.35);
  await expect(videoOverlay).toHaveCSS("visibility", "hidden");
  await videoScene.press("ArrowDown");
  await videoScene.press("Tab");
  await expect(videoBar.getByRole("slider", { name: "播放进度" })).toBeFocused();
  await videoScene.focus();
  await videoViewer.getByRole("button", { name: "迷你播放器" }).click();
  await expect(videoViewer.locator(".media-viewer")).toHaveAttribute("data-compact", "true");
  await videoPlayer.hover({ position: { x: 40, y: 30 } });
  await expect(videoOverlay).toHaveCSS("opacity", "1");
  const miniBar = (await videoOverlay.boundingBox())!;
  const miniVideo = (await videoPlayer.boundingBox())!;
  assert.ok(miniBar.height < miniVideo.height * 0.35);
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await videoViewer.screenshot({ path: path.join(directory, "video-mini.png") });
  await videoScene.press("Shift+F10");
  const miniMenu = videoViewer.getByRole("menu", { name: "媒体播放菜单", exact: true });
  await expect(miniMenu).toBeVisible();
  await videoViewer.keyboard.press("End");
  const saveItem = miniMenu.getByRole("menuitem", { name: "另存原文件", exact: true });
  await expect(saveItem).toBeFocused();
  await expect(saveItem).toBeInViewport({ ratio: 0.95 });
  await videoViewer.keyboard.press("Escape");
  await videoScene.press("i");
  await expect(videoScene.getByRole("button", { name: "展开详情" })).toBeVisible();
  await videoViewer.keyboard.press("i");
  await expect(videoScene.getByRole("dialog")).toHaveCount(0);
  await videoViewer.getByRole("button", { name: "恢复常规窗口" }).click();
  await expect(videoViewer.locator(".media-viewer")).not.toHaveAttribute("data-compact", "true");
  await videoPlayer.hover({ position: { x: 30, y: 30 } });
  await expect(videoVolume).toBeVisible();
  await expect(videoVolume).toHaveAttribute("aria-valuetext", "30%");
  await videoBar.getByRole("slider", { name: "播放进度", exact: true }).hover();
  const frame = videoScene.locator(".media-timeline-preview canvas");
  await expect(frame).toBeVisible();
  assert.equal(await videoPlayer.evaluate((el: HTMLVideoElement) => el.currentTime), 0);
  assert.ok(await frame.evaluate((canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(90, 40, 1, 1).data[3]));
  await videoBar.getByRole("button", { name: "循环播放" }).click();
  await videoPlayer.click();
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
  await expect(videoBar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect(videoPlayer).toHaveCSS("cursor", "default");
  await expectVideoChrome(videoScene);
  await expect(videoOverlay).toHaveCSS("opacity", "0");
  await expect(videoPlayer).toHaveCSS("cursor", "none");
  await videoScene.press("Space");
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
  await expect(videoOverlay).toHaveCSS("visibility", "hidden");
  await videoPlayer.hover({ position: { x: 30, y: 30 } });
  await expect(videoOverlay).toHaveCSS("opacity", "1");
  await expect(videoPlayer).toHaveCSS("cursor", "default");
  await expect(videoOverlay).toHaveCSS("visibility", "hidden");
  await videoPlayer.dblclick();
  await videoPlayer.hover({ position: { x: 40, y: 40 } });
  await expect(videoBar.getByRole("button", { name: "退出全屏", exact: true })).toBeVisible();
  await videoScene.press("Escape");
  await videoPlayer.hover({ position: { x: 50, y: 50 } });
  await expect(videoBar.getByRole("button", { name: "全屏", exact: true })).toBeVisible();
  await videoScene.press("f");
  await videoPlayer.hover({ position: { x: 60, y: 60 } });
  await expect(videoBar.getByRole("button", { name: "退出全屏", exact: true })).toBeVisible();
  await expectVideoChrome(videoScene);
  await expect(videoViewer.locator(":fullscreen")).toHaveCSS("outline-style", "none");
  await videoSpeed.click();
  const speedOptions = videoViewer.getByRole("listbox");
  await expectRed(speedOptions);
  assert.equal(await speedOptions.evaluate((el) => !!el.closest(":fullscreen")), true);
  await speedOptions.getByRole("option", { name: "1.25×", exact: true }).click();
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(1.25);
  await videoPlayer.evaluate((el: HTMLVideoElement) => { el.currentTime = 1; });
  await expect.poll(() => videoPlayer.evaluate((el: HTMLVideoElement) => !el.seeking && el.readyState >= el.HAVE_CURRENT_DATA)).toBe(true);
  await videoPlayer.click({ button: "right" });
  const videoMenu = videoViewer.getByRole("menu", { name: "媒体播放菜单", exact: true });
  await expectRed(videoMenu);
  await videoMenu.getByRole("menuitem", { name: "使用灰色配色" }).click();
  await expectGray(videoScene.locator(".media-playback-toggle"), "::before");
  await videoPlayer.click({ button: "right" });
  await videoMenu.getByRole("menuitem", { name: "跟随内容取色" }).click();
  await expectRed(videoScene.locator(".media-playback-toggle"), "::before");
  await videoPlayer.click({ button: "right" });
  await videoMenu.getByRole("menuitem", { name: "复制当前视频帧", exact: true }).click();
  await expect.poll(clipboardImageSize).toEqual([32, 24]);
  await videoPlayer.click({ button: "right" });
  const [capturedInWindow] = await Promise.all([
    app.waitForEvent("window"),
    videoMenu.getByRole("menuitem", { name: "查看当前视频帧", exact: true }).click(),
  ]);
  await expectCapturedFrame(capturedInWindow.getByRole("img", { name: "video-视频帧-0-01-000.png", exact: true }));
  await capturedInWindow.close();
  assert.equal(await videoPlayer.evaluate((el: HTMLVideoElement) => el.currentTime), 1);
  await videoPlayer.click({ button: "right" });
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI) {
    await videoViewer.screenshot({ path: path.join(directory, "video-menu.png") });
  }
  await videoMenu.getByRole("menuitem", { name: "视频色彩调整", exact: true }).click();
  const colors = videoViewer.getByRole("dialog", { name: "视频色彩调整", exact: true });
  await expectRed(colors);
  await colors.getByRole("button", { name: "鲜艳" }).click();
  await expect(videoPlayer).toHaveCSS("filter", /saturate\(1.3\)/);
  await colors.getByRole("button", { name: "重置" }).click();
  await expect(videoPlayer).toHaveCSS("filter", "none");
  await colors.getByRole("slider", { name: "亮度", exact: true }).fill("120");
  await expect(videoPlayer).toHaveCSS("filter", /brightness\(1.2\)/);
  await videoScene.press("Escape");
  await expect(colors).toBeHidden();
  await videoPlayer.click({ button: "right" });
  await videoViewer.getByRole("menuitem", { name: "视频统计信息", exact: true }).click();
  const stats = videoViewer.getByRole("dialog", { name: "视频统计信息", exact: true });
  await expect(stats).toContainText("32 × 24");
  await expect(stats).toContainText("前向缓冲");
  await expect(stats).toContainText("丢帧率");
  const liveFps = stats.locator(".media-stats-highlights > div").first().locator("dd");
  await expect(liveFps).toHaveText("—");
  await stats.getByRole("button", { name: "精简显示" }).click();
  await expect(stats).not.toContainText("总帧数");
  await stats.getByRole("button", { name: "展开详情" }).click();
  await videoPlayer.evaluate(async (el: HTMLVideoElement) => { el.currentTime = 0; el.playbackRate = 0.5; await el.play(); });
  await expect(liveFps).toHaveText(/^\d/);
  await videoPlayer.evaluate((el: HTMLVideoElement) => el.pause());
  await expect(liveFps).toHaveText("—");
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await stats.screenshot({ path: path.join(directory, "statistics.png") });
  await stats.getByRole("button", { name: "复制统计信息" }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain("视频分辨率\t32 × 24");
  await videoScene.press("i");
  await expect(stats).toBeHidden();
  const unsupportedViewer = await openViewer(
    editor.locator(".document-body a").filter({ hasText: "不支持的视频" }),
    "查看视频",
  );
  await expect(unsupportedViewer.getByRole("alert")).toContainText(
    "不支持此媒体格式或编解码器",
  );
  await unsupportedViewer.close();

  await editor.getByRole("tab", { name: "预览", exact: true }).click();
  const inline = (name: string) => editor.locator(".preview-body").getByRole("group", { name, exact: true });
  const controls = (name: string, action: string) =>
    inline(name).getByRole("button", { name: action, exact: true });
  const inlineAudio = inline("音频样本").locator("audio");
  await expect(inlineAudio).toHaveCount(1);
  await expect(inlineAudio).not.toHaveAttribute("src", /.+/);
  assert.equal(await inlineAudio.evaluate((el: HTMLAudioElement) => el.volume), 0.3);
  const audioGroup = inline("音频样本");
  const volumeSlider = audioGroup.getByRole("slider", { name: "音量" });
  const volumeValue = audioGroup.locator(".preview-player-volume-value");
  await expect(audioGroup.locator(".media-player-surface")).toBeHidden();
  await expect(volumeSlider).toBeVisible();
  await expect(volumeSlider).toHaveAttribute("aria-valuenow", "30");
  await expect(volumeValue).toHaveText("30%");
  assert.ok(await audioGroup.evaluate((el) => el.getBoundingClientRect().height < 96));
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI) {
    await audioGroup.screenshot({ path: path.join(directory, "audio-inline.png") });
    console.log(`Captured media UI in ${directory}`);
  }
  const wideWidth = await audioGroup.evaluate((el) => ({
    player: el.getBoundingClientRect().width,
    slot: el.parentElement!.getBoundingClientRect().width,
  }));
  assert.equal(wideWidth.player, wideWidth.slot);
  await audioGroup.evaluate((el) => {
    el.parentElement!.style.width = "320px";
    el.parentElement!.style.zoom = "1.25";
    window.getSelection()?.removeAllRanges();
  });
  await volumeSlider.scrollIntoViewIfNeeded();
  assert.equal(await audioGroup.evaluate((el) => el.getBoundingClientRect().width), 400);
  const volumeTrack = volumeSlider.locator(".player-slider-track");
  const trackBounds = await volumeTrack.boundingBox();
  assert.ok(trackBounds && trackBounds.width > 88);
  await editor.mouse.move(trackBounds.x + trackBounds.width * 0.3, trackBounds.y + 2);
  await editor.mouse.down();
  await editor.mouse.move(
    trackBounds.x + trackBounds.width * 0.73,
    trackBounds.y - 22,
    { steps: 6 },
  );
  await expect(volumeSlider).toHaveAttribute("data-dragging", "true");
  await expect(volumeValue).toHaveText("73%");
  assert.equal(await inlineAudio.evaluate((el: HTMLAudioElement) => el.volume), 0.73);
  assert.deepEqual(await volumeSlider.evaluate((el) => [
    getComputedStyle(el).outlineStyle,
    getComputedStyle(el.firstElementChild!, "::after").outlineStyle,
    window.getSelection()?.isCollapsed,
  ]), ["none", "none", true]);
  await editor.mouse.up();
  await expect(volumeSlider).not.toHaveAttribute("data-dragging", "true");
  await volumeSlider.press("ArrowLeft");
  await expect(volumeValue).toHaveText("72%");
  await audioGroup.evaluate((el) => {
    el.parentElement!.style.removeProperty("width");
    el.parentElement!.style.removeProperty("zoom");
  });
  await controls("音频样本", "静音").click();
  await expect(volumeValue).toHaveText("0%");
  await controls("音频样本", "播放").click();
  await expect.poll(() => inlineAudio.evaluate((el: HTMLAudioElement) => el.duration)).toBe(12);
  await expect.poll(() => inlineAudio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
  await controls("音频样本", "暂停").click();
  await inline("音频样本").getByRole("slider", { name: "播放进度" }).focus();
  await editor.keyboard.press("End");
  await expect.poll(() => inlineAudio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(12);
  const inlineVideo = inline("视频样本").locator("video");
  await expectFirstFrame(inlineVideo);
  assert.equal(await inlineVideo.evaluate((el: HTMLVideoElement) => el.volume), 0.3);
  const videoGroup = inline("视频样本");
  await app.evaluate(({ clipboard }) => clipboard.writeText("Inline video frame smoke test"));
  await inlineVideo.click({ button: "right" });
  await expectRed(menu);
  await menuItem("复制当前视频帧").click();
  await expect.poll(clipboardImageSize).toEqual([32, 24]);
  const capturedInline = await openViewer(inlineVideo, "查看当前视频帧");
  await expectCapturedFrame(capturedInline.getByRole("img", { name: "video-视频帧-0-00-000.png", exact: true }));
  await capturedInline.close();
  await inlineVideo.hover({ position: { x: 30, y: 30 } });
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await videoGroup.screenshot({ path: path.join(directory, "video-inline.png") });
  await videoGroup.evaluate((el) => { el.parentElement!.style.width = "300px"; });
  await inlineVideo.hover({ position: { x: 24, y: 24 } });
  const picture = (await inlineVideo.boundingBox())!;
  const dock = (await videoGroup.locator(".media-playback-overlay").boundingBox())!;
  assert.ok(dock.y >= picture.y + picture.height - 1);
  const fullControl = (await controls("视频样本", "全屏").boundingBox())!;
  assert.ok(fullControl.x >= dock.x && fullControl.x + fullControl.width <= dock.x + dock.width + 1);
  await videoGroup.evaluate((el) => { el.parentElement!.style.removeProperty("width"); });
  const inlineVideoLink = editor.locator(".preview-body").getByRole("link", { name: "视频样本" });
  await inlineVideoLink.focus();
  await inlineVideo.hover();
  await expect(inlineVideo).toHaveCSS("cursor", "default");
  await expectVideoChrome(videoGroup);
  await expect(inlineVideoLink).toBeFocused();
  await inlineVideoLink.hover();
  await expect(inlineVideoLink).toBeFocused();
  await inlineVideoLink.click();
  await expect.poll(() => inlineVideo.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(32);
  assert.equal(await inlineVideo.evaluate((el: HTMLVideoElement) => el.duration), 2);
  const videoRatio = await inlineVideo.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    return bounds.width / bounds.height;
  });
  assert.ok(Math.abs(videoRatio - 4 / 3) < 0.01);
  await inlineVideo.hover({ position: { x: 40, y: 40 } });
  await controls("视频样本", "全屏").click();
  await inlineVideo.hover({ position: { x: 50, y: 50 } });
  await expect(controls("视频样本", "退出全屏")).toBeVisible();
  await inlineVideo.hover({ position: { x: 30, y: 30 } });
  await expect(inlineVideo).toHaveCSS("cursor", "default");
  await expectVideoChrome(videoGroup);
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await videoGroup.screenshot({ path: path.join(directory, "video-fullscreen.png") });
  await videoGroup.press("Escape");
  await expect(editor.locator(":fullscreen")).toHaveCount(0);
  await inlineVideo.hover({ position: { x: 60, y: 60 } });
  await expect(controls("视频样本", "全屏")).toBeVisible();
  await inline("不支持的视频").scrollIntoViewIfNeeded();
  await expect(inline("不支持的视频")).toHaveAttribute("data-failed", "true");
  await inline("不支持的视频").locator("video").hover();
  await expect(controls("不支持的视频", "播放")).toBeDisabled();
  await inline("不支持的视频").getByRole("button", { name: "无法播放" }).click();
  const issues = editor.getByRole("dialog", { name: "消息中心" });
  await expect(issues).toContainText("不支持的视频");
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI)
    await issues.screenshot({ path: path.join(directory, "message-center.png") });
  await issues.getByRole("button", { name: "关闭消息中心" }).click();
  await expectGray(audioGroup);
  const lightSurface = await renderedColor(audioGroup);
  await editor.evaluate(() => { document.documentElement.dataset.appTheme = "dark"; });
  await expectGray(audioGroup);
  assert.ok((await renderedColor(audioGroup))[0] < lightSurface[0] - 100);
  await editor.evaluate(() => { document.documentElement.dataset.appTheme = "warm"; });
  assert.deepEqual(await renderedColor(audioGroup), lightSurface);
  await editor.evaluate(() => { document.documentElement.dataset.appTheme = "light"; });
  await videoViewer.close();
  await inlineVideo.evaluate((el: HTMLVideoElement) => {
    el.pause();
    el.volume = 0.42;
    el.muted = true;
    el.playbackRate = 1.5;
    el.currentTime = 1;
  });
  await expect.poll(() => inlineVideo.evaluate((el: HTMLVideoElement) => [el.paused, el.seeking, el.currentTime])).toEqual([true, false, 1]);
  await openMenu(inlineVideo, "使用灰色配色");
  await menuItem("使用灰色配色").click();
  const inlinePopup = await openViewer(inlineVideo, "打开新窗口播放");
  await expect(inlinePopup.locator(".media-player")).toHaveAttribute("data-color-mode", "gray");
  await expectGray(inlinePopup.locator(".media-viewer-titlebar"));
  await expect.poll(() => inlinePopup.locator("video").evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(32);
  await expect.poll(() => inlinePopup.locator("video").evaluate((el: HTMLVideoElement) =>
    [el.paused, el.currentTime, el.volume, el.muted, el.playbackRate])).toEqual([true, 1, 0.42, true, 1.5]);
  await inlinePopup.close();
  await audioGroup.locator("audio").evaluate(async (el: HTMLAudioElement) => {
    el.currentTime = 3;
    await el.play();
  });
  await controls("音频样本", "打开新窗口播放").click();
  await expect.poll(() => inlineAudio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => !el.paused && el.currentTime >= 3 && el.muted)).toBe(true);
  await audioScene.press("k");
  console.log("Inline and standalone playback, repeat, compact mode and window transfers passed.");

  const previewLink = (name: string) =>
    editor.locator(".preview-body").getByRole("link", { name, exact: true });
  const [attachment] = await Promise.all([
    app.waitForEvent("window"),
    previewLink("原始采样记录").click(),
  ]);
  await expect(attachment.locator(".media-viewer-details")).toContainText(path.basename(opaqueFile));
  const saved = path.join(directory, "extracted-" + path.basename(opaqueFile));
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, saved);
  await attachment.getByRole("button", { name: "提取原文件", exact: true }).click();
  await expect(attachment.getByText("已保存原文件。", { exact: true })).toBeVisible();
  assert.deepEqual(await fs.readFile(saved), await fs.readFile(opaqueFile));
  await attachment.close();

  for (const { label, file, text } of [
    { label: "HTML 附件", file: html, text: "<script" },
    { label: "零字节附件", file: empty, text: "" },
  ]) {
    const windowCount = app.windows().length;
    await previewLink(label).click();
    const code = editor.locator('.monaco-source[data-file="' + file + '"] .view-lines');
    await expect(code).toBeVisible();
    if (text) await expect(code).toContainText(text);
    expect(app.windows()).toHaveLength(windowCount);
    await expect(editor.locator("#attachment-code")).toHaveCount(0);
    await editor.getByRole("tab", { name: "文稿目录", exact: true }).click();
    await editor.locator('.project-tree-row[data-path="markdown/001.md"]').click();
    await editor.getByRole("tab", { name: "预览", exact: true }).click();
  }
  await editor.bringToFront();
  await editor.getByRole("tab", { name: "整体目录", exact: true }).click();
  const treeSearch = editor.getByRole("textbox", { name: "搜索工程目录" });
  await treeSearch.fill(path.basename(audio));
  await editor.locator(`.project-tree-row[data-path="${audio}"]`).click();
  const assetPlayer = editor.locator(".resource-preview .preview-player");
  await assetPlayer.getByRole("button", { name: "静音", exact: true }).click();
  await assetPlayer.getByRole("button", { name: "播放", exact: true }).click();
  await expect.poll(() => assetPlayer.locator("audio").evaluate((el: HTMLAudioElement) => el.duration)).toBe(12);
  await treeSearch.clear();
  await editor.getByRole("tab", { name: "文稿目录", exact: true }).click();
  await editor.locator('.project-tree-row[data-path="markdown/001.md"]').click();
  await editor.getByRole("tab", { name: "编辑", exact: true }).click();

  const button = (name: string) =>
    editor.getByRole("button", { name, exact: true });
  await editor.bringToFront();
  await button("访问保护").click();
  await button("设置访问口令").click();
  await editor
    .getByLabel("新访问口令", { exact: true }).and(editor.locator("input"))
    .fill("media viewer test");
  await button("确定").click();
  await editor
    .getByLabel("确认口令", { exact: true }).and(editor.locator("input"))
    .fill("media viewer test");
  await button("确定").click();
  await expect(button("访问保护")).toHaveAttribute("aria-pressed", "true");
  const protectedViewer = await openViewer(imageTarget, "查看图片");
  await expect(
    protectedViewer.getByRole("img", { name: "测试图片.png" }),
  ).toBeVisible();
  await editor.bringToFront();
  await editor.getByRole("tab", { name: "预览", exact: true }).click();
  await controls("音频样本", "静音").click();
  await controls("音频样本", "播放").click();
  await expect.poll(() => inlineAudio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
  await button("访问保护").click();
  await button("锁定工程").click();
  await expect
    .poll(
      () =>
        protectedViewer.isClosed() &&
        audioViewer.isClosed() &&
        videoViewer.isClosed(),
    )
    .toBe(true);

  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, standalone);
  await editor.getByRole("button", { name: "打开工程", exact: true }).click();
  await expect(editor.locator(".document-title")).toContainText(
    "standalone.md",
  );
  await editor.getByRole("tab", { name: "预览", exact: true }).click();
  await controls("独立文稿音频", "静音").click();
  await controls("独立文稿音频", "播放").click();
  await expect.poll(() => inline("独立文稿音频").locator("audio")
    .evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
  const preview = editor.locator(".preview-body");
  const previewText = preview.getByText("预览正文", { exact: true });
  const previewMenu = editor.getByRole("menu", { name: "预览右键菜单" });
  await previewText.click({ button: "right" });
  await expect(
    previewMenu.getByRole("menuitem", { name: /^复制\s/ }),
  ).toBeDisabled();
  await previewMenu.getByRole("menuitem", { name: "全选当前预览" }).click();
  assert.match(
    await editor.evaluate(() => window.getSelection()?.toString() ?? ""),
    /预览正文/,
  );
  await previewText.click({ button: "right" });
  await previewMenu.getByRole("menuitem", { name: /^复制\s/ }).click();
  assert.match(
    await app.evaluate(({ clipboard }) => clipboard.readText()),
    /预览正文/,
  );
  await preview
    .getByRole("link", { name: "跳到标题" })
    .click({ button: "right" });
  await expect(
    previewMenu.getByRole("menuitem", { name: "打开链接" }),
  ).toBeVisible();
  await previewMenu.getByRole("menuitem", { name: "复制链接地址" }).click();
  assert.equal(
    await app.evaluate(({ clipboard }) => clipboard.readText()),
    "#standalone",
  );
  await preview.focus();
  await editor.keyboard.press("Shift+F10");
  await expect(previewMenu).toBeVisible();
  await editor.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await expectFirstFrame(inline("独立文稿视频").locator("video"));
  const previewViewer = await openViewer(
    editor.locator(".preview-body img[data-mdk-ref]"),
    "查看图片",
  );
  await expect(
    previewViewer.getByRole("img", { name: "测试图片.png" }),
  ).toBeVisible();
  await fs.writeFile(path.join(directory, "sound.lrc"), "[00:00.00]本地音频歌词\n[00:06.00]第二行");
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, audioFile);
  const [localAudio] = await Promise.all([
    app.waitForEvent("window"),
    editor.getByRole("button", { name: "打开工程", exact: true }).click(),
  ]);
  localAudio.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(localAudio.locator(".media-viewer[data-kind=audio]")).toBeVisible();
  await expect(localAudio.locator(".media-lyrics")).toContainText("本地音频歌词");
  await expect.poll(() => localAudio.evaluate(() => navigator.mediaSession.metadata?.title)).toBe("sound");
  if (process.env.MARDIKOR_CAPTURE_MEDIA_UI) {
    await localAudio.evaluate(() => { document.documentElement.dataset.appTheme = "dark"; });
    await expect(localAudio.locator(".media-playback-toggle")).toHaveCSS("color", "rgb(21, 21, 21)");
    await localAudio.screenshot({ path: path.join(directory, "audio-dark.png") });
  }
  await localAudio.close();
  assert.deepEqual(pageErrors, []);
  console.log("Media viewer smoke check passed.");
} finally {
  await app.close();
}
