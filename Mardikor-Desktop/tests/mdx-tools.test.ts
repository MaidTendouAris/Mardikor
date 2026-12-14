import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  checkWorkspace,
  devAllowed,
  inspectWorkspace,
  workspaceFile,
  serverCommand,
} from "../electron/mdx-workspace";
import { identity, MdxTrust } from "../electron/mdx-trust";
import { safeGrant } from "../shared/mdx-trust";

function fixture(t: import("node:test").TestContext) {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "mardikor-mdx-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "local");
  fs.mkdirSync(folder);
  return { root, folder, manifest: path.join(folder, "package.json") };
}
test("L4 is bound to the granted real directory, never to an archive or a new window session", (t) => {
  const { root, folder } = fixture(t);
  const trust = new MdxTrust(root);
  const id = identity(folder);
  const approved = trust.grant("window", id, { ...safeGrant, level: 4 }, false);
  assert.equal(checkWorkspace(approved), folder);
  assert.throws(() => checkWorkspace({ ...approved, root }));
  assert.throws(() => checkWorkspace({ ...approved, protected: true }));
  assert.throws(() => checkWorkspace(trust.status("other", id)));
  assert.throws(() =>
    trust.grant(
      "window",
      identity(folder, "archive"),
      { ...safeGrant, level: 4 },
      false,
    ),
  );
  trust.release("window");
  assert.throws(() => checkWorkspace(trust.status("window", id)));
});
test("workspaces reject escaped files, symlinked plugins and parent package lookup", (t) => {
  const { folder, root, manifest } = fixture(t);
  const parent = path.join(root, "outside");
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(parent, "plugin.mjs"), "export default ()=>null");
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ scripts: { dev: "ignored" } }),
  );
  assert.equal(inspectWorkspace(folder).info.scripts.length, 0);
  assert.throws(() => workspaceFile(folder, "../outside/plugin.mjs"));
  fs.symlinkSync(parent, path.join(folder, "link"), "junction");
  for (const spec of [
    "./link/plugin.mjs",
    "../outside/plugin.mjs",
    "./../outside/plugin.mjs",
    "node:fs",
    "file:///plugin.mjs",
  ]) {
    fs.writeFileSync(
      manifest,
      JSON.stringify({ mardikor: { remarkPlugins: [spec] } }),
    );
    assert.throws(() => inspectWorkspace(folder), spec);
  }
});
test("dev server commands must be reviewed, unchanged and served only on the chosen loopback port", (t) => {
  const { folder, manifest } = fixture(t);
  const pkg = {
    scripts: { dev: "vite", predev: "prepare", "foo&bar": "invalid" },
  };
  fs.writeFileSync(manifest, JSON.stringify(pkg));
  const { info } = inspectWorkspace(folder);
  assert.ok(
    info.scripts.find((s) => s.name === "dev")?.command.includes("prepare"),
  );
  for (const bad of ["foo&bar", "dev && other", "--help", "missing"])
    assert.throws(() => serverCommand(info, bad, 5173, info.manifest));
  for (const port of [-1, 80, 65536, 1234.5])
    assert.throws(() => serverCommand(info, "dev", port, info.manifest));
  const { address } = serverCommand(info, "dev", 5173, info.manifest);
  assert.ok(devAllowed(address + "/index.html", address));
  assert.ok(devAllowed("ws://127.0.0.1:5173/hmr", address));
  for (const url of [
    "file:///path",
    "http://localhost:5173",
    "http://127.0.0.1:3000",
    "https://example.org",
    "http://user@127.0.0.1:5173",
  ])
    assert.ok(!devAllowed(url, address));
  pkg.scripts.dev = "changed";
  fs.writeFileSync(manifest, JSON.stringify(pkg));
  assert.throws(() =>
    serverCommand(inspectWorkspace(folder).info, "dev", 5173, info.manifest),
  );
});
