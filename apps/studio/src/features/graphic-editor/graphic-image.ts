/** Non-destructive image coordinates, normalized against the original decoded image. */
export type GraphicImageCrop = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type GraphicImageAdjust = {
  brightness: number;
  contrast: number;
  saturation: number;
};
export type ImageSize = { width: number; height: number };
export type CropCorner = "nw" | "ne" | "sw" | "se";
export const fullImageCrop = (): GraphicImageCrop => ({
  x: 0,
  y: 0,
  width: 1,
  height: 1,
});
export const neutralImageAdjust = (): GraphicImageAdjust => ({
  brightness: 0,
  contrast: 0,
  saturation: 0,
});
export const minCrop = 0.01;
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
const bounded = (n: unknown, min: number, max: number) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
export function validImageCrop(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    Object.keys(v).every((key) =>
      ["x", "y", "width", "height"].includes(key),
    ) &&
    bounded(v.x, 0, 1) &&
    bounded(v.y, 0, 1) &&
    bounded(v.width, minCrop, 1) &&
    bounded(v.height, minCrop, 1) &&
    Number(v.x) + Number(v.width) <= 1 + 1e-9 &&
    Number(v.y) + Number(v.height) <= 1 + 1e-9
  );
}
export function validImageAdjust(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const keys = ["brightness", "contrast", "saturation"];
  return (
    Object.keys(v).every((key) => keys.includes(key)) &&
    keys.every((key) => bounded(v[key], -100, 100))
  );
}
export function moveCrop(
  crop: GraphicImageCrop,
  dx: number,
  dy: number,
): GraphicImageCrop {
  return {
    ...crop,
    x: clamp(crop.x + dx, 0, 1 - crop.width),
    y: clamp(crop.y + dy, 0, 1 - crop.height),
  };
}
/** Center the largest rectangle of a physical aspect ratio inside the image. */
export function ratioCrop(size: ImageSize, ratio: number): GraphicImageCrop {
  const normalized = (ratio * size.height) / size.width;
  const width = Math.min(1, normalized),
    height = Math.min(1, 1 / normalized);
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}
/** Opposite corner stays fixed; never cross it or move outside the original image. */
export function resizeCrop(
  crop: GraphicImageCrop,
  corner: CropCorner,
  dx: number,
  dy: number,
  ratio?: number,
): GraphicImageCrop {
  const west = corner.includes("w"),
    north = corner.includes("n");
  const ax = west ? crop.x + crop.width : crop.x,
    ay = north ? crop.y + crop.height : crop.y;
  const maxW = west ? ax : 1 - ax,
    maxH = north ? ay : 1 - ay;
  let width = clamp(crop.width + dx * (west ? -1 : 1), minCrop, maxW);
  let height = clamp(crop.height + dy * (north ? -1 : 1), minCrop, maxH);
  if (ratio) {
    const proposed =
      Math.abs(dx) >= Math.abs(dy * ratio) ? width : height * ratio;
    const max = Math.min(maxW, maxH * ratio);
    width = clamp(
      proposed,
      Math.min(max, Math.max(minCrop, minCrop * ratio)),
      max,
    );
    height = width / ratio;
  }
  return {
    x: west ? ax - width : ax,
    y: north ? ay - height : ay,
    width,
    height,
  };
}
export function cropViewBox(crop: GraphicImageCrop, size: ImageSize) {
  return [
    crop.x * size.width,
    crop.y * size.height,
    crop.width * size.width,
    crop.height * size.height,
  ].join(" ");
}
