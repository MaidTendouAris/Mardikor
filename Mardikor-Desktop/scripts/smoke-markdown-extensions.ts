import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { readMdkTextFile, saveMdkTextFile } from "../electron/mdk";
import { AppState } from "../electron/state";
import { selectOption } from "./select-option.mjs";
import { validateGeneratedEpub } from "../electron/epub";

const root = path.resolve(".test-artifacts/markdown-extensions");
const run = await fs.mkdtemp(path.join(root, "publication-"));
const source = path.join(run, "all.mdk");
await fs.copyFile(path.join(root, "all.mdk"), source);
const bodyPath = "markdown/review.md";
const sample = readMdkTextFile(source, bodyPath).content;
saveMdkTextFile(source, bodyPath, sample.trimEnd() +
  "\n\n- [x] 已完成\n- [ ] 待完成\n\n[作者锚点](#survey) [自动锚点](#h-观测记录)\n\n## 设备 {#设备}\n");
const profile = await fs.mkdtemp(path.join(root, "profile-"));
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
const app = await electron.launch({ args: [".", source], env, timeout: 30000 });
try {
  app.on("window", (page) =>
    page.on("console", (message) => {
      if (message.type() === "error") console.warn(message.text());
    }),
  );
  const page = await app.firstWindow();
  await expect(page.locator(".document-title")).toContainText(
    "markdown/review.md",
    { timeout: 30000 },
  );
  const diagrams = await app.evaluate(
    async ({ BrowserWindow, session, app }, examples) => {
      const offline = session.fromPartition("extension-smoke-diagrams");
      offline.webRequest.onBeforeRequest(({ url }, done) =>
        done({ cancel: !url.startsWith("file:") }),
      );
      const window = new BrowserWindow({
        show: false,
        webPreferences: { session: offline, sandbox: true },
      });
      try {
        await window.loadFile(app.getAppPath() + "/dist/mermaid.html");
        const results = [];
        for (const source of examples) {
          try {
            const result = await window.webContents.executeJavaScript(
              `window.renderMdkDiagram(${JSON.stringify(source)})`,
            );
            results.push({ svg: result.svg as string });
          } catch (error) {
            results.push({ error: String(error) });
          }
        }
        return results;
      } finally {
        window.destroy();
      }
    },
    [
      "flowchart LR\nA[采样] --> B[校核]",
      "sequenceDiagram\nAlice->>Bob: Hello",
      "classDiagram\nclass Sample",
      "stateDiagram-v2\n[*] --> Ready",
      "erDiagram\nSAMPLE ||--o{ CHECK : contains",
      "gantt\n    title Schedule\n    dateFormat YYYY-MM-DD\n    Task : 2025-01-01, 2d",
      'pie\n    "Samples" : 3\n    "Checks" : 2',
      "flowchart LR\nA --->>> [",
    ],
  );
  for (const [index, result] of diagrams.slice(0, 7).entries())
    expect(
      result.svg,
      `Mermaid 例 ${index + 1}: ${result.error ?? ""}`,
    ).toMatch(/<svg[\s>]/);
  expect(diagrams[7].error).toBeTruthy();
  const unresolved = await page.evaluate(
    (source) => window.mardikor!.invoke("planPublication", source, "epub"),
    source,
  );
  expect(
    unresolved.report.issues.some(
      ({ code }) => code === "E_PUBLICATION_REVIEW",
    ),
  ).toBe(true);
  for (const [format, choice] of [
    ["epub", "suggested"],
    ["pdf", "suggested"],
    ["epub", "original"],
    ["pdf", "original"],
  ] as const) {
    const output = path.join(root, `${choice}.${format}`);
    await fs.rm(output, { force: true });
    const presetId = "";
    const plan = await page.evaluate(
      ({ source, format, presetId, choice }) =>
        window.mardikor!.invoke(
          "planPublication",
          source,
          format,
          presetId || undefined,
          choice,
        ),
      { source, format, presetId, choice },
    );
    expect(
      plan.report.issues.filter(({ severity }) => severity === "error"),
    ).toEqual([]);
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: target,
      });
    }, output);
    const result = await page.evaluate(
      async ({ source, format, choice, fingerprint }) => {
        const target = await window.mardikor!.dialog(
          format === "epub" ? "save-epub" : "save-pdf",
        );
        return window.mardikor!.invoke(
          "exportPublication",
          source,
          target!,
          format,
          fingerprint,
          undefined,
          choice,
        );
      },
      { source, format, choice, fingerprint: plan.fingerprint },
    );
    const bytes = await fs.readFile(output);
    expect(bytes.length).toBe(result.bytes);
    if (format === "epub") {
      validateGeneratedEpub(bytes);
      const zip = new AdmZip(bytes);
      const body = zip.readAsText("EPUB/chapter-0001.xhtml");
      expect(body).toContain(choice === "suggested" ? "五天" : "三天");
      expect(body).toContain('class="mdk-permanent-mark">先核对单位');
      expect(body).not.toContain("是否注明基准面");
      expect(body).toContain("<math");
      expect(body).toContain("<dl>");
      expect(body).toContain("footnote-backref");
      expect(body).toContain('id="survey"');
      expect(body).toContain('id="设备"');
      expect(body).toContain('href="chapter-0001.xhtml#survey"');
      expect(body).toContain('id="unit-1-h-观测记录"');
      expect(body).toContain('href="chapter-0001.xhtml#unit-1-h-观测记录"');
      expect(body).toContain(">[x]</span>");
      expect(body).toContain(">[ ]</span>");
      expect(body).not.toContain("&lt;input");
      const repeated = zip.readAsText("EPUB/chapter-0003.xhtml");
      expect(repeated).toContain('id="unit-3-survey"');
      expect(repeated).toContain('href="chapter-0003.xhtml#unit-3-survey"');
      expect(zip.readAsText("EPUB/assets/mermaid-1.svg")).toContain("采样");
      const chapters = zip
        .getEntries()
        .filter(({ entryName }) => /chapter-\d+\.xhtml$/.test(entryName));
      const ids = chapters.flatMap((entry) =>
        [
          ...entry
            .getData()
            .toString()
            .matchAll(/\bid="(mdk-note-[^"]+)"/g),
        ].map((match) => match[1]),
      );
      expect(ids.length).toBeGreaterThan(4);
      expect(new Set(ids).size).toBe(ids.length);
    } else {
      const pdf = await PDFDocument.load(bytes);
      const names = pdf.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
      for (const id of ["survey", "appendix", "u0-survey", "u2-survey"])
        expect(names?.has(PDFName.of(id)), id).toBe(true);
      const named = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)
        ?.lookupMaybe(PDFName.of("Dests"), PDFDict)?.lookupMaybe(PDFName.of("Names"), PDFArray);
      expect(named?.lookupMaybe(0, PDFHexString)?.decodeText()).toBe("设备");
    }
    console.log(format, choice, result);
  }
  await page.getByRole("button", { name: "校验与导出", exact: true }).click();
  await selectOption(
    page,
    page.getByRole("combobox", { name: "修订分支", exact: true }),
    "suggested",
  );
  const waitForFile = (target: string) =>
    expect
      .poll(
        () =>
          fs
            .stat(target)
            .then(({ size }) => size)
            .catch(() => 0),
        { timeout: 60000 },
      )
      .toBeGreaterThan(0);
  for (const format of ["pdf", "epub"] as const) {
    if (format === "epub")
      await selectOption(
        page,
        page.getByRole("combobox", { name: "出版导出格式", exact: true }),
        "epub",
      );
    const target = path.join(root, `ui-suggested.${format}`);
    await fs.rm(target, { force: true });
    await app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: target,
      });
    }, target);
    await page
      .getByRole("button", {
        name: `导出 ${format.toUpperCase()}`,
        exact: true,
      })
      .click();
    await waitForFile(target);
    if (format === "epub") {
      const viaUi = new AdmZip(await fs.readFile(target));
      const viaApi = new AdmZip(
        await fs.readFile(path.join(root, "suggested.epub")),
      );
      expect(viaUi.readAsText("EPUB/chapter-0001.xhtml")).toBe(
        viaApi.readAsText("EPUB/chapter-0001.xhtml"),
      );
    }
  }
  console.log(
    "seven offline Mermaid diagrams and both normal publication buttons verified",
  );
} finally {
  await app.close();
}
