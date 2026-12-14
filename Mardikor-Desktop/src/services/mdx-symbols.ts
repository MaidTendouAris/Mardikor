import { useState, useEffect } from "react";
import { sourceLocation } from "../../shared/diagnostic-location";
import type { MdkProject, SourceLocation } from "../../shared/mdk";
import { desktop } from "./desktop";
import { editorFileKind, type TextBuffer } from "./editor-groups";

type Item = { name: string; location: SourceLocation };
export function useMdxSymbols(
  project: MdkProject | null,
  file: string,
  path: string,
  buffers: Record<string, TextBuffer>,
) {
  const enabled = editorFileKind(project, path)?.startsWith("mdx-");
  const [info, setInfo] = useState<{
    path: string;
    symbols: Item[];
    uses: Item[];
    incomplete: boolean;
  }>();
  useEffect(() => {
    if (!enabled || !project) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { analyzeModule } = await import("../../shared/mdx-graph");
      const paths = new Set(project.files.map((f) => f.path));
      const symbols: Item[] = [],
        uses: Item[] = [];
      const incoming = new Map<string, Item[]>();
      let incomplete = false;
      for (const item of project.files) {
        if (cancelled) return;
        const name = item.path;
        if (
          !item.is_text ||
          !/(?:\.mdx|\.[jt]sx?|\.mjs|\.css)$/.test(name) ||
          name.startsWith("state/")
        )
          continue;
        try {
          const source =
            buffers[name]?.content ??
            (await desktop().invoke("readText", file, name)).content;
          const graph = analyzeModule(
            name,
            source,
            project.format !== "mdx",
            (p) => paths.has(p),
          );
          const lines = source.split(/\r\n?|\n/);
          const location = (line: number) =>
            sourceLocation(name, lines[line - 1] ?? "", line);
          if (name === path)
            for (const symbol of graph.symbols)
              symbols.push({
                name: symbol.name,
                location: location(symbol.line),
              });
          for (const link of graph.links)
            if (link.target) {
              const list = incoming.get(link.target) ?? [];
              list.push({ name, location: location(link.line) });
              incoming.set(link.target, list);
            }
        } catch {
          incomplete = true;
        }
      }
      const seen = new Set([path]);
      const shown = new Set<string>();
      for (const target of seen) {
        for (const item of incoming.get(target) ?? []) {
          if (item.name === path) continue;
          seen.add(item.name);
          const id = item.name + "#" + item.location.line;
          if (
            (target === path || item.name.endsWith(".mdx")) &&
            !shown.has(id)
          ) {
            shown.add(id);
            uses.push(item);
          }
        }
      }
      if (!cancelled) setInfo({ path, symbols, uses, incomplete });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [project, file, path, buffers, enabled]);
  return enabled && info?.path === path ? info : undefined;
}
