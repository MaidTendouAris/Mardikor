import { enhanceDiagrams } from "./preview-diagrams";

export function enhancePreviewContent(root: ParentNode) {
  const stopDiagrams = enhanceDiagrams(root);
  const formulas = [...root.querySelectorAll(".katex > math, .katex > .katex-html")].map((formula) => ({
    formula,
    wrapper: formula.parentElement!,
  }));
  if (!formulas.length) return stopDiagrams;

  const layout = () => {
    const sizes = formulas.map(({ formula, wrapper }) => ({
      wrapper,
      // MathML ink can extend below the box used for its baseline.
      extra: Math.max(0, formula.scrollHeight - formula.clientHeight),
      overwide: formula.getBoundingClientRect().width > wrapper.getBoundingClientRect().width + 0.5,
    }));
    for (const { wrapper, extra, overwide } of sizes) {
      const padding = extra ? extra + "px" : "";
      if (wrapper.style.paddingBlockEnd !== padding) wrapper.style.paddingBlockEnd = padding;
      wrapper.toggleAttribute("data-scroll-math", overwide);
    }
  };
  const resize = new ResizeObserver(layout);
  for (const { formula, wrapper } of formulas) {
    resize.observe(formula);
    resize.observe(wrapper);
  }
  layout();
  return () => {
    resize.disconnect();
    stopDiagrams();
  };
}
