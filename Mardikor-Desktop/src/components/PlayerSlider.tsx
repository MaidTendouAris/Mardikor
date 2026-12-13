import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

export function PlayerSlider({
  label,
  value,
  valueText,
  max,
  step,
  disabled = false,
  onChange,
  onScrub,
  onHover,
  children,
}: {
  label: string;
  value: number;
  valueText: string;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  onScrub?: (value: number | null) => void;
  onHover?: (fraction: number | null) => void;
  children?: ReactNode;
}) {
  const track = useRef<HTMLSpanElement>(null);
  const [dragging, setDragging] = useState(false);

  function rounded(value: number) {
    return value >= max ? max : Math.max(0, Math.min(max, Math.round(value / step) * step));
  }

  function pointerFraction(event: PointerEvent<HTMLSpanElement>) {
    const bounds = track.current?.getBoundingClientRect();
    if (bounds?.width)
      return Math.max(
        0,
        Math.min(1, (event.clientX - bounds.left) / bounds.width),
      );
  }

  function adjustWithKeyboard(event: KeyboardEvent<HTMLSpanElement>) {
    if (disabled) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        next = value + step;
        break;
      case "ArrowLeft":
      case "ArrowDown":
        next = value - step;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = max;
        break;
      case "PageUp":
        next = value + max / 10;
        break;
      case "PageDown":
        next = value - max / 10;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(rounded(next));
  }

  return (
    <span
      className="player-slider"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-dragging={dragging || undefined}
      onKeyDown={adjustWithKeyboard}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        const fraction = pointerFraction(event);
        if (fraction !== undefined) (onScrub ?? onChange)(rounded(fraction * max));
      }}
      onPointerMove={(event) => {
        if (disabled) return;
        const fraction = pointerFraction(event);
        if (fraction !== undefined && event.currentTarget.hasPointerCapture(event.pointerId))
          (onScrub ?? onChange)(rounded(fraction * max));
        if (event.pointerType !== "touch") onHover?.(fraction ?? null);
      }}
      onPointerUp={(event) => {
        if (disabled || !onScrub || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const fraction = pointerFraction(event);
        if (fraction !== undefined) onChange(rounded(fraction * max));
      }}
      onPointerLeave={() => onHover?.(null)}
      onLostPointerCapture={() => {
        setDragging(false);
        onScrub?.(null);
      }}
    >
      <span
        ref={track}
        className="player-slider-track"
        style={
          { "--slider-position": `${(value / max) * 100}%` } as CSSProperties
        }
        aria-hidden="true"
      >{children}</span>
    </span>
  );
}
