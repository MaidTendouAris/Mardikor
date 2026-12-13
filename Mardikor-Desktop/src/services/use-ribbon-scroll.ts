import { useEffect, useRef } from "react";

export function useRibbonScroll() {
  const ribbonScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ribbon = ribbonScroll.current;
    if (!ribbon) return;
    const scroll = (event: WheelEvent) => {
      if (
        event.deltaX ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        ribbon.scrollWidth <= ribbon.clientWidth
      )
        return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ribbon.clientWidth : 1;
      ribbon.scrollLeft += event.deltaY * scale;
    };
    ribbon.addEventListener("wheel", scroll, { passive: false });
    return () => ribbon.removeEventListener("wheel", scroll);
  }, []);
  return ribbonScroll;
}
