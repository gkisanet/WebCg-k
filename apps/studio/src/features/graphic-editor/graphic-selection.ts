import { type Matrix, multiply, transformPoint } from "@webcg/scene";
import type { GraphicElement } from "./graphic-document";

export type GraphicSelectionBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Selection follows the rendered text, while the authored layout area stays intact. */
export function graphicSelectionBox(
  node: GraphicElement,
  measured?: GraphicSelectionBox,
): GraphicSelectionBox {
  const fallback = { x: 0, y: 0, width: node.width, height: node.height };
  if (
    node.type !== "text" ||
    !node.text.trim() ||
    !measured ||
    !Object.values(measured).every(Number.isFinite) ||
    measured.width <= 0 ||
    measured.height <= 0
  )
    return fallback;
  const stroke = node.stroke?.enabled ? node.stroke.width / 2 : 0;
  // SVG getBBox omits both stroke and clipping. Match the artwork's text clip.
  const clipStart = stroke ? -stroke : 0;
  const x = Math.max(clipStart, measured.x - stroke);
  const y = Math.max(clipStart, measured.y - stroke);
  const right = Math.min(
    node.width + stroke,
    measured.x + measured.width + stroke,
  );
  const bottom = Math.min(
    node.height + stroke,
    measured.y + measured.height + stroke,
  );
  return right > x && bottom > y
    ? { x, y, width: right - x, height: bottom - y }
    : fallback;
}

export function graphicSelectionMatrix(
  world: Matrix,
  box: GraphicSelectionBox,
) {
  return multiply(world, [1, 0, 0, 1, box.x, box.y]);
}

/** Keep resizing the layout area without jumping to the fitted handle's position. */
export function graphicTextResizeOffset(
  node: GraphicElement,
  world: Matrix,
  pointer: { x: number; y: number },
) {
  const corner = transformPoint({ x: node.width, y: node.height }, world);
  return { x: corner.x - pointer.x, y: corner.y - pointer.y };
}
