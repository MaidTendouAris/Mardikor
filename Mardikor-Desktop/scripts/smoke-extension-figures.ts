import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { AppState } from "../electron/state";
import * as mdk from "../electron/mdk";
import { validateGeneratedEpub } from "../electron/epub";
import { markdownFeatures } from "../shared/markdown-features";

const root = path.resolve(".test-artifacts/markdown-extensions");
const file = path.join(root, "diagnostic-figures.mdk");
const revisionFile = path.join(root, "bad-diagram.mdk");
for (const target of [file, revisionFile]) await fs.rm(target, { force: true });
const chapter = "markdown/figures.md";
const diagrams = [
  ["流程图", "flowchart LR\nA[采样] --> B[校核]"],
  ["时序图", "sequenceDiagram\nAlice->>Bob: Hello"],
  ["类图", "classDiagram\nclass Sample"],
  ["状态图", "stateDiagram-v2\n[*] --> Ready"],
  ["实体关系图", "erDiagram\nSAMPLE ||--o{ CHECK : contains"],
  [
    "甘特图",
    "gantt\n    title Schedule\n    dateFormat YYYY-MM-DD\n    axisFormat %m-%d\n    tickInterval 1day\n    Task : 2025-01-01, 2d",
  ],
  ["饼图", 'pie\n    "Samples" : 3\n    "Checks" : 2'],
];
const fenced = (body: string) => "```mermaid\n" + body + "\n```\n\n";
const alertNames = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"];
const markdown =
  "# 出版检查样稿\n\n" +
  alertNames
    .map((name) => `> [!${name}]\n> 黑白页面也使用明确的类型文字。\n\n`)
    .join("") +
  "行内公式 $v=f\\lambda$，浓度 $\\pu{1.2e-3 mol/L}$。\n\n" +
  "$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n\n" +
  "$$\n\\ce{2 H2 + O2 -> 2 H2O}\n$$\n\n" +
  diagrams
    .map(([name, diagram]) => `## ${name}\n\n` + fenced(diagram))
    .join("");
const features = [
  markdownFeatures.math,
  markdownFeatures.alerts,
  markdownFeatures.mermaid,
];
function write(file: string, content: string) {
  mdk.writeImportedMdk(file, [{ path: chapter, content }], new Map(), features);
  const header = mdk.readMdkTextFile(file, "mdk.toml").content;
  mdk.saveMdkTextFile(
    file,
    "mdk.toml",
    header +
      '\n[metadata]\ntitle = "出版检查样稿"\nlanguage = "zh-CN"\nidentifier = "urn:mdk:extensions:figures"\n',
  );
}
write(file, markdown);
write(revisionFile, "# 错误图源\n\n" + fenced("flowchart LR\nA --->>> ["));
const profile = await fs.mkdtemp(path.join(root, "figures-profile-"));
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
const app = await electron.launch({
  args: [".", file, revisionFile],
  env,
  timeout: 30000,
});
try {
  await expect.poll(() => app.windows().length).toBeGreaterThanOrEqual(2);
  async function findWindow(source: string) {
    let found;
    await expect
      .poll(async () => {
        for (const candidate of app.windows()) {
          if (
            (await candidate
              .locator(".titlebar-caption")
              .textContent()
              .catch(() => null)) === path.basename(source)
          ) {
            found = candidate;
            break;
          }
        }
        return !!found;
      })
      .toBe(true);
    return found!;
  }
  const valid = await findWindow(file);
  const invalid = await findWindow(revisionFile);
  for (const format of ["pdf", "epub"] as const) {
    const failed = await invalid.evaluate(
      ({ file, format }) =>
        window.mardikor!.invoke("planPublication", file, format),
      { file: revisionFile, format },
    );
    expect(
      failed.report.issues.some(
        ({ code, path, message }) =>
          code === "E_MERMAID" && path === chapter && message.startsWith("3:"),
      ),
    ).toBe(true);
    const target = path.join(root, `diagnostic-figures.${format}`);
    await fs.rm(target, { force: true });
    const plan = await valid.evaluate(
      ({ file, format }) =>
        window.mardikor!.invoke("planPublication", file, format),
      { file, format },
    );
    expect(
      plan.report.issues.filter(({ severity }) => severity === "error"),
    ).toEqual([]);
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, target);
    const result = await valid.evaluate(
      async ({ file, format, fingerprint }) => {
        const save = await window.mardikor!.dialog(
          format === "pdf" ? "save-pdf" : "save-epub",
        );
        return window.mardikor!.invoke(
          "exportPublication",
          file,
          save!,
          format,
          fingerprint,
        );
      },
      { file, format, fingerprint: plan.fingerprint },
    );
    const bytes = await fs.readFile(target);
    expect(bytes.length).toBe(result.bytes);
    if (format === "pdf") expect(result.pages).toBeGreaterThan(1);
    else {
      validateGeneratedEpub(bytes);
      const zip = new AdmZip(bytes);
      const manifest = zip.readAsText("EPUB/package.opf");
      const html = zip.readAsText("EPUB/chapter-0001.xhtml");
      expect(
        zip
          .getEntries()
          .filter((entry) =>
            /EPUB\/assets\/mermaid-\d+\.svg$/.test(entry.entryName),
          ),
      ).toHaveLength(7);
      expect(manifest.match(/media-type="image\/svg\+xml"/g)).toHaveLength(7);
      expect(html.match(/<math\b/g)).toHaveLength(4);
      expect(html).toMatch(/<mover><mo[^>]*>→<\/mo>/);
      expect(html).toMatch(/<msup><mn>10<\/mn><mrow><mo>−<\/mo><mn>3<\/mn>/);
      for (const name of alertNames)
        expect(html).toContain(`>${name}</strong>`);
    }
    console.log(format, result);
  }
} finally {
  await app.close();
}
