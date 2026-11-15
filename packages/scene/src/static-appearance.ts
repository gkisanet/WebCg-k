import { rightFadeStops, type StaticAppearance } from "@webcg/contracts";

export function paintColor(color: string, opacity: number): string {
  return `${color}${Math.round(opacity * 255)
    .toString(16)
    .padStart(2, "0")}`;
}
/** Paint a normalized SVG-compatible gradient into a budgeted texture. CanvasGradient
 * has no transform of its own; a transformed pattern also works for text glyph fills. */
export function paintGradientTexture(
  context: CanvasRenderingContext2D,
  appearance: StaticAppearance,
  width: number,
  height: number,
  local: { x: number; y: number; width: number; height: number },
  pixels: { width: number; height: number },
) {
  const gradient = appearance.gradient;
  if (!gradient) throw new Error("Missing prepared gradient");
  context.setTransform(
    pixels.width / local.width,
    0,
    0,
    pixels.height / local.height,
    (-local.x * pixels.width) / local.width,
    (-local.y * pixels.height) / local.height,
  );
  context.scale(width, height);
  const result =
    gradient.type === "linear"
      ? context.createLinearGradient(
          gradient.start.x,
          gradient.start.y,
          gradient.end.x,
          gradient.end.y,
        )
      : context.createRadialGradient(
          gradient.start.x,
          gradient.start.y,
          0,
          gradient.start.x,
          gradient.start.y,
          Math.hypot(
            gradient.end.x - gradient.start.x,
            gradient.end.y - gradient.start.y,
          ),
        );
  for (const stop of rightFadeStops(gradient.stops, width, gradient.edgeFade))
    result.addColorStop(
      stop.offset,
      `rgba(${parseInt(stop.color.slice(1, 3), 16)}, ${parseInt(stop.color.slice(3, 5), 16)}, ${parseInt(stop.color.slice(5, 7), 16)}, ${stop.opacity})`,
    );
  context.fillStyle = result;
  context.fillRect(
    local.x / width,
    local.y / height,
    local.width / width,
    local.height / height,
  );
}
export function staticShape(
  context: CanvasRenderingContext2D,
  appearance: StaticAppearance | undefined,
  width: number,
  height: number,
) {
  context.beginPath();
  if (appearance?.rings) {
    for (const ring of appearance.rings) {
      for (const [index, point] of ring.entries()) {
        if (index === 0) context.moveTo(point[0], point[1]);
        else context.lineTo(point[0], point[1]);
      }
      context.closePath();
    }
  } else if (appearance?.radius)
    context.roundRect(
      0,
      0,
      width,
      height,
      Math.min(appearance.radius, width / 2, height / 2),
    );
  else context.rect(0, 0, width, height);
}

/** Same sRGB component-transfer order as the reviewed SVG: brightness, contrast, saturation. */
export function adjustImagePixels(
  pixels: Uint8ClampedArray,
  adjust: NonNullable<StaticAppearance["imageAdjust"]>,
) {
  const clamp = (n: number) => Math.max(0, Math.min(255, n));
  const brightness = 1 + adjust.brightness / 100;
  const contrast = 1 + adjust.contrast / 100;
  const intercept = (-adjust.contrast * 255) / 200;
  const saturation = 1 + adjust.saturation / 100;
  const channel = (v: number) =>
    clamp(clamp(v * brightness) * contrast + intercept);
  for (let i = 0; i < pixels.length; i += 4) {
    const r = channel(pixels[i] ?? 0),
      g = channel(pixels[i + 1] ?? 0),
      b = channel(pixels[i + 2] ?? 0);
    pixels[i] =
      (0.213 + 0.787 * saturation) * r +
      (0.715 - 0.715 * saturation) * g +
      (0.072 - 0.072 * saturation) * b;
    pixels[i + 1] =
      (0.213 - 0.213 * saturation) * r +
      (0.715 + 0.285 * saturation) * g +
      (0.072 - 0.072 * saturation) * b;
    pixels[i + 2] =
      (0.213 - 0.213 * saturation) * r +
      (0.715 - 0.715 * saturation) * g +
      (0.072 + 0.928 * saturation) * b;
  }
}
