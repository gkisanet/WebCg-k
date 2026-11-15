export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Viewport extends Size {
  left: number;
  top: number;
  dpr: number;
}
export interface Camera {
  zoom: number;
  panX: number;
  panY: number;
}
export interface Transform {
  scale: number;
  x: number;
  y: number;
}
export const DEFAULT_CAMERA: Camera = { zoom: 1, panX: 0, panY: 0 };

function positive(value: number) {
  return Number.isFinite(value) && value > 0;
}
export function viewportTransform(
  document: Size,
  viewport: Viewport,
  camera: Camera = DEFAULT_CAMERA,
): Transform {
  if (
    ![
      document.width,
      document.height,
      viewport.width,
      viewport.height,
      viewport.dpr,
      camera.zoom,
    ].every(positive) ||
    ![viewport.left, viewport.top, camera.panX, camera.panY].every(
      Number.isFinite,
    )
  ) {
    throw new Error("문서·표시 영역·배율은 유효한 양수여야 합니다.");
  }
  const scale =
    Math.min(
      viewport.width / document.width,
      viewport.height / document.height,
    ) * camera.zoom;
  const transform = {
    scale,
    x:
      viewport.left +
      (viewport.width - document.width * scale) / 2 +
      camera.panX,
    y:
      viewport.top +
      (viewport.height - document.height * scale) / 2 +
      camera.panY,
  };
  if (
    !positive(scale) ||
    ![transform.x, transform.y, 1 / scale].every(Number.isFinite)
  )
    throw new Error("표시 변환 범위를 초과했습니다.");
  return transform;
}
export function toViewport(point: Point, transform: Transform): Point {
  return {
    x: transform.x + point.x * transform.scale,
    y: transform.y + point.y * transform.scale,
  };
}
export function toScene(point: Point, transform: Transform): Point {
  return {
    x: (point.x - transform.x) / transform.scale,
    y: (point.y - transform.y) / transform.scale,
  };
}
export function percentToUnits(percent: number, extent: number): number {
  if (!Number.isFinite(percent) || !positive(extent))
    throw new Error("유효하지 않은 비율입니다.");
  return (extent * percent) / 100;
}
export function partitionEdges(
  extent: number,
  count: number,
  quantum?: number,
): number[] {
  if (
    !positive(extent) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10_000 ||
    (quantum !== undefined && !positive(quantum))
  )
    throw new Error("유효하지 않은 분할입니다.");
  return Array.from({ length: count + 1 }, (_, index) => {
    if (index === count) return extent;
    const edge = (extent * index) / count;
    return quantum
      ? Math.min(extent, Math.round(edge / quantum) * quantum)
      : edge;
  });
}
