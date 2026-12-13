import type { ReviewChoice } from "../shared/markdown-features";
import { withMdxRoot } from "./markdown-file";
import { parentPort, workerData } from "node:worker_threads";
import { withAccess, type AccessSession } from "./access-session";
import { initEnvelopeCrypto } from "./envelope";
import { deserialize, serialize } from "node:v8";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from "pdf-lib";
import type {
  PublicationConfiguration,
  PublicationFormat,
} from "../shared/publication";
import {
  escapeXml,
  preparePublication,
  publicationSource,
  type PreparedPublication,
  type SystemFontData,
} from "./publication";
import { publicationHtml } from "./publication-render";
import { publicationRasterSize } from "./media";
import { pdfCjkAliases, restorePdfSourceCharacters } from "./pdf-text";
import { buildEpub } from "./epub";
import { t, setAppLocale, type AppLocale } from "../shared/i18n";
import { systemFontName } from "../shared/fonts";

type PdfDetails = Pick<
  PreparedPublication,
  "configuration" | "font" | "fontText" | "fingerprint"
> & { headings: string[]; authorDestinations: { name: string; target: string; path: string }[] };
export type PublicationWork =
  | {
      kind: "prepare";
      file: string;
      format: PublicationFormat;
      presetId?: string;
      reviewChoice?: ReviewChoice;
      mdxRoot?:import("./markdown-file").MdxRoot;
      draft?:import('../shared/mdk').SaveSnapshot;
      engine: string;
      assetDirectory: string;
      configuration: PublicationConfiguration | null;
      access?: AccessSession;
    }
  | { kind: "pdf-pages"; bytes: Buffer; first: number }
  | { kind: "pdf-finish"; bytes: Buffer; details: PdfDetails }
  | { kind: "epub"; prepared: PreparedPublication };

async function run(work: PublicationWork) {
  if (work.kind === "prepare") {
    if (work.access) await initEnvelopeCrypto();
    const runtime = {
        engine: work.engine,
        assetDirectory: work.assetDirectory,
        localConfiguration: () => work.configuration,
        verifyImages: (images: { path: string; data: Buffer }[]) => {
          for (const image of images) {
            try {
              publicationRasterSize(image.data);
            } catch (error) {
              throw new Error(image.path + t("：") + String(error));
            }
          }
        },
    };
    const input = withAccess(work.access, () => publicationSource(work.file, work.format, runtime, work.presetId,work.draft));
    const font = systemFontName((input.resolved?.settings ?? input.source.project.settings).appearance.font_family);
    const systemFont = font && (work.format === "pdf" || input.resolved?.publication.epub.embed_font)
      ? await new Promise<SystemFontData>((resolve) => {
          parentPort!.once("message", (reply: { bytes?: Uint8Array; error?: string }) =>
            resolve({ name: font, bytes: reply.bytes && Buffer.from(reply.bytes), error: reply.error }),
          );
          parentPort!.postMessage({ systemFont: font });
        })
      : undefined;
    const prepared = withAccess(work.access, () => preparePublication(
      work.file, work.format, runtime, work.presetId, input, systemFont, work.reviewChoice,
    ));
    if (!prepared.diagrams.length && !prepared.issues.some(({ severity }) => severity === "error"))
      prepared.renderedHtml = publicationHtml(prepared);
    return prepared;
  }
  if (work.kind === "epub") return buildEpub(work.prepared);
  const document = await PDFDocument.load(work.bytes, {
    updateMetadata: false,
  });
  if (work.kind === "pdf-pages") {
    const pages = document.getPages();
    const pageNumber = new Map(
      pages.map((page, index) => [page.ref.toString(), work.first + index]),
    );
    const destinations = document.catalog.lookupMaybe(
      PDFName.of("Dests"),
      PDFDict,
    );
    const labels = Object.fromEntries(
      (destinations?.entries() ?? []).flatMap(([name, value]) => {
        const target = document.context
          .lookupMaybe(value, PDFArray)
          ?.get(0)
          ?.toString();
        const label = target && pageNumber.get(target);
        return label ? [[name.decodeText(), label]] : [];
      }),
    );
    return { labels, count: pages.length };
  }
  const { details } = work;
  const { metadata, pdf, v2 } = details.configuration.publication;
  const dests = document.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
  const scoped = new Set(details.authorDestinations.map(({ target }) => encodeURI(target)));
  if (dests) {
    const targets = new Map<string, { target: string; path: string } | null>();
    for (const { name, target, path } of details.authorDestinations) {
      if (!targets.has(name)) targets.set(name, { target, path });
      else if (targets.get(name)?.path !== path) targets.set(name, null);
    }
    const aliases = document.context.obj([]);
    for (const name of [...targets.keys()].sort()) {
      const entry = targets.get(name);
      if (!entry) continue;
      const destination = dests.get(PDFName.of(encodeURI(entry.target)));
      if (!destination) continue;
      // Chromium writes URI-encoded name objects. Also keep the original
      // Unicode author ID as a text-string destination for PDF deep links.
      const encoded = encodeURI(name);
      const alias = PDFName.of(encoded);
      if (!dests.has(alias)) dests.set(alias, destination);
      if (encoded !== name) {
        aliases.push(PDFHexString.fromText(name));
        aliases.push(destination);
      }
    }
    if (aliases.size()) {
      const key = PDFName.of("Names");
      const dictionary = document.catalog.lookupMaybe(key, PDFDict) ?? document.context.obj({});
      const destKey = PDFName.of("Dests");
      if (!dictionary.has(destKey))
        dictionary.set(destKey, document.context.obj({ Names: aliases }));
      document.catalog.set(key, dictionary);
    }
    // Chromium materializes named targets for links. Drop the one-pixel
    // reference annotations used to retain otherwise unreferenced names.
    for (const page of document.getPages()) {
      const annotations = page.node.Annots();
      if (!annotations) continue;
      for (let index = annotations.size() - 1; index >= 0; index--) {
        const link = annotations.lookupMaybe(index, PDFDict);
        const target = document.context.lookup(link?.get(PDFName.of("Dest")));
        const rect = link?.lookupMaybe(PDFName.of("Rect"), PDFArray);
        if (!(target instanceof PDFName || target instanceof PDFString || target instanceof PDFHexString) ||
            !rect || !scoped.has(target.decodeText())) continue;
        const box = rect.asRectangle();
        if (box.width <= 1 && box.height <= 1) annotations.remove(index);
      }
    }
  }
  // Chromium can repeat the complete heading in a tagged PDF bookmark.
  const headings = new Set(details.headings);
  const repeated = new Map(
    [...headings].map((title) => [title + title, title]),
  );
  const titleKey = PDFName.of("Title");
  const firstKey = PDFName.of("First");
  const nextKey = PDFName.of("Next");
  const root = document.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  const stack = [root?.lookupMaybe(firstKey, PDFDict)];
  while (stack.length) {
    const bookmark = stack.pop();
    if (!bookmark) continue;
    const text = bookmark
      .lookupMaybe(titleKey, PDFString, PDFHexString)
      ?.decodeText();
    const title = text && !headings.has(text) ? repeated.get(text) : undefined;
    if (title) bookmark.set(titleKey, PDFHexString.fromText(title));
    stack.push(
      bookmark.lookupMaybe(nextKey, PDFDict),
      bookmark.lookupMaybe(firstKey, PDFDict),
    );
  }
  restorePdfSourceCharacters(
    document,
    pdfCjkAliases(details.font, details.fontText),
  );
  const pages = document.getPageCount();
  if (v2) {
    const context = document.context;
    for (const [, object] of context.enumerateIndirectObjects()) {
      if (
        !(object instanceof PDFDict) ||
        object.get(PDFName.of("Type"))?.toString() !== "/Font"
      )
        continue;
      const subtype = object.get(PDFName.of("Subtype"))?.toString();
      if (subtype === "/Type0" || subtype === "/Type3") {
        // Skia represents embedded CFF glyphs with a Type 3 font and a
        // ToUnicode stream. CharProcs embeds the glyph shapes in this case.
        const mapping = object.get(PDFName.of("ToUnicode"));
        if (
          mapping &&
          context.lookup(mapping) instanceof PDFRawStream &&
          (subtype === "/Type0" ||
            (object.lookupMaybe(PDFName.of("CharProcs"), PDFDict)?.keys()
              .length ?? 0) > 0)
        )
          continue;
        throw new Error(t("PDF 使用了未嵌入的字体。") + " " + subtype);
      }
      const descriptor = object.lookupMaybe(
        PDFName.of("FontDescriptor"),
        PDFDict,
      );
      if (
        !descriptor ||
        !["FontFile", "FontFile2", "FontFile3"].some((key) =>
          descriptor.has(PDFName.of(key)),
        )
      )
        throw new Error(t("PDF 使用了未嵌入的字体。") + " " + (subtype ?? ""));
    }
    const alternate = (name: string, value: string) =>
      value
        ? `<dc:${name}><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(value)}</rdf:li></rdf:Alt></dc:${name}>`
        : "";
    const list = (name: string, kind: "Bag" | "Seq", values: string[]) =>
      values.length
        ? `<dc:${name}><rdf:${kind}>${values.map((value) => `<rdf:li>${escapeXml(value)}</rdf:li>`).join("")}</rdf:${kind}></dc:${name}>`
        : "";
    const dc =
      alternate("title", metadata.title) +
      alternate("description", metadata.description) +
      alternate("rights", metadata.rights) +
      list("creator", "Seq", v2.creators) +
      list("language", "Bag", metadata.language ? [metadata.language] : []) +
      list("publisher", "Bag", metadata.publisher ? [metadata.publisher] : []) +
      (metadata.identifier
        ? `<dc:identifier>${escapeXml(metadata.identifier)}</dc:identifier>`
        : "");
    const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${dc}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
    const stream = context.stream(Buffer.from(xml), {
      Type: "Metadata",
      Subtype: "XML",
    });
    document.catalog.set(PDFName.of("Metadata"), context.register(stream));
    const info = context.lookupMaybe(context.trailerInfo.Info, PDFDict);
    for (const field of ["Title", "Author", "Subject"])
      info?.delete(PDFName.of(field));
    document.catalog.delete(PDFName.of("Lang"));
  }
  if (metadata.title || !v2) document.setTitle(metadata.title);
  if (metadata.author || !v2) document.setAuthor(metadata.author);
  if (metadata.description || !v2) document.setSubject(metadata.description);
  if (metadata.language || !v2) document.setLanguage(metadata.language);
  document.setCreator("Mardikor publication renderer 1");
  document.setProducer(pdf.engine || "Mardikor");
  document.setCreationDate(new Date(metadata.modified));
  document.setModificationDate(new Date(metadata.modified));
  const id = PDFHexString.of(details.fingerprint.slice(0, 32));
  document.context.trailerInfo.ID = document.context.obj([id, id]);
  return {
    bytes: Buffer.from(
      await document.save({ useObjectStreams: true, addDefaultPage: false }),
    ),
    pages,
  };
}

const { work, locale } = deserialize(workerData) as {
  work: PublicationWork;
  locale: AppLocale;
};
setAppLocale(locale);
void withMdxRoot(work.kind==="prepare"?work.mdxRoot:undefined,()=>run(work)).then(
  (value) => parentPort!.postMessage(serialize(value)),
  (error) => {
    throw error;
  },
).finally(() => {
  if (work.kind === "prepare") work.access?.key.fill(0);
});
