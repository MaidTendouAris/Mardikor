import { expandMdx, mdxTabRanges, mdxHeadings, mdxTarget, type parseMdx } from "../../shared/mdx";
import { setAppLocale, type AppLocale } from "../../shared/i18n";

const parsed = new Map<string, ReturnType<typeof parseMdx>>();
let sequence = -1;
const files = new Map<string, string | undefined>();
self.onmessage = ({
  data,
}: MessageEvent<{
  sequence: number;
  paths?:Set<string>;
  outline?: string;
  path: string;
  packaged: boolean;
  locale: AppLocale;
  sources: [string, string | undefined][];
}>) => {
  setAppLocale(data.locale);
  if (data.outline !== undefined) {
    self.postMessage({ result: mdxHeadings(data.path, data.outline) });
    return;
  }
  if (data.sequence < sequence) return;
  if (data.sequence !== sequence) {
    sequence = data.sequence;
    const next = new Map(data.sources);
    for (const name of parsed.keys())
      if (!next.has(name) || next.get(name) !== files.get(name)) parsed.delete(name);
    files.clear();
  }
  for (const [name, content] of data.sources) {
    if (files.get(name) !== content) parsed.delete(name);
    files.set(name, content);
  }
  const missing = new Set<string>();
  try {
    const result = expandMdx(
      data.path,
      (name) => {
        if (!files.has(name)) missing.add(name);
        return files.get(name);
      },
      data.packaged,
      parsed, data.paths && (p=>data.paths!.has(p)),
    );
    if (missing.size) self.postMessage({ sequence, read: [...missing] });
    else {
      // A dynamic import binding or an unused fragment is not visited by the static renderer.
      const expanded = new Set(result.dependencies);
      const checks = result.dependencies.flatMap((path) => {
        const doc = parsed.get(path);
        if (!doc) return [];
        const targets = new Map(doc.runtimeImports);
        for (const ref of doc.references) {
          if (ref.imported) targets.set(mdxTarget(path, ref.url, data.packaged,data.paths && (p=>data.paths!.has(p))), ref.location);
        }
        return Array.from(targets).filter(([target]) => !expanded.has(target));
      });
      const entry = parsed.get(data.path);
      self.postMessage({ sequence, result, checks, groups: entry ? mdxTabRanges(entry) : [] });
    }
  } catch (error) {
    self.postMessage({ sequence, error: String(error) });
  }
};
