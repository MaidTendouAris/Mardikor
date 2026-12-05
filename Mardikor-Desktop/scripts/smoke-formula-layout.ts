import { _electron as electron, expect, type Locator, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { AppState } from "../electron/state";
import { readMdkDocuments, writeImportedMdk } from "../electron/mdk";
import { markdownFeatures } from "../shared/markdown-features";

const root = path.resolve(".test-artifacts/formula-layout");
await fs.mkdir(root, { recursive: true });
const run = await fs.mkdtemp(path.join(root, "run-"));
const standalone = path.join(run, "formulas.md");
const project = path.join(run, "formulas.mdk");
const long = Array.from({ length: 42 }, (_, index) => "x_{" + (index + 1) + "}").join(" + ");
const annotated = [
  "\\begin{aligned}",
  "\\ce{2C + O2} &\\xlongequal{\\text{点燃}} \\ce{2CO} \\\\",
  "\\ce{C + CO2} &\\xlongequal{\\text{高温}} \\ce{2CO} \\\\",
  "\\ce{C + H2O} &\\xlongequal{\\text{高温}} \\ce{CO + H2}",
  "\\end{aligned}",
].join("\n");
const longReaction = "\\ce{" + Array.from({ length: 24 }, () => "CO2").join(" + ") + "}";
const source = [
  "# 数学公式排版",
  "普通行内公式 $E=mc^2$。",
  "较高的行内公式 $\\dfrac{\\frac{1}{2}}{\\frac{3}{4}}$。",
  "$$\n\\int_0^1 x^2\\,dx=\\frac13\n$$",
  "$$\n\\begin{aligned} a &= \\frac{1}{2} \\\\ b &= \\frac{3}{4} \\\\ c &= \\frac{5}{6} \\end{aligned}\n$$",
  "$$\n\\ce{2 H2 + O2 -> 2 H2O}\n$$",
  "$$\n" + annotated + "\n$$",
  "浓度 $\\pu{1.2e-3 mol/L}$。",
  "$$\n" + long + "\n$$",
  "过宽的行内公式 $" + long + "$，正文仍可换行。",
  "$$\n" + longReaction + "\n$$",
  "公式后面的段落。",
  "| 普通表格 | 备注 |\n| --- | --- |\n| 甲 | 乙 |",
  [
    "| 俗名或物质 | 化学式 |",
    "| --- | --- |",
    "| 干冰 | $\\ce{CO2}$ |",
    "| 石灰石 | $\\ce{CaCO3}$ |",
    "| 熟石灰 | $\\ce{Ca(OH)2}$ |",
    "| 长式 | $" + longReaction + "$ |",
  ].join("\n"),
].join("\n\n");
await fs.writeFile(standalone, source);
writeImportedMdk(project, [{ path: "markdown/formulas.md", content: source }], new Map(), [markdownFeatures.math]);
const profile = path.join(run, "profile");
const state = new AppState(profile);
state.preferences({ ...state.preferences(), language: "zh-CN", autosave: false });
const env = { ...process.env, MARDIKOR_HEADLESS: "offscreen", MARDIKOR_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

async function checkLayout(view: Locator) {
  const formulas = view.locator(".katex > math, .katex > .katex-html").and(view.locator(":not(table *)"));
  await expect(formulas).toHaveCount(10);
  const semantics = view.locator(".katex math").and(view.locator(":not(table *)"));
  await expect(semantics.nth(4).locator("mover mo")).toHaveText("→");
  await expect(semantics.nth(4).locator("msub")).toHaveCount(3);
  await expect(semantics.nth(6).locator("msup")).toContainText("10−3");
  const bonds = formulas.nth(5).locator(".x-arrow");
  await expect(bonds).toHaveCount(3);
  await expect(bonds.locator(".cjk_fallback")).toHaveText(["点燃", "高温", "高温"]);
  await expect.poll(() => bonds.evaluateAll((nodes) => {
    const lines: number[] = [];
    const separated = nodes.every((node) => {
      const label = node.querySelector(".cjk_fallback")!.getBoundingClientRect();
      const line = node.querySelector(".hide-tail")!.getBoundingClientRect();
      lines.push(line.left);
      const centerOffset = Math.abs(label.left + label.width / 2 - line.left - line.width / 2);
      return line.width > label.width && centerOffset < 2 && label.bottom <= line.top + 2;
    });
    return separated && Math.max(...lines) - Math.min(...lines) < 1;
  }), { message: "Chinese conditions are centered above their long equals signs" }).toBe(true);
  await expect.poll(() => formulas.evaluateAll((nodes) => nodes.map((math) => {
    const paragraph = math.closest("p")!;
    const formula = math.parentElement!;
    const { overflowX, overflowY } = getComputedStyle(formula);
    const content = math.getBoundingClientRect();
    const wrapper = formula.getBoundingClientRect();
    const container = paragraph.getBoundingClientRect();
    formula.scrollLeft = formula.scrollWidth;
    const scrollsHorizontally = overflowX === "auto" && formula.scrollLeft > 0;
    formula.scrollLeft = 0;
    return {
      contained: content.top >= container.top - 1 && content.bottom <= container.bottom + 1 &&
        wrapper.left >= container.left - 1 && wrapper.right <= container.right + 1,
      scrollsHorizontally,
      noVerticalOverflow: overflowY !== "auto" && formula.scrollHeight <= formula.clientHeight + 1,
      transform: getComputedStyle(math).transform,
    };
  })), { message: "Only wide formula boxes scroll and all formulas retain their natural size and height" }).toEqual(
    [false, false, false, false, false, false, false, true, true, true].map((scrollsHorizontally) =>
      ({ contained: true, scrollsHorizontally, noVerticalOverflow: true, transform: "none" })),
  );
  const heights = await view.locator(".katex-block").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  expect(heights[1]).toBeGreaterThan(heights[0] * 1.5);
}

async function checkFormulaSelection(view: Locator) {
  const formula = view.locator(".katex-block .katex").filter({
    has: view.page().locator(".cjk_fallback").getByText("点燃", { exact: true }),
  });
  await expect(formula).toHaveCount(1);
  const text = await formula.evaluate((node) => {
    const next = node.closest(".katex-block")?.nextElementSibling;
    if (!next?.textContent?.includes("浓度")) throw new Error("Adjacent paragraph is missing");
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStartBefore(node);
    range.setEndAfter(next);
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  });
  expect(text).toContain("浓度");
  expect(text).toContain("CO");
  expect(text.match(/点燃/g)).toHaveLength(1);
  expect(text).not.toMatch(/[X\u200b]/);
}

async function checkTables(page: Page) {
  const tables = page.locator(".document-body .mdk-table-container");
  await expect(tables).toHaveCount(2);
  const formulaTable = tables.nth(1);
  const shortFormulas = formulaTable.locator("td .katex");
  await expect(shortFormulas).toHaveCount(4);
  await expect.poll(() => shortFormulas.evaluateAll((nodes) => nodes.slice(0, 3).every((formula) =>
    getComputedStyle(formula).fontSize === getComputedStyle(formula.closest("td")!).fontSize &&
    !formula.hasAttribute("data-scroll-math")))).toBe(true);
  await expect(formulaTable.getByRole("button", { name: "调整第 2 列的宽度" })).toHaveCount(1);
  await expect(tables.first().getByRole("button", { name: "调整第 1 列的宽度" })).toHaveCount(1);

  const drag = async (table: Locator, column: number, delta: number) => {
    const header = table.locator("tr").first().locator("th").nth(column - 1);
    const width = () => header.evaluate((cell) => cell.getBoundingClientRect().width);
    const original = await width();
    const handle = table.getByRole("button", { name: "调整第 " + column + " 列的宽度" });
    await handle.scrollIntoViewIfNeeded();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(table.locator("table")).toHaveAttribute("data-manual-columns", "");
    await expect.poll(width).toBeLessThan(original - 10);
  };
  await drag(tables.first(), 1, -70);
  await drag(formulaTable, 2, -110);
  const ordinaryHeader = tables.first().locator("tr").first().locator("th").first();
  const firstWidth = () => ordinaryHeader.evaluate((node) => node.getBoundingClientRect().width);
  const beforeKey = await firstWidth();
  await tables.first().getByRole("button", { name: "调整第 1 列的宽度" }).press("ArrowRight");
  await expect.poll(firstWidth).toBeGreaterThan(beforeKey + 5);
  await expect.poll(() => shortFormulas.last().evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
    const end = node.scrollLeft;
    node.scrollLeft = 0;
    return end;
  })).toBeGreaterThan(10);
  await expect(page.locator(".editor-statusbar")).toContainText("所有更改已保存");
}

for (const file of [standalone, project]) {
  const app = await electron.launch({ args: [".", file], env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1180, 900));
    await expect(page.locator(".document-title")).toContainText("formulas.md");
    await page.getByRole("tab", { name: "预览", exact: true }).click();
    const preview = page.locator(".preview-body");
    await checkLayout(preview);
    await checkFormulaSelection(preview);
    const wideFormula = preview.locator(".katex-block .katex").last();
    const getWidth = () => wideFormula.evaluate((node) => node.getBoundingClientRect().width);
    const expressionWidth = () => wideFormula.evaluate((node) => node.scrollWidth);
    const initialWidth = await getWidth();
    const naturalWidth = await expressionWidth();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 900));
    await expect.poll(getWidth).toBeLessThan(initialWidth);
    await expect.poll(expressionWidth).toBe(naturalWidth);
    await checkLayout(preview);
    await page.getByRole("tab", { name: "编辑", exact: true }).click();
    await checkLayout(page.locator(".document-body"));
    await checkTables(page);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(".editor-statusbar")).toContainText("所有更改已保存");
    const persisted = file === project
      ? readMdkDocuments(project, ["markdown/formulas.md"])[0].content
      : await fs.readFile(standalone, "utf8");
    expect(persisted).toBe(source);
    await page.getByRole("tab", { name: "预览", exact: true }).click();
    await expect(page.locator(".preview-body table[data-manual-columns]")).toHaveCount(2);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].reload());
    await expect(page.locator(".document-title")).toContainText("formulas.md");
    await page.getByRole("tab", { name: "编辑", exact: true }).click();
    await expect(page.locator(".document-body table[data-manual-columns]")).toHaveCount(2);
    if (file === project) {
      await page.getByRole("tab", { name: "阅读", exact: true }).click();
      await checkLayout(page.locator(".reader-markdown"));
      await checkFormulaSelection(page.locator(".reader-markdown"));
      await expect(page.locator(".reader-markdown table[data-manual-columns]")).toHaveCount(2);
    }
    const views = file === project ? "preview, rich editor and reader" : "preview and rich editor";
    console.log(path.basename(file) + ": " + views + " retain formula size, scroll wide formulas, and remember manually resized table columns, with clean formula selection in reading views");
  } finally {
    await app.close();
  }
  const layouts = Object.values(new AppState(profile).tableLayouts(file));
  expect(Object.keys(layouts[0])).toHaveLength(2);
}
