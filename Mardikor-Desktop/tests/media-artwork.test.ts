import assert from "node:assert/strict";
import { test } from "node:test";
import { StoreEntry } from "../electron/archive-io";
import { embeddedAudioCover } from "../electron/media-artwork";

const png = Buffer.from("89504e470d0a1a0a00", "hex");
const jpg = Buffer.from("ffd8ff00", "hex");

function flacPicture(type: number, mime: string, bytes: Buffer, last = false) {
  const block = Buffer.alloc(32 + mime.length + bytes.length);
  block.writeUInt32BE(type, 0);
  block.writeUInt32BE(mime.length, 4);
  block.write(mime, 8);
  block.writeUInt32BE(bytes.length, 28 + mime.length);
  bytes.copy(block, 32 + mime.length);
  const header = Buffer.alloc(4, last ? 0x86 : 6);
  header.writeUIntBE(block.length, 1, 3);
  return Buffer.concat([header, block]);
}

test("embedded FLAC artwork prefers a front cover and ignores linked images", () => {
  const flac = Buffer.from("fLaC");
  const back = flacPicture(4, "image/jpeg", jpg);
  const front = flacPicture(3, "image/png", png, true);
  const linked = flacPicture(3, "-->", Buffer.from("file:///cover.png"), true);
  assert.deepEqual(embeddedAudioCover(new StoreEntry("test.flac", Buffer.concat([flac, back, front]))),
    { mime: "image/png", bytes: png });
  assert.deepEqual(embeddedAudioCover(new StoreEntry("test.flac", Buffer.concat([flac, back, linked]))),
    { mime: "image/jpeg", bytes: jpg });
  assert.equal(embeddedAudioCover(new StoreEntry("test.flac", Buffer.concat([flac, front.subarray(0, -1)]))), undefined);
});

test("embedded ID3 APIC artwork reads past a UTF-16 description", () => {
  const payload = Buffer.concat([Buffer.from([1]), Buffer.from("image/png\0\x03", "latin1"),
    Buffer.from("fffe43000000", "hex"), png]);
  const frame = Buffer.alloc(10);
  frame.write("APIC");
  frame.writeUInt32BE(payload.length, 4);
  const header = Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, frame.length + payload.length]);
  assert.deepEqual(embeddedAudioCover(new StoreEntry("test.mp3", Buffer.concat([header, frame, payload]))),
    { mime: "image/png", bytes: png });
});

test("embedded M4A artwork is read from metadata after the audio payload", () => {
  const atom = (name: string, payload: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(payload.length + 8);
    header.write(name, 4);
    return Buffer.concat([header, payload]);
  };
  const cover = atom("covr", atom("data", Buffer.concat([Buffer.alloc(8), jpg])));
  const meta = atom("meta", Buffer.concat([Buffer.alloc(4), atom("ilst", cover)]));
  const moov = atom("moov", atom("udta", meta));
  const m4a = Buffer.concat([atom("ftyp", Buffer.from("M4A ")), atom("mdat", Buffer.alloc(32)), moov]);
  assert.deepEqual(embeddedAudioCover(new StoreEntry("test.m4a", m4a)), { mime: "image/jpeg", bytes: jpg });
});
