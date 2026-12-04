import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Play } from "lucide-react";
import { t } from "../../shared/i18n";
import type { LyricLine } from "../../shared/media-text";
import { formatPlaybackTime } from "../../shared/media-viewer";

function lyricIndex(lines: LyricLine[], time: number) {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((lines[middle].time ?? Infinity) <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function centerLyric(view: HTMLElement, smooth: boolean) {
  const row = view.querySelector<HTMLElement>("[aria-current=true]") ?? view.firstElementChild;
  if (!(row instanceof HTMLElement)) return;
  const top = row.offsetTop + (row.offsetHeight - view.clientHeight) / 2;
  if (Math.abs(view.scrollTop - top) < 1) return;
  const animate = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  view.scrollTo({ top, behavior: animate ? "smooth" : "instant" });
}

export function MediaLyrics({
  lines, player, size,
}: {
  lines: LyricLine[];
  player: HTMLMediaElement | null;
  size: number | undefined;
}) {
  const view = useRef<HTMLSpanElement>(null);
  const followTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [active, setActive] = useState(-1);
  const [seekable, setSeekable] = useState(false);
  const timed = lines[0]?.time !== undefined;

  useEffect(() => {
    if (!player || !timed) return;
    const update = () => setActive(lyricIndex(lines, player.currentTime));
    const updateDuration = () => setSeekable(Number.isFinite(player.duration) && player.duration > 0);
    update();
    updateDuration();
    player.addEventListener("timeupdate", update);
    player.addEventListener("seeking", update);
    player.addEventListener("durationchange", updateDuration);
    return () => {
      player.removeEventListener("timeupdate", update);
      player.removeEventListener("seeking", update);
      player.removeEventListener("durationchange", updateDuration);
    };
  }, [player, lines, timed]);

  useLayoutEffect(() => {
    const area = view.current;
    const first = area?.firstElementChild;
    const last = area?.lastElementChild;
    if (!area || !timed || !(first instanceof HTMLElement) || !(last instanceof HTMLElement)) return;
    const layout = () => {
      area.style.paddingBlockStart = Math.max(0, (area.clientHeight - first.offsetHeight) / 2) + "px";
      area.style.paddingBlockEnd = Math.max(0, (area.clientHeight - last.offsetHeight) / 2) + "px";
      if (!followTimer.current) centerLyric(area, false);
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(area, { box: "border-box" });
    observer.observe(first);
    observer.observe(last);
    return () => observer.disconnect();
  }, [lines, timed]);

  useLayoutEffect(() => {
    if (timed && view.current && !followTimer.current) centerLyric(view.current, true);
  }, [active, timed, size]);

  useEffect(() => () => clearTimeout(followTimer.current), []);

  function pauseFollowing() {
    if (!timed) return;
    const area = view.current;
    if (!followTimer.current && area) area.scrollTo({ top: area.scrollTop, behavior: "instant" });
    clearTimeout(followTimer.current);
    followTimer.current = setTimeout(() => {
      if (area?.contains(document.activeElement) && document.activeElement?.matches("button:focus-visible")) {
        pauseFollowing();
        return;
      }
      followTimer.current = undefined;
      if (area) centerLyric(area, true);
    }, 4500);
  }

  function seek(time: number) {
    if (!player || !Number.isFinite(player.duration)) return;
    clearTimeout(followTimer.current);
    followTimer.current = undefined;
    const target = Math.min(time, player.duration);
    player.currentTime = target;
    const index = lyricIndex(lines, target);
    if (index === active && view.current) centerLyric(view.current, true);
    else setActive(index);
  }

  return <span
    className="media-lyrics"
    aria-label={t("歌词")}
    role="region"
    style={{ "--lyrics-size": size ? size + "px" : undefined } as CSSProperties}
    onClick={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
    onWheel={pauseFollowing}
    onPointerDown={pauseFollowing}
    onKeyDown={(event) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) {
        event.stopPropagation();
        pauseFollowing();
      }
    }}
  >
    <span ref={view} className="media-lyrics-scroll" data-timed={timed} tabIndex={0}>
      {lines.map((line, index) => (
        <span className="media-lyric-line" aria-current={index === active ? true : undefined} key={index}>
          <span className="media-lyric-text">{line.text}</span>
          {line.time !== undefined && seekable && <button type="button" className="media-lyric-seek"
            aria-label={t("跳转至 {0}", formatPlaybackTime(line.time))}
            title={t("跳转至 {0}", formatPlaybackTime(line.time))}
            onFocus={pauseFollowing}
            onClick={() => seek(line.time!)}>
            <span>{formatPlaybackTime(line.time)}</span><Play size={13} fill="currentColor" aria-hidden="true" />
          </button>}
        </span>
      ))}
    </span>
  </span>;
}
