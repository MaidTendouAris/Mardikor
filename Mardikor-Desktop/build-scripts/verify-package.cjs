const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { extractFile } = require("@electron/asar");

// Run against the actual packaged application, including portable builds.
exports.default = async (context) => {
  const root = context.packager.projectDir;
  const resources = context.packager.getResourcesDir(context.appOutDir);
  const archive = path.join(resources, "app.asar");
  const notices = "docs/THIRD_PARTY_NOTICES.txt";
  assert.deepEqual(
    extractFile(archive, path.normalize(notices)),
    fs.readFileSync(path.resolve(root, "..", notices)),
    `打包内容不一致：${notices}`,
  );
  const bundled = [
    "LICENSE",
    "assets/icon.png",
    "dist-electron/main.cjs",
    "dist-electron/mdx-build-worker.cjs",
    "dist-electron/mdx-local-worker.cjs",
    "dist-electron/mdx-frame.js",
    "dist-electron/web-react.js",
    "dist-electron/web-theme.css",
    "dist-electron/web-math.css",
    "dist-electron/web-highlight.css",
    "dist-electron/preload.cjs",
    "dist-electron/media-preload.cjs",
    "dist-electron/archive-worker.cjs",
    "dist-electron/conversion-worker.cjs",
    "dist-electron/envelope-worker.cjs",
    "dist-electron/publication-worker.cjs",
    "dist/index.html",
    "dist/media-viewer.html",
  ];
  for (const file of fs.readdirSync(path.join(root, "assets/export")))
    bundled.push(`assets/export/${file}`);
  for (const file of fs.readdirSync(path.join(root, "dist/assets")))
    bundled.push(`dist/assets/${file}`);
  bundled.push("node_modules/katex/dist/katex.min.css");
  for (const file of fs.readdirSync(
    path.join(root, "node_modules/katex/dist/fonts"),
  ))
    if (file.endsWith(".woff2"))
      bundled.push(`node_modules/katex/dist/fonts/${file}`);
  for (const file of bundled)
    assert.deepEqual(
      extractFile(archive, path.normalize(file)),
      fs.readFileSync(path.join(root, file)),
      `打包内容不一致：${file}`,
    );

  if (context.electronPlatformName === "win32") {
    for (const file of fs
      .readdirSync(path.join(root, "assets/icons"))
      .filter((file) => file.endsWith(".ico")))
      assert.deepEqual(
        fs.readFileSync(path.join(resources, "icons", file)),
        fs.readFileSync(path.join(root, "assets/icons", file)),
        `文件图标遗漏或过期：${file}`,
      );
  }
  const esbuildRoot = path.join(
    resources,
    "app.asar.unpacked",
    "node_modules",
    "@esbuild",
  );
  assert.ok(
    fs.existsSync(esbuildRoot),
    "缺少解包后的 @esbuild 原生二进制目录（L3/L4 必需）",
  );
  const esbuildPkgs = fs.readdirSync(esbuildRoot);
  const expectedBinary =
    context.electronPlatformName === "win32" ? "esbuild.exe" : "bin/esbuild";
  assert.ok(
    esbuildPkgs.some((pkg) =>
      fs.existsSync(path.join(esbuildRoot, pkg, expectedBinary)),
    ),
    `未在 app.asar.unpacked 找到可执行的 esbuild 二进制：${esbuildRoot}`,
  );
  console.log(
    "Verified packaged renderer, main/preload, MDX web workers, unpacked esbuild, publication assets and file icons.",
  );
};
