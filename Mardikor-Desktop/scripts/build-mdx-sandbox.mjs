import { build } from "esbuild";

const options = {
  platform: "browser",
  format: "iife",
  target: "es2022",
  bundle: true,
  minify: true,
  legalComments: "none",
};
const guest = await build({ ...options, entryPoints: ["src/sandbox/guest.tsx"], write: false });
await build({
  ...options,
  entryPoints: ["src/sandbox/frame.ts"],
  loader: { ".css": "text" },
  outfile: "dist-electron/mdx-frame.js",
  define: { __MDX_GUEST__: JSON.stringify(guest.outputFiles[0].text) },
});
