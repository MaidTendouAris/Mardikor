export const mediaTextLimit = 2 * 1024 * 1024;

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface LyricLine {
  time?: number;
  text: string;
}

export function decodeMediaText(bytes: Uint8Array) {
  let text: string;
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    text = new TextDecoder(bom, { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
  return text.replace(/\r\n?/g, "\n");
}

function clock(value: string) {
  return value.replace(",", ".").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

export function parseSubtitles(source: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const append = (from: string | undefined, to: string | undefined, text: string) => {
    if (!from || !to || !text.trim()) return;
    const start = clock(from);
    const end = clock(to);
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start)
      cues.push({ start, end, text: text.trim() });
  };
  const text = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  if (/^\[Events\]\s*$/im.test(text)) {
    let events = false;
    let columns = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
    for (const line of text.split("\n")) {
      if (line.startsWith("[")) events = /^\[Events\]\s*$/i.test(line);
      if (!events) continue;
      if (/^format:/i.test(line)) {
        columns = line.slice(line.indexOf(":") + 1).split(",").map((part) => part.trim().toLowerCase());
      } else if (/^dialogue:/i.test(line) && columns.at(-1) === "text") {
        const fields = line.slice(line.indexOf(":") + 1).split(",");
        append(fields[columns.indexOf("start")], fields[columns.indexOf("end")],
          fields.slice(columns.length - 1).join(",").replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, "\u00a0"));
      }
    }
  } else {
    for (const block of text.split(/\n[ \t]*\n/)) {
      const lines = block.split("\n");
      if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue;
      const timing = /^\s*((?:\d+:)?\d+:\d{2}[.,]\d+)\s+-->\s+((?:\d+:)?\d+:\d{2}[.,]\d+)/;
      const row = timing.test(lines[0]) ? 0 : 1;
      const match = timing.exec(lines[row] ?? "");
      if (match) append(match[1], match[2], lines.slice(row + 1).join("\n"));
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function parseLyrics(source: string): LyricLine[] {
  const timestamp = /\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const offset = Number(/^\[offset:([+-]?\d+)\]/im.exec(source)?.[1] ?? 0) / 1000;
  const timed: LyricLine[] = [];
  const plain: LyricLine[] = [];
  for (const line of source.split(/\r?\n/)) {
    const matches = [...line.matchAll(timestamp)];
    const text = line.replace(timestamp, "").replace(/<\d{1,4}:\d{2}(?:[.:]\d+)?>/g, "").trim();
    if (!text || /^\[[a-z]+:.*\]$/i.test(text)) continue;
    if (!matches.length) plain.push({ text });
    for (const [, minutes, seconds, fraction = "0"] of matches)
      timed.push({ time: Math.max(0, Number(minutes) * 60 + Number(seconds) + Number("0." + fraction) + offset), text });
  }
  return timed.length ? timed.sort((a, b) => a.time! - b.time!) : plain;
}
