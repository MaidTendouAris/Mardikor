import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Copy } from "lucide-react";
import { appLocale, t } from "../../shared/i18n";
import { bufferStats, presentedFps } from "../../shared/media-statistics";
import { formatPlaybackTime, type MediaTrackList } from "../../shared/media-viewer";
import { desktop, desktopErrorMessage } from "../services/desktop";
import { notify } from "../services/messages";

type Row = [label: string, value: string];
const number = (value: number, digits = 0) => value.toLocaleString(appLocale(), { maximumFractionDigits: digits });

function readPlayer(player: HTMLMediaElement, previous?: VideoPlaybackQuality) {
  const { duration, currentTime, buffered, paused, muted, volume, playbackRate } = player;
  const loaded = Number.isFinite(duration) && duration > 0;
  const buffer = bufferStats(buffered, currentTime, duration);
  const video = player instanceof HTMLVideoElement ? player : undefined;
  const quality = video?.getVideoPlaybackQuality();
  const playing = !paused && !player.ended && !player.seeking && player.readyState >= player.HAVE_FUTURE_DATA;
  const status = player.ended ? t("已结束") : playing ? t("播放中") : !paused ? t("正在缓冲…")
    : loaded ? t("已暂停") : t("等待播放");
  const speed: Row = [t("播放速度"), playbackRate + "×"];
  const level: Row = [t("音量"), muted ? t("静音") : Math.round(volume * 100) + "%"];
  const highlights: Row[] = [];
  const rows: Row[] = [
    [t("播放进度"), formatPlaybackTime(currentTime) + " / " + (loaded ? formatPlaybackTime(duration) : "—")],
    ...(video ? [speed, level] : []),
    [t("已缓冲"), buffer.percent === undefined ? "—" : buffer.percent + "%"],
  ];
  if (video && quality) {
    const { totalVideoFrames: total, droppedVideoFrames: dropped } = quality;
    const fps = previous && playing ? presentedFps(previous, quality) : undefined;
    highlights.push(
      [t("实时帧率"), fps === undefined ? "—" : number(fps, 1)],
      [t("丢帧率"), total ? number(dropped * 100 / total, 2) + "%" : "—"],
    );
    rows.push([t("总帧数"), number(total)], [t("丢帧数"), number(dropped)]);
    if (video.videoWidth && video.videoHeight) {
      const bounds = video.getBoundingClientRect();
      const scale = Math.min(bounds.width / video.videoWidth, bounds.height / video.videoHeight);
      rows.unshift(
        [t("视频分辨率"), `${video.videoWidth} × ${video.videoHeight}`],
        [t("画面尺寸"), `${Math.round(video.videoWidth * scale)} × ${Math.round(video.videoHeight * scale)} px`],
      );
    }
  } else {
    highlights.push(speed, level);
  }
  highlights.push([t("前向缓冲"), loaded ? number(buffer.ahead, 1) + " s" : "—"]);
  return { status, playing, highlights, rows, quality: playing ? quality : undefined };
}

function sourceRows(info: MediaTrackList | undefined): Row[] {
  const rows: Row[] = [];
  if (!info || info.tools !== "available") return rows;
  if (info.videoCodec) rows.push([t("视频编码"), info.videoCodec.toUpperCase()]);
  if (info.frameRate) rows.push([t("源帧率"), number(info.frameRate, 3) + " fps"]);
  if (info.bitRate) rows.push([t("平均码率"), number(info.bitRate / 1000, 1) + " kb/s"]);
  if (info.audio.length > 1) rows.push([t("音轨数量"), number(info.audio.length)]);
  for (const [index, track] of info.audio.slice(0, 4).entries()) {
    const description = [
      track.codec.toUpperCase(), track.language !== "und" && track.language,
      track.sampleRate && number(track.sampleRate / 1000, 3) + " kHz",
      track.channels && t("{0} 声道", track.channels),
    ].filter(Boolean).join(" · ");
    rows.push([t("音轨") + (info.audio.length > 1 ? " " + (index + 1) : ""), description || "—"]);
  }
  if (info.subtitles.length) rows.push([t("字幕轨道数"), number(info.subtitles.length)]);
  return rows;
}

export function MediaStatistics({ player, info, title, closeButton }: {
  player: HTMLMediaElement;
  info?: MediaTrackList;
  title: string;
  closeButton: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState(() => readPlayer(player));
  const [compact, setCompact] = useState(() => !!player.closest(".media-viewer[data-compact]"));
  useEffect(() => {
    let previous: VideoPlaybackQuality | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      const sample = readPlayer(player, previous);
      previous = sample.quality;
      setSnapshot(sample);
    };
    const reset = () => {
      clearInterval(timer);
      previous = undefined;
      update();
      if (!player.paused) timer = setInterval(update, 1000);
    };
    const events = ["loadedmetadata", "playing", "pause", "ended", "waiting", "seeking", "seeked", "ratechange"];
    for (const name of events) player.addEventListener(name, reset);
    const refreshPaused = () => { if (player.paused) update(); };
    player.addEventListener("volumechange", refreshPaused);
    player.addEventListener("progress", refreshPaused);
    const observer = new ResizeObserver(refreshPaused);
    observer.observe(player);
    reset();
    return () => {
      clearInterval(timer);
      observer.disconnect();
      for (const name of events) player.removeEventListener(name, reset);
      player.removeEventListener("volumechange", refreshPaused);
      player.removeEventListener("progress", refreshPaused);
    };
  }, [player]);

  const { status, playing, highlights, rows } = snapshot;
  const source = sourceRows(info);
  const toggleLabel = compact ? t("展开详情") : t("精简显示");
  const copy = async () => {
    const lines = [[t("播放状态"), status], ...highlights, ...rows, ...source];
    const text = lines.map(([label, value]) => label + "\t" + value).join("\n");
    try {
      if (window.mardikorMedia) await window.mardikorMedia.copyStatistics(text);
      else await desktop().edit("copy-text", text);
      notify(t("已复制播放统计。"), "success");
    } catch (error) {
      notify(desktopErrorMessage(error), "error");
    }
  };
  const list = (items: Row[], className?: string) => (
    <dl className={className}>
      {items.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
  return (
    <div className="media-player-inspector" data-panel="statistics" role="dialog" aria-label={title}>
      <header className="media-stats-actions">
        <strong>{title}</strong>
        <span data-playing-now={playing}>{status}</span>
        <button type="button" className="icon-button" title={t("复制统计信息")} aria-label={t("复制统计信息")}
          onClick={() => void copy()}><Copy size={15} /></button>
        <button type="button" className="icon-button" title={toggleLabel} aria-label={toggleLabel}
          aria-expanded={!compact} onClick={() => setCompact(!compact)}>
          {compact ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
        </button>
        {closeButton}
      </header>
      <div className="media-statistics">
        {list(highlights, "media-stats-highlights")}
        {!compact && <>
          {list(rows)}
          {source.length > 0 ? <><strong>{t("原文件")}</strong>{list(source)}</> :
            <small>{info ? t("无法读取源文件编码信息，当前显示播放器实测数据。") : t("正在读取媒体轨道…")}</small>}
        </>}
      </div>
    </div>
  );
}
