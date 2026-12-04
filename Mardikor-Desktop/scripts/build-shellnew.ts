import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMdkProject } from "../electron/mdk";
import { standaloneMediaExtensions } from "../shared/media-viewer";

const directory = path.resolve("build-output/shellnew");
mkdirSync(directory, { recursive: true });
const staging = mkdtempSync(path.join(directory, "template-"));
const template = path.join(staging, "Blank.mdk");
try {
  createMdkProject(template, "00", false);
  renameSync(template, path.join(directory, "Blank.mdk"));
  writeFileSync(path.join(directory, "media-extensions.nsh"), [
    "!macro StandaloneMediaExtensions ACTION",
    ...standaloneMediaExtensions.map((ext) => '  !insertmacro ${ACTION} "' + ext + '"'),
    "!macroend",
    "",
  ].join("\n"));
} finally {
  rmSync(template, { force: true });
  rmdirSync(staging);
}
