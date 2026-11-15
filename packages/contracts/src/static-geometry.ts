import clipping, { type MultiPolygon, type Pair } from "polygon-clipping";
import type { AffineTransform } from "./affine";

export type ShapeGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  radius: number;
  parentTransform?: AffineTransform;
};
export type CompoundGeometry = {
  operation: "union" | "subtract" | "intersect" | "exclude";
  baseId: string;
  sources: { node: ShapeGeometry & { id: string } }[];
};

export function transformShapePoint(point: Pair, node: ShapeGeometry): Pair {
  const r = (node.rotation * Math.PI) / 180;
  const x = point[0] - node.width / 2,
    y = point[1] - node.height / 2;
  const transformed: Pair = [
    node.x + node.width / 2 + x * Math.cos(r) - y * Math.sin(r),
    node.y + node.height / 2 + x * Math.sin(r) + y * Math.cos(r),
  ];
  const m = node.parentTransform;
  return m
    ? [
        m[0] * transformed[0] + m[2] * transformed[1] + m[4],
        m[1] * transformed[0] + m[3] * transformed[1] + m[5],
      ]
    : transformed;
}
/** Rounded corners are sampled to <= 0.1 document px chord error, then rotated. */
export function shapePolygon(node: ShapeGeometry): MultiPolygon {
  const { width: w, height: h } = node;
  const radius = Math.min(Math.max(0, node.radius), w / 2, h / 2);
  let points: Pair[];
  if (!radius)
    points = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ];
  else {
    const steps = Math.max(
      4,
      Math.ceil(Math.PI / 2 / (2 * Math.acos(1 - Math.min(0.1 / radius, 1)))),
    );
    points = [];
    for (const [cx, cy, start] of [
      [w - radius, radius, -90],
      [w - radius, h - radius, 0],
      [radius, h - radius, 90],
      [radius, radius, 180],
    ]) {
      if (cx === undefined || cy === undefined || start === undefined) continue;
      for (let i = 0; i <= steps; i++) {
        const angle = ((start + (90 * i) / steps) * Math.PI) / 180;
        points.push([
          cx + radius * Math.cos(angle),
          cy + radius * Math.sin(angle),
        ]);
      }
    }
  }
  return [[points.map((point) => transformShapePoint(point, node))]];
}
export function compoundGeometry(compound: CompoundGeometry): MultiPolygon {
  const base = compound.sources.find(
    (source) => source.node.id === compound.baseId,
  );
  if (!base) throw new Error("기준 도형을 찾을 수 없습니다.");
  const others = compound.sources
    .filter((source) => source !== base)
    .map((source) => shapePolygon(source.node));
  const first = shapePolygon(base.node);
  const result =
    compound.operation === "subtract"
      ? clipping.difference(first, ...others)
      : compound.operation === "intersect"
        ? clipping.intersection(first, ...others)
        : compound.operation === "exclude"
          ? clipping.xor(first, ...others)
          : clipping.union(first, ...others);
  if (!result.length)
    throw new Error(
      "결합 결과가 비어 있습니다. 연산이나 기준 도형을 바꾸세요.",
    );
  return result;
}
