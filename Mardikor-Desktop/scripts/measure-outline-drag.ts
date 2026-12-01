import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openMdkProject, writeImportedMdk } from "../electron/mdk";
import { AppState } from "../electron/state";

const root = path.resolve(".test-artifacts/outline-drag-timing");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "run-"));
const manuscript = (number: number) => `markdown/${String(number).padStart(3, "0")}.md`;
const documents = Array.from({ length: 24 }, (_, index) => ({
  path: manuscript(index + 1),
  content: `# ${String(index + 1).padStart(3, "0")}\n\n`.padEnd(256, "a"),
}));
const results = [];
for (const attachmentMiB of [0, 32]) {
  const file = path.join(run, `size-${attachmentMiB}.mdk`);
  const profile = path.join(run, `profile-${attachmentMiB}`);
  writeImportedMdk(file, documents, new Map(attachmentMiB ? [
    ["resources/other/attachment.bin", Buffer.alloc(attachmentMiB * 1024 * 1024, 0x63)],
  ] : []));
  new AppState(profile).preferences({ autosave: false, autosaveInterval: 30, directorySyncThreshold: 200 });
  const env = { ...process.env, MARDIKOR_USER_DATA: profile, MARDIKOR_HEADLESS: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  const app = await electron.launch({ args: [".", file], env });
  const timings = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => console.error(error));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => {
      window.setSize(1400, 1100);
      window.webContents.setBackgroundThrottling(false);
    }));
    const row = (number: number) => page.locator(`.project-tree-row[data-path="${manuscript(number)}"]`);
    for (let number = 2; number <= 5; number++) {
      const source = row(number);
      const target = row(1);
      await expect(source).toHaveAttribute("data-position", String(number));
      await page.evaluate(({ internalPath, position }) => {
        type Timer = { start: number; display: number };
        const state = window as typeof window & { outlineTiming?: Promise<Timer> };
        state.outlineTiming = new Promise((resolve, reject) => {
          window.addEventListener("drop", () => {
            const start = performance.timeOrigin + performance.now();
            const timeout = setTimeout(() => {
              observer.disconnect();
              reject(new Error(`No directory update for ${internalPath}`));
            }, 10000);
            const observer = new MutationObserver(() => {
              const row = document.querySelector(`.project-tree-row[data-path="${internalPath}"]`);
              if (row?.getAttribute("data-position") === position) {
                observer.disconnect();
                clearTimeout(timeout);
                resolve({ start, display: performance.timeOrigin + performance.now() });
              }
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-position"] });
          }, { capture: true, once: true });
        });
      }, { internalPath: manuscript(number), position: String(number - 1) });
      const previous = await fs.stat(file, { bigint: true });
      const disk = (async () => {
        const expires = performance.now() + 25_000;
        while (performance.now() < expires) {
          const current = await fs.stat(file, { bigint: true }).catch(() => undefined);
          if (current && (current.ino !== previous.ino || current.mtimeNs !== previous.mtimeNs))
            return performance.timeOrigin + performance.now();
          await delay(2);
        }
        return NaN;
      })();
      await source.dragTo(target, { targetPosition: { x: 8, y: 3 } });
      await expect(source).toHaveAttribute("data-position", String(number - 1));
      const { start, display } = await page.evaluate(() => (window as typeof window & {
        outlineTiming: Promise<{ start: number; display: number }>;
      }).outlineTiming);
      const committed = await disk;
      expect(Number.isFinite(committed)).toBe(true);
      const { contents } = openMdkProject(file);
      expect(contents.entries.find(({ path }) => path === manuscript(number))?.position).toBe(String(number - 1));
      timings.push({ displayMs: display - start, diskMs: committed - start });
      await expect(page.locator(".editor-statusbar")).toContainText("所有更改已保存");
    }
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.destroy())).catch(() => {});
    await app.close();
  }
  const median = (key: keyof (typeof timings)[number]) => {
    const values = timings.map((sample) => sample[key]).sort((a, b) => a - b);
    return (values[1] + values[2]) / 2;
  };
  results.push({ attachmentMiB, displayMedianMs: median("displayMs"), diskMedianMs: median("diskMs"), timings });
}
console.log(JSON.stringify(results, null, 2));
