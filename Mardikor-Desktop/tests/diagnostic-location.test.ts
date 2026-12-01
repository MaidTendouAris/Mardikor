import assert from "node:assert/strict";
import test from "node:test";
import type Token from "markdown-it/lib/token.mjs";
import { createMdkMarkdownParser } from "../shared/markdown-parser";
import type { ValidationIssue } from "../shared/mdk";
import { sourceIssue } from "../shared/source-diagnostics";
import { currentLocation, fieldLocation } from "../shared/diagnostic-location";
import { locateMarkdownIssues } from "../electron/markdown-diagnostics";

test("source diagnostics use parser coordinates for invalid JSON and TOML", () => {
  const json = sourceIssue("meta/test.json", '{\r\n "name": nope\r\n}');
  assert.equal(json?.location?.line, 2);
  assert.equal(json.location.column, 10);
  assert.equal(json.location.endColumn, 14);
  const toml = sourceIssue("settings.toml", "[test]\r\nvalue = @", "01");
  assert.equal(toml?.location?.line, 2);
  assert.equal(toml.location.column, 9);
  assert.equal(
    sourceIssue("settings.toml", "[test]\r\nvalue = 3", "01"),
    undefined,
  );
});

test("schema locations distinguish table arrays, subtables and multiline strings", () => {
  const source = [
    'note = """',
    "[[presets]]",
    'format = "ignored"',
    '"""',
    "[[presets]]",
    'format = "one"',
    "[presets.pdf]",
    "height = 2",
    "[[presets]]",
    'format = "two"',
    "[presets.pdf]",
    '"height" = 0',
  ].join("\r\n");
  const target = fieldLocation(
    "publication.toml",
    source,
    "presets.1.pdf.height",
  );
  assert.ok(target);
  assert.equal(target.line, 12);
  assert.equal(currentLocation("# comment\n" + source, target)?.line, 13);
  assert.equal(
    currentLocation(source.replace('"height" = 0', '"height" = 100'), target),
    undefined,
  );
  const manifest = sourceIssue(
    "mdk.toml",
    "# example\nformat_version = 3",
    "01",
  );
  assert.equal(manifest?.location?.line, 2);
});

test("Markdown issues locate repeated URLs and the destination of a reference definition", () => {
  const source = [
    "# Heading",
    "",
    "![a](missing.png) ![b](missing.png)",
    "",
    "![c][cover]",
    "",
    "[cover]: <cover art.png>",
  ].join("\r\n");
  const parser = createMdkMarkdownParser(false);
  const tokens = parser.parse(source, {});
  const errors = new Map<Token, ValidationIssue[]>();
  for (const token of tokens.flatMap((t) => t.children ?? []))
    if (token.type === "image")
      errors.set(token, [
        { code: "missing", message: "missing", severity: "error" },
      ]);
  locateMarkdownIssues(
    "chapter.md",
    source,
    tokens,
    errors,
    parser.normalizeLink,
  );
  const found = Array.from(errors.values(), ([issue]) => issue.location);
  assert.deepEqual(
    found.map((loc) => loc && [loc.line, loc.column]),
    [
      [3, 6],
      [3, 24],
      [7, 10],
    ],
  );
  assert.equal(found[2]?.path, "chapter.md");
});
