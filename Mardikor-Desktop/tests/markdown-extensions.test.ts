import katex from "../shared/katex";
import legacyMath from "@vscode/markdown-it-katex";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { parse, stringify } from "smol-toml";
import { createMdkMarkdownParser } from "../shared/markdown-parser";
import {
  allMarkdownFeatures as all,
  markdownFeatures as feature,
} from "../shared/markdown-features";
import {
  cleanMarkdown,
  detectMarkdownFeatures,
  inspectMarkdownExtensions,
} from "../shared/markdown-review";
import { markdownHeadings, moveMarkdownSection } from "../shared/markdown";
import { rewriteResourceLinks } from "../electron/resource-references";
import { convertMarkdownToMdk } from "../electron/markdown-conversion";
import {
  createMdkProject,
  openMdkProject,
  readMdkTextFile,
  saveMdkTextFile,
  saveMdkSnapshot,
  setMdkMode,
  validateCleanMdkManuscript,
  validateMdk,
} from "../electron/mdk";
import { preparePublication } from "../electron/publication";
import { paginateMarkdown } from "../src/services/document-pages";
import { enablePreviewMath, renderPreview } from "../src/services/preview";
import { previewPageArgs } from "../src/services/preview-page";

const parser = createMdkMarkdownParser(false, all);
const render = (text: string) => parser.render(text, {});
const temporary = () =>
  fs.mkdtempSync(path.resolve(".test-artifacts/extension-test-"));
const body = "markdown/001.md";
const archive = (dir: string, mode = "01") => {
  const file = path.join(dir, "test.mdk");
  createMdkProject(file, mode);
  return file;
};
const appendManifest = (file: string, source: string) =>
  saveMdkTextFile(
    file,
    "mdk.toml",
    readMdkTextFile(file, "mdk.toml").content + source,
  );

test("preview task checkboxes do not unescape author HTML and detect only parsed extension syntax", () => {
  const source =
    '- [x] done\n  - [ ] pending\n\n' +
    '[x]: example.md\n\n<input type="checkbox" onclick="alert(1)">\n\n' +
    '`==example== $x^2$ https://example.org`';
  const html = createMdkMarkdownParser().render(source, {});
  assert.equal(html.match(/<input class="task-list-item-checkbox"/g)?.length, 2);
  assert.equal(html.match(/checked="checked"/g)?.length, 1);
  assert.match(html, /&lt;input type=&quot;checkbox&quot;/);
  assert.deepEqual(detectMarkdownFeatures(source), []);
  assert.deepEqual(detectMarkdownFeatures(
    '# Title {#title}\n\nText[^note] and https://example.org.\n\n[^note]: ==Defined==.',
  ), [feature.footnotes, feature.autolinks, feature.headings, feature.mark]);
});

test("new default projects declare all extensions and other modes start without a preset", () => {
  for (const mode of ["00", "01", "02"]) {
    const file = archive(temporary(), mode);
    const expected = mode === "00" ? all : [];
    assert.deepEqual(openMdkProject(file).settings.markdownFeatures, expected);
    assert.deepEqual(openMdkProject(file).features?.optional, expected);
  }
  const file = archive(temporary(), "00");
  const manifest = parse(readMdkTextFile(file, "mdk.toml").content, { integersAsBigInt: true });
  manifest.features = { optional: [feature.mark] };
  saveMdkTextFile(file, "mdk.toml", stringify(manifest));
  setMdkMode(file, "01");
  setMdkMode(file, "00");
  assert.deepEqual(openMdkProject(file).settings.markdownFeatures, [feature.mark]);
});

test("01 old MDK keeps baseline and preserves untouched manuscript bytes in all modes", () => {
  const spec = fs.readFileSync(
    "../docs/MDK v2 Markdown Syntax Extensions v1.md",
    "utf8",
  );
  const combined = spec
    .split("## 附录 A.")[1]
    .match(/````markdown\r?\n([\s\S]+?)````/)![1];
  const baseline = createMdkMarkdownParser(false).render(combined, {});
  for (const tag of [
    "<mark",
    "<aside",
    "<math",
    "<dl",
    "footnotes",
    "mdk-mermaid",
    "<ins",
  ])
    assert.ok(!baseline.includes(tag));
  for (const mode of ["00", "01", "02"]) {
    const file = archive(temporary(), mode);
    const manifest = parse(readMdkTextFile(file, "mdk.toml").content, { integersAsBigInt: true });
    delete manifest.features;
    saveMdkTextFile(file, "mdk.toml", stringify(manifest));
    saveMdkTextFile(file, body, combined);
    saveMdkTextFile(file, "markdown/draft.md", "another draft");
    assert.equal(readMdkTextFile(file, body).content, combined);
    assert.deepEqual(openMdkProject(file).settings.markdownFeatures, []);
  }
});

test("02 mark alone reserves CriticMarkup-shaped source", () => {
  const html = createMdkMarkdownParser(false, [feature.mark]).render(
    "{==待审==} / ==重点==",
    {},
  );
  assert.match(html, /\{==待审==\} \/ <mark[^>]*>重点<\/mark>/);
});

test("03 change branch explicitly and preserve permanent emphasis", () => {
  const source = "保留==甲==，{==乙==}{>>问<<}，{~~三天~>五天~~}。";
  assert.throws(() => cleanMarkdown(source, all), /请选择|请明确选择/);
  assert.equal(
    cleanMarkdown(source, all, "suggested"),
    "保留==甲==，乙，五天。",
  );
  assert.equal(
    cleanMarkdown(source, all, "original"),
    "保留==甲==，乙，三天。",
  );
});

test("04 protected code and complete inline constructs survive the five CriticMarkup forms", () => {
  const examples =
    "```md\n{++增加++}{--删除--}{~~旧~>新~~}{==高亮==}{>>评论<<}\n```";
  const source = "`{++增++}` {++增++}{--删--}{++`++}`++}\n\n" + examples;
  assert.equal(
    cleanMarkdown(source, all, "suggested"),
    "`{++增++}` 增`++}`\n\n" + examples,
  );
  assert.equal(
    cleanMarkdown(source, all, "original"),
    "`{++增++}` 删\n\n" + examples,
  );
  const table = "| 左 | 右 |\n| --- | --- |\n| {~~三天~>五天~~} | {>>问<<} |";
  assert.equal(
    cleanMarkdown(table, all, "suggested"),
    "| 左 | 右 |\n| --- | --- |\n| 五天 |  |",
  );
});

test("05 named notes normalize labels, use first-use order, diagnose errors, and keep page numbers", () => {
  const source =
    "甲[^é]和乙[^é]。\n\n" +
    "中间段落。\n\n".repeat(35) +
    "后文[^two]。\n\n[^é]: 第一条。[^three]\n\n[^three]: 第三条。\n\n[^two]: 第二条。";
  const html = parser.render(source, { docId: "unit-one" });
  assert.match(html, /id="mdk-note-unit-one-1-ref-2"/);
  assert.match(html, /href="#mdk-note-unit-one-1-ref-2"/);
  assert.match(html, /第一条。.*?\[3\]/s);
  const other = parser.render(source, { docId: "unit-two" });
  assert.ok(!other.includes("mdk-note-unit-one"));
  const problems = inspectMarkdownExtensions(
    "[^a] [^missing]\n\n[^a]: See [^b]\n\n[^b]: See [^a]\n\n[^é]: 1\n\n[^é]: 2",
  ).issues;
  assert.deepEqual(
    new Set(problems.map(({ code }) => code)),
    new Set(["E_FOOTNOTE_DUPLICATE", "E_FOOTNOTE_MISSING", "E_FOOTNOTE_CYCLE"]),
  );
  assert.equal(
    problems.filter(({ code }) => code === "E_FOOTNOTE_DUPLICATE").length,
    2,
  );
  const file = archive(temporary());
  appendManifest(file, '\n[features]\nrequired = ["mdk.footnotes@1"]\n');
  const settings = openMdkProject(file).settings;
  const layout = paginateMarkdown(source, 120, true, settings.markdownFeatures);
  assert.ok(layout.pages.length > 1);
  const page = layout.pages.findLastIndex(
    ({ start }) => start <= source.indexOf("后文"),
  );
  assert.match(
    renderPreview(...previewPageArgs([source, settings], layout, page)),
    /后文.*\[2\]/,
  );
});

test("06 all five alert names are distinct and nested/custom alerts stay quotes", () => {
  const kinds = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"];
  const html = render(
    kinds.map((kind) => `> [!${kind.toLowerCase()}]\n> Body`).join("\n\n") +
      "\n\n> [!CUSTOM]\n\n> > [!TIP]",
  );
  for (const kind of kinds) assert.match(html, new RegExp(`>${kind}</strong>`));
  assert.equal(html.match(/<aside/g)?.length, 5);
  assert.match(html, /<blockquote>\s*<p>\[!CUSTOM\]/);
});

test("07 dollar math follows currency, escape and unclosed block boundaries", () => {
  const source =
    "$20 和 $30。\n\n\\$5，$x^2$。\n\n$$\n\\frac{1}{2}\n$$\n\n$$\n未结束\n\n# 后续段落";
  const tokens = parser.parse(source, {});
  assert.deepEqual(
    tokens
      .filter(({ type }) => type === "math_block")
      .map(({ content }) => content),
    ["\\frac{1}{2}"],
  );
  assert.match(
    render(source),
    /\$20 和 \$30。<\/p>\s*<p>\$5，<code[^>]*>x\^2<\/code>/,
  );
  assert.match(render(source), /<h1>后续段落<\/h1>/);
  assert.ok(
    inspectMarkdownExtensions(source).issues.some(
      ({ code }) => code === "E_MATH_UNCLOSED",
    ),
  );
});

test("08 GFM literals handle punctuation and coexist with explicit and CommonMark links", () => {
  const html = render(
    "(https://example.org/a_(b)) alice@example.org, [https://example.org](https://example.net) `www.example.org` <https://example.com>",
  );
  assert.match(html, /href="https:\/\/example.org\/a_\(b\)"/);
  assert.match(html, /href="mailto:alice@example.org"/);
  assert.equal(html.match(/<a /g)?.length, 4);
  assert.equal(
    createMdkMarkdownParser()
      .render("https://example.org <https://example.org>", {})
      .match(/<a /g)?.length,
    1,
  );
});

test("09 only exact Mermaid info strings receive a static rendering request", () => {
  const source =
    "```mermaid\nflowchart LR\nA --> B\n```\n\n```Mermaid\nflowchart LR\nA --> B\n```\n\n```mermaid extra\nflowchart LR\nA --> B\n```";
  assert.equal(
    parser.parse(source, {}).filter(({ type }) => type === "mdk_mermaid")
      .length,
    1,
  );
});

test("10 automatic and explicit heading IDs coexist, with all conflict locations", () => {
  const source =
    "## 安装 {#setup}\n\n装配 {#assembly}\n---\n\n## `code {#literal}`";
  assert.deepEqual(
    markdownHeadings(source, true, all).map(({ title, anchor, authorId }) => [
      title,
      anchor,
      authorId,
    ]),
    [
      ["安装", "h-安装", "setup"],
      ["装配", "h-装配", "assembly"],
      ["code {#literal}", "h-code-literal", undefined],
    ],
  );
  const issues = inspectMarkdownExtensions(
    "# a {#setup}\n# b {#setup}\n# c {#h-reserved}",
  ).issues;
  assert.deepEqual(
    issues.map(({ line }) => line),
    [1, 2, 3],
  );
});

test("outline math has a separate display label and preserves heading destinations", () => {
  const reaction = String.raw`\ce{CaCO3 -> CaO + CO2}`;
  const source = "## 反应 $" + reaction + "$ {#reaction}\n## `$E=mc^2$`";
  const [formula, literal] = markdownHeadings(source, true, all);
  assert.equal(formula.title, "反应 " + reaction);
  assert.equal(formula.anchor, "h-反应-cecaco3-cao-co2");
  assert.equal(formula.authorId, "reaction");
  assert.deepEqual(formula.label, [
    { kind: "text", value: "反应 " },
    { kind: "math", value: reaction },
  ]);
  assert.equal(literal.label, undefined);
  assert.equal(markdownHeadings(source, true, [feature.headings])[0].label, undefined);
  for (const standalone of [false, true]) {
    const [heading] = markdownHeadings("## [反应][ref] $" + reaction + "$\n\n[ref]: /reaction", false, undefined, standalone);
    assert.equal(heading.label?.filter(({ kind }) => kind === "text").map(({ value }) => value).join(""), "反应 ");
    assert.deepEqual(heading.label?.filter(({ kind }) => kind === "math"), [{ kind: "math", value: reaction }]);
  }
});

test("11 definition lists keep multiple definitions, continuation blocks, and attachment checks", () => {
  const source =
    "潮位\n: 第一释义。\n: 第二释义。\n\n    [原始记录](../resources/other/missing.bin)\n\n普通话：不触发。";
  const html = render(source);
  assert.equal(html.match(/<dd>/g)?.length, 2);
  assert.match(
    render("潮位\n水位\n: 水面高度。"),
    /<dt>潮位<\/dt>\s*<dt>水位<\/dt>\s*<dd>水面高度。<\/dd>/,
  );
  assert.match(html, /<dd>.*?原始记录.*?<\/dd>/s);
  assert.match(html, /<p>普通话：不触发。<\/p>/);
  const file = archive(temporary());
  appendManifest(file, '\n[features]\nrequired = ["mdk.definition-lists@1"]\n');
  saveMdkTextFile(file, body, source);
  assert.ok(
    validateMdk(file).issues.some(({ code }) => code === "mdk.content.missing"),
  );
});

test("12 independent review deletion, ordinary strike, mark and escaped text", () => {
  const source = "==重点==、~~旧称~~、{--建议删--}、`==示例==`、\\==字面==";
  const html = render(source);
  assert.match(html, /<mark class="mdk-permanent-mark">重点/);
  assert.match(html, /<s>旧称<\/s>/);
  assert.match(html, /<del class="mdk-review-deletion">建议删/);
  assert.match(html, /<code>==示例==<\/code>、==字面==/);
});

test("13 delivery validates both real resource branches and clean output validates only retained dependencies", () => {
  const source =
    "{~~![旧图](../resources/image/old.png)~>新文~~} {>>![评论](../resources/image/old.png)<<}\n\n$[公式](../resources/image/old.png)$";
  const file = archive(temporary());
  appendManifest(
    file,
    '\n[features]\nrequired = ["mdk.criticmarkup@1", "mdk.math@1"]\noptional = ["org.example.data@3"]\n',
  );
  saveMdkTextFile(file, body, source);
  const issues = validateMdk(file).issues;
  assert.equal(
    issues.filter(({ code }) => code === "mdk.content.missing").length,
    1,
  );
  assert.ok(
    issues.some(
      ({ code, severity }) =>
        code === "mdk.capability.unsupported" && severity === "warning",
    ),
  );
  assert.doesNotThrow(() =>
    validateCleanMdkManuscript(
      file,
      body,
      cleanMarkdown(source, all, "suggested"),
    ),
  );
  assert.throws(
    () =>
      validateCleanMdkManuscript(
        file,
        body,
        cleanMarkdown(source, all, "original"),
      ),
    /old\.png/,
  );
  const rewrite = createMdkMarkdownParser(false, all);
  rewrite.normalizeLink = (url) => url;
  const renamed = rewriteResourceLinks(
    rewrite,
    body,
    source,
    (name) =>
      name.endsWith("old.png") ? "resources/image/new.png" : undefined,
    body,
    all,
  );
  assert.match(renamed, /旧图\]\(<\.\.\/resources\/image\/new\.png>\)/);
  assert.match(renamed, /评论\]\(\.\.\/resources\/image\/old\.png\)/);
});

test("14 chapter movement and Markdown conversion preserve CRLF, Unicode, review markers and no final newline", () => {
  const source =
    "# 标题 {#top}\r\n\r\n## 第一节\r\n\r\n{==中文 é 📝==}{>>问<<}。[^注]\r\n\r\n[^注]: 中文。\r\n\r\n## 第二节\r\n\r\n[标题](#top)";
  const headings = markdownHeadings(source, true, all);
  const moved = moveMarkdownSection(
    source,
    headings,
    headings[1],
    headings[2],
    "after",
    true,
    all,
  );
  assert.ok(
    moved?.content.includes("## 第一节\r\n\r\n{==中文 é 📝==}{>>问<<}。[^注]"),
  );
  assert.ok(moved?.content.endsWith("[^注]: 中文。"));
  const dir = temporary();
  const input = path.join(dir, "sample.md"),
    output = path.join(dir, "sample.mdk");
  fs.writeFileSync(input, source);
  convertMarkdownToMdk(input, output);
  assert.deepEqual(openMdkProject(output).settings.markdownFeatures, all);
  assert.equal(readMdkTextFile(output, "markdown/sample.md").content, source);
});

test("PDF and EPUB preparation both check the resolved branch and reject invalid formula commands", () => {
  const file = archive(temporary());
  appendManifest(
    file,
    '\n[metadata]\ntitle = "Sample"\nidentifier = "urn:test:math"\nlanguage = "en"\n\n[features]\nrequired = ["mdk.criticmarkup@1", "mdk.math@1"]\n',
  );
  saveMdkTextFile(file, body, "{~~$\\invalidcommand$~>正常 $x^2$~~}");
  const runtime = {
    assetDirectory: path.resolve("assets/export"),
    engine: "test",
    localConfiguration: () => null,
    verifyImages: () => {},
  };
  for (const format of ["pdf", "epub"] as const) {
    const rejected = preparePublication(
      file,
      format,
      runtime,
      undefined,
      undefined,
      undefined,
      "original",
    );
    assert.ok(
      rejected.issues.some(
        ({ code, path }) => code === "E_MATH" && path === body,
      ),
    );
    const accepted = preparePublication(
      file,
      format,
      runtime,
      undefined,
      undefined,
      undefined,
      "suggested",
    );
    assert.ok(accepted.chapters[0].html.includes("<math"));
  }
});

test("publication preserves author and automatic IDs and writes inert task markers", () => {
  const file = archive(temporary());
  appendManifest(file,
    '\n[metadata]\ntitle = "Anchors"\nidentifier = "urn:test:anchors"\nlanguage = "en"\n' +
    '\n[features]\nrequired = ["mdk.heading-ids@1"]\n',
  );
  saveMdkTextFile(file, body,
    '# Install {#setup}\n\n[Author](#setup) [Automatic](#h-install)\n\n- [x] done\n- [ ] pending',
  );
  const runtime = {
    assetDirectory: path.resolve("assets/export"), engine: "test",
    localConfiguration: () => null, verifyImages: () => {},
  };
  for (const format of ["epub", "pdf"] as const) {
    const prepared = preparePublication(file, format, runtime);
    const chapter = prepared.chapters[0];
    assert.equal(chapter.anchors.get("setup"), "setup");
    assert.equal(chapter.anchors.get("h-install"), "h-install");
    assert.match(chapter.html, /<h1[^>]*id="setup"/);
    assert.match(chapter.html, /id="h-install"/);
    assert.match(chapter.html, /class="task-marker"[^>]*>\[x\]<\/span>/);
    assert.match(chapter.html, /class="task-marker"[^>]*>\[ \]<\/span>/);
    assert.doesNotMatch(chapter.html, /(?:<|&lt;)input/);
  }
});

test("named footnote continuation resources survive conversion and extraction", () => {
  const dir = temporary();
  const input = path.join(dir, "note.md"),
    output = path.join(dir, "note.mdk");
  fs.copyFileSync("assets/icon.png", path.join(dir, "fixture.png"));
  fs.writeFileSync(
    input,
    "脚注[^note]。\n\n[^note]: 内容。\n\n    ![图片](fixture.png)\n\n    ```md\n    ![示例](never.png)\n    ```",
  );
  convertMarkdownToMdk(input, output);
  const content = readMdkTextFile(output, "markdown/note.md").content;
  assert.match(content, /\.\.\/resources\/image\/fixture\.png/);
  assert.match(content, /!\[示例\]\(never\.png\)/);
  assert.equal(validateMdk(output).valid, true);
});

test("renaming a unique explicit ID updates local and cross-manuscript links in the snapshot", () => {
  const file = archive(temporary());
  appendManifest(
    file,
    '\n[features]\noptional = ["mdk.heading-ids@1", "mdk.criticmarkup@1"]\n',
  );
  const first = "# 安装 {#setup}\r\n\r\n[本节](#setup) 和 [自动锚点](#h-安装)";
  const second = "[另篇](001.md#setup)\n\n{>>例：[原](001.md#setup)<<}";
  saveMdkTextFile(file, body, first);
  saveMdkTextFile(file, "markdown/another.md", second);
  const changed = saveMdkSnapshot(file, {
    revision: openMdkProject(file).revision,
    text: { path: body, content: first.replace("{#setup}", "{#installation}") },
  });
  assert.deepEqual(
    new Set(changed.synchronizedHeadingLinks),
    new Set([body, "markdown/another.md"]),
  );
  assert.match(
    readMdkTextFile(file, body).content,
    /\[本节\]\(<#installation>\).*\(#h-安装\)/,
  );
  assert.equal(
    readMdkTextFile(file, "markdown/another.md").content,
    second.replace("(001.md#setup)", "(<001.md#installation>)"),
  );
  assert.equal(validateMdk(file).valid, true);
});

test("standalone legacy formula tokens coexist with review and alert extensions", () => {
  enablePreviewMath(legacyMath, katex);
  const source =
    "# 安装 {#setup}\n\n$y=x^2$ {>>审阅<<}\n\n:::warning\n旧提示\n:::\n\n> [!TIP]\n> 新提示\n\n" +
    "浓度 $\\pu{1.2e-3 mol/L}$\n\n$$\n\\ce{2 H2 + O2 -> 2 H2O}\n$$";
  const html = renderPreview(
    source,
    undefined,
    "",
    "00",
    "",
    "install.md",
    true,
  );
  assert.match(html, /<math/);
  assert.match(html, /<mover><mo[^>]*>→<\/mo>/);
  assert.match(html, /<msup><mn>10<\/mn><mrow><mo>−<\/mo><mn>3<\/mn>/);
  assert.match(html, /mdk-review-comment/);
  assert.match(html, /旧提示/);
  assert.match(html, /mdk-alert mdk-tip/);
});
