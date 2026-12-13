import mermaid from "mermaid";

let nextDiagram = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  theme: "neutral",
  deterministicIds: true,
  flowchart: { htmlLabels: false, useMaxWidth: true },
  gantt: { fontSize: 14, sectionFontSize: 14 },
  maxTextSize: 20000,
  maxEdges: 300,
});

export async function renderDiagram(source: string) {
  const kind =
    /^\s*(?:%%[^\n]*\n\s*)*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|erDiagram|gantt|pie)\b/.exec(
      source,
    )?.[1];
  if (!kind || source.length > 20000)
    throw new Error("图种不受支持或图源超过 20,000 字符。");
  if (
    /%%\{|(?:^|;)\s*(?:click|link|links|callback)\b|@\{[^}]*\b(?:img|icon)\s*:|url\(\s*[^#]|@import/im.test(
      source,
    )
  )
    throw new Error("图源含配置指令、交互命令或外部图像。");
  const id = `mdk-diagram-${++nextDiagram}`;
  try {
    const { svg } = await mermaid.render(id, source);
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = doc.documentElement;
    if (
      root.localName !== "svg" ||
      doc.querySelector(
        "parsererror, script, foreignObject, image, iframe, object, embed, a, animation, animate, set",
      )
    )
      throw new Error("生成的图形含无法离线出版的内容。");
    for (const element of [root, ...root.querySelectorAll("*")]) {
      for (const attr of Array.from(element.attributes)) {
        if (
          /^on/i.test(attr.name) ||
          (/(?:^|:)(?:href|src)$/i.test(attr.name) &&
            !attr.value.startsWith("#"))
        )
          throw new Error("生成的图形含活动内容或外部引用。");
      }
    }
    for (const value of svg.matchAll(/url\(\s*['"]?([^)'"\s]+)|@import\b/gi))
      if (!value[1]?.startsWith("#"))
        throw new Error("生成的图形含外部样式引用。");
    const box = root.getAttribute("viewBox")?.split(/\s+/).map(Number);
    if (
      !box ||
      box.length !== 4 ||
      !box.every(Number.isFinite) ||
      box[2] <= 0 ||
      box[3] <= 0
    )
      throw new Error("生成的图形没有可见内容。");
    const alt =
      root.querySelector("title, desc")?.textContent?.trim() ||
      `${kind}\n${source}`;
    const width = Math.ceil(box[2]),
      height = Math.ceil(box[3]);
    root.setAttribute("width", String(width));
    root.setAttribute("height", String(height));
    root.removeAttribute("style");
    // The neutral ER theme can give an edge label the same fill as its box.
    for (const label of root.querySelectorAll(".edgeLabel text"))
      label.setAttribute("fill", "#171717");
    return {
      svg: new XMLSerializer().serializeToString(root),
      alt,
      width,
      height,
    };
  } finally {
    document.getElementById("d" + id)?.remove();
  }
}

// Static and interactive MDX share the same restricted renderer and image encoding.
export async function renderDiagramImage(source: string) {
  const { svg, alt, width, height } = await renderDiagram(source);
  return {
    url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg),
    alt,
    width,
    height,
  };
}
