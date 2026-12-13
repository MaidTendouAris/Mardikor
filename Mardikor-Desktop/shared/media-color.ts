export type MediaTone = readonly [number, number, number];

// Group similar hues before averaging so a multicolored scene doesn't turn brown.
export function dominantMediaTone(pixels: Uint8ClampedArray): MediaTone | undefined {
  const buckets = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, weight: 0 }));
  let visible = 0;
  let colorful = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    visible++;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    if (chroma < 24 || max < 45 || min > 220) continue;
    colorful++;
    const hue = max === r ? (g - b) / chroma
      : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
    const bucket = buckets[(Math.round(hue * 2) + 12) % 12];
    const weight = Math.sqrt(chroma);
    bucket.r += r * weight;
    bucket.g += g * weight;
    bucket.b += b * weight;
    bucket.weight += weight;
  }
  // A tiny logo or isolated compression noise shouldn't tint a grayscale frame.
  if (!colorful || colorful < visible * 0.03) return;
  const { r, g, b, weight } = buckets.reduce((a, b) => a.weight >= b.weight ? a : b);
  return [Math.round(r / weight), Math.round(g / weight), Math.round(b / weight)];
}
