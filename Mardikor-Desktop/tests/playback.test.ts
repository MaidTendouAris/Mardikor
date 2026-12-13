import assert from "node:assert/strict";
import test from "node:test";
import { standaloneMediaExtensions, standaloneMediaKind } from "../shared/media-viewer";
import { isPlaybackSnapshot, markRepeat, seekTime } from "../shared/playback";

test("standalone media includes audio without enabling SVG or other attachments", () => {
  for (const ext of ["wav", "mp3", "m4a", "flac", "opus", "ogg"]) {
    assert.ok(standaloneMediaExtensions.includes(ext));
    assert.equal(standaloneMediaKind("track." + ext.toUpperCase()), "audio");
  }
  assert.equal(standaloneMediaKind("file.svg"), undefined);
  assert.equal(standaloneMediaKind("file.jpg"), "image");
  assert.equal(standaloneMediaKind("file.mkv"), "video");
  assert.equal(standaloneMediaKind("file.pdf"), undefined);
  assert.equal(standaloneMediaKind("file.md"), undefined);
});

test("playback transfers reject malformed controls and nonfinite numbers", () => {
  const state = { time: 30.2, speed: 1.25, volume: 0.42, playing: true, muted: false, loop: false };
  assert.ok(isPlaybackSnapshot(state));
  assert.ok(isPlaybackSnapshot({ ...state, gray: true }));
  assert.ok(isPlaybackSnapshot({ ...state, range: { start: 0, end: 3 } }));
  for (const change of [
    { time: -1 },
    { time: Infinity },
    { speed: 0 },
    { speed: 10 },
    { volume: NaN },
    { volume: 2 },
    { muted: "1" },
    { gray: "red" },
    { playing: 1 },
    { loop: undefined },
    { range: { start: -1 } },
    { range: { start: 2, end: 0 } },
    { loop: true, range: { start: 0, end: 1 } },
    { range: { start: 2, end: Infinity } },
  ])
    assert.equal(isPlaybackSnapshot({ ...state, ...change }), false);
  assert.equal(isPlaybackSnapshot(null), false);
});

test("relative seeks are bounded by the clip including before metadata becomes available", () => {
  assert.equal(seekTime(7.5, 15), 7.5);
  assert.equal(seekTime(-5, 15), 0);
  assert.equal(seekTime(40, 15), 15);
  assert.equal(seekTime(Infinity, 15), 0);
  assert.equal(seekTime(40, NaN), 0);
});

test("A–B marks accept either order, ignore very short intervals, and reset on the third mark", () => {
  const a = markRepeat(undefined, 2);
  assert.deepEqual(a, { start: 2 });
  assert.equal(markRepeat(a, 2.1), a);
  assert.deepEqual(markRepeat(a, 0), { start: 0, end: 2 });
  const ab = markRepeat(a, 2.25);
  assert.deepEqual(ab, { start: 2, end: 2.25 });
  assert.equal(markRepeat(ab, 5), undefined);
});
