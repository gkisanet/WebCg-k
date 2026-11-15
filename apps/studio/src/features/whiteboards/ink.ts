export { paintBoard } from "@webcg/scene/whiteboard";
export function boardPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  width: number,
  height: number,
  pressure = 0.5,
) {
  return {
    x: Math.max(
      0,
      Math.min(
        width,
        ((clientX - rect.left) / Math.max(1, rect.width)) * width,
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        height,
        ((clientY - rect.top) / Math.max(1, rect.height)) * height,
      ),
    ),
    pressure: Math.max(0.05, Math.min(1, pressure || 0.5)),
  };
}
