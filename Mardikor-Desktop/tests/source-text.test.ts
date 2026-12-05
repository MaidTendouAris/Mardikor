import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as mdk from "../electron/mdk";
import { readSourceBytes } from "../electron/source-text";

test("source bytes preserve UTF-8 BOM and only tolerate partial UTF-8 at a probe boundary", () => {
  const content = "\ufeff许可证\r\n";
  assert.deepEqual(readSourceBytes(Buffer.from(content), "LICENSE"), { content, encoding: "UTF-8" });
  const partial = Buffer.from("utf8 中文").subarray(0, -1);
  assert.deepEqual(readSourceBytes(partial, "NOTICE", true), { content: "utf8 中", encoding: "UTF-8" });
  assert.notEqual(readSourceBytes(partial, "NOTICE")?.encoding, "UTF-8");
  assert.equal(readSourceBytes(Buffer.from([0, 255, 123, 12]), "asset.bin"), undefined);
});

test("legacy encodings use BOM, declarations or detection and stay distinct from UTF-8", () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("旧编码内容", "utf16le")]);
  assert.deepEqual(readSourceBytes(utf16, "legacy.txt"), { content: "旧编码内容", encoding: "UTF-16LE" });
  const utf32 = Buffer.from([0, 0, 0xfe, 0xff, 0, 0, 0, 0x41, 0, 0, 0x4e, 0x2d]);
  assert.deepEqual(readSourceBytes(utf32, "legacy.txt"), { content: "A中", encoding: "UTF-32BE" });
  const html = Buffer.from('<meta charset="windows-1252"><p>Caf\xe9</p>', "latin1");
  assert.deepEqual(readSourceBytes(html, "cafe.html"), { content: '<meta charset="windows-1252"><p>Café</p>', encoding: "windows-1252" });
  const chinese = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0d, 0x0a]);
  assert.deepEqual(readSourceBytes(chinese, "old.txt"), { content: "中文\r\n", encoding: "GB18030" });
});

test("MDK writes update UTF-8 text attachments and refuse to replace legacy bytes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mardikor-source-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "source.mdk");
  const text = "resources/other/LICENSE";
  const legacy = "resources/other/legacy.txt";
  const original = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("原字节", "utf16le")]);
  mdk.writeImportedMdk(file, [{ path: "markdown/start.md", content: "# Test" }], new Map([
    [text, Buffer.from("license")], [legacy, original],
  ]));
  const project = mdk.openMdkProject(file);
  assert.equal(project.files.find(({ path }) => path === legacy)?.is_text, true);
  assert.equal(mdk.readMdkTextFile(file, legacy).encoding, "UTF-16LE");
  assert.throws(() => mdk.saveMdkTextFile(file, legacy, "改写"), /UTF-16LE.*只读/);
  assert.throws(() => mdk.saveMdkSnapshot(file, {
    revision: project.revision,
    texts: [{ path: text, content: "更改" }, { path: legacy, content: "改写" }],
  }), /UTF-16LE.*只读/);
  assert.equal(mdk.readMdkTextFile(file, text).content, "license");
  assert.equal(mdk.readMdkTextFile(file, legacy).content, "原字节");
  mdk.saveMdkSnapshot(file, { revision: project.revision, text: { path: text, content: "更改" } });
  assert.equal(mdk.readMdkTextFile(file, text).content, "更改");
});
