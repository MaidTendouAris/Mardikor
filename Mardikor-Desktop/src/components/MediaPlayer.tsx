import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  Activity, AudioLines, Captions, Copy, Ellipsis, ExternalLink, Image, LoaderCircle,
  MicVocal, Palette, Play, Repeat, SlidersHorizontal, Video,
} from "lucide-react";
import { t } from "../../shared/i18n";
import {
  defaultMediaVolume,
  formatPlaybackTime,
  type MediaViewerApi,
  type PlaybackKind,
  type VideoFrame,
  type VideoFrameAction,
} from "../../shared/media-viewer";
import { seekTime, type PlaybackSnapshot } from "../../shared/playback";
import { useDesktopPlayback } from "./useDesktopPlayback";
import { useMediaPalette } from "./useMediaPalette";
import { useRepeatRange } from "./useRepeatRange";
import { desktop, desktopErrorMessage } from "../services/desktop";
import { notify } from "../services/messages";
import { CurrentMessage } from "./MessageCenter";
import { EditorMenu, type EditorMenuItem } from "./EditorMenu";
import { MediaPlaybackBar } from "./MediaPlaybackBar";
import { MediaLyrics } from "./MediaLyrics";
import { MediaTrackPanel, useMediaTracks, type MediaTrackTools } from "./MediaTracks";
import {
  createAudioGraph,
  defaultColors,
  defaultEffects,
  MediaPlayerSettings,
  setAudioEffects,
  type MediaEffects,
  type MediaPanel,
} from "./MediaPlayerSettings";

const controlsDelay = 2200;
const holdDelay = 350;
const clickDelay = 280;
type SeekHold = {
  key: string;
  timer: ReturnType<typeof setTimeout>;
  media: HTMLMediaElement;
  rate: number;
  paused: boolean;
  fast: boolean;
};

export function MediaPlayer({
  file,
  path,
  kind,
  label = path.split("/").at(-1)!,
}: {
  file: string;
  path: string;
  kind: PlaybackKind;
  label?: string;
}) {
  return (
    <MediaPlayback
      key={JSON.stringify([file, path])}
      kind={kind}
      fileName={path.split("/").at(-1)}
      label={label}
      inline
      acquire={() => desktop().preparePlayback(file, path, kind)}
      release={(url) => desktop().releasePlayback(url)}
      openWindow={(state) => desktop().openMedia(file, path, kind, state)}
      onVideoFrame={(action, frame, source) => desktop().videoFrame(source, action, frame)}
      trackTools={{
        tracks: (source) => desktop().playbackTracks(source),
        subtitle: (source, index) => desktop().playbackSubtitle(source, index),
        audioTrack: (source, index, current) => desktop().playbackAudioTrack(source, index, current),
      }}
    />
  );
}

export function MediaPlayback({
  kind,
  label,
  fileName = label,
  src,
  inline = false,
  acquire,
  release,
  openWindow,
  viewer,
  initialPlayback,
  restricted,
  fileActions = [],
  onVideoFrame,
  onMetadata,
  onFailure,
  trackTools,
  artwork,
  children,
}: {
  kind: PlaybackKind;
  label: string;
  fileName?: string;
  src?: string;
  inline?: boolean;
  acquire?: () => Promise<string>;
  release?: (url: string) => Promise<void>;
  openWindow?: (state?: PlaybackSnapshot) => Promise<void>;
  viewer?: MediaViewerApi;
  initialPlayback?: PlaybackSnapshot;
  restricted?: boolean;
  fileActions?: EditorMenuItem[];
  onVideoFrame?: (action: VideoFrameAction, frame: VideoFrame, source: string) => Promise<void>;
  onMetadata?: (element: HTMLMediaElement) => void;
  onFailure?: () => void;
  trackTools?: MediaTrackTools;
  artwork?: string;
  children?: ReactNode;
}) {
  const surface = useRef<HTMLSpanElement>(null);
  const player = useRef<HTMLMediaElement | null>(null);
  const [element, setElement] = useState<HTMLMediaElement | null>(null);
  const [cover, setCover] = useState<HTMLImageElement | null>(null);
  const [gray, setGray] = useState(!!initialPlayback?.gray);
  const attach = useCallback((media: HTMLMediaElement | null) => {
    if (media) media.volume = defaultMediaVolume;
    player.current = media;
    setElement(media);
  }, []);
  const lease = useRef<string | undefined>(undefined);
  const pendingLease = useRef<Promise<void> | undefined>(undefined);
  const acquireLease = useRef(acquire);
  const releaseLease = useRef(release);
  acquireLease.current = acquire;
  releaseLease.current = release;
  const [ready, setReady] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [visible, setVisible] = useState(false);
  const [boost, setBoost] = useState(false);
  const [feedback, setFeedback] = useState("");
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hint = useCallback((text: string) => {
    clearTimeout(feedbackTimer.current);
    setFeedback(text);
    feedbackTimer.current = setTimeout(() => setFeedback(""), 1200);
  }, []);
  const repeat = useRepeatRange(element, hint);
  const [buffering, setBuffering] = useState(false);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    keyboard: boolean;
  }>();
  const [panel, setPanel] = useState<MediaPanel | "tracks" | "lyrics">();
  const [colors, setColors] = useState(defaultColors);
  const [effects, setEffects] = useState(defaultEffects);
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const swapLifetime = useRef<AbortController | undefined>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const holding = useRef<SeekHold | undefined>(undefined);
  const graph = useRef<ReturnType<typeof createAudioGraph> | undefined>(
    undefined,
  );
  const video = kind === "video";
  const palette = useMediaPalette(surface, failed ? null : element instanceof HTMLVideoElement ? element : cover, gray);
  const coverUrl = artwork ?? (inline && !video && ready && lease.current ? lease.current + "/cover" : undefined);
  const coverImage = coverUrl && (
    <img src={coverUrl} crossOrigin="anonymous" alt={t("音频封面")} hidden={!cover}
      draggable={false} onLoad={(event) => setCover(event.currentTarget)} onError={() => setCover(null)} />
  );
  const extension = fileName.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  const filter =
    colors === defaultColors
      ? ""
      : `brightness(${colors.brightness}%) contrast(${colors.contrast}%) saturate(${colors.saturation}%)`;

  const prepareSource = useCallback(async (media: HTMLMediaElement) => {
    if (!acquireLease.current || lease.current) return;
    pendingLease.current ??= acquireLease.current().then(async (url) => {
      if (player.current !== media) {
        await releaseLease.current?.(url);
        return;
      }
      lease.current = url;
      media.src = url;
    }).finally(() => { pendingLease.current = undefined; });
    return pendingLease.current;
  }, []);

  async function swapSource(media: HTMLMediaElement, url: string) {
    if (media.currentSrc === url) return;
    stopHold(false);
    const previous = media.currentSrc;
    const time = media.currentTime;
    const rate = media.playbackRate;
    const paused = media.paused;
    const lifetime = new AbortController();
    swapLifetime.current = lifetime;
    setFrameReady(false);
    setReady(false);
    async function apply(source: string) {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(20_000)]);
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          media.removeEventListener("loadedmetadata", loaded);
          media.removeEventListener("error", failed);
          signal.removeEventListener("abort", failed);
        };
        const loaded = () => { cleanup(); resolve(); };
        const failed = () => { cleanup(); reject(new Error(t("无法切换到该音轨。"))); };
        media.addEventListener("loadedmetadata", loaded, { once: true });
        media.addEventListener("error", failed, { once: true });
        signal.addEventListener("abort", failed, { once: true });
        media.src = source;
      });
      lifetime.signal.throwIfAborted();
      media.currentTime = Number.isFinite(media.duration) ? Math.min(time, media.duration) : time;
      media.playbackRate = rate;
      if (!paused) void media.play().catch(() => {});
    }
    try {
      await apply(url);
    } catch (error) {
      const fallbacks = new Set([previous, lease.current ?? src]);
      let restored = false;
      for (const source of fallbacks) {
        if (!source || source === url || lifetime.signal.aborted) continue;
        try {
          await apply(source);
          restored = true;
          break;
        } catch { /* Try the original stream next. */ }
      }
      if (!restored && !lifetime.signal.aborted) fail();
      throw error;
    } finally {
      swapLifetime.current = undefined;
    }
  }

  const lyricsEnabled = !video && !inline;
  const trackPanel = video ? "tracks" : "lyrics";
  const tracks = useMediaTracks({
    player: element, label, tools: trackTools, prepare: prepareSource,
    original: () => lease.current ?? src, swap: swapSource, lyricsEnabled,
    videoEnabled: video, inspectVideo: video && ready,
  });
  const tags = lyricsEnabled ? tracks.info : undefined;
  const trackTitle = tags?.title ?? (label === fileName && extension ? label.slice(0, -extension.length - 1) || label : label);
  const artist = [tags?.artist, tags?.album].filter(Boolean).join(" · ");
  const trackInfo = <span className="media-track-info">
    <strong title={trackTitle}>{trackTitle}</strong>
    <small title={artist || fileName}>{artist || (fileName !== label ? fileName : extension?.toUpperCase() ?? t("音频"))}</small>
  </span>;
  useDesktopPlayback(element, viewer, initialPlayback, repeat.setRange, setGray);
  useEffect(() => {
    if (!viewer || !navigator.mediaSession || restricted) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: trackTitle, artist: tags?.artist, album: tags?.album,
    });
    return () => { navigator.mediaSession.metadata = null; };
  }, [viewer, restricted, trackTitle, tags]);

  function openTrackPanel(next: "tracks" | "lyrics") {
    setPanel(next);
    void tracks.load();
  }
  function showStatistics() {
    if (panel === "statistics") return closePanel();
    setPanel("statistics");
    if (element?.preload === "none") element.preload = "metadata";
    void tracks.load();
  }

  useEffect(() => {
    const root = surface.current;
    if (!inline || !video || !root || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void prepareSource(element).catch(() => {
        if (player.current === element) setFailed(true);
      });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [inline, video, element, prepareSource]);

  function reveal(event?: PointerEvent<HTMLSpanElement>) {
    if (event && event.pointerType !== "mouse" && event.type !== "pointerdown") return;
    setVisible(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setVisible(false), controlsDelay);
  }
  function releaseHover() {
    clearTimeout(hideTimer.current);
    setVisible(false);
  }
  const stopHold = useCallback((seek: boolean, update = true) => {
    const hold = holding.current;
    if (!hold) return;
    holding.current = undefined;
    clearTimeout(hold.timer);
    const { media } = hold;
    if (hold.fast) {
      media.playbackRate = hold.rate;
      if (hold.paused) media.pause();
      if (update) setBoost(false);
    } else if (seek && Number.isFinite(media.duration)) {
      media.currentTime = seekTime(media.currentTime + (hold.key === "ArrowLeft" ? -5 : 5), media.duration);
      hint(formatPlaybackTime(media.currentTime));
    }
  }, [hint]);

  useEffect(() => {
    const media = player.current;
    if (!inline) surface.current?.focus({ preventScroll: true });
    const onFullscreen = () =>
      setFullscreen(
        !!surface.current &&
          !!document.fullscreenElement?.contains(surface.current),
      );
    const onBlur = () => stopHold(false);
    document.addEventListener("fullscreenchange", onFullscreen);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.removeEventListener("blur", onBlur);
      stopHold(false, false);
      clearTimeout(hideTimer.current);
      clearTimeout(feedbackTimer.current);
      clearTimeout(clickTimer.current);
      swapLifetime.current?.abort();
      media?.pause();
      if (graph.current) void graph.current.context.close().catch(() => {});
      graph.current = undefined;
      if (lease.current)
        void releaseLease.current?.(lease.current).catch(() => {});
      lease.current = undefined;
    };
  }, [inline, stopHold]);
  useEffect(() => {
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reset = () => {
      clearTimeout(timer);
      setBuffering(false);
    };
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!element.paused && element.readyState < element.HAVE_FUTURE_DATA) setBuffering(true);
      }, 350);
    };
    const events = ["playing", "canplay", "pause", "ended", "error", "emptied"];
    element.addEventListener("waiting", wait);
    for (const name of events) element.addEventListener(name, reset);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("waiting", wait);
      for (const name of events) element.removeEventListener(name, reset);
    };
  }, [element]);
  function fail() {
    setFailed(true);
    onFailure?.();
  }
  function applyEffects(media: HTMLMediaElement, next: MediaEffects) {
    if (
      !media.getAttribute("src") ||
      (!graph.current && next === defaultEffects)
    )
      return;
    try {
      const active = (graph.current ??= createAudioGraph(media));
      void setAudioEffects(active, next).catch(() =>
        notify(t("无法启用音效调节。"), "warning", label),
      );
    } catch {
      notify(t("无法启用音效调节。"), "warning", label);
    }
  }
  function changeEffects(next: MediaEffects) {
    setEffects(next);
    if (player.current) applyEffects(player.current, next);
  }
  async function toggle() {
    const media = player.current;
    if (!media || busy.current || swapLifetime.current || failed) return;
    if (!media.paused) {
      media.pause();
      return;
    }
    busy.current = true;
    setLoading(true);
    try {
      await prepareSource(media);
      if (player.current !== media) return;
      applyEffects(media, effects);
      await media.play();
    } catch (error) {
      if (
        player.current === media &&
        !(error instanceof DOMException && error.name === "AbortError")
      )
        fail();
    } finally {
      busy.current = false;
      if (player.current === media) setLoading(false);
    }
  }
  function toggleFullscreen() {
    const root = surface.current;
    if (!root) return;
    const request = document.fullscreenElement?.contains(root)
      ? document.exitFullscreen()
      : ((inline ? root : root.closest(".media-viewer-stage")) ?? root).requestFullscreen();
    void request.catch((error) => notify(desktopErrorMessage(error), "error", label));
  }

  async function popOut() {
    const media = player.current;
    if (!openWindow || !media || swapLifetime.current || busy.current) return;
    stopHold(false);
    const playing = !media.paused && !media.ended;
    const state = {
      time: media.ended ? 0 : media.currentTime,
      volume: media.volume, muted: media.muted, playing, loop: media.loop, speed: media.playbackRate,
      range: repeat.range,
      gray,
    };
    if (playing) media.pause();
    try {
      const untouched = !playing && !state.time && !state.muted && !state.loop && !state.range && !gray &&
        state.speed === 1 && state.volume === defaultMediaVolume;
      await openWindow(untouched ? undefined : state);
    } catch (error) {
      if (playing && player.current === media) void media.play().catch(() => {});
      notify(desktopErrorMessage(error), "error", label);
    }
  }

  function skip(seconds: number) {
    const media = player.current;
    if (!media || !Number.isFinite(media.duration)) return;
    media.currentTime = seekTime(media.currentTime + seconds, media.duration);
    hint(formatPlaybackTime(media.currentTime));
  }

  function keyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape" && (panel || fullscreen || repeat.range)) {
      event.preventDefault();
      event.stopPropagation();
      if (panel) closePanel();
      else if (fullscreen && document.fullscreenElement)
        void document.exitFullscreen().catch(() => {});
      else {
        repeat.clear();
        hint(t("已取消复读"));
      }
      return;
    }
    if (
      target.closest(
        "input,select,textarea,[contenteditable=true],[role=listbox],.editor-context-menu",
      )
      || (target.closest(".media-player-inspector") && panel !== "statistics")
    )
      return;
    const media = player.current;
    if (!media) return;
    const key = event.key;
    if (key === "Tab" && video && !event.shiftKey && !visible && target === surface.current) {
      // Make the controls focusable before Chromium chooses the next tab stop.
      flushSync(() => reveal());
      return;
    }
    if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
      const box = surface.current!.getBoundingClientRect();
      openMenu(box.left + box.width / 2, box.top + box.height / 2, true);
    } else if (key.toLowerCase() === "i" && !failed) {
      if (!event.repeat) showStatistics();
    } else if (key.toLowerCase() === "f") {
      if (!event.repeat) toggleFullscreen();
    } else if ((key === " " && !target.closest("button")) || key.toLowerCase() === "k") {
      if (!event.repeat) void toggle();
    } else if (key.toLowerCase() === "m") {
      if (!event.repeat) {
        media.muted = !media.muted;
        hint(media.muted ? t("静音") : `${Math.round(media.volume * 100)}%`);
      }
    } else if (key.toLowerCase() === "j" || key.toLowerCase() === "l") {
      skip(key.toLowerCase() === "j" ? -10 : 10);
    } else if (/^[0-9]$/.test(key) && Number.isFinite(media.duration)) {
      media.currentTime = media.duration * Number(key) / 10;
      hint(formatPlaybackTime(media.currentTime));
    } else if (key.toLowerCase() === "b" && ready) {
      if (!event.repeat) repeat.mark();
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      const volume = Math.round(media.volume * 100);
      media.volume =
        Math.max(0, Math.min(100, volume + (key === "ArrowUp" ? 5 : -5))) / 100;
      media.muted = false;
      hint(`${Math.round(media.volume * 100)}%`);
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      if (
        !event.repeat &&
        !holding.current &&
        Number.isFinite(media.duration)
      ) {
        const hold: SeekHold = {
          key,
          media,
          rate: media.playbackRate,
          paused: media.paused,
          fast: false,
          timer: setTimeout(() => {
            if (holding.current !== hold) return;
            hold.fast = true;
            media.playbackRate = 2;
            setBoost(true);
            if (hold.paused) void media.play().catch(() => {});
          }, holdDelay),
        };
        holding.current = hold;
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function openMenu(x: number, y: number, keyboard: boolean) {
    stopHold(false);
    clearTimeout(clickTimer.current);
    setMenu({ x, y, keyboard });
  }
  const closeMenu = useCallback(() => {
    setMenu(undefined);
    if (document.activeElement?.closest(".editor-context-menu"))
      surface.current?.focus({ preventScroll: true });
  }, []);
  function closePanel() {
    setPanel(undefined);
    surface.current?.focus({ preventScroll: true });
  }
  async function videoFrame(action: VideoFrameAction) {
    const media = player.current;
    if (!onVideoFrame || !(media instanceof HTMLVideoElement)) return;
    try {
      const { videoWidth, videoHeight, currentTime, currentSrc } = media;
      const message = t("无法读取当前视频帧。");
      if (!videoWidth || !videoHeight || media.readyState < media.HAVE_CURRENT_DATA)
        throw new Error(message);
      if (videoWidth * videoHeight > 40_000_000)
        throw new Error(t("图片尺寸无效或超过四千万像素，未进行解码。"));
      const canvas = document.createElement("canvas");
      canvas.width = videoWidth;
      canvas.height = videoHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error(message);
      if (filter) context.filter = filter;
      context.drawImage(media, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!png || png.size > 64 * 1024 * 1024) throw new Error(message);
      await onVideoFrame(action, { png: new Uint8Array(await png.arrayBuffer()), seconds: currentTime }, lease.current ?? src ?? currentSrc);
      if (action === "copy") notify(t("视频帧已复制。"), "success", label);
    } catch (error) {
      notify(desktopErrorMessage(error), "error", label);
    }
  }
  const items = [
    { id: "repeat-range", icon: <Repeat size={16} />, label: repeat.label, shortcut: "B", disabled: !ready, run: repeat.mark },
    ...(video ? [{
      id: "tracks",
      icon: <Captions size={16} />,
      label: t("字幕与音轨"),
      run: () => openTrackPanel("tracks"),
    }] : lyricsEnabled ? [{
      id: "lyrics",
      icon: <MicVocal size={16} />,
      label: t("歌词"),
      run: () => openTrackPanel("lyrics"),
    }] : []),
    ...(video
      ? [
          {
            id: "color",
            icon: <SlidersHorizontal size={16} />,
            label: t("视频色彩调整"),
            run: () => setPanel("color"),
          },
        ]
      : []),
    {
      id: "audio",
      icon: <AudioLines size={16} />,
      label: video ? t("视频音效调节") : t("音频音效调节"),
      run: () => setPanel("audio"),
    },
    {
      id: "statistics",
      icon: <Activity size={16} />,
      shortcut: "I",
      disabled: failed,
      separator: true,
      label: video ? t("视频统计信息") : t("音频统计信息"),
      run: showStatistics,
    },
    {
      id: "palette",
      icon: <Palette size={16} />,
      label: gray ? t("跟随内容取色") : t("使用灰色配色"),
      run: () => setGray(!gray),
    },
    ...(video && onVideoFrame ? [
      {
        id: "copy-frame",
        icon: <Copy size={16} />,
        label: t("复制当前视频帧"),
        disabled: !frameReady || failed,
        separator: true,
        run: () => void videoFrame("copy"),
      },
      {
        id: "view-frame",
        icon: <Image size={16} />,
        label: t("查看当前视频帧"),
        disabled: !frameReady || failed,
        run: () => void videoFrame("view"),
      },
    ] : []),
    ...(openWindow
      ? [
          {
            id: "window",
            icon: <ExternalLink size={16} />,
            label: t("打开新窗口播放"),
            disabled: loading || tracks.switchingAudio,
            separator: true,
            run: () => void popOut(),
          },
        ]
      : []),
    ...fileActions,
  ];
  const mediaProps = {
    ref: attach,
    src,
    preload: inline && !video ? "none" : "metadata",
    crossOrigin: "anonymous" as const,
    onLoadedMetadata: (event: React.SyntheticEvent<HTMLMediaElement>) => {
      const media = event.currentTarget;
      if (video && media.readyState < media.HAVE_CURRENT_DATA) media.preload = "auto";
      setReady(true);
      onMetadata?.(media);
    },
    onError: () => { if (!swapLifetime.current) fail(); },
  };
  return (
    <span
      ref={surface}
      className={`media-player${inline ? " preview-player" : ""}`}
      style={palette}
      role="group"
      aria-label={label}
      tabIndex={0}
      data-kind={kind}
      data-color-mode={gray ? "gray" : "auto"}
      data-failed={failed || undefined}
      data-loading={loading || buffering || undefined}
      data-controls-visible={visible}
      data-boost={boost || undefined}
      onPointerEnter={reveal}
      onPointerMove={reveal}
      onPointerDown={reveal}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") releaseHover(); }}
      onFocus={(event) => {
        if (event.target.closest(".media-playback-overlay") && event.target.matches(":focus-visible")) reveal();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) stopHold(false);
      }}
      onKeyDown={keyDown}
      onKeyUp={(event) => {
        if (holding.current?.key === event.key) {
          event.preventDefault();
          event.stopPropagation();
          stopHold(true);
        }
      }}
      onContextMenu={(event) => {
        if (
          (event.target as HTMLElement).closest(
            ".media-player-inspector,.editor-context-menu",
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        surface.current?.focus({ preventScroll: true });
        openMenu(event.clientX, event.clientY, false);
      }}
    >
      <span
        className="media-player-surface"
        onPointerDown={(event) => {
          if (event.button === 0 && !(event.target as Element).closest(".media-lyrics"))
            surface.current?.focus({ preventScroll: true });
        }}
        onClick={(event) => {
          clearTimeout(clickTimer.current);
          if (event.detail === 1)
            clickTimer.current = setTimeout(() => void toggle(), clickDelay);
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          clearTimeout(clickTimer.current);
          toggleFullscreen();
        }}
      >
        {video ? (
          <>
            <video
              {...mediaProps}
              playsInline
              style={{
                filter,
                "--media-subtitle-size": tracks.subtitleSize ? tracks.subtitleSize + "px" : undefined,
              } as CSSProperties}
              onLoadedData={(event) => {
                event.currentTarget.preload = "metadata";
                setFrameReady(true);
              }}
            />
            {!frameReady && <span className="media-video-caption" aria-hidden="true"><Video size={16} /><span>{label}</span></span>}
            {!failed && <span className="media-video-play" aria-hidden="true">
              {loading || buffering ? <LoaderCircle size={26} /> : <Play size={28} fill="currentColor" />}
            </span>}
          </>
        ) : (
          <>
            <audio {...mediaProps} hidden />
            {lyricsEnabled
              ? <span className="media-music" data-lyrics={tracks.lyricsVisible && !!tracks.lyrics.length}>
                {cover && !gray && <img className="media-ambient-cover" crossOrigin="anonymous" src={coverUrl} alt="" aria-hidden="true" />}
                <span className="media-music-album">
                  <span className="media-music-cover" data-artwork={!!cover}>
                    <span aria-hidden="true" className="media-record" />
                    {coverImage}
                  </span>
                  {trackInfo}
                </span>
                {tracks.lyricsVisible && tracks.lyrics.length > 0 &&
                  <MediaLyrics lines={tracks.lyrics} player={element} size={tracks.lyricsSize} />}
              </span>
              : <span className="media-audio-art" aria-hidden="true">
              {cover ? <img src={coverUrl} crossOrigin="anonymous" alt="" /> : <span className="media-record" />}
              {trackInfo}
            </span>}
          </>
        )}
      </span>
      <span className="media-playback-overlay">
        {!video && inline && <span className="media-track" aria-hidden="true">
          <span className="media-audio-thumb">{!cover && <span className="media-record" />}{coverImage}</span>
          {trackInfo}
        </span>}
        <MediaPlaybackBar
          popupStyle={fullscreen ? undefined : palette}
          loading={loading}
          player={element}
          ready={ready && !failed}
          canPlay={!loading && !failed}
          filter={filter}
          fullscreen={fullscreen}
          onTogglePlayback={() => void toggle()}
          onToggleFullscreen={toggleFullscreen}
          onSkip={skip}
          repeat={repeat}
        >
          {(video || lyricsEnabled) && (
            <button type="button" className="icon-button media-track-tool"
              title={video ? t("字幕与音轨") : t("歌词")}
              aria-label={video ? t("字幕与音轨") : t("歌词")}
              aria-pressed={panel === trackPanel}
              onClick={() => panel === trackPanel ? closePanel() : openTrackPanel(trackPanel)}>
              {video ? <Captions size={19} /> : <MicVocal size={17} />}
            </button>
          )}
          {openWindow && <button type="button" className="icon-button media-pop-out"
            title={t("打开新窗口播放")} aria-label={t("打开新窗口播放")}
            disabled={loading || tracks.switchingAudio} onClick={() => void popOut()}>
            <ExternalLink size={16} />
          </button>}
          {children && <span className="media-file-tools">{children}</span>}
          <button
            type="button"
            className="icon-button"
            aria-label={t("媒体播放菜单")}
            title={t("媒体播放菜单")}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              openMenu(box.left, box.bottom, event.detail === 0);
            }}
          >
            <Ellipsis size={18} />
          </button>
        </MediaPlaybackBar>
      </span>
      {!boost && (feedback || buffering) && <span className="media-speed-indicator" role="status">
        {buffering ? t("正在缓冲…") : feedback}
      </span>}
      {boost && (
        <span className="media-speed-indicator" role="status">
          <AudioLines size={14} aria-hidden="true" />{t("2 倍速播放")}
        </span>
      )}
      {failed && !onFailure && <CurrentMessage level="error" link={t("无法播放")} source={label}
        text={t("无法播放：资源可能缺失、损坏，或使用了不支持的格式或编解码器。")} />}
      {(panel === "tracks" || panel === "lyrics") && (
        <MediaTrackPanel tracks={tracks} lyrics={panel === "lyrics"} onClose={closePanel} />
      )}
      {panel && panel !== "tracks" && panel !== "lyrics" && (
        <MediaPlayerSettings
          panel={panel}
          player={element}
          info={tracks.info}
          video={video}
          colors={colors}
          effects={effects}
          onColor={setColors}
          onEffects={changeEffects}
          onClose={closePanel}
        />
      )}
      {menu && (
        <EditorMenu
          {...menu}
          style={fullscreen ? undefined : palette}
          container={
            fullscreen ? (document.fullscreenElement ?? undefined) : undefined
          }
          ariaLabel={t("媒体播放菜单")}
          className="media-playback-popover"
          focusFirst={menu.keyboard}
          onClose={closeMenu}
          items={items}
        />
      )}
    </span>
  );
}
