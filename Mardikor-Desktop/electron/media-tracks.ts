import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { t } from "../shared/i18n";
import { decodeMediaText, mediaTextLimit } from "../shared/media-text";
import { previewMediaMime, type MediaTrack, type MediaTrackList, type PlaybackKind } from "../shared/media-viewer";
import { addedFile, FileRegion, type StoreEntry } from "./archive-io";
import { requireDiskSpace } from "./archive-write";
import { mediaContainerType } from "./media";
import { artworkLimit, coverImage, embeddedAudioCover } from "./media-artwork";
import { sourceFrameRate } from "../shared/media-statistics";

const formats: Record<string, string> = {
  "video/webm": "matroska", "video/mp4": "mov", "video/quicktime": "mov",
  "video/ogg": "ogg", "audio/ogg": "ogg", "audio/mp4": "mov",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/flac": "flac", "audio/aac": "aac",
};
const textCodecs = new Set(["ass", "ssa", "subrip", "srt", "webvtt", "mov_text", "text", "ttml"]);
const cleanupJobs = new Set<Promise<void>>();

export function pendingMediaTrackCleanup() {
  return cleanupJobs.size ? Promise.allSettled(cleanupJobs) : undefined;
}

function systemTool(name: string) {
  const filename = name + (process.platform === "win32" ? ".exe" : "");
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(directory) || /^[\\/]{2}/.test(directory)) continue;
    try {
      const executable = fs.realpathSync(path.join(directory, filename));
      if (!fs.statSync(executable).isFile()) continue;
      fs.accessSync(executable, fs.constants.X_OK);
      return executable;
    } catch {
      /* Continue searching the existing system PATH. */
    }
  }
}

function entryStream(entry: StoreEntry) {
  return Buffer.isBuffer(entry.data)
    ? Readable.from([entry.data])
    : entry.data.stream(0, entry.header.size - 1);
}

function invokeTool(executable: string, args: string[], signal: AbortSignal, timeout: number, entry?: StoreEntry, limit = mediaTextLimit) {
  return new Promise<Buffer>((resolve, reject) => {
    const failure = () => new Error(t("本机媒体工具未能完成处理。"));
    const child = spawn(executable, args, {
      cwd: path.dirname(executable), windowsHide: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      stdio: [entry ? "pipe" : "ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout!.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > limit) {
        child.kill();
        reject(failure());
      } else chunks.push(chunk);
    });
    child.once("error", () => reject(failure()));
    child.once("close", (code) => code === 0 ? resolve(Buffer.concat(chunks)) : reject(failure()));
    if (entry) void pipeline(entryStream(entry), child.stdin!, { signal }).catch((error: NodeJS.ErrnoException) => {
      // A probe can finish after reading just the headers and close its input.
      if (!["EPIPE", "EOF", "ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"].includes(error.code ?? "") && !signal.aborted) {
        child.kill();
        reject(failure());
      }
    });
  });
}

type Probe = {
  streams?: {
    index: number; codec_type: string; codec_name?: string;
    avg_frame_rate?: string; sample_rate?: string; channels?: number;
    tags?: Record<string, string>;
    disposition?: { default?: number; attached_pic?: number };
  }[];
  format?: { tags?: Record<string, string>; bit_rate?: string };
};

function lyricTag(tags: Record<string, string> | undefined) {
  return Object.entries(tags ?? {}).find(([name, value]) =>
    /^(?:unsynced|synced)?lyrics(?:[-_:].*)?$/i.test(name) &&
    typeof value === "string" && value.length <= mediaTextLimit,
  )?.[1];
}

function sidecarLyrics(file: string | undefined) {
  if (!file) return;
  const stem = path.join(path.dirname(file), path.parse(file).name);
  for (const extension of [".lrc", ".LRC"]) {
    try {
      const name = stem + extension;
      const entry = addedFile(path.basename(name), name);
      if (entry.header.size <= mediaTextLimit) return decodeMediaText(entry.getData(mediaTextLimit));
    } catch {
      /* No readable sidecar. Embedded and manually selected lyrics remain available. */
    }
  }
}

export class MediaTrackSession {
  private directory?: Promise<string>;
  private stagedInput?: Promise<string>;
  private probe?: Promise<{ info: MediaTrackList; video?: string; picture?: number }>;
  private cover?: Promise<ReturnType<typeof coverImage>>;
  private audioJob?: Promise<string>;
  private jobs = new Set<Promise<unknown>>();
  private variants = new Map<string, { index: number; entry: StoreEntry; mime: string; file: string }>();

  constructor(
    private readonly entry: () => StoreEntry,
    private readonly url: string,
    private readonly kind: PlaybackKind,
    private readonly signal: AbortSignal,
    private readonly restricted: boolean,
  ) {
    signal.addEventListener("abort", () => {
      this.variants.clear();
      const directory = this.directory;
      if (!directory) return;
      const cleanup = Promise.allSettled(this.jobs).then(async () => {
        await rm(await directory, { recursive: true, force: true, maxRetries: 3 });
      });
      cleanupJobs.add(cleanup);
      void cleanup.finally(() => cleanupJobs.delete(cleanup)).catch(() => {});
    }, { once: true });
  }

  private run<Result>(job: Promise<Result>) {
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job)).catch(() => {});
    return job;
  }

  private workspace() {
    this.signal.throwIfAborted();
    return this.directory ??= mkdtemp(path.join(os.tmpdir(), "mardikor-media-"));
  }

  private original(entry: StoreEntry) {
    const data = entry.data;
    return !this.restricted && data instanceof FileRegion && data.offset === 0 && data.size === data.file.size
      ? data.file.path : undefined;
  }

  private async input(entry: StoreEntry, format: string) {
    let file = this.original(entry);
    // MP4 may place its index after the media payload and need a seekable input.
    if (!file && !this.restricted && format === "mov") {
      this.stagedInput ??= (async () => {
        const target = path.join(await this.workspace(), "input.media");
        requireDiskSpace(target, entry.header.size, t("读取媒体轨道"));
        await pipeline(entryStream(entry), fs.createWriteStream(target, { flags: "wx", mode: 0o600 }),
          { signal: this.signal });
        return target;
      })();
      file = await this.stagedInput;
    }
    return {
      args: ["-protocol_whitelist", file ? "file" : "pipe", "-f", format, "-i", file ?? "pipe:0"],
      stream: file ? undefined : entry,
    };
  }

  private format(entry: StoreEntry) {
    const mime = mediaContainerType(entry.prefix(128 * 1024), previewMediaMime(entry.entryName));
    return mime && formats[mime];
  }

  private inspect() {
    return this.probe ??= this.run((async () => {
      const entry = this.entry();
      const sidecar = this.kind === "audio" ? sidecarLyrics(this.original(entry)) : undefined;
      const info: MediaTrackList = { audio: [], subtitles: [], canSwitchAudio: false, tools: "missing", lyrics: sidecar };
      const probe = systemTool("ffprobe");
      if (!probe || !systemTool("ffmpeg")) return { info };
      const format = this.format(entry);
      if (!format) return { info: { ...info, tools: "unsupported" } as MediaTrackList };
      try {
        const input = await this.input(entry, format);
        const output = await invokeTool(probe, [
          "-v", "error", "-probesize", "8388608", "-analyzeduration", "3000000",
          "-show_entries", "stream=index,codec_type,codec_name,avg_frame_rate,sample_rate,channels:stream_tags:stream_disposition=default,attached_pic:format=bit_rate:format_tags",
          "-of", "json", ...input.args,
        ], this.signal, 30_000, input.stream);
        const { streams = [], format: metadata } = JSON.parse(output.toString("utf8")) as Probe;
        info.tools = "available";
        const pictureStream = streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
        const video = pictureStream?.codec_name;
        info.videoCodec = video;
        info.frameRate = sourceFrameRate(pictureStream?.avg_frame_rate);
        const bitRate = Number(metadata?.bit_rate);
        if (Number.isFinite(bitRate) && bitRate > 0) info.bitRate = bitRate;
        for (const stream of streams.slice(0, 128)) {
          if (!Number.isSafeInteger(stream.index) || stream.index < 0) continue;
          const codec = stream.codec_name ?? "";
          const track: MediaTrack = {
            index: stream.index, codec, default: stream.disposition?.default === 1,
            title: stream.tags?.title?.slice(0, 160), language: stream.tags?.language?.slice(0, 32),
          };
          if (stream.codec_type === "audio") {
            const rate = Number(stream.sample_rate);
            if (Number.isFinite(rate) && rate > 0) track.sampleRate = rate;
            if (stream.channels && stream.channels > 0) track.channels = stream.channels;
            info.audio.push(track);
          }
          if (stream.codec_type === "subtitle") info.subtitles.push({ ...track, text: textCodecs.has(codec) });
        }
        info.canSwitchAudio = !this.restricted && !!video && /^(?:h264|hevc|vp8|vp9|av1)$/.test(video);
        if (this.kind === "audio") {
          info.lyrics ??= lyricTag(metadata?.tags) ?? streams.map((stream) => lyricTag(stream.tags)).find(Boolean);
          const audio = streams.find((stream) => stream.codec_type === "audio");
          for (const tags of [metadata?.tags, audio?.tags]) {
            for (const [key, value] of Object.entries(tags ?? {})) {
              const tag = key.toLowerCase();
              if ((tag === "title" || tag === "artist" || tag === "album") && typeof value === "string" && value.trim())
                info[tag] ??= value.trim().slice(0, 256);
            }
          }
        }
        const picture = streams.find((stream) => stream.codec_type === "video" &&
          stream.disposition?.attached_pic === 1 && Number.isSafeInteger(stream.index) && stream.index >= 0)?.index;
        return { info, video, picture };
      } catch {
        info.tools = "unsupported";
        return { info };
      }
    })());
  }

  async info() {
    return (await this.inspect()).info;
  }

  artwork() {
    return this.cover ??= this.run((async () => {
      try {
        if (this.kind !== "audio") return;
        const entry = this.entry();
        const native = embeddedAudioCover(entry);
        if (native) return native;
        const { picture } = await this.inspect();
        const ffmpeg = systemTool("ffmpeg");
        const format = this.format(entry);
        if (picture === undefined || !ffmpeg || !format) return;
        const input = await this.input(entry, format);
        return coverImage(await invokeTool(ffmpeg, [
          "-nostdin", "-v", "error", ...input.args, "-map", "0:" + picture,
          "-c:v", "copy", "-frames:v", "1", "-f", "image2pipe", "pipe:1",
        ], this.signal, 20_000, input.stream, artworkLimit));
      } catch { /* Artwork is optional. Keep the placeholder on failure. */ }
    })());
  }

  subtitle(index: unknown) {
    return this.run((async () => {
      const track = (await this.info()).subtitles.find((track) => track.index === index && track.text);
      const ffmpeg = systemTool("ffmpeg");
      const entry = this.entry();
      const format = this.format(entry);
      if (!track || !ffmpeg || !format) throw new Error(t("无法读取该字幕轨。"));
      const input = await this.input(entry, format);
      return (await invokeTool(ffmpeg, [
        "-nostdin", "-v", "error", ...input.args,
        "-map", "0:" + track.index, "-c:s", "webvtt", "-f", "webvtt", "pipe:1",
      ], this.signal, 120_000, input.stream)).toString("utf8");
    })());
  }

  switchAudio(index: unknown, current: unknown) {
    if (this.audioJob) throw new Error(t("正在切换音轨…"));
    this.audioJob = this.run((async () => {
      const { info, video } = await this.inspect();
      const track = info.audio.find((track) => track.index === index);
      const ffmpeg = systemTool("ffmpeg");
      const entry = this.entry();
      const format = this.format(entry);
      if (!info.canSwitchAudio || !track || !ffmpeg || !format) throw new Error(t("无法切换到该音轨。"));
      for (const [url, variant] of this.variants) if (variant.index === index) return url;
      const input = await this.input(entry, format);
      const webm = /^(?:vp8|vp9|av1)$/.test(video ?? "");
      const extension = webm ? "webm" : "mp4";
      const key = randomUUID();
      const file = path.join(await this.workspace(), key + "." + extension);
      const url = this.url + "/audio/" + key;
      requireDiskSpace(file, entry.header.size, t("切换音轨"));
      try {
        await invokeTool(ffmpeg, [
          "-nostdin", "-v", "error", ...input.args,
          "-map", "0:V:0", "-map", "0:" + track.index, "-map_metadata", "-1",
          "-c:v", "copy", "-c:a", webm ? "libopus" : "aac", "-b:a", "160k",
          ...(webm ? [] : ["-movflags", "+faststart"]),
          file,
        ], this.signal, 300_000, input.stream);
        this.signal.throwIfAborted();
        this.variants.set(url, { index: track.index, entry: addedFile(entry.entryName, file), mime: "video/" + extension, file });
        if (this.variants.size > 2) {
          const [oldUrl, old] = [...this.variants].find(([candidate]) => candidate !== url && candidate !== current)!;
          this.variants.delete(oldUrl);
          await rm(old.file, { force: true }).catch(() => {});
        }
        return url;
      } catch (error) {
        await rm(file, { force: true }).catch(() => {});
        throw error;
      }
    })()).finally(() => { this.audioJob = undefined; });
    return this.audioJob;
  }

  variant(url: string) {
    return this.variants.get(url);
  }
}
