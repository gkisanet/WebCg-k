export type GraphicStroke = {
  enabled: boolean;
  color: string;
  opacity: number;
  width: number;
};
export type GraphicShadow = {
  enabled: boolean;
  color: string;
  opacity: number;
  x: number;
  y: number;
  /** Twice the Gaussian standard deviation, in document pixels. */
  blur: number;
};
export type GraphicEffectKey = "stroke" | "shadow";
export const defaultStroke = (): GraphicStroke => ({
  enabled: true,
  color: "#000000",
  opacity: 100,
  width: 2,
});
export const defaultShadow = (): GraphicShadow => ({
  enabled: true,
  color: "#000000",
  opacity: 40,
  x: 0,
  y: 8,
  blur: 16,
});
const bounded = (value: unknown, min: number, max: number) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;
/** Null removes an effect; absent effects keep old documents visually unchanged. */
export function validEffect(key: GraphicEffectKey, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const effect = value as Record<string, unknown>;
  const keys =
    key === "stroke"
      ? ["enabled", "color", "opacity", "width"]
      : ["enabled", "color", "opacity", "x", "y", "blur"];
  return (
    Object.keys(effect).every((name) => keys.includes(name)) &&
    typeof effect.enabled === "boolean" &&
    typeof effect.color === "string" &&
    /^#[\da-f]{6}$/i.test(effect.color) &&
    bounded(effect.opacity, 0, 100) &&
    (key === "stroke"
      ? bounded(effect.width, 1, 100)
      : bounded(effect.x, -500, 500) &&
        bounded(effect.y, -500, 500) &&
        bounded(effect.blur, 0, 100))
  );
}
/** Include the outline and three sigma of blur on each side, even for very thin shapes. */
export function shadowBounds(
  width: number,
  height: number,
  strokeWidth: number,
  shadow: GraphicShadow,
) {
  const spread = strokeWidth / 2 + shadow.blur * 1.5 + 1;
  return {
    x: -spread + Math.min(0, shadow.x),
    y: -spread + Math.min(0, shadow.y),
    width: width + spread * 2 + Math.abs(shadow.x),
    height: height + spread * 2 + Math.abs(shadow.y),
  };
}
