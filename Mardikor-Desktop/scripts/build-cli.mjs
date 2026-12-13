import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = "build-output/cli";
const destination = path.join(root, "package");
const { version, license, engines, repository } = JSON.parse(
  await fs.readFile("package.json", "utf8"),
);
await fs.mkdir(path.join(destination, "bin"), { recursive: true });
const executable = path.join(destination, "bin", "mardikor.cjs");
const { metafile } = await build({
  metafile: true,
  entryPoints: ["cli/mardikor.ts"],
  outfile: executable,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  banner: { js: "#!/usr/bin/env node" },
});
// CLI validates the static grammar offline. Keep the interactive compiler and renderer desktop-only.
for (const name of Object.keys(metafile.inputs)) {
  if (/^(?:src\/sandbox\/|node_modules\/(?:@mdx-js\/mdx|sucrase|react-reconciler)\/)/.test(name))
    throw new Error("Interactive MDX dependency in CLI bundle: " + name);
}
await fs.chmod(executable, 0o755);
await fs.writeFile(
  path.join(destination, "package.json"),
  JSON.stringify(
    {
      name: "mardikor-cli",
      version,
      description: "Headless command-line editor for Mardikor MDK projects",
      license,
      repository: repository ?? "https://github.com/MaidTendouAris/Mardikor",
      engines,
      bin: { mardikor: "bin/mardikor.cjs" },
    },
    null,
    2,
  ) + "\n",
);
await Promise.all([
  fs.copyFile("LICENSE", path.join(destination, "LICENSE")),
  fs.copyFile(
    "assets/unicode-license.txt",
    path.join(destination, "UNICODE-LICENSE.txt"),
  ),
  fs.copyFile(
    "../docs/THIRD_PARTY_NOTICES.txt",
    path.join(destination, "THIRD_PARTY_NOTICES.txt"),
  ),
  fs.copyFile("../docs/CLI.md", path.join(destination, "README.md")),
]);
if (process.platform === "win32") {
  const csc = path.join(
    process.env.WINDIR,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  );
  execFileSync(
    csc,
    [
      "/nologo",
      "/optimize+",
      "/target:exe",
      "/out:" + path.resolve(root, "mardikor.exe"),
      path.resolve("build-scripts/cli-launcher.cs"),
    ],
    { stdio: "inherit" },
  );
}
