import { useEffect, useRef, useState } from "react";

export function VideoFramePreview({
  src,
  seconds,
  filter,
}: {
  src: string;
  seconds: number;
  filter: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const seek = useRef<((time: number) => void) | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    const video = document.createElement("video");
    video.muted = true;
    video.crossOrigin = "anonymous";
    video.preload = "metadata";
    let requested = -1;
    let displayed = -1;
    let nextFrame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      const output = canvas.current;
      if (!output || !video.videoWidth || video.readyState < 2) return;
      const scale = Math.min(180 / video.videoWidth, 135 / video.videoHeight);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      if (output.width !== width || output.height !== height) {
        output.width = width;
        output.height = height;
      }
      output
        .getContext("2d")
        ?.drawImage(video, 0, 0, output.width, output.height);
      displayed = video.currentTime;
      setReady(true);
    };
    const update = () => {
      clearTimeout(timer);
      if (video.seeking || !Number.isFinite(video.duration) || requested < 0)
        return;
      const target = Math.min(requested, Math.max(0, video.duration - 0.04));
      if (Math.abs(video.currentTime - target) >= 0.015) {
        const now = performance.now();
        if (now < nextFrame) {
          timer = setTimeout(update, nextFrame - now);
          return;
        }
        nextFrame = now + 80;
        video.currentTime = target;
      } else if (displayed < 0) {
        if (video.readyState < video.HAVE_CURRENT_DATA) video.preload = "auto";
        else draw();
      }
    };
    const settled = () => {
      draw();
      update();
    };
    seek.current = (time) => {
      requested = time;
      update();
    };
    video.addEventListener("loadedmetadata", update);
    video.addEventListener("loadeddata", settled);
    video.addEventListener("seeked", settled);
    // A quick pass over the timeline should not open a second decoder.
    const start = setTimeout(() => { video.src = src; }, 90);
    return () => {
      clearTimeout(start);
      clearTimeout(timer);
      seek.current = null;
      video.removeEventListener("loadedmetadata", update);
      video.removeEventListener("loadeddata", settled);
      video.removeEventListener("seeked", settled);
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);
  useEffect(() => {
    // update() keeps at most one seek in flight and coalesces newer requests.
    seek.current?.(seconds);
  }, [src, seconds]);
  return (
    <canvas
      ref={canvas}
      hidden={!ready}
      style={{ filter }}
      aria-hidden="true"
    />
  );
}
