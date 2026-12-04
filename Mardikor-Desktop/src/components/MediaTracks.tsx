import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { t } from "../../shared/i18n";
import { decodeMediaText, mediaTextLimit, parseLyrics, parseSubtitles, type LyricLine } from "../../shared/media-text";
import type { MediaTrack, MediaTrackList } from "../../shared/media-viewer";
import { desktopErrorMessage } from "../services/desktop";
import { notify } from "../services/messages";

export type MediaTrackTools = {
  tracks(source: string): Promise<MediaTrackList>;
  subtitle(source: string, index: number): Promise<string>;
  audioTrack(source: string, index: number, current: string): Promise<string>;
};

type NativeAudioTrack = { label: string; language: string; enabled: boolean };
const nativeAudio = (media: HTMLMediaElement) =>
  Array.from((media as HTMLMediaElement & { audioTracks?: ArrayLike<NativeAudioTrack> }).audioTracks ?? []);
const noTracks: MediaTrackList = { audio: [], subtitles: [], tools: "unsupported", canSwitchAudio: false };

export function useMediaTracks({
  player, label, tools, prepare, original, swap, lyricsEnabled, videoEnabled, inspectVideo,
}: {
  player: HTMLMediaElement | null;
  label: string;
  tools?: MediaTrackTools;
  prepare: (media: HTMLMediaElement) => Promise<void>;
  original: () => string | undefined;
  swap: (media: HTMLMediaElement, url: string) => Promise<void>;
  lyricsEnabled: boolean;
  videoEnabled: boolean;
  inspectVideo: boolean;
}) {
  const [info, setInfo] = useState<MediaTrackList>();
  const [loading, setLoading] = useState(false);
  const [switchingAudio, setSwitchingAudio] = useState(false);
  const [switchingSubtitle, setSwitchingSubtitle] = useState(false);
  const [audio, setAudio] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [subtitleSize, setSubtitleSize] = useState<number>();
  const [localSubtitle, setLocalSubtitle] = useState<{ title: string; text: string }>();
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsVisible, setLyricsVisible] = useState(true);
  const [lyricsSize, setLyricsSize] = useState<number>();
  const customTrack = useRef<TextTrack | undefined>(undefined);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const requests = useRef(0);
  const mounted = useRef(false);
  const lyricsChosen = useRef(false);
  const subtitleChosen = useRef(false);
  const automaticSubtitle = useRef(false);
  const [nativeRevision, refreshNative] = useState(0);
  const textTracks = () => player ? Array.from(player.textTracks)
    .filter((track) => track !== customTrack.current && ["captions", "subtitles"].includes(track.kind)) : [];
  const nativeText = textTracks();
  const native = player ? nativeAudio(player) : [];

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requests.current++; };
  }, []);
  useEffect(() => {
    if (!player) return;
    const refresh = () => refreshNative((version) => version + 1);
    player.addEventListener("loadedmetadata", refresh);
    player.textTracks.addEventListener("addtrack", refresh);
    player.textTracks.addEventListener("removetrack", refresh);
    return () => {
      player.removeEventListener("loadedmetadata", refresh);
      player.textTracks.removeEventListener("addtrack", refresh);
      player.textTracks.removeEventListener("removetrack", refresh);
    };
  }, [player]);

  async function source() {
    if (!player) throw new Error(t("媒体预览参数无效。"));
    await prepare(player);
    const url = original();
    if (!url) throw new Error(t("媒体预览参数无效。"));
    return url;
  }

  function load() {
    if (!tools || !player || info) return;
    if (pending.current) return pending.current;
    setLoading(true);
    pending.current = source().then((url) => tools.tracks(url)).then((value) => {
      if (!mounted.current) return;
      setInfo(value);
      if (lyricsEnabled && value.lyrics && !lyricsChosen.current) setLyrics(parseLyrics(value.lyrics));
    }, () => {
      if (mounted.current) setInfo(noTracks);
    }).finally(() => {
      pending.current = undefined;
      if (mounted.current) setLoading(false);
    });
    return pending.current;
  }

  useEffect(() => {
    if (lyricsEnabled || (inspectVideo && !nativeText.length)) void load();
  }, [lyricsEnabled, inspectVideo, player, nativeText.length]);

  function error(reason: unknown) {
    if (mounted.current) notify(desktopErrorMessage(reason), "warning", label);
  }

  function showText(text: string, title: string) {
    if (!player) return;
    const cues = parseSubtitles(text);
    if (!cues.length) throw new Error(t("文件中没有可显示的字幕。"));
    const track = customTrack.current ??= player.addTextTrack("subtitles", title);
    track.mode = "hidden";
    if (track.cues) for (const cue of Array.from(track.cues)) track.removeCue(cue);
    for (const cue of cues) {
      const native = new VTTCue(cue.start, cue.end, cue.text);
      native.line = -3;
      track.addCue(native);
    }
    for (const native of textTracks()) native.mode = "disabled";
    track.mode = "showing";
  }

  useEffect(() => {
    if (!videoEnabled || !player || subtitleChosen.current) return;
    const native = textTracks();
    if (native.length) {
      const showing = native.findIndex((track) => track.mode === "showing");
      const selected = Math.max(0, showing);
      requests.current++;
      subtitleChosen.current = true;
      native.forEach((track, index) => { track.mode = index === selected ? "showing" : "disabled"; });
      setSubtitle("native:" + selected);
      return;
    }
    if (!info || !tools || automaticSubtitle.current) return;
    automaticSubtitle.current = true;
    const candidates = info.subtitles.filter((track) => track.text)
      .sort((a, b) => Number(b.default) - Number(a.default));
    const request = ++requests.current;
    const available = () => mounted.current && request === requests.current && !subtitleChosen.current;
    if (candidates.length) void (async () => {
      for (const track of candidates) {
        try {
          const text = await tools.subtitle(await source(), track.index);
          if (!available()) return;
          showText(text, trackName(track, track.index));
          subtitleChosen.current = true;
          setSubtitle("embedded:" + track.index);
          return;
        } catch {
          if (!available()) return;
        }
      }
    })();
  }, [videoEnabled, player, nativeRevision, info]);

  async function selectSubtitle(value: string) {
    if (!player) return;
    subtitleChosen.current = true;
    const request = ++requests.current;
    setSwitchingSubtitle(true);
    try {
      if (value.startsWith("embedded:") && tools) {
        const index = Number(value.slice("embedded:".length));
        const text = await tools.subtitle(await source(), index);
        if (request !== requests.current || !mounted.current) return;
        showText(text, trackName(info?.subtitles.find((item) => item.index === index), index));
      } else if (value === "file" && localSubtitle) {
        showText(localSubtitle.text, localSubtitle.title);
      } else {
        if (customTrack.current) customTrack.current.mode = "disabled";
        const selected = value.startsWith("native:") ? Number(value.slice("native:".length)) : -1;
        nativeText.forEach((track, index) => { track.mode = index === selected ? "showing" : "disabled"; });
      }
      setSubtitle(value);
    } catch (reason) {
      if (request === requests.current) error(reason);
    } finally {
      if (request === requests.current && mounted.current) setSwitchingSubtitle(false);
    }
  }

  async function selectAudio(value: string) {
    if (!player || switchingAudio) return;
    if (value.startsWith("native:")) {
      const selected = Number(value.slice("native:".length));
      native.forEach((track, index) => { track.enabled = index === selected; });
      setAudio(value);
      return;
    }
    if (!tools) return;
    setSwitchingAudio(true);
    try {
      const base = await source();
      const url = value ? await tools.audioTrack(base, Number(value), player.currentSrc) : base;
      if (!mounted.current) return;
      // Preserve visible native cues when the alternate stream has no text track.
      const active = nativeText.find((track) => track.mode === "showing");
      if (active?.cues?.length) {
        const custom = customTrack.current ??= player.addTextTrack("subtitles", active.label, active.language);
        custom.mode = "hidden";
        if (custom.cues) for (const cue of Array.from(custom.cues)) custom.removeCue(cue);
        for (const cue of Array.from(active.cues))
          if ("text" in cue) custom.addCue(new VTTCue(cue.startTime, cue.endTime, String(cue.text)));
        active.mode = "disabled";
        custom.mode = "showing";
      }
      await swap(player, url);
      if (mounted.current) setAudio(value);
    } catch (reason) {
      if (mounted.current && player.currentSrc === original()) setAudio("");
      error(reason);
    } finally {
      if (mounted.current) setSwitchingAudio(false);
    }
  }

  async function openText(file: File | undefined, lyric: boolean) {
    if (!file) return;
    try {
      if (file.size > mediaTextLimit) throw new Error(t("字幕或歌词文件超过 2 MiB。"));
      const text = decodeMediaText(new Uint8Array(await file.arrayBuffer()));
      if (!mounted.current) return;
      if (lyric) {
        const lines = parseLyrics(text);
        if (!lines.length) throw new Error(t("文件中没有可显示的歌词。"));
        lyricsChosen.current = true;
        setLyrics(lines);
        setLyricsVisible(true);
      } else {
        showText(text, file.name);
        subtitleChosen.current = true;
        requests.current++;
        setSwitchingSubtitle(false);
        setLocalSubtitle({ title: file.name, text });
        setSubtitle("file");
      }
    } catch (reason) { error(reason); }
  }

  return {
    info, loading, load, nativeText, native,
    audio, subtitle, selectAudio, selectSubtitle, switchingAudio, switchingSubtitle,
    subtitleSize, setSubtitleSize, localSubtitle,
    lyrics, lyricsVisible, setLyricsVisible, lyricsSize, setLyricsSize, openText,
  };
}

function trackName(track: MediaTrack | undefined, order: number) {
  return [track?.title || t("轨道 {0}", order + 1), track?.language, track?.codec?.toUpperCase()].filter(Boolean).join(" · ");
}

export function MediaTrackPanel({
  tracks, lyrics, onClose,
}: {
  tracks: ReturnType<typeof useMediaTracks>;
  lyrics: boolean;
  onClose: () => void;
}) {
  const upload = useRef<HTMLInputElement>(null);
  const title = lyrics ? t("歌词") : t("字幕与音轨");
  const { info, native, nativeText } = tracks;
  const audio = native.length > 1 ? native : [];
  let body: ReactNode;
  if (lyrics) {
    body = <>
      <label className="media-track-checkbox">
        <span>{t("显示歌词")}</span>
        <input type="checkbox" checked={tracks.lyricsVisible} disabled={!tracks.lyrics.length}
          onChange={({ currentTarget }) => tracks.setLyricsVisible(currentTarget.checked)} />
      </label>
      <MediaTextSize label={t("歌词字号")} value={tracks.lyricsSize} onChange={tracks.setLyricsSize} />
    </>;
  } else {
    const currentNative = native.findIndex((track) => track.enabled);
    body = <>
      <div className="media-track-field">
        <span>{t("字幕")}</span>
        <select aria-label={t("字幕")} value={tracks.subtitle} disabled={tracks.switchingSubtitle}
          onChange={({ currentTarget }) => void tracks.selectSubtitle(currentTarget.value)}>
          <option value="">{t("关闭字幕")}</option>
          {nativeText.map((track, index) => <option value={"native:" + index} key={"native:" + index}>
            {track.label || track.language || t("轨道 {0}", index + 1)}
          </option>)}
          {info?.subtitles.map((track, index) => <option key={track.index} value={"embedded:" + track.index} disabled={!track.text}>
            {trackName(track, index)}{track.text ? "" : " · " + t("不支持的字幕格式")}
          </option>)}
          {tracks.localSubtitle && <option value="file">{tracks.localSubtitle.title}</option>}
        </select>
      </div>
      <MediaTextSize label={t("字幕字号")} value={tracks.subtitleSize} onChange={tracks.setSubtitleSize} />
      <div className="media-track-field">
        <span>{t("音轨")}</span>
        <select aria-label={t("音轨")}
          value={tracks.audio || (audio.length && currentNative !== -1 ? "native:" + currentNative : "")}
          disabled={tracks.switchingAudio || (!audio.length && !info?.canSwitchAudio)}
          onChange={({ currentTarget }) => void tracks.selectAudio(currentTarget.value)}>
          {!audio.length && <option value="">{t("原始音轨")}</option>}
          {audio.map((track, index) => <option value={"native:" + index} key={"native:" + index}>
            {track.label || track.language || t("轨道 {0}", index + 1)}
          </option>)}
          {!audio.length && info?.audio.map((track, index) =>
            <option key={track.index} value={String(track.index)}>{trackName(track, index)}</option>)}
        </select>
      </div>
    </>;
  }
  const status = tracks.switchingAudio ? t("正在切换音轨…")
    : tracks.switchingSubtitle ? t("正在读取字幕…")
    : tracks.loading ? t("正在读取媒体轨道…")
    : !lyrics && info?.tools === "missing" ? t("未找到本机 FFmpeg 和 ffprobe。仍可选择播放器可见的轨道或加载字幕文件。")
    : !lyrics && info?.tools === "unsupported" ? t("无法读取此媒体的附加轨道。仍可加载字幕文件。")
    : !lyrics && !audio.length && !info?.canSwitchAudio && (info?.audio.length ?? 0) > 1
      ? t("当前媒体无法通过临时流切换音轨。")
      : lyrics && !tracks.lyrics.length ? t("没有可显示的歌词。") : "";
  return (
    <div className="media-player-inspector" role="dialog" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="icon-button" aria-label={t("关闭对话框")} onClick={onClose} autoFocus>
          <X size={16} />
        </button>
      </header>
      {body}
      <input ref={upload} hidden type="file" accept={lyrics ? ".lrc,.txt" : ".ass,.ssa,.srt,.vtt"}
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          currentTarget.value = "";
          void tracks.openText(file, lyrics);
        }} />
      <button type="button" className="button small" onClick={() => upload.current?.click()}>
        {lyrics ? t("加载歌词文件…") : t("加载字幕文件…")}
      </button>
      {status && <small className="media-track-status" role="status">{status}</small>}
    </div>
  );
}

const mediaTextSizes = [12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40, 44, 48, 56, 64];

function MediaTextSize({ label, value, onChange }: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  return <div className="media-track-field">
    <span>{label}</span>
    <select aria-label={label} value={value ?? ""}
      onChange={({ currentTarget }) => onChange(currentTarget.value ? Number(currentTarget.value) : undefined)}>
      <option value="">{t("适应窗口")}</option>
      {mediaTextSizes.map((size) => <option key={size} value={size}>{size} px</option>)}
    </select>
  </div>;
}
