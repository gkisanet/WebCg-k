import type { SceneDocument, SceneElement } from "@webcg/contracts";
import type { Point, Size } from "./coordinates";

/** [a,b,c,d,e,f], column vectors: x'=a*x+c*y+e, y'=b*x+d*y+f. */
export type Matrix = [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
function finite(matrix: Matrix): Matrix {
  if (!matrix.every(Number.isFinite))
    throw new Error("노드 변환 범위를 초과했습니다.");
  return matrix;
}
export function multiply(a: Matrix, b: Matrix): Matrix {
  return finite([
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]);
}
export function inverse(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || det === 0)
    throw new Error("역변환할 수 없는 행렬입니다.");
  return finite([
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ]);
}
export function transformPoint(point: Point, m: Matrix): Point {
  const x = m[0] * point.x + m[2] * point.y + m[4];
  const y = m[1] * point.x + m[3] * point.y + m[5];
  if (![x, y].every(Number.isFinite))
    throw new Error("좌표 변환 범위를 초과했습니다.");
  return { x, y };
}
export function transformDelta(point: Point, m: Matrix): Point {
  return transformPoint(point, [m[0], m[1], m[2], m[3], 0, 0]);
}
export function localMatrix(
  node: Pick<
    SceneElement,
    | "x"
    | "y"
    | "width"
    | "height"
    | "rotationDeg"
    | "origin"
    | "affineTransform"
  >,
): Matrix {
  const angle = (node.rotationDeg * Math.PI) / 180;
  // Exact quarter turns preserve the flat fixture and half-open hit boundaries.
  const c =
    node.rotationDeg % 90 === 0 ? Math.round(Math.cos(angle)) : Math.cos(angle);
  const s =
    node.rotationDeg % 90 === 0 ? Math.round(Math.sin(angle)) : Math.sin(angle);
  const px = node.origin.x * node.width,
    py = node.origin.y * node.height;
  const local = finite([
    c,
    s,
    -s,
    c,
    node.x + px - c * px + s * py,
    node.y + py - s * px - c * py,
  ]);
  return node.affineTransform ? multiply(node.affineTransform, local) : local;
}
export function boxCorners(
  box: Size & Partial<Point>,
  world: Matrix = IDENTITY,
): Point[] {
  const x = box.x ?? 0,
    y = box.y ?? 0;
  return [
    { x, y },
    { x: x + box.width, y },
    { x: x + box.width, y: y + box.height },
    { x, y: y + box.height },
  ].map((point) => transformPoint(point, world));
}
export interface ClipRegion {
  box: Size & Point;
  world: Matrix;
  inverse: Matrix;
}
export interface NodeGeometry {
  id: string;
  type: SceneElement["type"];
  parentId: string | null;
  world: Matrix;
  inverse: Matrix;
  parentWorld: Matrix;
  box: Size;
  clips: ClipRegion[];
  corners: Point[];
  visiblePolygon: Point[];
}
function cross(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}
/** Convex polygon intersection, also used by the editor's non-interactive outline. */
export function intersectPolygon(subject: Point[], clip: Point[]): Point[] {
  const signedArea = clip.reduce((area, p, i) => {
    const next = clip[(i + 1) % clip.length];
    return next ? area + p.x * next.y - next.x * p.y : area;
  }, 0);
  if (signedArea < 0) clip = [...clip].reverse();
  let output = subject;
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i],
      b = clip[(i + 1) % clip.length];
    if (!a || !b || output.length === 0) return [];
    const input = output;
    output = [];
    let previous = input[input.length - 1];
    if (!previous) return [];
    let prevDistance = cross(a, b, previous);
    for (const point of input) {
      const distance = cross(a, b, point);
      if (distance >= 0 !== prevDistance >= 0) {
        const t = prevDistance / (prevDistance - distance);
        output.push({
          x: previous.x + t * (point.x - previous.x),
          y: previous.y + t * (point.y - previous.y),
        });
      }
      if (distance >= 0) output.push(point);
      previous = point;
      prevDistance = distance;
    }
  }
  return output;
}
export function sceneGeometry(document: SceneDocument): NodeGeometry[] {
  const result: NodeGeometry[] = [];
  const documentClip: ClipRegion = {
    box: { x: 0, y: 0, width: document.width, height: document.height },
    world: IDENTITY,
    inverse: IDENTITY,
  };
  function visit(
    nodes: SceneElement[],
    parentWorld: Matrix,
    parentId: string | null,
    inherited: ClipRegion[],
  ) {
    for (const node of nodes) {
      const world = multiply(parentWorld, localMatrix(node));
      const inverted = inverse(world);
      let clips = node.clip
        ? [...inherited, { box: node.clip, world, inverse: inverted }]
        : inherited;
      if (node.mask)
        clips = [
          ...clips,
          {
            box: {
              x: node.mask.x,
              y: node.mask.y,
              width: node.mask.width,
              height: node.mask.height,
            },
            world,
            inverse: inverted,
          },
        ];
      const localCorners = boxCorners(
        { width: node.width, height: node.height },
        world,
      );
      let visiblePolygon = localCorners;
      for (const clip of clips)
        visiblePolygon = intersectPolygon(
          visiblePolygon,
          boxCorners(clip.box, clip.world),
        );
      result.push({
        id: node.id,
        type: node.type,
        parentId,
        parentWorld,
        world,
        inverse: inverted,
        box: { width: node.width, height: node.height },
        clips,
        corners: localCorners,
        visiblePolygon,
      });
      if (node.type === "group") visit(node.children, world, node.id, clips);
    }
  }
  visit(document.elements, IDENTITY, null, [documentClip]);
  return result;
}
export function containsPoint(
  point: Point,
  box: Size & Partial<Point>,
): boolean {
  const x = box.x ?? 0,
    y = box.y ?? 0;
  return (
    point.x >= x &&
    point.y >= y &&
    point.x < x + box.width &&
    point.y < y + box.height
  );
}
export function hitTest(
  point: Point,
  geometry: readonly NodeGeometry[],
): string | null {
  for (let index = geometry.length - 1; index >= 0; index--) {
    const node = geometry[index];
    if (!node || node.type === "group") continue;
    if (
      containsPoint(transformPoint(point, node.inverse), node.box) &&
      node.clips.every((clip) =>
        containsPoint(transformPoint(point, clip.inverse), clip.box),
      )
    )
      return node.id;
  }
  return null;
}
