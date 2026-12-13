import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import { formatPlaybackTime } from "../../shared/media-viewer";
import { markRepeat, type RepeatRange } from "../../shared/playback";

function markTime(time: number) {
  const tenths = Math.round(time * 10);
  return formatPlaybackTime(tenths / 10) + "." + (tenths % 10);
}

export function useRepeatRange(player: HTMLMediaElement | null, hint: (text: string) => void) {
  const [range, setRange] = useState<RepeatRange>();
  const label = !range
    ? t("设置复读起点 A")
    : range.end === undefined
      ? t("设置复读终点 B")
      : t("取消 A–B 复读");

  function mark() {
    if (!player || !Number.isFinite(player.duration)) return;
    const next = markRepeat(range, player.currentTime);
    if (next === range) {
      hint(t("复读区间至少需要 0.25 秒。"));
      return;
    }
    if (next?.end !== undefined) {
      player.loop = false;
      player.currentTime = next.start;
      hint(`A ${markTime(next.start)}  –  B ${markTime(next.end)}`);
    } else hint(next ? `A  ${markTime(next.start)}` : t("已取消复读"));
    setRange(next);
  }

  useEffect(() => {
    if (!player || !range || range.end === undefined) return;
    const { start, end } = range;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Schedule against the media clock, with timeupdate as a fallback for
    // throttled windows. Do not force the user back after seeking away.
    const schedule = () => {
      clearTimeout(timer);
      if (player.paused || player.seeking || player.readyState < player.HAVE_FUTURE_DATA) return;
      const remaining = end - player.currentTime;
      if (remaining <= 0) player.currentTime = start;
      else timer = setTimeout(schedule, Math.max(12, (remaining * 1000) / player.playbackRate));
    };
    const seek = () => {
      clearTimeout(timer);
      if (player.currentTime < start - 0.01 || player.currentTime > end + 0.01) setRange(undefined);
    };
    const restart = () => {
      player.currentTime = start;
      void player.play().catch(() => {});
    };
    const events = ["playing", "pause", "seeked", "ratechange", "timeupdate"];
    for (const name of events) player.addEventListener(name, schedule);
    player.addEventListener("seeking", seek);
    player.addEventListener("ended", restart);
    schedule();
    return () => {
      clearTimeout(timer);
      for (const name of events) player.removeEventListener(name, schedule);
      player.removeEventListener("seeking", seek);
      player.removeEventListener("ended", restart);
    };
  }, [player, range]);
  return { range, label, mark, setRange, clear: () => setRange(undefined) };
}
