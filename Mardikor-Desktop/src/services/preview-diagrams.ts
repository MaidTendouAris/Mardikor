export function enhanceDiagrams(root: ParentNode) {
  const sources = Array.from(
    root.querySelectorAll<HTMLElement>("[data-mdk-mermaid]"),
  );
  let live = true;
  if (sources.length)
    void import("./mermaid-renderer").then(async ({ renderDiagram }) => {
      for (const block of sources) {
        if (!live || !block.isConnected) continue;
        try {
          const { svg, alt } = await renderDiagram(block.textContent ?? "");
          if (!live || !block.isConnected) continue;
          const figure = document.createElement("figure");
          figure.className = "mdk-mermaid-figure";
          const image = document.createElement("img");
          image.src =
            "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
          image.alt = alt;
          const detail = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = "Mermaid 图源";
          block.replaceWith(figure);
          detail.append(summary, block);
          figure.append(image, detail);
        } catch (error) {
          if (!live) continue;
          const reason = document.createElement("small");
          reason.textContent = "Mermaid 图表无法呈现 · " + String(error);
          block.prepend(reason);
        }
      }
    });
  return () => {
    live = false;
  };
}
