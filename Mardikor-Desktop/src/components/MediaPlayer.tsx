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
import { AudioLines, Ellipsis, LoaderCircle, Play, Video } from "lucide-react";
import { t } from "../../shared/i18n";
import {
  defaultMediaVolume,
  type PlaybackKind,
  type VideoFrame,
  type VideoFrameAction,
} from "../../shared/media-viewer";
import { desktop, desktopErrorMessage } from "../services/desktop";
import { notify } from "../services/messages";
import { CurrentMessage } from "./MessageCenter";
import { EditorMenu } from "./EditorMenu";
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
      openWindow={() => desktop().openMedia(file, path, kind)}
      onVideoFrame={(action, frame, source) => desktop().videoFrame(source, action, frame)}
      trackTools={kind === "video" ? {
        tracks: (source) => desktop().playbackTracks(source),
        subtitle: (source, index) => desktop().playbackSubtitle(source, index),
        audioTrack: (source, index, current) => desktop().playbackAudioTrack(source, index, current),
      } : undefined}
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
  openWindow?: () => Promise<void>;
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
  const [coverReady, setCoverReady] = useState(false);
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
  const extension = fileName.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  const trackTitle = label === fileName && extension ? label.slice(0, -extension.length - 1) || label : label;
  const trackInfo = <span className="media-track-info">
    <strong title={label}>{trackTitle}</strong>
    <small>{fileName !== label ? fileName : extension?.toUpperCase() ?? t("音频")}</small>
  </span>;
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
  const tracks = useMediaTracks({
    player: element, label, tools: trackTools, prepare: prepareSource,
    original: () => lease.current ?? src, swap: swapSource, lyricsEnabled,
    videoEnabled: video, inspectVideo: video && ready,
  });

  function openTrackPanel(next: "tracks" | "lyrics") {
    setPanel(next);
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

  function reveal(event: PointerEvent<HTMLSpanElement>) {
    if (event.pointerType !== "mouse") return;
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
      media.currentTime = Math.min(
        media.duration,
        Math.max(0, media.currentTime + (hold.key === "ArrowLeft" ? -5 : 5)),
      );
    }
  }, []);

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
    if (event.key === "Escape" && (panel || fullscreen)) {
      event.preventDefault();
      event.stopPropagation();
      if (panel) closePanel();
      else if (fullscreen && document.fullscreenElement)
        void document.exitFullscreen().catch(() => {});
      return;
    }
    if (
      target.closest(
        "input,select,textarea,[contenteditable=true],[role=listbox],.media-player-inspector,.editor-context-menu",
      )
    )
      return;
    const media = player.current;
    if (!media) return;
    const key = event.key;
    if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
      const box = surface.current!.getBoundingClientRect();
      openMenu(box.left + box.width / 2, box.top + box.height / 2, true);
    } else if (key.toLowerCase() === "f") {
      if (!event.repeat) toggleFullscreen();
    } else if (key === " " && !target.closest("button")) {
      if (!event.repeat) void toggle();
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      const volume = media.muted ? 0 : Math.round(media.volume * 100);
      media.volume =
        Math.max(0, Math.min(100, volume + (key === "ArrowUp" ? 5 : -5))) / 100;
      media.muted = false;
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
    ...(video ? [{
      id: "tracks",
      label: t("字幕与音轨"),
      run: () => openTrackPanel("tracks"),
    }] : lyricsEnabled ? [{
      id: "lyrics",
      label: t("歌词"),
      run: () => openTrackPanel("lyrics"),
    }] : []),
    ...(video
      ? [
          {
            id: "color",
            label: t("视频色彩调整"),
            run: () => setPanel("color"),
          },
        ]
      : []),
    {
      id: "audio",
      label: video ? t("视频音效调节") : t("音频音效调节"),
      run: () => setPanel("audio"),
    },
    {
      id: "statistics",
      label: video ? t("视频统计信息") : t("音频统计信息"),
      run: () => setPanel("statistics"),
    },
    ...(video && onVideoFrame ? [
      {
        id: "copy-frame",
        label: t("复制当前视频帧"),
        disabled: !frameReady || failed,
        separator: true,
        run: () => void videoFrame("copy"),
      },
      {
        id: "view-frame",
        label: t("查看当前视频帧"),
        disabled: !frameReady || failed,
        run: () => void videoFrame("view"),
      },
    ] : []),
    ...(openWindow
      ? [
          {
            id: "window",
            label: t("打开新窗口播放"),
            separator: true,
            run: () => {
              void openWindow().catch((error) =>
                notify(desktopErrorMessage(error), "error", label),
              );
            },
          },
        ]
      : []),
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
      role="group"
      aria-label={label}
      tabIndex={0}
      data-kind={kind}
      data-failed={failed || undefined}
      data-loading={loading || undefined}
      data-controls-visible={visible}
      data-boost={boost || undefined}
      onPointerEnter={reveal}
      onPointerMove={reveal}
      onPointerDown={reveal}
      onPointerLeave={releaseHover}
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
              {loading ? <LoaderCircle size={26} /> : <Play size={30} fill="currentColor" />}
            </span>}
          </>
        ) : (
          <>
            <audio {...mediaProps} hidden />
            {lyricsEnabled
              ? <span className="media-music">
                <span className="media-music-album">
                  <span className="media-music-cover">
                    <span aria-hidden="true" className="media-record" />
                    {artwork && <img src={artwork} alt={t("音频封面")} hidden={!coverReady}
                      draggable={false} onLoad={() => setCoverReady(true)} onError={() => setCoverReady(false)} />}
                  </span>
                  {trackInfo}
                </span>
                {tracks.lyricsVisible && (tracks.lyrics.length
                  ? <MediaLyrics lines={tracks.lyrics} player={element} size={tracks.lyricsSize} />
                  : <span className="media-lyrics-empty">{tracks.loading
                    ? t("正在读取媒体轨道…") : t("没有可显示的歌词。")}</span>)}
              </span>
              : <span className="media-audio-art" aria-hidden="true">
              <span className="media-record" />
              {trackInfo}
            </span>}
          </>
        )}
      </span>
      <span className="media-playback-overlay">
        {!video && inline && <span className="media-track" aria-hidden="true">
          <span className="media-audio-thumb"><span className="media-record" /></span>
          {trackInfo}
        </span>}
        <MediaPlaybackBar
          loading={loading}
          player={element}
          ready={ready && !failed}
          canPlay={!loading && !failed}
          filter={filter}
          fullscreen={fullscreen}
          onTogglePlayback={() => void toggle()}
          onToggleFullscreen={toggleFullscreen}
        >
          {children}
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
