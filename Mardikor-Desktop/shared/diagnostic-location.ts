import type { SourceLocation } from "./mdk";

function hashLine(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function sourceLocation(
  path: string,
  text: string,
  line: number,
  column = 1,
  endColumn = text.length + 1,
): SourceLocation {
  column = Math.max(1, Math.min(column, text.length + 1));
  return {
    path,
    line,
    column,
    endColumn: Math.max(column, Math.min(text.length + 1, endColumn)),
    lineHash: hashLine(text),
  };
}

export function currentLocation(source: string, location: SourceLocation) {
  const lines = source.split(/\r\n|\n|\r/);
  if (
    lines[location.line - 1] !== undefined &&
    hashLine(lines[location.line - 1]) === location.lineHash
  )
    return location;
  let found = -1;
  for (let index = 0; index < lines.length; index++) {
    if (hashLine(lines[index]) !== location.lineHash) continue;
    if (found !== -1) return;
    found = index;
  }
  if (found !== -1) return { ...location, line: found + 1 };
}

// Keep positions for MDK's schema keys; table arrays are addressed by their
// ordinal, e.g. presets.1.pdf. Ignore apparent assignments inside strings.
export function tomlFieldLocations(path: string, source: string) {
  const locations = new Map<string, SourceLocation>();
  const arrays = new Map<string, number>();
  let table = "",
    multiline = "",
    depth = 0;
  const name = (value: string) =>
    value
      .split(/\s*\.\s*/)
      .map((part) =>
        part.replace(
          /^"([\w-]+)"$|^'([\w-]+)'$/,
          (_match, basic, literal) => basic ?? literal,
        ),
      )
      .join(".");
  for (const [index, line] of source.split(/\r\n|\n|\r/).entries()) {
    const continued = Boolean(multiline) || depth !== 0;
    // Scan quotes and comments before interpreting a new assignment or table.
    for (let pos = 0; pos < line.length;) {
      if (multiline) {
        if (multiline === '"""' && line[pos] === "\\") {
          pos += 2;
          continue;
        }
        if (line.startsWith(multiline, pos)) {
          const quote = multiline[0];
          pos += 3;
          for (let extra = 0; extra < 2 && line[pos] === quote; extra++) pos++;
          multiline = "";
        } else pos++;
        continue;
      }
      const char = line[pos++];
      if (char === "#") break;
      if (char === "[" || char === "{") depth++;
      if (char === "]" || char === "}") depth = Math.max(0, depth - 1);
      if (char !== '"' && char !== "'") continue;
      if (line.startsWith(char.repeat(2), pos)) {
        multiline = char.repeat(3);
        pos += 2;
        continue;
      }
      while (pos < line.length) {
        if (char === '"' && line[pos] === "\\") {
          pos += 2;
          continue;
        }
        if (line[pos++] === char) break;
      }
    }
    if (continued) continue;
    const header = /^\s*(\[{1,2})\s*([\w."'\s-]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(
      line,
    );
    if (header) {
      table = "";
      const parts = name(header[2]).split(".");
      for (const [depth, part] of parts.entries()) {
        table += (table ? "." : "") + part;
        if (header[1] === "[[" && depth === parts.length - 1)
          arrays.set(table, (arrays.get(table) ?? -1) + 1);
        const ordinal = arrays.get(table);
        if (ordinal !== undefined) table += "." + ordinal;
      }
      locations.set(table, sourceLocation(path, line, index + 1));
      continue;
    }
    const key = /^\s*([\w."'-]+(?:\s*\.\s*[\w."'-]+)*)\s*=/.exec(line);
    if (key)
      locations.set(
        (table ? table + "." : "") + name(key[1]),
        sourceLocation(path, line, index + 1, line.indexOf(key[1]) + 1),
      );
  }
  return locations;
}

export function fieldLocation(path: string, source: string, field: string) {
  const locations = tomlFieldLocations(path, source);
  const parts = field.split(".");
  while (parts.length) {
    const location = locations.get(parts.join("."));
    if (location) return location;
    parts.pop();
  }
}
