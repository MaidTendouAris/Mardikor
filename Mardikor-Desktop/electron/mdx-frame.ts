import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { mdxFrameUrl } from "../shared/mdx-runtime";

export function serveMdxFrame(request: Request) {
  if (request.url !== mdxFrameUrl || request.method !== "GET")
    return new Response(null, { status: 404 });
  const nonce = randomBytes(24).toString("base64");
  const policy =
    "default-src 'none'; connect-src 'none'; script-src 'nonce-" +
    nonce +
    "'; worker-src blob:; img-src data: blob:; style-src 'nonce-" +
    nonce +
    "' data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
  const runtime = fs
    .readFileSync(path.join(__dirname, "mdx-frame.js"), "utf8")
    .replace(/<\/script/gi, "<\\/script");
  // Only a fixed application bundle is embedded here. User source never reaches this document.
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"></head><body><main></main><script nonce="' +
    nonce +
    '">' +
    runtime +
    "</script></body></html>";
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
