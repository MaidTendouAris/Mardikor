import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const base = path.resolve(".test-artifacts/markdown-extensions");
const run = fs.mkdtempSync(path.join(base, "cli-"));
const cli = path.resolve("build-output/cli/package/bin/mardikor.cjs");
const command = (args: string[], status = 0) => {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, status, result.stderr || result.stdout);
  return JSON.parse(result.stdout || result.stderr);
};
for (const [name, status] of [
  ["all", 0],
  ["partial", 1],
  ["legacy", 1],
  ["unknown-required", 1],
  ["unknown-optional", 0],
] as const) {
  const report = command(["validate", path.join(base, `${name}.mdk`)], status);
  assert.equal(report.valid, status === 0);
  if (name.startsWith("unknown"))
    assert.ok(
      report.issues.some(
        ({ code }: { code: string }) => code === "mdk.capability.unsupported",
      ),
    );
}
const sample = path.join(base, "review.md");
const sampleArchive = path.join(run, "round-trip.mdk"),
  extracted = path.join(run, "review.md");
command(["convert", sampleArchive, sample]);
command(["extract", sampleArchive, "markdown/review.md", extracted]);
assert.deepEqual(fs.readFileSync(extracted), fs.readFileSync(sample));
for (const choice of ["suggested", "original"] as const) {
  const clean = command([
    "clean",
    sampleArchive,
    "markdown/review.md",
    "--review",
    choice,
  ]);
  assert.equal(
    clean.content,
    fs.readFileSync(path.join(base, `${choice}.md`), "utf8"),
  );
}
const branch = path.join(run, "branch.md"),
  archive = path.join(run, "branch.mdk");
for (const name of ["original.png", "suggestion.png"])
  fs.copyFileSync("assets/icon.png", path.join(run, name));
fs.writeFileSync(
  branch,
  "{~~![选旧](original.png)~>![选新](suggestion.png)~~}{>>![例](original.png)<<}。[^n]\n\n[^n]: 说明。\n\n    ![正文](original.png)",
);
const created = command(["convert", archive, branch]);
const refs = command(["references", archive, "markdown/branch.md"]);
assert.deepEqual(
  refs.map(({ target }: { target: { path: string } }) => target.path).sort(),
  [
    "resources/image/original.png",
    "resources/image/original.png",
    "resources/image/suggestion.png",
  ],
);
command([
  "rename-resource",
  archive,
  "resources/image/original.png",
  "renamed.png",
  "--if-revision",
  created.revision,
]);
const text = command(["read-file", archive, "markdown/branch.md"]).content;
assert.equal(text.match(/resources\/image\/renamed\.png/g)?.length, 2);
assert.match(text, /\{>>!\[例\]\(original\.png\)<<\}/);
const delivered = path.join(run, "delivered.mdk");
const directory = path.join(run, "unpacked"),
  repacked = path.join(run, "repacked.mdk");
command(["deliver", archive, delivered]);
command(["unpack", delivered, directory]);
command(["pack", repacked, directory]);
assert.equal(
  command(["read-file", repacked, "markdown/branch.md"]).content,
  text,
);
assert.equal(command(["validate", repacked]).valid, true);
console.log(
  `CLI declarations, both review branches, references, resource rename, byte-exact extraction and pack/unpack passed. ${run}`,
);
