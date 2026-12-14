import { parentPort, workerData } from "node:worker_threads";
import { bundleWeb } from "./mdx-bundler";
import fs from "node:fs";
import path from "node:path";
const theme = fs.readFileSync(path.join(__dirname, "web-theme.css"), "utf8");
void bundleWeb({ ...workerData, theme }).then(
  (files) => parentPort!.postMessage({ files }),
  (error) =>
    parentPort!.postMessage({
      error: (error instanceof Error ? error.message : String(error)).slice(
        0,
        1200,
      ),
    }),
);
