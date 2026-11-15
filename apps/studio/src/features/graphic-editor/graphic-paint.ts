export type PaintPoint = { x: number; y: number };
export type GradientStop = {
  id: string;
  offset: number;
  color: string;
  opacity: number;
};
export type GraphicGradient = {
  type: "linear" | "radial";
  edgeFade?: number;
  start: PaintPoint;
  end: PaintPoint;
  stops: GradientStop[];
};
export type GraphicPaint = { color: string; fill: GraphicGradient | null };
export const maxGradientStops = 32;
export const clamp = (n: number, min = 0, max = 100) =>
  Math.max(min, Math.min(max, n));
export const validColor = (value: unknown, alpha = false): value is string =>
  typeof value === "string" &&
  (alpha ? /^#[\da-f]{6}([\da-f]{2})?$/i : /^#[\da-f]{6}$/i).test(value);
export const colorRgb = (color: string) => color.slice(0, 7);
export const colorOpacity = (color: string) =>
  color.length === 9
    ? Math.round((parseInt(color.slice(7), 16) / 255) * 100)
    : 100;
export const withColorRgb = (color: string, rgb: string) =>
  rgb + color.slice(7);
export const withColorOpacity = (color: string, opacity: number) =>
  colorRgb(color) +
  (opacity === 100
    ? ""
    : Math.round((clamp(opacity) / 100) * 255)
        .toString(16)
        .padStart(2, "0"));
const bounded = (n: unknown, min: number, max: number) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
export function validGradient(value: unknown): value is GraphicGradient | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const g = value as GraphicGradient;
  return (
    (g.type === "linear" || g.type === "radial") &&
    (g.edgeFade === undefined || bounded(g.edgeFade, 1, 7680)) &&
    [g.start, g.end].every(
      (p) => p && bounded(p.x, 0, 1) && bounded(p.y, 0, 1),
    ) &&
    Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y) >= 0.01 &&
    Array.isArray(g.stops) &&
    g.stops.length >= 2 &&
    g.stops.length <= maxGradientStops &&
    new Set(g.stops.map((s) => s?.id)).size === g.stops.length &&
    g.stops.every(
      (s) =>
        s &&
        typeof s.id === "string" &&
        s.id.length > 0 &&
        s.id.length <= 100 &&
        validColor(s.color) &&
        bounded(s.offset, 0, 100) &&
        bounded(s.opacity, 0, 100),
    )
  );
}
export const sortedStops = (g: GraphicGradient) =>
  [...g.stops].sort((a, b) => a.offset - b.offset);
export function createGradient(
  color: string,
  type: GraphicGradient["type"],
): GraphicGradient {
  return {
    type,
    start: { x: type === "radial" ? 0.5 : 0, y: 0.5 },
    end: { x: 1, y: 0.5 },
    stops: [
      {
        id: crypto.randomUUID(),
        offset: 0,
        color: colorRgb(color),
        opacity: colorOpacity(color),
      },
      { id: crypto.randomUUID(), offset: 100, color: "#ffffff", opacity: 100 },
    ],
  };
}
export function updateStop(
  g: GraphicGradient,
  id: string,
  patch: Partial<Omit<GradientStop, "id">>,
) {
  return {
    ...g,
    stops: g.stops.map((s) => (s.id === id ? { ...s, ...patch } : s)),
  };
}
export function removeStop(g: GraphicGradient, id: string) {
  return g.stops.length <= 2
    ? g
    : { ...g, stops: g.stops.filter((s) => s.id !== id) };
}
export function addStop(g: GraphicGradient, offset: number): GraphicGradient {
  if (g.stops.length >= maxGradientStops) return g;
  const stops = sortedStops(g);
  const position = clamp(offset);
  const right =
    stops.find((s) => s.offset > position) ?? stops[stops.length - 1];
  const left =
    [...stops].reverse().find((s) => s.offset <= position) ?? stops[0];
  if (!left || !right) return g;
  const t =
    right.offset === left.offset
      ? 0
      : clamp((position - left.offset) / (right.offset - left.offset), 0, 1);
  const alpha = left.opacity * (1 - t) + right.opacity * t;
  // Interpolate premultiplied colors so a new marker preserves translucent transitions.
  const color = `#${[1, 3, 5]
    .map((i) => {
      const a = parseInt(left.color.slice(i, i + 2), 16);
      const b = parseInt(right.color.slice(i, i + 2), 16);
      return Math.round(
        alpha
          ? (a * left.opacity * (1 - t) + b * right.opacity * t) / alpha
          : a,
      )
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
  return {
    ...g,
    stops: [
      ...g.stops,
      {
        id: crypto.randomUUID(),
        offset: position,
        color,
        opacity: Math.round(alpha),
      },
    ],
  };
}
export function reverseGradient(g: GraphicGradient): GraphicGradient {
  const { edgeFade: _edgeFade, ...manual } = g;
  return {
    ...manual,
    stops: g.stops.map((s) => ({ ...s, offset: 100 - s.offset })).reverse(),
  };
}
export function gradientAngle(g: GraphicGradient, width = 1, height = 1) {
  return Math.round(
    (Math.atan2((g.end.y - g.start.y) * height, (g.end.x - g.start.x) * width) *
      180) /
      Math.PI,
  );
}
export function angleGradient(
  g: GraphicGradient,
  angle: number,
  width = 1,
  height = 1,
): GraphicGradient {
  const { edgeFade: _edgeFade, ...manual } = g;
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad) / width,
    dy = Math.sin(rad) / height;
  const span = 0.5 / Math.max(Math.abs(dx), Math.abs(dy));
  const x = dx * span,
    y = dy * span;
  return {
    ...manual,
    start: { x: clamp(0.5 - x, 0, 1), y: clamp(0.5 - y, 0, 1) },
    end: { x: clamp(0.5 + x, 0, 1), y: clamp(0.5 + y, 0, 1) },
  };
}
export function moveGradientPoint(
  g: GraphicGradient,
  key: "start" | "end",
  point: PaintPoint,
) {
  const { edgeFade: _edgeFade, ...manual } = g;
  const next = {
    ...manual,
    [key]: { x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) },
  };
  return Math.hypot(next.end.x - next.start.x, next.end.y - next.start.y) >=
    0.01
    ? next
    : g;
}
export function localPaintPoint(
  node: {
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
  },
  point: PaintPoint,
): PaintPoint {
  const rad = (-node.rotation * Math.PI) / 180;
  const x = point.x - node.x - node.width / 2;
  const y = point.y - node.y - node.height / 2;
  return {
    x: (x * Math.cos(rad) - y * Math.sin(rad)) / node.width + 0.5,
    y: (x * Math.sin(rad) + y * Math.cos(rad)) / node.height + 0.5,
  };
}
export function paintSwatch(paint: GraphicPaint, ramp = false) {
  if (!paint.fill) return paint.color;
  const g = paint.fill;
  const stops = sortedStops(g)
    .map(
      (s) =>
        `${s.color}${Math.round(s.opacity * 2.55)
          .toString(16)
          .padStart(2, "0")} ${s.offset}%`,
    )
    .join(", ");
  return !ramp && g.type === "radial"
    ? `radial-gradient(ellipse, ${stops})`
    : `linear-gradient(90deg, ${stops})`;
}
