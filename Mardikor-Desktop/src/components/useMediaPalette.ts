import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { dominantMediaTone, type MediaTone } from "../../shared/media-color";

const size = 32;
const interval = 2500;

export function useMediaPalette(
  surface: RefObject<HTMLElement | null>,
  source: HTMLImageElement | HTMLVideoElement | null,
  gray: boolean,
) {
  // Inline menus and speed selectors are portaled outside their player.
  const [inlineTone, setInlineTone] = useState<string>();
  useEffect(() => {
    const player = surface.current;
    if (!player || !source || gray) return;
    // Standalone windows also tint the title bar and portaled controls.
    // In documents, each embedded player owns only its own colors.
    const host = player.closest<HTMLElement>(".media-viewer-page");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const video = source instanceof HTMLVideoElement ? source : null;
    let previous: MediaTone | undefined;
    let lastSample = -Infinity;
    let neutralFrame = false;

    const clear = () => {
      previous = undefined;
      if (host) host.style.removeProperty("--media-tone");
      else setInlineTone(undefined);
      delete player.dataset.sampled;
    };
    const sample = (event?: Event) => {
      if (video && (video.seeking || !video.videoWidth || video.readyState < video.HAVE_CURRENT_DATA)) return;
      const periodic = event?.type === "timeupdate";
      const now = performance.now();
      if (periodic && (video?.paused || document.hidden || now - lastSample < interval)) return;
      lastSample = now;
      try {
        context.clearRect(0, 0, size, size);
        context.drawImage(source, 0, 0, size, size);
        const tone = dominantMediaTone(context.getImageData(0, 0, size, size).data);
        // Ignore a single fade to black during playback, but honor explicit seeks.
        if (!tone && periodic && !neutralFrame) {
          neutralFrame = true;
          return;
        }
        neutralFrame = false;
        if (!tone) return clear();
        if (previous && previous.every((channel, i) => Math.abs(channel - tone[i]) < 24)) return;
        previous = tone;
        const color = `rgb(${tone.join(" ")})`;
        if (host) host.style.setProperty("--media-tone", color);
        else setInlineTone(color);
        player.dataset.sampled = "true";
      } catch {
        // A missing or unreadable image must never interrupt playback.
        clear();
      }
    };
    // Chromium can fire loadeddata before the first frame reaches the compositor.
    // Sample again on presentation, even if the user leaves the video paused.
    let firstFrame: number | undefined;
    const sampleFirstFrame = () => {
      if (!video) return;
      if (firstFrame !== undefined) video.cancelVideoFrameCallback(firstFrame);
      firstFrame = video.requestVideoFrameCallback(() => {
        firstFrame = undefined;
        sample();
      });
    };
    if (video && video.readyState < video.HAVE_CURRENT_DATA) sampleFirstFrame();
    video?.addEventListener("loadstart", sampleFirstFrame);
    const events = ["loadeddata", "seeked", "timeupdate"];
    for (const name of events) video?.addEventListener(name, sample);
    video?.addEventListener("emptied", clear);
    sample();
    return () => {
      if (firstFrame !== undefined) video?.cancelVideoFrameCallback(firstFrame);
      video?.removeEventListener("loadstart", sampleFirstFrame);
      for (const name of events) video?.removeEventListener(name, sample);
      video?.removeEventListener("emptied", clear);
      clear();
    };
  }, [surface, source, gray]);
  return inlineTone && !gray ? { "--media-tone": inlineTone } as CSSProperties : undefined;
}
