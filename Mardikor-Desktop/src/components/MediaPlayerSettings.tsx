import { X } from "lucide-react";
import { t } from "../../shared/i18n";
import type { MediaTrackList } from "../../shared/media-viewer";
import { MediaStatistics } from "./MediaStatistics";

export const defaultColors = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
};
export const defaultEffects = { bass: 0, middle: 0, treble: 0, balance: 0 };
export type MediaColors = typeof defaultColors;
export type MediaEffects = typeof defaultEffects;
export type MediaPanel = "color" | "audio" | "statistics";

export function createAudioGraph(player: HTMLMediaElement) {
  const context = new AudioContext();
  try {
    const bass = context.createBiquadFilter();
    bass.type = "lowshelf";
    bass.frequency.value = 120;
    const middle = context.createBiquadFilter();
    middle.type = "peaking";
    middle.frequency.value = 1000;
    const treble = context.createBiquadFilter();
    treble.type = "highshelf";
    treble.frequency.value = 4500;
    const balance = context.createStereoPanner();
    context
      .createMediaElementSource(player)
      .connect(bass)
      .connect(middle)
      .connect(treble)
      .connect(balance)
      .connect(context.destination);
    return { context, bass, middle, treble, balance };
  } catch (error) {
    void context.close().catch(() => {});
    throw error;
  }
}

export function setAudioEffects(
  graph: ReturnType<typeof createAudioGraph>,
  effects: MediaEffects,
) {
  const time = graph.context.currentTime;
  for (const band of ["bass", "middle", "treble"] as const)
    graph[band].gain.setTargetAtTime(effects[band], time, 0.02);
  graph.balance.pan.setTargetAtTime(effects.balance / 100, time, 0.02);
  return graph.context.state === "suspended"
    ? graph.context.resume()
    : Promise.resolve();
}

function Presets<T extends MediaEffects | MediaColors>({ label, current, choices, apply }: {
  label: string;
  current: T;
  choices: [string, T][];
  apply: (choice: T) => void;
}) {
  return <div className="media-presets" role="group" aria-label={label}>
    {choices.map(([name, choice]) => (
      <button key={name} type="button" className="button small"
        aria-pressed={Object.keys(choice).every(key => choice[key as keyof T] === current[key as keyof T])}
        onClick={() => apply(choice)}>{name}</button>
    ))}
  </div>;
}

export function MediaPlayerSettings({
  panel,
  player,
  info,
  video,
  colors,
  effects,
  onColor,
  onEffects,
  onClose,
}: {
  panel: MediaPanel;
  player: HTMLMediaElement | null;
  info?: MediaTrackList;
  video: boolean;
  colors: MediaColors;
  effects: MediaEffects;
  onColor: (colors: MediaColors) => void;
  onEffects: (effects: MediaEffects) => void;
  onClose: () => void;
}) {
  const title =
    panel === "color"
      ? t("视频色彩调整")
      : panel === "audio"
        ? video
          ? t("视频音效调节")
          : t("音频音效调节")
        : video
          ? t("视频统计信息")
          : t("音频统计信息");
  const field = (
    label: string,
    value: number,
    min: number,
    max: number,
    unit: string,
    onChange: (value: number) => void,
  ) => (
    <label key={label}>
      <span>{label}</span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
      <output>
        {value}
        {unit}
      </output>
    </label>
  );
  const closeButton = (
    <button type="button" className="icon-button" aria-label={t("关闭对话框")} onClick={onClose} autoFocus>
      <X size={16} />
    </button>
  );
  if (panel === "statistics") return player && (
    <MediaStatistics player={player} info={info} title={title} closeButton={closeButton} />
  );
  return (
    <div className="media-player-inspector" data-panel={panel} role="dialog" aria-label={title}>
      <header>
        <strong>{title}</strong>
        {closeButton}
      </header>
      {panel === "color" && (
        <>
          <Presets label={t("画面预设")} current={colors} apply={onColor} choices={[
            [t("明亮"), { brightness: 120, contrast: 105, saturation: 100 }],
            [t("鲜艳"), { brightness: 103, contrast: 112, saturation: 130 }],
            [t("柔和"), { brightness: 98, contrast: 90, saturation: 85 }],
          ]} />
          {field(t("亮度"), colors.brightness, 25, 200, "%", (brightness) =>
            onColor({ ...colors, brightness }),
          )}
          {field(t("对比度"), colors.contrast, 25, 200, "%", (contrast) =>
            onColor({ ...colors, contrast }),
          )}
          {field(t("饱和度"), colors.saturation, 0, 200, "%", (saturation) =>
            onColor({ ...colors, saturation }),
          )}
          <button
            className="button small"
            type="button"
            onClick={() => onColor(defaultColors)}
          >
            {t("重置")}
          </button>
        </>
      )}
      {panel === "audio" && (
        <>
          <Presets label={t("音效预设")} current={effects} apply={onEffects} choices={[
            [t("人声"), { ...effects, bass: -3, middle: 4, treble: 1 }],
            [t("低音增强"), { ...effects, bass: 5, middle: 0, treble: 0 }],
            [t("清晰"), { ...effects, bass: -1, middle: 1, treble: 4 }],
          ]} />
          {field(t("低音"), effects.bass, -12, 12, " dB", (bass) =>
            onEffects({ ...effects, bass }),
          )}
          {field(t("中音"), effects.middle, -12, 12, " dB", (middle) =>
            onEffects({ ...effects, middle }),
          )}
          {field(t("高音"), effects.treble, -12, 12, " dB", (treble) =>
            onEffects({ ...effects, treble }),
          )}
          {field(
            t("左右声道平衡"),
            effects.balance,
            -100,
            100,
            "%",
            (balance) => onEffects({ ...effects, balance }),
          )}
          <button
            className="button small"
            type="button"
            onClick={() => onEffects(defaultEffects)}
          >
            {t("重置")}
          </button>
        </>
      )}
    </div>
  );
}
