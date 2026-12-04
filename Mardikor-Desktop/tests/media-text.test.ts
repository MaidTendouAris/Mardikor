import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeMediaText, parseLyrics, parseSubtitles } from "../shared/media-text";

test("subtitle timing and text survive ASS, SRT and WebVTT parsing", () => {
  assert.deepEqual(parseSubtitles(
    "[Events]\nFormat: Layer, Start, End, Style, Text\n" +
    "Dialogue: 0,0:00:01.23,0:00:03.00,Default,{\\i1}第一行\\N第二行,含逗号\n",
  ), [{ start: 1.23, end: 3, text: "第一行\n第二行,含逗号" }]);
  assert.deepEqual(parseSubtitles(
    "1\r\n00:00:02,500 --> 00:00:04,000\r\nSRT\r\n",
  ), [{ start: 2.5, end: 4, text: "SRT" }]);
  assert.deepEqual(parseSubtitles(
    "WEBVTT\n\nNOTE comment\n\ncue-name\n00:03.000 --> 00:05.100 line:90%\nVTT\n",
  ), [{ start: 3, end: 5.1, text: "VTT" }]);
});

test("LRC uses repeated timestamps and offsets, with a plain-text fallback", () => {
  assert.deepEqual(parseLyrics("[ti:标题]\n[00:02.50][00:07.0]歌词\n[offset:-500]\n"), [
    { time: 2, text: "歌词" }, { time: 6.5, text: "歌词" },
  ]);
  assert.deepEqual(parseLyrics("First line\nSecond line"), [{ text: "First line" }, { text: "Second line" }]);
  assert.equal(decodeMediaText(Uint8Array.of(0xff, 0xfe, 0x4c, 0x00)), "L");
});
