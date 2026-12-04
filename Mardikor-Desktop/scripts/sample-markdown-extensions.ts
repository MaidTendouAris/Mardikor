import fs from "node:fs";
import path from "node:path";
import { StoreArchive } from "../electron/archive-io";
import { writeStoreArchive } from "../electron/archive-write";
import { MDK_MIMETYPE, packMdk } from "../electron/mdk";
import { allMarkdownFeatures } from "../shared/markdown-features";
import { cleanMarkdown } from "../shared/markdown-review";

const output = path.resolve(".test-artifacts/markdown-extensions");
fs.mkdirSync(output, { recursive: true });
const specification = fs.readFileSync(
  "../docs/MDK v2 Markdown Syntax Extensions v1.md",
  "utf8",
);
const manuscript = specification
  .split("## 附录 A.")[1]
  .match(/````markdown\r?\n([\s\S]+?)````/)![1];
fs.writeFileSync(path.join(output, "review.md"), manuscript);
for (const choice of ["suggested", "original"] as const)
  fs.writeFileSync(
    path.join(output, choice + ".md"),
    cleanMarkdown(manuscript, allMarkdownFeatures, choice),
  );
for (const [name, required, optional] of [
  ["all", allMarkdownFeatures.slice(0, 1), allMarkdownFeatures.slice(1)],
  ["partial", [], ["mdk.mark@1"]],
  ["legacy", [], []],
  ["unknown-required", ["org.example.review@9"], allMarkdownFeatures],
  ["unknown-optional", [], [...allMarkdownFeatures, "org.example.review@9"]],
] as const) {
  const dir = fs.mkdtempSync(path.join(output, "package-"));
  try {
    fs.mkdirSync(path.join(dir, "markdown"));
    fs.writeFileSync(path.join(dir, "markdown/review.md"), manuscript);
    fs.writeFileSync(
      path.join(dir, "markdown/appendix.md"),
      "# 附录 {#appendix}\n\n[观测记录](review.md#survey)。[^datum]\n\n[^datum]: 这条脚注属于附录。\n",
    );
    fs.writeFileSync(
      path.join(dir, "mdk.toml"),
      `format_version = 2\nproject_id = "extension-sample"\nmode = "book"\n\n[metadata]\ntitle = "观测记录"\nlanguage = "zh-CN"\nidentifier = "urn:mdk:extensions:sample"\n` +
        (required.length || optional.length
          ? `\n[features]\nrequired = ${JSON.stringify(required)}\noptional = ${JSON.stringify(optional)}\n`
          : ""),
    );
    const entries =
      name === "all" ? ["review", "appendix", "review"] : ["review"];
    const contents =
      [...new Set(entries)]
        .map(
          (name) =>
            `[[documents]]\nid = "${name}"\npath = "markdown/${name}.md"\n`,
        )
        .join("\n") +
      entries
        .map(
          (name, index) =>
            `\n[[nodes]]\nid = "node-${index + 1}"\nkind = "document"\ndocument = "${name}"\norder = ${index + 1}\n`,
        )
        .join("");
    fs.writeFileSync(path.join(dir, "contents.toml"), contents);
    const target = path.join(output, name + ".mdk");
    fs.rmSync(target, { force: true });
    if (name === "unknown-required") {
      const archive = new StoreArchive();
      archive.add("mimetype", Buffer.from(MDK_MIMETYPE));
      for (const entry of [
        "mdk.toml",
        "contents.toml",
        "markdown/review.md",
        "markdown/appendix.md",
      ])
        archive.add(entry, fs.readFileSync(path.join(dir, entry)));
      const fd = fs.openSync(target, "wx");
      try {
        writeStoreArchive(fd, archive, target);
      } finally {
        fs.closeSync(fd);
      }
    } else packMdk(dir, target);
  } finally {
    for (const name of ["review.md", "appendix.md"])
      fs.unlinkSync(path.join(dir, "markdown", name));
    fs.rmdirSync(path.join(dir, "markdown"));
    for (const name of ["mdk.toml", "contents.toml"])
      fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  }
}
