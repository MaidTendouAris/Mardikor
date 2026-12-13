import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { t } from "../../shared/i18n";
import { defaultMediaVolume, formatPlaybackTime } from "../../shared/media-viewer";
import { PlayerSlider } from "./PlayerSlider";
import { Select } from "./Select";
import { VideoFramePreview } from "./VideoFramePreview";
import type { useRepeatRange } from "./useRepeatRange";

const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const playbackEvents = [
  "timeupdate",
  "durationchange",
  "play",
  "pause",
  "ended",
  "volumechange",
  "ratechange",
  "loadedmetadata",
  "seeking",
  "progress",
  "emptied",
];

function playbackState(player: HTMLMediaElement | null) {
  const duration = player && Number.isFinite(player.duration) ? player.duration : 0;
  const buffered = [];
  if (player && duration > 0) {
    const ranges = player.buffered;
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges.start(i) / duration;
      const end = Math.min(1, ranges.end(i) / duration);
      if (end > start) buffered.push({ left: `${start * 100}%`, width: `${(end - start) * 100}%` });
    }
  }
  return {
    buffered,
    duration,
    elapsed: Math.min(player?.currentTime ?? 0, duration),
    playing: !!player && !player.paused && !player.ended,
    muted: player?.muted ?? false,
    volume: player?.volume ?? defaultMediaVolume,
    speed: player?.playbackRate ?? 1,
    loop: player?.loop ?? false,
  };
}

export function MediaPlaybackBar({
  player,
  ready,
  canPlay,
  loading,
  fullscreen,
  popupStyle,
  filter,
  onTogglePlayback,
  onToggleFullscreen,
  onSkip,
  repeat,
  children,
}: {
  player: HTMLMediaElement | null;
  ready: boolean;
  canPlay: boolean;
  loading: boolean;
  fullscreen: boolean;
  popupStyle?: CSSProperties;
  filter: string;
  onTogglePlayback: () => void;
  onToggleFullscreen: () => void;
  onSkip: (seconds: number) => void;
  repeat: ReturnType<typeof useRepeatRange>;
  children?: ReactNode;
}) {
  const [playback, setPlayback] = useState(() => playbackState(player));
  const [hover, setHover] = useState<number | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(false);
  useEffect(() => {
    const sync = () => setPlayback(playbackState(player));
    sync();
    for (const event of playbackEvents) player?.addEventListener(event, sync);
    return () => {
      for (const event of playbackEvents) player?.removeEventListener(event, sync);
    };
  }, [player, repeat.range]);
  const { duration, playing, muted, volume, speed, loop } = playback;
  const elapsed = scrub ?? playback.elapsed;
  const preview = scrub !== null && duration ? scrub / duration : hover;
  const elapsedTime = formatPlaybackTime(elapsed);
  const durationTime = formatPlaybackTime(duration);
  const volumePercent = muted ? 0 : Math.round(volume * 100);
  const playLabel = playing ? t("暂停") : t("播放");
  const muteLabel = muted ? t("取消静音") : t("静音");
  const rateLabel = t("播放速度");
  const repeatLabel = t("循环播放");
  const fullLabel = fullscreen ? t("退出全屏") : t("全屏");
  const video = player instanceof HTMLVideoElement;
  const { range } = repeat;
  const timeLabel = remaining ? t("显示总时长") : t("显示剩余时间");
  const skipButton = (forward: boolean) => {
    const label = forward ? t("前进 10 秒") : t("后退 10 秒");
    return (
      <button
        type="button"
        className="icon-button media-skip"
        disabled={!ready || !duration}
        aria-label={label}
        title={`${label} (${forward ? "L" : "J"})`}
        onClick={() => onSkip(forward ? 10 : -10)}
      >
        {forward ? <RotateCw size={22} /> : <RotateCcw size={22} />}
        <span aria-hidden="true">10</span>
      </button>
    );
  };

  return (
    <div className="media-playback-dock">
      <div
        className="media-playback-bar"
        role="group"
        aria-label={t("媒体播放控件")}
        data-playing={playing}
      >
        <div className="media-playback-timeline">
          {preview !== null && ready && duration > 0 && (
            <div
              className="media-timeline-preview"
              style={{ "--hover-position": `${preview * 100}%` } as CSSProperties}
            >
              {video && player.currentSrc && (
                <VideoFramePreview
                  src={player.currentSrc}
                  seconds={preview * duration}
                  filter={filter}
                />
              )}
              <span>{formatPlaybackTime(preview * duration)}</span>
            </div>
          )}
          <PlayerSlider
            label={t("播放进度")}
            value={elapsed}
            valueText={`${elapsedTime} / ${durationTime}`}
            max={duration || 1}
            step={0.01}
            disabled={!ready || !duration}
            onHover={setHover}
            onScrub={setScrub}
            onChange={(value) => {
              if (!player) return;
              player.currentTime = value;
              setPlayback(playbackState(player));
            }}
          >
            {playback.buffered.map((style, index) => (
              <span className="media-buffered" key={index} style={style} />
            ))}
            {range && duration > 0 && (
              <span
                className="media-repeat-range"
                data-complete={range.end !== undefined}
                style={{
                  left: `${(100 * range.start) / duration}%`,
                  width: `${(100 * ((range.end ?? range.start) - range.start)) / duration}%`,
                }}
              />
            )}
          </PlayerSlider>
        </div>
        <div className="media-transport">
          {skipButton(false)}
          <button
            className="icon-button media-playback-toggle"
            type="button"
            aria-label={playLabel}
            title={`${playLabel} (Space / K)`}
            disabled={!canPlay}
            data-media-toggle
            onClick={onTogglePlayback}
          >
            {loading ? (
              <LoaderCircle className="media-loading-icon" size={14} />
            ) : playing ? (
              <Pause size={16} fill="currentColor" />
            ) : (
              <Play size={16} fill="currentColor" />
            )}
          </button>
          {skipButton(true)}
        </div>
        <button
          type="button"
          className="media-playback-time"
          title={timeLabel}
          aria-label={timeLabel}
          disabled={!duration}
          onClick={() => setRemaining(!remaining)}
        >
          <b>{elapsedTime}</b>
          <span> / </span>
          {!ready
            ? "–:––"
            : remaining
              ? "−" + formatPlaybackTime(Math.ceil(duration - elapsed))
              : durationTime}
        </button>
        <div className="media-playback-volume">
          <button
            className="icon-button"
            type="button"
            aria-label={muteLabel}
            title={`${muteLabel} (M)`}
            disabled={!player}
            onClick={() => {
              if (player) player.muted = !player.muted;
            }}
          >
            {volumePercent ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <span className="preview-player-volume-value" aria-hidden="true">
            {volumePercent}%
          </span>
          <PlayerSlider
            label={t("音量")}
            value={volumePercent}
            valueText={`${volumePercent}%`}
            max={100}
            step={1}
            disabled={!player}
            onChange={(value) => {
              if (!player) return;
              player.volume = value / 100;
              player.muted = false;
              setPlayback(playbackState(player));
            }}
          />
        </div>
        <div className="media-playback-actions">
          <Select
            aria-label={rateLabel}
            title={rateLabel}
            value={String(speed)}
            disabled={!canPlay}
            popupClassName="media-playback-popover"
            popupStyle={popupStyle}
            popupContainer={fullscreen ? (document.fullscreenElement ?? undefined) : undefined}
            onValueChange={(value) => {
              if (player) {
                player.defaultPlaybackRate = Number(value);
                player.playbackRate = player.defaultPlaybackRate;
              }
            }}
          >
            {speeds.map((rate) => (
              <option key={rate} value={rate}>
                {rate}×
              </option>
            ))}
          </Select>
          <button
            className="icon-button media-repeat"
            type="button"
            aria-label={repeatLabel}
            title={repeatLabel}
            aria-pressed={loop}
            disabled={!ready}
            onClick={() => {
              if (!player) return;
              repeat.clear();
              player.loop = !player.loop;
              setPlayback(playbackState(player));
            }}
          >
            <Repeat size={18} />
          </button>
          <button
            type="button"
            className="icon-button media-repeat-ab"
            title={`${repeat.label} (B)`}
            disabled={!ready || !duration}
            aria-label={repeat.label}
            aria-pressed={!!range}
            onClick={repeat.mark}
          >
            {range && range.end === undefined ? "A…" : "A–B"}
          </button>
          {children}
          <button
            className="icon-button"
            type="button"
            aria-label={fullLabel}
            title={`${fullLabel} (F)`}
            onClick={onToggleFullscreen}
          >
            {fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
        </div>
      </div>
    </div>
  );
}
