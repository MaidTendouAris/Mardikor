import { analyse } from "chardet";
import { detectMediaType } from "./media";
import { t } from "../shared/i18n";

const binaryName = /\.(?:pdf|zip|mdk|mdke|epub|7z|rar|gz|png|jpe?g|webp|gif|bmp|mp[34]|aac|m4a|ogg|flac|wav|webm|ttf|otf|woff2?|exe|dll|so)$/i;
const textName = /\.(?:txt|text|mdx?|markdown|html?|xhtml|xml|svg|csv|tsv|jsonc?|ya?ml|toml|ini|cfg|conf|log|sql|[cm]?js|jsx|[cm]?ts|tsx|css|scss|py|srt|vtt|lrc)$/i;
// oxlint-disable-next-line eslint/no-control-regex -- Binary control bytes do not belong in a source document.
const controls = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Buffer, encoding: string, partial: boolean) {
  try {
    const decoder = encoding === "UTF-8" && !partial
      ? utf8 : new TextDecoder(encoding, { fatal: true, ignoreBOM: encoding === "UTF-8" });
    // Stream mode allows an incomplete final code unit in a prefix.
    const value = decoder.decode(bytes, { stream: partial });
    if (!controls.test(value)) return value;
  } catch {
    // Try a different encoding, or leave this file to the attachment viewer.
  }
}

function decodeUtf32(bytes: Buffer, littleEndian: boolean, partial: boolean) {
  if (!partial && bytes.length % 4) return;
  const chars: string[] = [];
  for (let at = 4; at + 4 <= bytes.length; at += 4) {
    const code = littleEndian ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return;
    chars.push(String.fromCodePoint(code));
  }
  const value = chars.join("");
  if (!controls.test(value)) return value;
}

export function sourceEncodingWarning(encoding: string) {
  return t("检测到编码：{0}。当前文件为只读。请在第三方编辑器中编辑，或转为 UTF-8 后重试。", encoding);
}

export function canBeSourceFile(name: string) {
  return !binaryName.test(name);
}

export function readSourceBytes(bytes: Buffer, name: string, partial = false): { content: string; encoding: string } | undefined {
  if (!canBeSourceFile(name)) return;
  const wrap = (encoding: string, content: string | undefined) =>
    content === undefined ? undefined : { content, encoding };

  if (bytes.length >= 4) {
    if (bytes.readUInt32BE() === 0x0000feff) return wrap("UTF-32BE", decodeUtf32(bytes, false, partial));
    if (bytes.readUInt32LE() === 0x0000feff) return wrap("UTF-32LE", decodeUtf32(bytes, true, partial));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return wrap("UTF-16LE", decode(bytes, "UTF-16LE", partial));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return wrap("UTF-16BE", decode(bytes, "UTF-16BE", partial));
  // A UTF-16LE BOM also matches the broad MPEG audio sync prefix.
  const media = detectMediaType(bytes.subarray(0, 4096));
  if (media && media !== "image/svg+xml") return;
  const content = decode(bytes, "UTF-8", partial);
  if (content !== undefined) return { content, encoding: "UTF-8" };
  const sample = bytes.subarray(0, 65536);
  if (sample.includes(0)) {
    // BOM-less UTF-16 can be recognized by repeated zero high bytes in ASCII.
    const pairs = Math.floor(sample.length / 2);
    let even = 0;
    let odd = 0;
    for (let i = 0; i < pairs * 2; i += 2) {
      if (!sample[i]) even++;
      if (!sample[i + 1]) odd++;
    }
    if (pairs >= 4 && Math.max(even, odd) / pairs > .5 && Math.min(even, odd) / pairs < .1) {
      const encoding = odd > even ? "UTF-16LE" : "UTF-16BE";
      return wrap(encoding, decode(bytes, encoding, partial));
    }
    return;
  }
  if (sample.some((byte) => (byte < 32 && ![9, 10, 12, 13, 27].includes(byte)) || byte === 127)) return;
  if (/\.(?:html?|xhtml|xml|svg|css)$/i.test(name)) {
    const header = sample.subarray(0, 4096).toString("latin1");
    const declaration = /(?:\b(?:charset|encoding)\s*=\s*["']?|@charset\s*["'])([\w.-]+)/i.exec(header)?.[1];
    if (declaration && !/^utf-?8$/i.test(declaration)) {
      const declared = wrap(declaration, decode(bytes, declaration, partial));
      if (declared) return declared;
    }
  }
  const matches = analyse(sample).filter(({ name }) => !/^(?:ASCII|UTF-(8|16|32))/i.test(name));
  for (const { confidence, name: encoding } of matches) {
    if (confidence < 50) break;
    const result = wrap(encoding, decode(bytes, encoding, partial));
    if (result) return result;
  }
  const chinese = decode(bytes, "GB18030", partial);
  if (chinese !== undefined && /\p{Script=Han}{2}/u.test(chinese))
    return { content: chinese, encoding: "GB18030" };
  const western = matches[0]?.name;
  if (western && /^(?:windows-1252|ISO-8859-1)$/i.test(western)) {
    const result = wrap(western, decode(bytes, western, partial));
    if (result) return result;
  }
  if (textName.test(name) || matches.some(({ confidence }) => confidence >= 20))
    // Keep ambiguous textual bytes read-only without claiming a detected charset.
    return { content: new TextDecoder().decode(bytes), encoding: t("无法确定的编码") };
}
