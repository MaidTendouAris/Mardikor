// Only run in an explicitly trusted local workspace, never in the Electron main process.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { bundleWeb, type BuildInput, type LocalPlugins } from "./mdx-bundler";
import { inspectWorkspace, pipeline, workspaceFile } from "./mdx-workspace";
const root = process.cwd();
const resolve = createRequire(path.join(root, "package.json")).resolve;
async function run(input: BuildInput, manifest: string) {
  const { config, info } = inspectWorkspace(root);
  if (input.packaged || info.manifest !== manifest)
    throw Error("工作区配置已改变，请刷新");
  const local: LocalPlugins = {
    root,
    remarkPlugins: [],
    rehypePlugins: [],
    recmaPlugins: [],
  };
  for (const stage of pipeline)
    for (const item of config[stage]) {
      const spec = typeof item === "string" ? item : item[0];
      const file = workspaceFile(root, resolve(spec));
      const plugin = (await import(pathToFileURL(file).href)).default;
      if (typeof plugin !== "function")
        throw Error("插件需要默认导出函数 · " + spec);
      local[stage].push(typeof item === "string" ? plugin : [plugin, item[1]]);
    }
  const theme = fs.readFileSync(path.join(__dirname, "web-theme.css"), "utf8");
  return bundleWeb({ ...input, theme }, local);
}
process.once(
  "message",
  ({ input, manifest }: { input: BuildInput; manifest: string }) => {
    void run(input, manifest).then(
      (files) => process.send!({ files }),
      (err) =>
        process.send!({
          error: (err instanceof Error ? err.message : String(err)).slice(
            0,
            1500,
          ),
        }),
    );
  },
);
