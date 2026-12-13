import assert from "node:assert/strict";
import test from "node:test";
import { dominantMediaTone } from "../shared/media-color";
import { bufferStats, presentedFps, sourceFrameRate } from "../shared/media-statistics";

function pixels(...parts: [count: number, color: number[]][]) {
  return new Uint8ClampedArray(parts.flatMap(([count, color]) =>
    Array.from({ length: count }, () => color).flat()));
}

test("media palette keeps the strongest hue family and ignores letterbox bars", () => {
  const data = pixels([35, [0, 0, 0, 255]], [45, [220, 30, 25, 255]],
    [10, [220, 25, 30, 255]], [10, [30, 90, 250, 255]]);
  assert.deepEqual(dominantMediaTone(data), [220, 29, 26]);
  assert.deepEqual(dominantMediaTone(pixels([16, [48, 90, 212, 255]])), [48, 90, 212]);
});

test("transparent, near-gray, black, clipped and noisy frames fall back to neutral", () => {
  assert.equal(dominantMediaTone(new Uint8ClampedArray()), undefined);
  for (const color of [[250, 0, 0, 0], [101, 103, 101, 255], [30, 1, 2, 255], [255, 232, 255, 255]]) {
    assert.equal(dominantMediaTone(pixels([40, color])), undefined);
  }
  assert.equal(dominantMediaTone(pixels([99, [10, 10, 10, 255]], [1, [0, 230, 50, 255]])), undefined);
});

test("only the buffered range containing the playhead contributes to seconds ahead", () => {
  const ranges = { length: 2, start: (i: number) => [0, 8][i], end: (i: number) => [4, 10][i] };
  assert.deepEqual(bufferStats(ranges, 1.5, 12), { ahead: 2.5, percent: 50 });
  assert.deepEqual(bufferStats(ranges, 6, 12), { ahead: 0, percent: 50 });
  assert.deepEqual(bufferStats(ranges, 8, NaN), { ahead: 2, percent: undefined });
});

test("measured FPS excludes dropped frames and ignores counter resets", () => {
  const first = { creationTime: 500, totalVideoFrames: 21, droppedVideoFrames: 1 };
  const second = { creationTime: 2000, totalVideoFrames: 60, droppedVideoFrames: 4 };
  assert.equal(presentedFps(first, second), 24);
  assert.equal(presentedFps(first, first), undefined);
  assert.equal(presentedFps(first, { ...second, totalVideoFrames: 1 }), undefined);
  assert.equal(sourceFrameRate("30000/1001"), 30000 / 1001);
  assert.equal(sourceFrameRate("0/0"), undefined);
  assert.equal(sourceFrameRate("24/0"), undefined);
  assert.equal(sourceFrameRate(undefined), undefined);
});
