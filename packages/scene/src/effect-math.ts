import type { SceneEffect, SceneMask } from "@webcg/contracts";
import type { ImageRect } from "./images";

export function effectBounds(box: ImageRect, effect: SceneEffect): ImageRect {
  if (!effect.enabled) return box;
  const padding = 4 * effect.sigma;
  if (effect.type === "blur")
    return {
      x: box.x - padding,
      y: box.y - padding,
      width: box.width + 2 * padding,
      height: box.height + 2 * padding,
    };
  const left = Math.min(0, effect.offsetX - padding),
    top = Math.min(0, effect.offsetY - padding);
  return {
    x: box.x + left,
    y: box.y + top,
    width: box.width + Math.max(0, effect.offsetX + padding) - left,
    height: box.height + Math.max(0, effect.offsetY + padding) - top,
  };
}
export function featherAlpha(
  mask: Extract<SceneMask, { type: "rect" }>,
  x: number,
  y: number,
): number {
  const d = Math.min(
    x - mask.x,
    y - mask.y,
    mask.x + mask.width - x,
    mask.y + mask.height - y,
  );
  if (d < 0) return 0;
  return mask.feather === 0 ? 1 : Math.min(1, d / mask.feather);
}

// Three separable box convolutions approximate a Gaussian in O(pixels), independent
// of sigma. Small sigmas use the discrete Gaussian to avoid rounding to no blur.
function radii(sigma: number): number[] {
  let lower = Math.floor(Math.sqrt(4 * sigma * sigma + 1));
  if (lower % 2 === 0) lower--;
  const count = Math.round(
    (12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) /
      (-4 * lower - 4),
  );
  return Array.from(
    { length: 3 },
    (_, i) => ((i < count ? lower : lower + 2) - 1) / 2,
  );
}
function convolve(
  input: Float32Array,
  output: Float32Array,
  width: number,
  height: number,
  sigma: number,
  vertical: boolean,
  radius?: number,
) {
  const length = vertical ? height : width,
    lines = vertical ? width : height,
    stride = vertical ? width : 1;
  if (sigma === 0 || radius === 0) {
    output.set(input);
    return;
  }
  const weights =
    radius === undefined
      ? Array.from({ length: Math.ceil(4 * sigma) * 2 + 1 }, (_, i) =>
          Math.exp(-0.5 * ((i - Math.ceil(4 * sigma)) / sigma) ** 2),
        )
      : [];
  const total = weights.reduce((a, b) => a + b, 0);
  for (let line = 0; line < lines; line++) {
    const base = vertical ? line : line * width;
    if (radius !== undefined) {
      let sum = 0;
      for (let p = 0; p <= Math.min(radius, length - 1); p++)
        sum += input[base + p * stride] ?? 0;
      for (let p = 0; p < length; p++) {
        output[base + p * stride] = sum / (2 * radius + 1);
        if (p - radius >= 0) sum -= input[base + (p - radius) * stride] ?? 0;
        if (p + radius + 1 < length)
          sum += input[base + (p + radius + 1) * stride] ?? 0;
      }
    } else {
      const r = (weights.length - 1) / 2;
      for (let p = 0; p < length; p++) {
        let sum = 0;
        for (let k = Math.max(-r, -p); k <= Math.min(r, length - p - 1); k++)
          sum += (input[base + (p + k) * stride] ?? 0) * (weights[k + r] ?? 0);
        output[base + p * stride] = sum / total;
      }
    }
  }
}
export function gaussianPlane(
  a: Float32Array,
  b: Float32Array,
  width: number,
  height: number,
  sigmaX: number,
  sigmaY: number,
) {
  for (const [vertical, sigma] of [
    [false, sigmaX],
    [true, sigmaY],
  ] as const) {
    if (sigma === 0) continue;
    if (sigma < 2) {
      convolve(a, b, width, height, sigma, vertical);
      a.set(b);
    } else
      for (const radius of radii(sigma)) {
        convolve(a, b, width, height, sigma, vertical, radius);
        a.set(b);
      }
  }
}
