export function sourceFrameRate(value?: string) {
  const [numerator, denominator] = (value ?? "").split("/").map(Number);
  const fps = numerator / denominator;
  return Number.isFinite(fps) && fps > 0 ? fps : undefined;
}

export function bufferStats(ranges: TimeRanges, position: number, duration: number) {
  let total = 0;
  let ahead = 0;
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    total += end - start;
    if (start <= position && position < end) ahead = end - position;
  }
  return {
    ahead,
    percent: Number.isFinite(duration) && duration > 0 ? Math.min(100, Math.round(total * 100 / duration)) : undefined,
  };
}

type FrameSample = Pick<VideoPlaybackQuality, "totalVideoFrames" | "droppedVideoFrames" | "creationTime">;

// Playback quality includes dropped frames. Only count presented frames here.
export function presentedFps(previous: FrameSample, current: FrameSample) {
  const elapsed = current.creationTime - previous.creationTime;
  const total = current.totalVideoFrames - previous.totalVideoFrames;
  const dropped = current.droppedVideoFrames - previous.droppedVideoFrames;
  if (elapsed <= 0 || dropped < 0 || dropped > total) return;
  return (total - dropped) * 1000 / elapsed;
}
