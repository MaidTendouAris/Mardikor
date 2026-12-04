import type { StoreEntry } from "./archive-io";
import { detectMediaType } from "./media";

export const artworkLimit = 8 * 1024 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp", "image/avif"]);

export function coverImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > artworkLimit) return;
  const mime = detectMediaType(bytes);
  if (mime && imageTypes.has(mime)) return { bytes, mime };
}

function flacPicture(block: Buffer) {
  if (block.length < 32) return;
  const mimeEnd = 8 + block.readUInt32BE(4);
  if (mimeEnd + 24 > block.length || block.toString("ascii", 8, mimeEnd) === "-->") return;
  const sizeOffset = mimeEnd + 20 + block.readUInt32BE(mimeEnd);
  if (sizeOffset + 4 > block.length) return;
  const size = block.readUInt32BE(sizeOffset);
  if (size !== block.length - sizeOffset - 4) return;
  return { type: block.readUInt32BE(0), image: coverImage(block.subarray(sizeOffset + 4)) };
}

function syncSafe(bytes: Buffer, offset: number) {
  return (bytes[offset] << 21) | (bytes[offset + 1] << 14) | (bytes[offset + 2] << 7) | bytes[offset + 3];
}

function id3Picture(data: Buffer, version: number) {
  if (data.length < 6 || data[0] > 3) return;
  const mimeEnd = version === 2 ? 3 : data.indexOf(0, 1);
  if (mimeEnd < 0 || mimeEnd + 2 >= data.length ||
      data.toString("ascii", 1, version === 2 ? 4 : mimeEnd) === "-->") return;
  const type = data[mimeEnd + 1];
  const width = data[0] === 1 || data[0] === 2 ? 2 : 1;
  for (let offset = mimeEnd + 2; offset + width <= data.length; offset += width) {
    if (data[offset] === 0 && (width === 1 || data[offset + 1] === 0))
      return { type, image: coverImage(data.subarray(offset + width)) };
  }
}

function read(entry: StoreEntry, start: number, size: number) {
  return Buffer.isBuffer(entry.data)
    ? entry.data.subarray(start, start + size)
    : entry.data.read(start, size);
}

function mp4Cover(entry: StoreEntry) {
  let remaining = 512;
  function scan(start: number, end: number, types: readonly string[]): ReturnType<typeof coverImage> {
    for (let offset = start; offset + 8 <= end && remaining > 0;) {
      remaining--;
      const header = read(entry, offset, Math.min(16, end - offset));
      let size = header.readUInt32BE(0);
      const type = header.toString("ascii", 4, 8);
      const headerSize = size === 1 ? 16 : 8;
      if (header.length < headerSize) break;
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      if (size === 0) size = end - offset;
      if (!Number.isSafeInteger(size) || size < headerSize || size > end - offset) break;
      const content = offset + headerSize;
      const limit = offset + size;
      if (type === types[0]) {
        if (type === "data") {
          const length = limit - content - 8;
          if (length > 0 && length <= artworkLimit) {
            const cover = coverImage(read(entry, content + 8, length));
            if (cover) return cover;
          }
        } else {
          const cover = scan(content + (type === "meta" ? 4 : 0), limit, types.slice(1));
          if (cover) return cover;
        }
      }
      offset = limit;
    }
  }
  return scan(0, entry.header.size, ["moov", "udta", "meta", "ilst", "covr", "data"]);
}

export function embeddedAudioCover(entry: StoreEntry) {
  let fallback: ReturnType<typeof coverImage>;
  const header = entry.prefix(10);
  if (header.toString("ascii", 0, 4) === "fLaC") {
    const bytes = entry.prefix(artworkLimit + 64 * 1024);
    for (let offset = 4; offset + 4 <= bytes.length;) {
      const flags = bytes[offset];
      const end = offset + 4 + bytes.readUIntBE(offset + 1, 3);
      if (end > bytes.length) break;
      if ((flags & 0x7f) === 6) {
        const picture = flacPicture(bytes.subarray(offset + 4, end));
        if (picture?.type === 3 && picture.image) return picture.image;
        fallback ??= picture?.image;
      }
      if (flags & 0x80) break;
      offset = end;
    }
  } else if (header.toString("ascii", 4, 8) === "ftyp") {
    return mp4Cover(entry);
  } else if (header.length === 10 && header.toString("ascii", 0, 3) === "ID3") {
    const version = header[3];
    const flags = header[5];
    // Uncommon transformed tags are left to the optional system tools.
    if (version < 2 || version > 4 || (flags & 0x80) || (version === 2 && (flags & 0x40))) return;
    const bytes = entry.prefix(Math.min(artworkLimit + 64 * 1024, 10 + syncSafe(header, 6)));
    const hasExtendedHeader = (flags & 0x40) !== 0;
    if (hasExtendedHeader && bytes.length < 14) return;
    const start = !hasExtendedHeader ? 10 : version === 3 ? 14 + bytes.readUInt32BE(10) : 10 + syncSafe(bytes, 10);
    const headerSize = version === 2 ? 6 : 10;
    for (let offset = start; offset + headerSize <= bytes.length;) {
      const idLength = version === 2 ? 3 : 4;
      const id = bytes.toString("ascii", offset, offset + idLength);
      const length = version === 4 ? syncSafe(bytes, offset + 4) : bytes.readUIntBE(offset + idLength, idLength);
      const end = offset + headerSize + length;
      if (!length || end > bytes.length) break;
      if ((id === "PIC" && version === 2) || (id === "APIC" && version > 2 && bytes[offset + 9] === 0)) {
        const picture = id3Picture(bytes.subarray(offset + headerSize, end), version);
        if (picture?.type === 3 && picture.image) return picture.image;
        fallback ??= picture?.image;
      }
      offset = end;
    }
  }
  return fallback;
}
