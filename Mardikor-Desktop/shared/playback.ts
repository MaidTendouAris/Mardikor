export interface PlaybackSnapshot {
  time: number;
  volume: number;
  speed: number;
  muted: boolean;
  loop: boolean;
  playing: boolean;
  range?: RepeatRange;
  gray?: boolean;
}

export function isPlaybackSnapshot(value: unknown): value is PlaybackSnapshot {
  if (!value || typeof value !== "object") return false;
  const { time, volume, speed, muted, loop, playing, range, gray } = value as PlaybackSnapshot;
  if (gray !== undefined && typeof gray !== "boolean") return false;
  if (
    range !== undefined &&
    (!range ||
      !Number.isFinite(range.start) ||
      range.start < 0 ||
      (range.end !== undefined &&
        (!Number.isFinite(range.end) || range.end - range.start < minimumRepeatLength || loop)))
  )
    return false;
  return (
    Number.isFinite(time) &&
    time >= 0 &&
    Number.isFinite(volume) &&
    volume >= 0 &&
    volume <= 1 &&
    Number.isFinite(speed) &&
    speed >= 0.25 &&
    speed <= 4 &&
    typeof muted === "boolean" &&
    typeof loop === "boolean" &&
    typeof playing === "boolean"
  );
}

export function seekTime(time: number, duration: number) {
  return Number.isFinite(time) && Number.isFinite(duration) ? Math.max(0, Math.min(time, duration)) : 0;
}

export type RepeatRange = { start: number; end?: number };
export const minimumRepeatLength = 0.25;

// The user can mark the end first, then seek back to mark the beginning.
export function markRepeat(current: RepeatRange | undefined, time: number): RepeatRange | undefined {
  if (!current) return { start: time };
  if (current.end !== undefined) return undefined;
  if (Math.abs(time - current.start) < minimumRepeatLength) return current;
  return { start: Math.min(time, current.start), end: Math.max(time, current.start) };
}
