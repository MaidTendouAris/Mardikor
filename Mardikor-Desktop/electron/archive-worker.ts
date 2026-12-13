import { parentPort, workerData } from "node:worker_threads";
import * as mdk from "./mdk";
import { withMdxRoot, openMarkdownFile, saveMarkdownSnapshot, inspectMdxCopy } from "./markdown-file";
import { setAppLocale, type AppLocale } from "../shared/i18n";
import { archiveCheckpoint, withArchiveOperation } from "./archive-operation";
import path from "node:path";
import { archiveIndexSnapshot } from "./archive";
import { withAccess, type AccessSession } from "./access-session";
import { initEnvelopeCrypto } from "./envelope";
import { isMdkFile } from "../shared/workspace";

const methods = {
  open: mdk.openMdkProject,
  validate: mdk.validateMdk,
  convertMdx:mdk.convertMdx,
  saveSnapshot: mdk.saveMdkSnapshot,
  inspectMdxCopy,
  copyDraft: mdk.copyMdkDraft,
  importResource: mdk.importMdkResource,
  importMarkdown: mdk.importMdkMarkdown,
  inspectDeletion: mdk.inspectProjectDeletion,
  deleteProjectFiles: mdk.deleteProjectFiles,
  packFont: (file: string, name: string, bytes: Uint8Array, revision: string, license?: Uint8Array) =>
    mdk.packMdkFont(file, name, Buffer.from(bytes), revision, license && Buffer.from(license)),
  saveMdkPublication: mdk.saveMdkPublication,
  importResourcesTo: mdk.importMdkResourceBatch,
  insertResources: (
    file: string,
    sources: Parameters<typeof mdk.insertMdkResources>[1],
    insertion: Parameters<typeof mdk.insertMdkResources>[2],
  ) =>
    mdk.insertMdkResources(
      file,
      Array.isArray(sources) ? sources.map((source) =>
        typeof source === "string"
          ? source
          : { ...source, bytes: Buffer.from(source.bytes) },
      ) : sources,
      insertion,
    ),
  extractPlan: (
    file: string,
    paths: string[],
    revision: string,
    resourcesOnly: boolean,
  ) =>
    mdk.prepareMdkResourceExtraction(file, paths, revision, resourcesOnly)
      .filename,
  extractFiles: (
    file: string,
    paths: string[],
    revision: string,
    resourcesOnly: boolean,
    output: string,
  ) =>
    mdk
      .prepareMdkResourceExtraction(file, paths, revision, resourcesOnly)
      .extract(output),
  export: mdk.exportMdk,
  exportPlan: mdk.planMdkExport,
  pack: mdk.packMdk,
  unpack: mdk.unpackMdk,
};

export type ArchiveTask = keyof typeof methods;
const { task, args, progress, locale, expected, access } = workerData as {
  task: ArchiveTask;
  args: unknown[];
  progress: SharedArrayBuffer;
  locale: AppLocale;
  expected?: string;
  access?: AccessSession;
};
setAppLocale(locale);

async function run() {
  try {
    if (access) await initEnvelopeCrypto();
    const execute = !isMdkFile(args[0] as string) && task==="open" ? openMarkdownFile : task === "saveSnapshot" && !isMdkFile(args[0] as string)
      ? saveMarkdownSnapshot
      : methods[task];
    const result = withAccess(access, () => withArchiveOperation(
      new Int32Array(progress),
      (state) => parentPort!.postMessage({ progress: state }),
      () => {
        archiveCheckpoint();
        if (
          expected !== undefined &&
          mdk.fileRevision(args[0] as string) !== expected
        )
          throw new mdk.MdkRevisionError();
        const value = (execute as (...args: unknown[]) => unknown)(...args);
        archiveCheckpoint();
        return value;
      },
    ));
    parentPort!.postMessage({ result, index: archiveIndexSnapshot(path.resolve(args[0] as string)) });
  } catch (error) {
    parentPort!.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    access?.key.fill(0);
  }
}
void withMdxRoot(workerData.mdxRoot,run);
