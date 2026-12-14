import {MdxTrust,identity,normalizeGrant} from "../electron/mdx-trust";
import {safeGrant} from "../shared/mdx-trust";
import { compileMdxModule } from "../src/services/mdx-compile";
import { AppState } from "../electron/state";
import { formatSource } from "../src/services/source-format";
import {
  isMdxPreviewHint,
  modulePath,
  sandboxDefaults,
  sandboxRanges,
  validSandbox,
} from "../shared/mdx-runtime";
import { mdxProperties } from "../src/services/mdx-properties";
import { safeStyle, svgAttrs } from "../src/sandbox/presentation";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import {
  applyMdxEdits,
  expandMdx,
  mdxEdits,
  mdxTabRanges,
  mdxTarget,
  parseMdx,
  rewriteMdxPaths,
  staticMdx,
} from "../shared/mdx";
import { inspectManifest, inspectOutline } from "../shared/mdk-v2";
import { isMdxManuscript, mdxFeature } from "../shared/workspace";
import { documentDestination, editorFileKind, editorView } from "../src/services/editor-groups";
import * as mdk from "../electron/mdk";
import { withAccess } from "../electron/access-session";
import {
  initEnvelopeCrypto,
  deriveEnvelopeKey,
  encodeEnvelope,
  decodeEnvelope,
} from "../electron/envelope";
import {
  grantMdxRoot,
  inspectMdxCopy,
  readMdxModule,
  withMdxRoot,
  openMarkdownFile,
  readMarkdownFile,
  saveMarkdownSnapshot,
} from "../electron/markdown-file";
import { preparePublication, publicationSource } from "../electron/publication";

fs.mkdirSync(".test-artifacts", { recursive: true });
const root = fs.mkdtempSync(path.resolve(".test-artifacts/mdx-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const at = (name: string) => path.join(root, name);
const runtime = {
  engine: "test",
  assetDirectory: path.resolve("assets/export"),
  localConfiguration: () => null,
  verifyImages() {},
};
const tabs =
  'import T from \'@theme/Tabs\'\nimport I from \'@theme/TabItem\'\n\n# Example\n\n<T defaultValue="b">\n<I value="a" label="A">\n\nHidden\n\n</I>\n<I value="b">\n\nVisible\n\n</I>\n</T>';
const tutorial = fs
  .readFileSync("../docs/MDX Desktop Integration Proposal.md", "utf8")
  .split("\x60\x60\x60mdx")[1]
  .split("\x60\x60\x60")[0]
  .trim();
const single = (s: string) => expandMdx("index.mdx", () => s, false);
test("sandbox settings persist locally, preserve defaults for legacy callers and reject excessive budgets", () => {
  const profile = at("limits");
  const app = new AppState(profile);
  const preferences = app.preferences();
  assert.deepEqual(preferences.mdxSandbox, sandboxDefaults);
  const saved = { ...sandboxDefaults, interactive: true, timeout: 6, images: 3, styles: false };
  app.preferences({ ...preferences, mdxSandbox: saved });
  app.preferences({ ...preferences, mdxSandbox: undefined });
  assert.deepEqual(new AppState(profile).preferences().mdxSandbox, saved);
  for (const [key, [min, max]] of Object.entries(sandboxRanges)) {
    for (const n of [min - 1, max + 1, min + 0.5, Infinity]) {
      const invalid = { ...saved, [key]: n };
      assert.equal(validSandbox(invalid), false);
      assert.throws(() => app.preferences({ ...preferences, mdxSandbox: invalid }));
    }
    assert.ok(validSandbox({ ...saved, [key]: min }));
    assert.ok(validSandbox({ ...saved, [key]: max }));
  }
  assert.equal(validSandbox({ ...saved, network: true }), false);
  assert.equal(validSandbox({ ...saved, svg: "yes" }), false);
  assert.deepEqual(app.preferences().mdxSandbox, saved);
});

test("source toolbar preserves Markdown selections and derives tab ranges from the parsed source", () => {
  assert.equal(formatSource("bold", "加粗").text, "**加粗**");
  assert.equal(formatSource("task", "a\r\nb").text, "- [ ] a\n- [ ] b");
  assert.equal(formatSource("ordered", "a\nb").text, "1. a\n2. b");
  assert.equal(formatSource("inline", "a`b").text, "``a`b``");
  assert.equal(formatSource("code", "```").text, "````\n```\n````");
  const text = tabs.replaceAll("\n", "\r\n");
  const [group] = mdxTabRanges(parseMdx("t.mdx", text));
  assert.equal(group.start.offset, text.indexOf("<T "));
  assert.equal(group.items.length, 2);
  assert.match(text.slice(group.items[1].start.offset, group.items[1].end.offset), /Visible/);
  const updated = applyMdxEdits(
    text,
    mdxEdits("t.mdx", text, text.indexOf("Example") + 2, "details", "", true),
  );
  assert.match(updated, /# Example\s+<details>/);
  assert.equal(single(updated).issues.length, 0);
});

test("MDK links stay in the workspace, including unlisted fragments, with no disk fallback", () => {
  const file = at("windows.mdk");
  const first = mdk.createMdkProject(file, "00").contents.entries[0].path;
  mdk.addMdkEntry(file, "second.mdx");
  const project = mdk.createTextFile(file, "markdown/_part.mdx", "Fragment");
  for (const target of [first, "markdown/second.mdx", "markdown/_part.mdx"])
    assert.equal(documentDestination(project, first, target), "pane");
  for (const target of [
    "mdk.toml",
    "markdown/../mdk.toml",
    "state/doc.md",
    "markdown/no.mdx",
    "C:/test.md",
  ])
    assert.equal(documentDestination(project, first, target), undefined);
  const main = at("standalone.mdx");
  fs.writeFileSync(main, "# Standalone");
  const standalone = openMarkdownFile(main);
  assert.equal(documentDestination(standalone, "standalone.mdx", "standalone.mdx"), "pane");
  assert.equal(documentDestination(standalone, "standalone.mdx", "second.md"), "window");
  assert.equal(documentDestination(standalone, "standalone.mdx", "_part.mdx"), "window");
});

test("MDX properties keep typed YAML data and fall back on aliases, invalid and non-map documents", () => {
  const result = mdxProperties(
    "enabled: false\ncount: 0\ntags: [a, b]\nstation: {code: BS-04}\nnotes: |\n  A\n  B",
  );
  assert.equal(result?.get("enabled"), false);
  assert.equal(result?.get("count"), 0);
  assert.deepEqual(result?.get("tags"), ["a", "b"]);
  assert.deepEqual(result?.get("station"), new Map([["code", "BS-04"]]));
  assert.equal(result?.get("notes"), "A\nB\n");
  for (const source of [
    "- foo",
    "tags: [",
    "a: 1\na: 2",
    "too: &a [x]\ncopy: *a",
    "a: !unknown run",
    "key: " + "x".repeat(65536),
  ])
    assert.equal(mdxProperties(source), undefined);
});
test("MDX dynamic hints are separate from invalid modules and remain publication blockers", () => {
  const result = single(
    "import { useState } from 'react'\nimport {jsx} from 'react/jsx-runtime'\nimport C from './c.tsx'\n\nexport const answer = 42\n\n{answer}\n\n<C />",
  );
  assert.equal(result.issues.length, 6);
  assert.ok(result.issues.every(isMdxPreviewHint));
  assert.deepEqual(
    result.issues.map((i) => i.location?.line),
    [1, 2, 3, 5, 7, 9],
  );
  assert.doesNotMatch(
    result.issues.map((i) => i.message).join(" "),
    /未支持的模块导入|需要原项目运行环境/,
  );
  assert.throws(() => staticMdx(result));
  for (const source of [
    "import X from 'lodash'",
    "export { sum } from 'lodash'",
    "import X from '../outside.ts'",
    "import X from './state/file.js'",
    "import {useState} from 'react'\n\nimport {useState} from 'react'",
  ]) {
    const r = single(source);
    assert.ok(
      r.issues.some((issue) => issue.status === "fail" && !isMdxPreviewHint(issue)),
      source,
    );
    if (source.includes("lodash")) assert.match(r.issues[0].message, /未支持的外部模块导入：lodash/);
    assert.throws(() => staticMdx(r, { lossy: true }));
  }
  assert.equal(
    expandMdx("markdown/test.mdx", () => "import X from '../secret.tsx'").issues[0].status,
    "fail",
  );
});
test("MDX presentation validates styles twice and never renders external SVG references", () => {
  const valid = safeStyle({
    paddingInline: 6,
    lineHeight: 1.5,
    gap: "0.5rem",
    textAlign: "right",
    color: "rgb(1, 2, 3)",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    position: "fixed",
  });
  assert.deepEqual(valid, {
    paddingInline: "6px",
    lineHeight: "1.5",
    gap: "0.5rem",
    textAlign: "right",
    color: "rgb(1, 2, 3)",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  });
  assert.deepEqual(safeStyle(valid), valid);
  for (const value of [
    "URL(a)",
    "u\\72l(a)",
    "url /**/ (a)",
    "uRL (a)",
    "expression(x)",
    "javascript:alert(1)",
    "var(--foo)",
    "image-set(x)",
    "red; background:url(x)",
  ]) {
    assert.deepEqual(
      safeStyle({ color: value, background: value, backgroundColor: value, border: value }),
      {},
    );
    assert.deepEqual(
      svgAttrs({ fill: value, stroke: value, href: value, xlinkHref: value, onClick: true }),
      {},
    );
  }
  const svg = svgAttrs({ fill: "currentColor", strokeWidth: 2, viewBox: "0 0 24 24", d: "M 1 1 L 2 3" });
  assert.deepEqual(svg, {
    fill: "currentColor",
    "stroke-width": "2",
    viewBox: "0 0 24 24",
    d: "M 1 1 L 2 3",
  });
  assert.deepEqual(svgAttrs(svg), svg);
});
test("block placeholders include parse failures and broken inclusions without changing inline expressions", () => {
  const broken = single("<Unclosed>");
  assert.equal(broken.nodes[0].type, "problem");
  assert.equal(broken.nodes[0].block, true);
  const missing = expandMdx(
    "index.mdx",
    (file) => (file === "index.mdx" ? "import Part from './missing.mdx'\n\n<Part />" : undefined),
    false,
  );
  assert.equal(missing.nodes[0].children?.[0].block, true);
  const mixed = single("export const n = 2\n\n{n}\n\n<Unknown />\n\nValue {n}");
  assert.deepEqual(
    mixed.nodes.map((node) => node.block),
    [true, true, true, undefined],
  );
  assert.equal(mixed.nodes[3].children?.[1].block, false);
});
test("tutorial, tabs, static disclosure, imports, all branches and unsafe expressions", () => {
  const result = expandMdx(
    "index.mdx",
    (path) => (path === "index.mdx" ? tutorial : "Preparation"),
    false,
  );
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.nodes.map((n) => n.type),
    ["heading", "include", "tabs", "details"],
  );
  assert.equal(result.nodes[2].children?.[0].selected, true);
  assert.match(
    staticMdx(result, { compatible: true }).markdown,
    /Preparation[\s\S]+## Windows[\s\S]+## macOS[\s\S]+练习/,
  );
  const hidden = single(tabs.replace("Hidden", "<PriceChart />"));
  assert.equal(hidden.issues[0].status, "unverified");
  assert.throws(() => staticMdx(hidden));
  assert.match(staticMdx(hidden, { lossy: true }).markdown, /PriceChart/);
  assert.equal(single("import Tabs from './evil.js'\n\n<Tabs />").issues.length, 2);
  assert.equal(single("{globalThis.mdxExecuted = true}").issues.length, 1);
  assert.ok(!Object.hasOwn(globalThis, "mdxExecuted"));
  assert.equal(single("~~~mdx\n<Fake />\n~~~\n\n{/* comment */}").issues.length, 0);
  assert.throws(() => staticMdx(single("<Bad>"), { lossy: true }));
  assert.equal(single(tabs.replace('value="a"', 'value="b"')).issues[0].status, "fail");
  assert.equal(
    single(tabs.replace('defaultValue="b"', 'defaultValue={"a"}')).nodes[1].children?.[0].selected,
    true,
  );
});
test("MDX structural edits use the current binding and change only the selected label/default", () => {
  const source = "---\ntitle: Test\n---\n\nimport Platforms from '@theme/Tabs'\n\n";
  const value = applyMdxEdits(source, mdxEdits("a.mdx", source, source.length, "tabs"));
  assert.match(value, /<Platforms/);
  assert.equal(single(value).issues.length, 0);
  const label = applyMdxEdits(
    tabs,
    mdxEdits("a.mdx", tabs, tabs.indexOf("Visible"), "rename", "New & Safe"),
  );
  assert.match(label, /label="New &amp; Safe" value="b"/);
  const next = applyMdxEdits(label, mdxEdits("a.mdx", label, label.indexOf("Hidden"), "default"));
  assert.equal(single(next).nodes[1].children?.[0].selected, true);
  const more = applyMdxEdits(next, mdxEdits("a.mdx", next, next.indexOf("Hidden"), "add"));
  assert.equal(single(more).nodes[1].children?.length, 3);
  assert.throws(() => mdxEdits("a.mdx", tabs, 5, "details"));
  assert.throws(() => mdxEdits("a.mdx", tabs, tabs.length, "include", "./a.mdx"));
});
test("per-call budgets, reusable sources and path traversal", () => {
  const include = (n: number) => "import Part from './part.mdx'\n\n" + "<Part />\n\n".repeat(n);
  const run = (n: number) =>
    expandMdx(
      "main.mdx",
      (p) => (p === "main.mdx" ? include(n) : "# Header\n\n[self](#h-header)"),
      false,
    );
  assert.equal(run(64).issues.length, 0);
  assert.equal(run(65).issues[0].code, "mdk.limit.exceeded");
  assert.match(staticMdx(run(2)).markdown, /h-header-2/);
  const chain = (n: number) =>
    expandMdx(
      "0.mdx",
      (p) => (parseInt(p) === n ? "ok" : "import X from './" + (parseInt(p) + 1) + ".mdx'\n\n<X />"),
      false,
    );
  assert.equal(chain(8).issues.length, 0);
  assert.equal(chain(9).issues[0].code, "mdk.limit.exceeded");
  assert.match(
    single("import Loop from './index.mdx'\n\n<Loop />").issues[0].message,
    /index.mdx → index.mdx/,
  );
  for (const url of ["../x.mdx", "./%2e%2e/x.mdx", "./%2F.mdx", "/x.mdx", "./x.mdx#x", "./C:/x.mdx"])
    assert.throws(() => mdxTarget("markdown/a.mdx", url, true));
  assert.equal(mdxTarget("markdown/lib/a.mdx", "../b.mdx", true), "markdown/b.mdx");
  assert.equal(mdxTarget("markdown/a.mdx", "./%252e/x.mdx", true), "markdown/%2e/x.mdx");
});
test("book and comic never activate MDX, including direct writes, imports and mode switches", () => {
  const header = { format_version: 2n, project_id: "mdx-tests" };
  for (const mode of ["book", "comic"]) {
    assert.throws(() => inspectManifest({ ...header, mode, features: { required: [mdxFeature] } }));
    const file = at(mode + ".mdk");
    const project = mdk.createMdkProject(file, mode);
    const original = fs.readFileSync(file);
    assert.throws(() => mdk.addMdkEntry(file, "test.mdx"));
    assert.throws(() => mdk.createTextFile(file, "markdown/part.mdx", "test"));
    assert.throws(() => mdk.importMdkMarkdown(file, [at("part.mdx")], project.revision));
    assert.equal(
      isMdxManuscript(
        { ...project, features: { required: [mdxFeature], optional: [] } },
        "markdown/x.mdx",
      ),
      false,
    );
    assert.deepEqual(fs.readFileSync(file), original);
    const attachment = "markdown/legacy.mdx";
    mdk.saveMdkTextFile(file, attachment, "<Broken>");
    const reopened = mdk.openMdkProject(file);
    assert.equal(reopened.files.find((item) => item.path === attachment)?.kind, "other");
    assert.equal(editorFileKind(reopened, attachment), "text");
    assert.equal(mdk.validateMdk(file).valid, true);
  }
  assert.throws(() => inspectManifest({ ...header, features: { optional: [mdxFeature] } }));
  assert.throws(() => inspectOutline({ documents: [{ id: "doc1", path: "markdown/a.mdx" }] }));
  const file = at("native.mdk");
  mdk.createMdkProject(file, "00");
  const enabled = mdk.addMdkEntry(file, "test.mdx");
  assert.equal(enabled.features?.required.includes(mdxFeature), true);
  assert.equal(editorFileKind(enabled, "markdown/test.mdx"), "mdx");
  assert.equal(editorView("mdx", "write"), "source");
  assert.throws(() => mdk.setMdkMode(file, "book"));
  assert.throws(() => mdk.setMdkMode(file, "comic"));
  assert.equal(mdk.openMdkProject(file).mode, "00");
});
test("standalone fragments have independent revisions, lossless saves, projected publication and conversions", () => {
  const main = at("guide.mdx"),
    part = at("_preparation.mdx");
  const source =
    "\uFEFF---\ntitle: Tutorial\nauthor: [Alice, Bob]\n---\n\n" +
    tutorial +
    "\n\n![image](./img/icon.png)";
  fs.mkdirSync(at("img"));
  fs.copyFileSync("assets/icon.png", at("img/icon.png"));
  fs.writeFileSync(main, source);
  fs.writeFileSync(part, "a\r\nb\nc");
  const project = openMarkdownFile(main);
  assert.equal(project.format, "mdx");
  assert.deepEqual(project.issues, []);
  const saved = readMarkdownFile(main, "_preparation.mdx");
  assert.equal(saved.content, "a\r\nb\nc");
  const snapshot = { revision: project.revision, text: { ...saved, content: "Changed\r\nb\nc" } };
  const pub = preparePublication(
    main,
    "pdf",
    runtime,
    undefined,
    publicationSource(main, "pdf", runtime, undefined, snapshot),
  );
  assert.match(pub.chapters[0].html, /Changed[\s\S]*Windows[\s\S]*macOS/);
  assert.doesNotMatch(pub.chapters[0].html, /TabItem|author:|@theme/);
  for (const format of ["native", "compatible"] as const) {
    const options = { format, snapshot, metadata: true };
    const plan = mdk.convertMdx(main, options);
    const out = at("guide-" + format + ".mdk");
    mdk.convertMdx(main, { ...options, fingerprint: plan.fingerprint }, out);
    const created = mdk.openMdkProject(out);
    assert.deepEqual(created.metadata?.creators, ["Alice", "Bob"]);
    assert.equal(created.contents.entries.length, 1);
    assert.equal(created.contents.documents?.length, 2);
    assert.equal(created.features?.required.includes(mdxFeature), format === "native");
    const body = mdk.readMdkTextFile(out, created.contents.entries[0].path).content;
    assert.match(body, /\.\.\/resources\/image\/icon.png/);
    if (format === "native") assert.ok(body.startsWith("\uFEFF---"));
    else assert.doesNotMatch(body, /@theme|<Tabs|<Preparation/);
    assert.equal(mdk.validateMdk(out).valid, true);
  }
  assert.equal(fs.readFileSync(part, "utf8"), saved.content);
  fs.writeFileSync(part, "external");
  assert.throws(() =>
    saveMarkdownSnapshot(main, {
      revision: project.revision,
      texts: [{ path: "guide.mdx", content: "bad" }, snapshot.text],
    }),
  );
  assert.equal(fs.readFileSync(main, "utf8"), source);
  assert.equal(fs.readFileSync(part, "utf8"), "external");
});
test("mixed v2 rename, warnings, uncompiled drafts, safe compatible collisions and publication", () => {
  const file = at("mixed.mdk");
  const initial = mdk.createMdkProject(file, "00", false, "guide");
  const md = initial.contents.entries[0];
  mdk.saveMdkEntry(file, md.id, "[Guide](guide.mdx#h-example)");
  const project = mdk.addMdkEntry(file, "guide.mdx");
  const entry = project.contents.entries.find((item) => item.path.endsWith(".mdx"))!;
  mdk.createTextFile(file, "markdown/part.mdx", "# Part");
  const body = "import Part from './part.mdx'\n" + tabs + "\n\n<Part />\n";
  mdk.saveMdkEntry(file, entry.id, body);
  assert.equal(mdk.validateMdk(file).valid, true);
  const deletion = mdk.inspectProjectDeletion(file, ["markdown/part.mdx"]);
  assert.equal(deletion.count, 1);
  mdk.createTextFile(file, "markdown/unrelated.mdx", "<Broken>");
  assert.equal(mdk.validateMdk(file).valid, false);
  const published = preparePublication(file, "pdf", runtime);
  assert.match(
    published.chapters.find((c) => c.unit.path === entry.path)!.html,
    /Hidden[\s\S]*Visible[\s\S]*Part/,
  );
  assert.ok(!published.issues.some((i) => i.path === "markdown/unrelated.mdx"));
  mdk.saveMdkTextFile(file, "markdown/unrelated.mdx", "draft");
  const options = { format: "compatible" as const, snapshot: { revision: mdk.fileRevision(file) } };
  const plan = mdk.convertMdx(file, options);
  const out = at("mixed-compatible.mdk");
  mdk.convertMdx(file, { ...options, fingerprint: plan.fingerprint }, out);
  const result = mdk.openMdkProject(out);
  assert.ok(
    result.contents.entries.some((item) => item.id === entry.id && item.path === "markdown/guide-2.md"),
  );
  assert.match(mdk.readMdkTextFile(out, md.path).content, /guide-2.md#h-example/);
  assert.notEqual(result.projectId, initial.projectId);
  const renamed = mdk.renameMdkEntry(file, entry.id, "next");
  assert.ok(renamed.files.some((f) => f.path === "markdown/next.mdx"));
  assert.match(mdk.readMdkTextFile(file, md.path).content, /next.mdx#h-example/);
  const hidden = body.replace("Hidden", "{someExpression}");
  mdk.saveMdkEntry(file, entry.id, hidden);
  assert.equal(mdk.validateMdk(file).valid, false);
  for (const format of ["pdf", "epub"] as const)
    assert.ok(
      preparePublication(file, format, runtime).issues.some(
        (i) => isMdxPreviewHint(i) && i.severity === "error",
      ),
    );
});
test("safe rewrites preserve code and ignore fake imports", () => {
  const value = "\uFEFFimport Part from './part.mdx'\r\n\r\n<Part />\n\n\x60./part.mdx\x60";
  const rewritten = rewriteMdxPaths("markdown/a.mdx", value, (name) =>
    name === "markdown/part.mdx" ? "markdown/replacement.mdx" : undefined,
  );
  assert.equal(rewritten, value.replace("'./part.mdx'", '"./replacement.mdx"'));
  assert.equal(parseMdx("markdown/a.mdx", rewritten).references.length, 1);
});
test("a grant is local to its session and cannot escape the selected directory", () => {
  fs.mkdirSync(at("sub"));
  const main = at("sub/doc.mdx");
  fs.writeFileSync(main, "import P from '../common.mdx'\n\n<P />");
  fs.writeFileSync(at("common.mdx"), "Initial");
  assert.ok(openMarkdownFile(main).issues.length);
  assert.throws(() => grantMdxRoot(main, at("img")));
  withMdxRoot(grantMdxRoot(main, root), () => {
    const project = openMarkdownFile(main);
    assert.deepEqual(project.issues, []);
    assert.equal(project.contents.entries[0].path, "sub/doc.mdx");
    const child = readMarkdownFile(main, "common.mdx");
    assert.throws(() => readMarkdownFile(main, "../common.mdx"));
    const snapshot = { revision: project.revision, text: { ...child, content: "Revised" } };
    const options = { snapshot, format: "native" as const };
    assert.match(mdk.convertMdx(main, options).report.join("\n"), /markdown\/common.mdx/);
    saveMarkdownSnapshot(main, snapshot);
    assert.equal(fs.readFileSync(at("common.mdx"), "utf8"), "Revised");
  });
  assert.ok(openMarkdownFile(main).issues.length);
});
test("save as checks changed references without reading or writing the target directory", () => {
  const file = at("save-as.mdx");
  const value = 'import Part from "./part.mdx"\n\n[site](https://example.org) ![img](./x.png) [me](#s)';
  fs.writeFileSync(file, value);
  assert.deepEqual(inspectMdxCopy(file, at("copy.mdx"), "save-as.mdx", value), []);
  const changes = inspectMdxCopy(file, at("elsewhere/copy.mdx"), "save-as.mdx", value);
  assert.equal(changes.length, 2);
  assert.ok(changes[0].endsWith(at("elsewhere/part.mdx")));
  assert.ok(changes[1].endsWith(at("elsewhere/x.png")));
  assert.equal(fs.existsSync(at("elsewhere")), false);
  assert.ok(inspectMdxCopy(file, at("copy.mdx"), "save-as.mdx", "<Broken>").length);
});

test("legacy attachment activation is explicit and an imported fragment is registered without a reading node", () => {
  const file = at("legacy.mdk");
  mdk.createMdkProject(file, "00");
  mdk.saveMdkTextFile(file, "markdown/existing.mdx", "<Broken>");
  const legacy = mdk.openMdkProject(file);
  assert.equal(editorFileKind(legacy, "markdown/existing.mdx"), "text");
  assert.equal(mdk.validateMdk(file).valid, true);
  assert.throws(() => mdk.addMdkEntry(file, "new.mdx"));
  const item = at("fragment.mdx");
  fs.writeFileSync(item, "# Fragment");
  const plan = mdk.inspectMdxImport(file, [item], legacy.revision);
  assert.ok(plan.report.includes("markdown/existing.mdx"));
  fs.writeFileSync(item, "Changed");
  assert.throws(() =>
    mdk.importMdkMarkdown(file, [item], legacy.revision, { fingerprint: plan.fingerprint }),
  );
  const { fingerprint } = mdk.inspectMdxImport(file, [item], legacy.revision);
  const { project } = mdk.importMdkMarkdown(file, [item], legacy.revision, {
    fragments: true,
    fingerprint,
  });
  assert.equal(project.contents.entries.length, 1);
  assert.equal(project.contents.documents!.length, 2);
  assert.equal(mdk.validateMdk(file).valid, false);
  assert.equal(project.files.find((item) => item.path === "markdown/existing.mdx")?.kind, "markdown");
  assert.equal(editorFileKind(project, "markdown/existing.mdx"), "mdx");
  assert.throws(() =>
    mdk.saveMdkTextFile(
      file,
      "mdk.toml",
      mdk.readMdkTextFile(file, "mdk.toml").content.replace('"mdk.mdx@2"', ""),
    ),
  );
});
test("legacy attachment relocation updates Markdown links and rejects collisions atomically", () => {
  const file = at("move-legacy.mdk");
  const entry = mdk.createMdkProject(file, "00").contents.entries[0].path;
  const legacy = "markdown/old.mdx";
  mdk.saveMdkTextFile(file, legacy, "<Broken>");
  mdk.saveMdkTextFile(file, entry, "[file](old.mdx)");
  const revision = mdk.openMdkProject(file).revision;
  const source = at("new.mdx");
  fs.writeFileSync(source, "# New");
  const plan = mdk.inspectMdxImport(file, [source], revision, false, true);
  assert.deepEqual(plan.affected, [legacy]);
  mdk.importMdkMarkdown(file, [source], revision, {
    fingerprint: plan.fingerprint,
    moveAttachments: true,
  });
  assert.equal(mdk.readMdkTextFile(file, "resources/other/old.mdx").content, "<Broken>");
  assert.equal(mdk.readMdkTextFile(file, entry).content, "[file](<../resources/other/old.mdx>)");
  assert.equal(mdk.validateMdk(file).valid, true);
  const collision = at("move-existing.mdk");
  mdk.createMdkProject(collision, "00");
  mdk.saveMdkTextFile(collision, legacy, "original");
  mdk.saveMdkTextFile(collision, "resources/other/old.mdx", "occupied");
  const bytes = fs.readFileSync(collision);
  assert.throws(() =>
    mdk.addMdkEntry(collision, "new.mdx", undefined, undefined, undefined, undefined, "move"),
  );
  assert.deepEqual(fs.readFileSync(collision), bytes);
});

test("navigation requires explicit inclusion and tracks nested Markdown and MDX targets", () => {
  const file = at("navigation.mdx");
  fs.writeFileSync(file, "[guide](sub/guide.markdown)");
  const options = {
    format: "native" as const,
    navigation: [] as string[],
    snapshot: { revision: openMarkdownFile(file).revision },
  };
  const initial = mdk.convertMdx(file, options);
  assert.deepEqual(initial.pending, ["sub/guide.markdown"]);
  assert.throws(() => mdk.convertMdx(file, options, at("incomplete.mdk")));
  fs.mkdirSync(at("sub"), { recursive: true });
  fs.writeFileSync(at("sub/guide.markdown"), "[related](../related.mdx)");
  options.navigation.push("sub/guide.markdown");
  assert.deepEqual(mdk.convertMdx(file, options).pending, ["related.mdx"]);
  fs.writeFileSync(at("related.mdx"), "# Related\n\n[back](navigation.mdx)");
  options.navigation.push("related.mdx");
  const out = at("navigation.mdk");
  const plan = mdk.convertMdx(file, options);
  mdk.convertMdx(file, { ...options, fingerprint: plan.fingerprint }, out);
  const project = mdk.openMdkProject(out);
  assert.equal(project.contents.documents!.length, 3);
  assert.equal(project.contents.entries.length, 1);
  assert.equal(mdk.readMdkTextFile(out, "markdown/navigation.mdx").content, "[guide](sub/guide.md)");
  assert.equal(mdk.validateMdk(out).valid, true);
  const compatible = { ...options, format: "compatible" as const };
  const copy = at("navigation-copy.mdk");
  mdk.convertMdx(
    file,
    { ...compatible, fingerprint: mdk.convertMdx(file, compatible).fingerprint },
    copy,
  );
  assert.match(mdk.readMdkTextFile(copy, "markdown/sub/guide.md").content, /related\.md\b/);
});

test("size budget includes the BOM, stops before parsing overflow and never runs data", () => {
  const value = "\uFEFF" + " ".repeat(8 * 1024 * 1024 - 3);
  assert.equal(single(value).issues.length, 0);
  assert.equal(single(value + "a").issues[0].status, "unverified");
  assert.equal(single(value + "a").issues[0].code, "mdk.limit.exceeded");
});
test("lossy copies require an explicit choice, native copies stay protected, MDKE round-trips", async () => {
  await initEnvelopeCrypto();
  const file = at("secure.mdk");
  mdk.createMdkProject(file, "00");
  const p = mdk.addMdkEntry(file, "secure.mdx");
  mdk.saveMdkEntry(file, p.contents.entries[1].id, "# Heading\n\n<Unsupported />");
  const access = { ...deriveEnvelopeKey("mdx-test"), file };
  try {
    fs.writeFileSync(file, encodeEnvelope(fs.readFileSync(file), "MDKP", "store", access));
    const bytes = fs.readFileSync(file);
    const target = at("protected-copy.mdk");
    withAccess(access, () => {
      const snapshot = { revision: mdk.openMdkProject(file).revision };
      assert.throws(() => mdk.convertMdx(file, { format: "compatible", snapshot }));
      const options = { format: "lossy" as const, snapshot };
      const plan = mdk.convertMdx(file, options);
      assert.match(plan.report.join("\n"), /secure.mdx:3:/);
      mdk.convertMdx(file, { ...options, fingerprint: plan.fingerprint }, target);
    });
    const copy = fs.readFileSync(target);
    assert.equal(copy.subarray(0, 4).toString(), "MDKP");
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(decodeEnvelope(encodeEnvelope(bytes, "MDKE", "store")), bytes);
    withAccess({ ...access, file: target }, () => {
      assert.equal(mdk.validateMdk(target).valid, true);
      assert.match(mdk.readMdkTextFile(target, "markdown/secure.md").content, /Unsupported/);
    });
  } finally {
    access.key.fill(0);
  }
});
test("delivery and validation read dirty MDX without committing the original", () => {
  const file = at("draft.mdk");
  const output = at("draft-export.mdk");
  mdk.createMdkProject(file, "00");
  const project = mdk.addMdkEntry(file, "draft.mdx");
  const name = "markdown/draft.mdx";
  const draft = { revision: project.revision, text: { path: name, content: "<Unsupported />" } };
  assert.equal(mdk.validateMdk(file, draft).valid, false);
  assert.equal(mdk.planMdkExport(file, {}, draft).report.valid, false);
  assert.equal(mdk.validateMdk(file).valid, true);
  assert.throws(() => mdk.exportMdk(file, output, project.revision, {}, draft));
  draft.text.content = "# New text";
  mdk.exportMdk(file, output, project.revision, {}, draft);
  assert.equal(mdk.readMdkTextFile(output, name).content, draft.text.content);
  assert.equal(mdk.fileRevision(file), project.revision);
  assert.notEqual(mdk.readMdkTextFile(file, name).content, draft.text.content);
});
test("mode switch stays blocked while references or presets require MDX and succeeds after explicit removal", () => {
  const file = at("remove.mdk");
  mdk.createMdkProject(file, "default");
  const project = mdk.addMdkEntry(file, "target.mdx");
  const main = project.contents.entries[0].path;
  mdk.saveMdkTextFile(file, main, "[link](target.mdx)");
  mdk.deleteProjectFiles(file, ["markdown/target.mdx"]);
  const manifest = mdk.readMdkTextFile(file, "mdk.toml").content.replace('"mdk.mdx@2"', "");
  assert.throws(() => mdk.saveMdkTextFile(file, "mdk.toml", manifest));
  mdk.saveMdkTextFile(file, main, "# Clean");
  const presets =
    '[[presets]]\nid="pdf"\nformat="pdf"\nrequires=["mdk.mdx@2"]\n[presets.pdf]\nlayout="flow"\n';
  mdk.saveMdkTextFile(file, "publication.toml", presets);
  assert.throws(() => mdk.saveMdkTextFile(file, "mdk.toml", manifest));
  mdk.saveMdkTextFile(file, "publication.toml", presets.replace('"mdk.mdx@2"', ""));
  mdk.saveMdkTextFile(file, "mdk.toml", manifest);
  assert.equal(mdk.setMdkMode(file, "book").mode, "01");
});
test("GFM, footnotes and Markdown-only punctuation stay separate from JSX and imports", () => {
  const value = single("## Title\n\n$x$ ==a== https://example.org\n\nnote[^n]\n\n[^n]: hi");
  const result = staticMdx(value, { compatible: true });
  assert.match(result.markdown, /\\\$x\\\$/);
  assert.match(result.markdown, /\[https:\/\/example.org\]\(https:\/\/example.org\)/);
  assert.match(result.markdown, /\[\^m0-n\]/);
  assert.doesNotMatch(staticMdx(value, { compatible: true, footnotes: false }).markdown, /\[\^/);
  assert.equal(parseMdx("a.mdx", "# {name}").headings.size, 0);
  const issue = single("\uFEFF😀 <Dynamic />").issues[0];
  assert.equal(issue.location?.column, 5);
});

test("official tide sample exports a complete lossy copy with block and inline placeholders", () => {
  const input = path.resolve("../docs/examples/mdx/Mardikor-MDX-测试.mdx");
  const original = fs.readFileSync(input);
  const snapshot = { revision: openMarkdownFile(input).revision };
  for (const format of ["native", "compatible"] as const)
    assert.throws(() => mdk.convertMdx(input, { snapshot, format }));
  const options = { snapshot, format: "lossy" as const };
  const plan = mdk.convertMdx(input, options);
  assert.equal(plan.report.filter((s) => /Mardikor-MDX-测试\.mdx:\d+:\d+/.test(s)).length, 16);
  const output = at("tide-lossy.mdk");
  mdk.convertMdx(input, { ...options, fingerprint: plan.fingerprint }, output);
  const body = mdk.readMdkTextFile(output, "markdown/Mardikor-MDX-测试.md").content;
  assert.equal(mdk.validateMdk(output).valid, true);
  assert.equal((body.match(/(?:\*\*|\x60)源码占位/g) ?? []).length, 16);
  assert.match(body, /[\x60]{3}mdx\nexport function TideDial[\s\S]*?\n}\n[\x60]{3}\n\n/);
  assert.match(
    body,
    /未记录[\s\S]+JS-AFTER[\s\S]+LIVE-120[\s\S]+JS-END[\s\S]+STATIC-END[\s\S]+END-BS04/,
  );
  assert.equal((body.match(/resources\/image\//g) ?? []).length, 2);
  assert.match(decodeURIComponent(body.replace(/%(?!\w\w)/g, "%25")), /#h-复核签名-2/);
  assert.deepEqual(fs.readFileSync(input), original);
});
test("MDX module resolution accepts only scoped source and never evaluates a module during compilation", () => {
  const file = at("compiling.mdx");
  fs.writeFileSync(file, "# TS");
  fs.writeFileSync(
    at("component.tsx"),
    "export default function Component(){return <meter value={3}/>}",
  );
  assert.match(readMdxModule(file, "component.tsx"), /meter/);
  for (const spec of [
    "../outside.ts",
    "./%2e%2e/s.js",
    "./state/a.jsx",
    "./x.svg",
    "node:fs",
    "https://example.org/x.jsx",
    "./a.js?x",
  ]) {
    assert.throws(() => modulePath("entry.mdx", spec, false));
  }
  const code = compileMdxModule(
    "entry.mdx",
    "entry.mdx",
    "import X from './component.tsx'\n\n<X />\n\n{(()=>{throw Error('not now')})()}",
    false,
  );
  assert.deepEqual(code.imports, [["./component.tsx", "component.tsx"]]);
  assert.match(code.code, /not now/);
  for (const source of ["import X from 'node:fs'\n<X/>", "export const a=import('./source.ts')"])
    assert.throws(() => compileMdxModule("a.tsx", "a.tsx", source, false));
  for (const [mode, allowed] of [
    ["00", true],
    ["01", false],
    ["02", false],
  ] as const) {
    const project = at("modules-" + mode + ".mdk");
    mdk.createMdkProject(project, mode);
    mdk.saveMdkTextFile(project, "resources/other/module.ts", "export const answer=42");
    assert.throws(() => mdk.readMdkModule(project, "resources/other/module.ts"));
    if (allowed) {
      mdk.saveMdkTextFile(project,"mdk.toml",mdk.readMdkTextFile(project,"mdk.toml").content.replace("[features]",'[features]\nrequired=["mdk.mdx@1"]'));
      mdk.addMdkEntry(project, "page.mdx");
      assert.match(mdk.readMdkModule(project, "resources/other/module.ts"), /answer/);
      assert.throws(() => mdk.readMdkModule(project, "mdk.toml"));
    }
  }
});
test("a dynamic sibling does not block targeted commands, illegal summaries fail static validation", () => {
  const dynamic = "import {useState} from 'react'\n\n" + tabs + "\n\n{1+1}";
  const edit = (s: string, word: string, action: Parameters<typeof mdxEdits>[3]) =>
    applyMdxEdits(s, mdxEdits("editor.mdx", s, s.indexOf(word), action, "New label"));
  const reordered = edit(dynamic, "Visible", "earlier");
  assert.ok(reordered.indexOf("Visible") < reordered.indexOf("Hidden"));
  assert.equal(edit(reordered, "Visible", "later"), dynamic);
  const removed = edit(dynamic, "Visible", "remove");
  assert.ok(!removed.includes("Visible"));
  assert.match(removed, /defaultValue="a"/);
  assert.throws(() => edit(removed, "Hidden", "remove"));
  assert.match(edit(dynamic, "Visible", "rename"), /New label/);
  assert.match(edit(dynamic, "{1+1}", "details"), /<details>/);
  const broken = dynamic + "\n\n<Broken>";
  assert.throws(() => edit(broken, "Visible", "rename"));
  for (const value of [
    "<summary>stray</summary>",
    "<details>\n<summary>one</summary>\n<summary>two</summary>\n</details>",
  ]) {
    const issues = single(value).issues;
    assert.ok(
      issues.some((i) => i.status === "fail"),
      JSON.stringify(issues),
    );
  }
});

test("v1 migration is revision guarded and rewrites both ends of imports without touching examples",()=>{
  const file=at("migration.mdk");
  mdk.createMdkProject(file,"00");
  mdk.saveMdkTextFile(file,"markdown/Old.tsx","import {n} from '../resources/other/n'\nexport default function Old(){return <b>{n}</b>}");
  mdk.saveMdkTextFile(file,"resources/other/n.ts","export const n:number=9");
  mdk.saveMdkTextFile(file,"meta/keep.txt","opaque");
  mdk.saveMdkTextFile(file,"mdk.toml",mdk.readMdkTextFile(file,"mdk.toml").content.replace("[features]",'[features]\nrequired=["mdk.mdx@1"]'));
  mdk.addMdkEntry(file,"entry.mdx");
  const name="markdown/entry.mdx";
  mdk.saveMdkTextFile(file,name,"\uFEFFimport Old from './Old.tsx'\r\n\r\n<Old />\r\n\r\n~~~js\nimport Foo from './Old.tsx'\n~~~");
  assert.throws(()=>mdk.saveMdkTextFile(file,"markdown/new.ts",""));
  const rev=mdk.fileRevision(file);
  const before=fs.readFileSync(file);
  assert.equal(mdk.mdxChanges(file,rev,"plan").moves["markdown/Old.tsx"],"mdx/components/Old.tsx");
  const {project}=mdk.mdxChanges(file,rev,"backup");
  assert.deepEqual(fs.readFileSync(file+".mdx-v1.bak"),before);
  assert.ok(project.features?.required.includes(mdxFeature));
  assert.match(mdk.readMdkModule(file,name),/^\uFEFFimport Old from "\.\.\/mdx\/components\/Old.tsx"\r\n[\s\S]+import Foo from '\.\/Old.tsx'/);
  assert.match(mdk.readMdkModule(file,"mdx/components/Old.tsx"),/\.\.\/lib\/n.ts/);
  assert.throws(()=>mdk.mdxChanges(file,rev,"move","mdx/lib/n.ts","mdx/lib/m.ts"));
  mdk.mdxChanges(file,project.revision,"move","mdx/lib/n.ts","mdx/lib/m.ts");
  assert.match(mdk.readMdkModule(file,"mdx/components/Old.tsx"),/\.\.\/lib\/m.ts/);
  assert.equal(mdk.inspectProjectDeletion(file,["mdx/lib/m.ts"]).count,1);
  assert.equal(mdk.readMdkTextFile(file,"meta/keep.txt").content,"opaque");
  assert.throws(()=>mdk.saveMdkTextFile(file,"markdown/trick.txt",""));
  // Upgrading a legacy project containing an unmoved sibling with an invalid static import should still succeed.
  const mixedLegacy = at("legacy-with-invalid-sibling.mdk");
  mdk.createMdkProject(mixedLegacy, "00");
  mdk.saveMdkTextFile(mixedLegacy, "markdown/Old.tsx", "export default function Old(){return <b/>}");
  mdk.saveMdkTextFile(mixedLegacy, "mdk.toml", mdk.readMdkTextFile(mixedLegacy, "mdk.toml").content.replace("[features]", '[features]\nrequired=["mdk.mdx@1"]'));
  mdk.addMdkEntry(mixedLegacy, "good.mdx");
  mdk.addMdkEntry(mixedLegacy, "bad.mdx");
  mdk.saveMdkTextFile(mixedLegacy, "markdown/good.mdx", "import Old from './Old.tsx'\n\n<Old />");
  mdk.saveMdkTextFile(mixedLegacy, "markdown/bad.mdx", "import Secret from '../mdk.toml'\n\n{String(Secret)}");
  const upgraded = mdk.mdxChanges(mixedLegacy, mdk.fileRevision(mixedLegacy), "upgrade");
  assert.ok(upgraded.project.features?.required.includes(mdxFeature));
  assert.match(mdk.readMdkModule(mixedLegacy, "markdown/good.mdx"), /\.\.\/mdx\/components\/Old\.tsx/);
  assert.match(mdk.readMdkModule(mixedLegacy, "markdown/bad.mdx"), /\.\.\/mdk\.toml/);
});
test("v2 module paths, separate associated files and native imports",()=>{
  const choices=new Set(["mdx/components/A.jsx","mdx/components/A.tsx"]);
  assert.equal(modulePath("markdown/entry.mdx","@components/A",true,p=>choices.has(p)),"mdx/components/A.tsx");
  assert.throws(()=>modulePath("markdown/entry.mdx","@components/../../state/a.ts",true));
  assert.throws(()=>modulePath("markdown/entry.mdx","@parts/%2e%2e/x.mdx",true));
  assert.equal(mdxTarget("markdown/x.mdx","@parts/A",true),"markdown/parts/A.mdx");
  fs.writeFileSync(at("native.mdx"),"import Chart from './Chart'\n\n<Chart />");
  fs.writeFileSync(at("Chart.tsx"),"import './theme.css'; export default function Chart(){return <b/>}");
  fs.writeFileSync(at("theme.css"),".chart{}");
  const linked=openMarkdownFile(at("native.mdx"));
  assert.equal(editorFileKind(linked,"Chart.tsx"),"mdx-component");
  assert.equal(editorFileKind(linked,"theme.css"),"mdx-style");
  const file=at("native-target.mdk");
  const initial=mdk.createMdkProject(file,"00");
  const result=mdk.importMdkMarkdown(file,[at("native.mdx")],initial.revision);
  assert.equal(editorFileKind(result.project,"mdx/components/Chart.tsx"),"mdx-component");
  assert.match(mdk.readMdkModule(file,"mdx/components/Chart.tsx"),/\.\.\/styles\/theme.css/);
  assert.equal(editorFileKind(result.project,"mdx/styles/theme.css"),"mdx-style");
});

test("trust binds real path + project ID + executable bytes; external changes revoke network",()=>{
 const file=at("local-trust.mdk");
 mdk.createMdkProject(file,"00");
 mdk.addMdkEntry(file,"trust.mdx");
 const raw=mdk.readMdkTextFile(file,"mdk.toml").content;
 const ext='\n[extensions."mdk.mdx"]\nrecommended_level="L3"\nrequested_capabilities=["core","network"]\nrequested_network_hosts=["example.com"]';
 mdk.saveMdkTextFile(file,"mdk.toml",raw+ext);
 assert.throws(()=>mdk.saveMdkTextFile(file,"mdk.toml",raw+ext+'\nauto_trust=true'));
 assert.throws(()=>mdk.saveMdkTextFile(file,"mdx/mdx.config.toml","granted=true"));
 const dir=at("trust");
 const trust=new MdxTrust(dir);
 const i=mdk.mdxArchive(file).current;
 assert.deepEqual(i.requirements,["L3","core","network","example.com"]);
 assert.equal(trust.status("window",i).level,1);
 const partial=trust.grant("window",i,{...safeGrant,level:3},true);
 assert.deepEqual(partial.hosts,[]);
 assert.equal(new MdxTrust(dir).status("other",i).level,3);
 const clone=at("copy.mdk");
 fs.copyFileSync(file,clone);
 assert.equal(trust.status("window",mdk.mdxArchive(clone).current).level,1);
 mdk.saveMdkTextFile(file,"mdx/lib/source.ts","export const SECRET_TEXT=1");
 const j=mdk.mdxArchive(file).current;
 assert.notEqual(i.digest,j.digest);
 trust.refresh("window",i,j);
 assert.equal(trust.status("window",j).level,3);
 trust.grant("window",j,{...safeGrant,level:3,hosts:["example.com"]},true);
 mdk.saveMdkTextFile(file,"mdx/styles/new.css","p{color:red}");
 const k=mdk.mdxArchive(file).current;
 assert.equal(trust.status("window",k).changed,3);
 assert.equal(trust.status("window",k).level,1);
 assert.equal(new MdxTrust(dir).status("window",j).level,1);
 assert.doesNotMatch(fs.readFileSync(path.join(dir,"trust-store.json"),"utf8"),/SECRET_TEXT/);
});
test("directory trust, session scope and protected release never persist protected permissions",()=>{
 const file=at("protected-entry.mdx");
 fs.writeFileSync(file,"# hi");
 const i=identity(root);
 const trust=new MdxTrust(at("protected-state"));
 const l4={...safeGrant,level:4 as const};
 assert.throws(()=>normalizeGrant(l4,false));
 assert.throws(()=>normalizeGrant({...l4,hosts:["localhost"]},true));
 assert.equal(trust.grant("one",i,l4,false).level,4);
 assert.equal(trust.status("two",i).level,1);
 trust.release("one");
 assert.equal(trust.status("one",i).level,1);
 const p=identity(file,"archive","sha",true);
 const grant=trust.grant("one",p,{...safeGrant,level:3,storage:true},true);
 assert.equal(grant.remember,false);
 assert.equal(grant.storage,false);
 trust.release("one");
 assert.equal(trust.list().length,0);
 assert.equal(trust.status("one",p).level,1);
});

test("MDX deletion review includes provider, global styles and vendor map entries",()=>{
 const file=at("delete-config.mdk");
 mdk.createMdkProject(file,"00");
 mdk.addMdkEntry(file,"page.mdx");
 mdk.saveMdkTextFile(file,"mdx/components/P.tsx","export default {}");
 mdk.saveMdkTextFile(file,"mdx/styles/a.css","body{}");
 mdk.saveMdkTextFile(file,"mdx/vendor/x.mjs","export default 1");
 mdk.saveMdkTextFile(file,"mdx/mdx.config.toml",'provider_components="mdx/components/P.tsx"\nglobal_styles=["mdx/styles/a.css"]');
 mdk.saveMdkTextFile(file,"mdx/import-map.json",'{"imports":{"x":"./vendor/x.mjs"}}');
 assert.equal(mdk.inspectProjectDeletion(file,["mdx/components/P.tsx","mdx/styles/a.css","mdx/vendor/x.mjs"]).count,3);
});

test("directory pack rejects embedded trust before publication and preserves opaque namespaces",()=>{
 const pkg=at("trust-pack.mdk");
 mdk.createMdkProject(pkg,"00");
 mdk.addMdkEntry(pkg,"page.mdx");
 const dir=at("trust-pack-src");
 mdk.unpackMdk(pkg,dir);
 fs.mkdirSync(path.join(dir,"mdx"),{recursive:true});
 const output=at("packed-self-grant.mdk");
 for(const key of ["granted_capabilities","trustedLevel","auto-grant","isTrusted"]){
   fs.writeFileSync(path.join(dir,"mdx/mdx.config.toml"),"[security]\n"+key+" = true\n");
   assert.throws(()=>mdk.packMdk(dir,output),/不能记录授权/);
   assert.equal(fs.existsSync(output),false);
 }
 fs.writeFileSync(path.join(dir,"mdx/mdx.config.toml"),'requested_capabilities=["L3-Core"]');
 fs.writeFileSync(path.join(dir,"mdx/opaque.js"),"unrecognized");
 mdk.packMdk(dir,output);
 const {assets,current}=mdk.mdxArchive(output);
 assert.ok(!assets.has("mdx/opaque.js"));
 assert.ok(current.requirements.includes("L3-Core"));
 assert.equal(mdk.readMdkTextFile(output,"mdx/opaque.js").content,"unrecognized");
});
