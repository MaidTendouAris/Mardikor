// The worker is untrusted. Both ends filter data and the frame assigns individual DOM properties.
const properties = new Set([
  "display",
  "flex",
  "flexBasis",
  "flexDirection",
  "flexFlow",
  "flexGrow",
  "flexShrink",
  "flexWrap",
  "alignItems",
  "alignContent",
  "alignSelf",
  "justifyContent",
  "justifyItems",
  "justifySelf",
  "order",
  "grid",
  "gridArea",
  "gridAutoColumns",
  "gridAutoFlow",
  "gridAutoRows",
  "gridColumn",
  "gridColumnStart",
  "gridColumnEnd",
  "gridRow",
  "gridRowStart",
  "gridRowEnd",
  "gridTemplate",
  "gridTemplateColumns",
  "gridTemplateRows",
  "gap",
  "rowGap",
  "columnGap",
  "gridGap",
  "gridColumnGap",
  "gridRowGap",
  "width",
  "minWidth",
  "maxWidth",
  "height",
  "minHeight",
  "maxHeight",
  "boxSizing",
  "aspectRatio",
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomLeftRadius",
  "borderBottomRightRadius",
  "color",
  "backgroundColor",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "textDecoration",
  "whiteSpace",
  "overflowWrap",
  "verticalAlign",
  "opacity",
]);
for (const side of [
  "",
  "Top",
  "Bottom",
  "Left",
  "Right",
  "Inline",
  "Block",
  "InlineStart",
  "InlineEnd",
  "BlockStart",
  "BlockEnd",
]) {
  properties.add("padding" + side);
  properties.add("margin" + side);
  for (const suffix of ["", "Width", "Color", "Style"]) properties.add("border" + side + suffix);
}
const unitless = new Set([
  "flex",
  "flexGrow",
  "flexShrink",
  "order",
  "gridRow",
  "gridColumn",
  "gridRowStart",
  "gridRowEnd",
  "gridColumnStart",
  "gridColumnEnd",
  "opacity",
  "lineHeight",
  "fontWeight",
  "aspectRatio",
]);

// No CSS escapes, comments, strings, URLs, custom properties or arbitrary functions.
function safeValue(value: string) {
  return (
    value.length <= 512 &&
    /^[a-zA-Z0-9 %,#+./()*-]+$/.test(value) &&
    !/url\s*\(|expression|javascript|\/\*/i.test(value) &&
    !value
      .replace(/\b(?:rgba?|hsla?|calc|min|max|clamp|repeat|minmax|fit-content)\(/gi, "")
      .includes("(")
  );
}
export function safeStyle(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!properties.has(key)) continue;
    const text =
      typeof value === "number" && Number.isFinite(value)
        ? String(value) + (value && !unitless.has(key) ? "px" : "")
        : typeof value === "string"
          ? value.trim()
          : "";
    if (key === "textAlign" && !/^(left|right|center|start|end)$/.test(text)) continue;
    if (safeValue(text)) result[key] = text;
  }
  return result;
}

export const svgTags = new Set(
  "svg g path circle ellipse rect line polyline polygon text tspan title".split(" "),
);
const svgAttributes = new Set([
  "viewBox",
  "preserveAspectRatio",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "dx",
  "dy",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "pathLength",
  "fill",
  "stroke",
  "color",
  "opacity",
  "fill-rule",
  "fill-opacity",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "vector-effect",
  "text-anchor",
  "transform",
  "dominant-baseline",
  "font-size",
  "font-weight",
  "role",
  "aria-label",
  "aria-hidden",
]);
export function svgAttrs(input: Record<string, unknown>) {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const name = svgAttributes.has(key) ? key : key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
    if (!svgAttributes.has(name) || !(typeof value === "string" || typeof value === "number")) continue;
    const text = String(value);
    if (
      name === "aria-label"
        ? text.length <= 256
        : name === "d" || name === "points"
          ? text.length <= 65536 && /^[MmZzLlHhVvCcSsQqTtAaEe\d ,.+-]+$/.test(text)
          : name === "transform"
            ? text.length <= 512 &&
              /^[\d ,.+-]*(?:(?:rotate|translate|scale|matrix|skewX|skewY)\([\d ,.+-]+\) *)+$/.test(text)
            : safeValue(text)
    )
      result[name] = text;
  }
  return result;
}
