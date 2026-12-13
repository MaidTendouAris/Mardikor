import { useEffect } from "react";
import { t } from "../../shared/i18n";
import type { MediaViewerApi } from "../../shared/media-viewer";
import { seekTime, type PlaybackSnapshot, type RepeatRange } from "../../shared/playback";
import { notify } from "../services/messages";

// A viewer owns one media session. Inline players share the editor and must
// never compete to register handlers in that document.
export function useDesktopPlayback(
  player: HTMLMediaElement | null,
  viewer: MediaViewerApi | undefined,
  initial: PlaybackSnapshot | undefined,
  setRange: (range: RepeatRange | undefined) => void,
  setGray: (gray: boolean) => void,
) {
  useEffect(() => {
    if (!player || !viewer) return;
    const session = navigator.mediaSession;
    const play = () =>
      void player.play().catch((error) => {
        if (error.name !== "AbortError") notify(t("请点击播放按钮继续播放。"), "warning");
      });
    let pending = initial;
    const apply = () => {
      if (!pending || player.readyState < player.HAVE_METADATA) return;
      const state = pending;
      pending = undefined;
      player.volume = state.volume;
      player.muted = state.muted;
      player.defaultPlaybackRate = player.playbackRate = state.speed;
      player.loop = state.loop;
      setGray(!!state.gray);
      const range = state.range;
      setRange(range && (range.end ?? range.start) <= player.duration ? range : undefined);
      player.currentTime = seekTime(state.time, player.duration);
      if (state.playing) play();
      else player.pause();
    };
    const unsubscribe = viewer.onTransfer((state) => {
      pending = state;
      apply();
    });
    player.addEventListener("loadedmetadata", apply);
    apply();

    const seek = (time: number) => {
      if (Number.isFinite(player.duration)) player.currentTime = seekTime(time, player.duration);
    };
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", play],
      ["pause", () => player.pause()],
      [
        "stop",
        () => {
          player.pause();
          seek(0);
        },
      ],
      ["seekbackward", ({ seekOffset }) => seek(player.currentTime - (seekOffset ?? 10))],
      ["seekforward", ({ seekOffset }) => seek(player.currentTime + (seekOffset ?? 10))],
      [
        "seekto",
        ({ seekTime }) => {
          if (seekTime !== undefined) seek(seekTime);
        },
      ],
    ];
    const registered: MediaSessionAction[] = [];
    if (session)
      for (const [action, handler] of handlers) {
        try {
          session.setActionHandler(action, handler);
          registered.push(action);
        } catch {
          /* Available media keys vary by platform. */
        }
      }

    let lastReport = -Infinity;
    let lastFraction = -1;
    let lastPlaying = false;
    const report = (event?: Event) => {
      const now = performance.now();
      if (event?.type === "timeupdate" && now - lastReport < 1000) return;
      lastReport = now;
      const { duration, currentTime, playbackRate, ended, paused, error } = player;
      const playing = !paused && !ended && !error;
      const finite = Number.isFinite(duration) && duration > 0;
      const position = seekTime(currentTime, duration);
      const fraction = finite && !ended && !error && position > 0 ? position / duration : -1;
      if (playing !== lastPlaying || fraction !== lastFraction) {
        void viewer.progress(fraction, playing).catch(() => {});
        lastPlaying = playing;
        lastFraction = fraction;
      }
      if (session) {
        session.playbackState = ended || error ? "none" : playing ? "playing" : "paused";
        if (finite && playbackRate > 0) session.setPositionState({ duration, position, playbackRate });
        else session.setPositionState();
      }
    };
    const events = [
      "play",
      "pause",
      "timeupdate",
      "seeked",
      "ratechange",
      "ended",
      "error",
      "emptied",
      "durationchange",
    ];
    for (const event of events) player.addEventListener(event, report);
    report();
    return () => {
      unsubscribe();
      player.removeEventListener("loadedmetadata", apply);
      for (const event of events) player.removeEventListener(event, report);
      for (const action of registered) session.setActionHandler(action, null);
      if (session) {
        session.playbackState = "none";
        session.setPositionState();
      }
      void viewer.progress(-1, false).catch(() => {});
    };
  }, [player, viewer, initial, setRange, setGray]);
}
