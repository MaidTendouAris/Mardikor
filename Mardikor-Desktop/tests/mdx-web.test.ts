import { test } from "node:test";
import assert from "node:assert/strict";
import { networkAllowed, publicIP } from "../electron/mdx-network";
import { bundleWeb } from "../electron/mdx-bundler";
import {
  esbuildPlatformBinary,
  resolveUnpackedEsbuildBinary,
  unpackAsarPath,
} from "../electron/esbuild-binary";
test("MDX web egress requires an explicit TLS host and exclusively global DNS answers", () => {
  for (const ip of [
    "0.0.0.0",
    "127.0.0.1",
    "10.2.3.4",
    "100.64.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "172.17.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
  ])
    assert.equal(publicIP(ip), false, ip);
  assert.ok(publicIP("1.1.1.1"));
  for (const url of [
    "http://example.com",
    "https://localhost",
    "https://a.local",
    "https://[::1]",
    "https://127.1",
    "https://0x7f000001",
    "https://example.com:3000",
    "file:///c:/",
    "https://a:b@example.org",
  ])
    assert.equal(networkAllowed(url, ["*"]), false, url);
  assert.ok(!networkAllowed("https://api.example.org", []));
  assert.ok(
    !networkAllowed("https://api.example.org.evil.org", ["api.example.org"]),
  );
  assert.ok(networkAllowed("wss://api.example.org", ["api.example.org"]));
});
test("MDX memory linker isolates aliases, TS, CSS modules, JSON, wasm, split imports and offline vendor", async () => {
  const entry = "markdown/test.mdx";
  const files = new Map(
    Object.entries({
      [entry]: "import A from '@components/App'\n\n<A/>",
      "mdx/components/App.tsx":
        "import c from '@styles/theme.module.css';import b from '../lib/data.json'; import w from '../vendor/min.wasm';export default ()=> <b className={c.tick} onClick={()=>import('chart')}>{b.i+w.length}</b>",
      "mdx/vendor/min.wasm": "bytes",
      "mdx/lib/data.json": '{"i":5}',
      "mdx/styles/theme.module.css": ".tick{color:red}",
      "mdx/import-map.json": '{"imports":{"chart":"./vendor/chart.mjs"}}',
      "mdx/vendor/chart.mjs": "export const answer=15;",
    }).map(([p, v]) => [p, Buffer.from(v)]),
  );
  const input = { entry, files, packaged: true, legacy: false };
  const result = await bundleWeb(input);
  assert.ok(result.has("main.css"));
  assert.ok(result.has("main.js"));
  assert.ok(result.size > 2);
  for (const spec of [
    "node:fs",
    "../state/a.ts",
    "@lib/../../state/a",
    "https://example.org/x",
    "../../secret.ts",
  ]) {
    files.set(entry, Buffer.from("import X from '" + spec + "'\n\n<X />"));
    await assert.rejects(bundleWeb(input));
  }
  files.set(entry, Buffer.from("import X from 'chart'\n\n<X/>"));
  files.set(
    "mdx/import-map.json",
    Buffer.from('{"imports":{"chart":"./vendor/../../state/a.js"}}'),
  );
  await assert.rejects(bundleWeb(input));
});

test("SVG component XML and local Markdown images link in memory without evaluating embedded source", async () => {
  const entry = "markdown/images.mdx";
  const files = new Map([
    [
      entry,
      Buffer.from(
        "import Icon from '../resources/images/a.svg?react'\n\n<Icon />\n\n![demo](../resources/images/a.svg)\n\n<figure><img src=\"../resources/images/a.svg\" alt=\"jsx\" /></figure>",
      ),
    ],
    [
      "resources/images/a.svg",
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0V2"/></svg>',
      ),
    ],
  ]);
  const result = await bundleWeb({
    entry,
    files,
    packaged: true,
    legacy: false,
  });
  const code = Buffer.from(result.get("main.js")!).toString();
  assert.match(code, /DOMParser/);
  assert.match(code, /data:image\/svg\+xml;base64/);
  assert.doesNotMatch(code, /\.\.\/resources\/images\/a\.svg/);
});

test("ASAR esbuild binary resolution maps app.asar paths to app.asar.unpacked", () => {
  assert.equal(
    unpackAsarPath(
      "D:\\Mardikor\\resources\\app.asar\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
    ),
    "D:\\Mardikor\\resources\\app.asar.unpacked\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
  );
  assert.equal(
    unpackAsarPath(
      "/Applications/Mardikor.app/Contents/Resources/app.asar/node_modules/@esbuild/darwin-arm64/bin/esbuild",
    ),
    "/Applications/Mardikor.app/Contents/Resources/app.asar.unpacked/node_modules/@esbuild/darwin-arm64/bin/esbuild",
  );
  assert.equal(
    unpackAsarPath(
      "D:\\Mardikor\\resources\\app.asar.unpacked\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
    ),
    "D:\\Mardikor\\resources\\app.asar.unpacked\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
  );
  assert.deepEqual(esbuildPlatformBinary("win32", "x64"), {
    pkg: "@esbuild/win32-x64",
    subpath: "esbuild.exe",
  });
  assert.deepEqual(esbuildPlatformBinary("darwin", "arm64"), {
    pkg: "@esbuild/darwin-arm64",
    subpath: "bin/esbuild",
  });
  assert.equal(
    resolveUnpackedEsbuildBinary({
      platform: "win32",
      arch: "x64",
      envPath: "",
      resolve: () =>
        "D:\\Mardikor\\resources\\app.asar\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
      exists: (p) =>
        p ===
        "D:\\Mardikor\\resources\\app.asar.unpacked\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
    }),
    "D:\\Mardikor\\resources\\app.asar.unpacked\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
  );
  assert.equal(
    resolveUnpackedEsbuildBinary({
      platform: "win32",
      arch: "x64",
      envPath: "",
      resolve: () =>
        "D:\\repo\\node_modules\\@esbuild\\win32-x64\\esbuild.exe",
      exists: () => true,
    }),
    undefined,
  );
});
