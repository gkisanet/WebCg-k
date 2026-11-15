import {
  compoundGeometry,
  shapePolygon,
  transformShapePoint as transform,
} from "@webcg/contracts";
import {
  IDENTITY,
  localMatrix,
  type Matrix,
  multiply,
  transformPoint,
} from "@webcg/scene";

export { compoundGeometry, shapePolygon } from "@webcg/contracts";

import type { GraphicDocument, GraphicElement } from "./graphic-document";
import { nodeIsHidden, nodeIsLocked } from "./graphic-groups";
import { nextGraphicName } from "./graphic-names";

export const booleanOperations = [
  { id: "union", name: "합치기", detail: "Union · 모든 도형 영역" },
  { id: "subtract", name: "빼기", detail: "기준 도형에서 나머지를 빼기" },
  { id: "intersect", name: "교차", detail: "모두 겹친 영역만" },
  { id: "exclude", name: "겹침 제외", detail: "XOR · 홀수 번 겹친 영역" },
] as const;
export type BooleanOperation = (typeof booleanOperations)[number]["id"];
export type GraphicCompound = {
  operation: BooleanOperation;
  baseId: string;
  width: number;
  height: number;
  sources: { node: GraphicElement; beforeId?: string }[];
  afterId?: string;
};
export const graphicElementCount = (doc: GraphicDocument) =>
  doc.elements.reduce(
    (sum, node) => sum + (node.compound?.sources.length ?? 1),
    0,
  );

function shapeBounds(nodes: GraphicElement[]) {
  const points = nodes.flatMap((node) => shapePolygon(node).flat(2));
  const x = Math.min(...points.map((p) => p[0]));
  const y = Math.min(...points.map((p) => p[1]));
  return {
    x,
    y,
    width: Math.max(...points.map((p) => p[0])) - x,
    height: Math.max(...points.map((p) => p[1])) - y,
  };
}

/** Translate in the common group coordinate system, outside a retained affine
 * transform. Subtracting local x/y would scale or rotate the translation twice. */
function reframeSource(node: GraphicElement, x: number, y: number) {
  return node.parentTransform
    ? {
        ...node,
        parentTransform: multiply([1, 0, 0, 1, -x, -y], node.parentTransform),
      }
    : { ...node, x: node.x - x, y: node.y - y };
}

function restoreAffineSource(source: GraphicElement, parent: Matrix) {
  const total = multiply(
    parent,
    localMatrix({
      ...source,
      rotationDeg: source.rotation,
      origin: { x: 0.5, y: 0.5 },
    }),
  );
  const sx = Math.hypot(total[0], total[1]),
    sy = Math.hypot(total[2], total[3]);
  const determinant = total[0] * total[3] - total[1] * total[2];
  const tolerance = Math.max(1, sx * sy) * 1e-10;
  if (
    determinant > 0 &&
    Math.abs(sx - sy) <= Math.max(1, sx, sy) * 1e-10 &&
    Math.abs(total[0] * total[2] + total[1] * total[3]) <= tolerance &&
    Math.max(source.width, source.height) * sx <= 7680
  ) {
    // Ordinary translation/rotation/uniform scale remains directly editable,
    // including identity matrices produced when a legacy group is removed.
    const width = source.width * sx,
      height = source.height * sx;
    const center = transformPoint(
      { x: source.width / 2, y: source.height / 2 },
      total,
    );
    return {
      ...structuredClone(source),
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height,
      rotation: (Math.atan2(total[1], total[0]) * 180) / Math.PI,
      radius: source.radius * sx,
      parentTransform: undefined,
    };
  }
  return { ...structuredClone(source), parentTransform: parent };
}
export function booleanSelectionError(doc: GraphicDocument, ids: string[]) {
  const nodes = doc.elements.filter((node) => ids.includes(node.id));
  if (nodes.length !== ids.length || nodes.length < 2 || nodes.length > 100)
    return "사각형 도형을 2개 이상 선택하세요.";
  if (nodes.some((node) => nodeIsLocked(doc, node) || nodeIsHidden(doc, node)))
    return "숨기거나 잠근 도형은 결합할 수 없습니다.";
  if (
    doc.motion?.steps.some((step) =>
      step.tracks.some((track) => ids.includes(track.nodeId)),
    )
  )
    return "동작이 연결된 도형은 결합할 수 없습니다. 해당 동작을 먼저 삭제하세요.";
  if (
    nodes.some((node) => node.type !== "rect" || node.compound || node.fieldId)
  )
    return "결합되지 않은 사각형만 선택하세요. 문자·이미지·입력 연결은 결합할 수 없습니다.";
  if (new Set(nodes.map((node) => node.groupId)).size > 1)
    return "같은 그룹 안의 도형 또는 그룹에 속하지 않은 도형끼리 선택하세요.";
  if (
    nodes.some(
      (n) =>
        ![n.x, n.y, n.width, n.height, n.rotation, n.radius].every(
          Number.isFinite,
        ) ||
        n.width <= 0 ||
        n.height <= 0,
    )
  )
    return "도형의 위치와 크기를 확인하세요.";
  return "";
}
export function compoundPath(node: GraphicElement) {
  const compound = node.compound;
  if (!compound) return "";
  return compoundGeometry(compound)
    .flatMap((polygon) =>
      polygon.map(
        (ring) =>
          `${ring
            .map(
              ([x, y], index) =>
                `${index ? "L" : "M"}${(x * node.width) / compound.width} ${(y * node.height) / compound.height}`,
            )
            .join(" ")} Z`,
      ),
    )
    .join(" ");
}
export function combineGraphicElements(
  doc: GraphicDocument,
  ids: string[],
  operation: BooleanOperation,
  baseId?: string,
) {
  const error = booleanSelectionError(doc, ids);
  if (error) throw new Error(error);
  const nodes = doc.elements.filter((node) => ids.includes(node.id));
  const base = nodes.find((node) => node.id === baseId) ?? nodes[0];
  const front = nodes.at(-1);
  if (!base || !front) throw new Error("도형을 선택하세요.");
  const bounds = shapeBounds(nodes);
  const compound: GraphicCompound = {
    operation,
    baseId: base.id,
    width: bounds.width,
    height: bounds.height,
    sources: nodes.map((node) => ({
      node: reframeSource(structuredClone(node), bounds.x, bounds.y),
      beforeId: doc.elements
        .slice(doc.elements.indexOf(node) + 1)
        .find((next) => !ids.includes(next.id))?.id,
    })),
    afterId: doc.elements[doc.elements.indexOf(front) + 1]?.id,
  };
  compoundGeometry(compound);
  const result: GraphicElement = {
    ...structuredClone(base),
    ...bounds,
    id: crypto.randomUUID(),
    name: nextGraphicName(doc, "결합 도형"),
    rotation: 0,
    parentTransform: undefined,
    radius: 0,
    fieldId: undefined,
    compound,
  };
  return {
    doc: {
      ...doc,
      elements: doc.elements.flatMap((node) =>
        node.id === front.id ? [result] : ids.includes(node.id) ? [] : [node],
      ),
    },
    id: result.id,
  };
}
/** Keep transforms similarity-only so release can faithfully restore editable rounded rectangles. */
export function compoundSizePatch(
  node: GraphicElement,
  patch: Partial<GraphicElement>,
) {
  if (!node.compound) return patch;
  if (patch.width !== undefined && patch.height === undefined)
    return {
      ...patch,
      height: (patch.width * node.compound.height) / node.compound.width,
    };
  if (patch.height !== undefined && patch.width === undefined)
    return {
      ...patch,
      width: (patch.height * node.compound.width) / node.compound.height,
    };
  return patch;
}
export function releaseGraphicCompound(doc: GraphicDocument, id: string) {
  const node = doc.elements.find((entry) => entry.id === id),
    compound = node?.compound;
  if (!node || !compound || nodeIsLocked(doc, node))
    throw new Error("잠기지 않은 결합 도형 하나를 선택하세요.");
  if (
    doc.motion?.steps.some((step) =>
      step.tracks.some((track) => track.nodeId === id),
    )
  )
    throw new Error(
      "동작이 연결된 결합 도형입니다. 해당 동작을 먼저 삭제하세요.",
    );
  if (
    Math.abs(node.width / compound.width - node.height / compound.height) >
    0.00001
  )
    throw new Error("결합 도형의 비율을 복원한 뒤 해제하세요.");
  const index = doc.elements.indexOf(node);
  const preserveStack = doc.elements[index + 1]?.id === compound.afterId;
  const scale = node.width / compound.width;
  const compoundTransform: Matrix = multiply(
    multiply(
      node.parentTransform ?? IDENTITY,
      localMatrix({
        ...node,
        rotationDeg: node.rotation,
        origin: { x: 0.5, y: 0.5 },
      }),
    ),
    [scale, 0, 0, scale, 0, 0],
  );
  const restored = compound.sources.map(({ node: source, beforeId }) => {
    // A retained affine can contain skew or non-uniform scale. Preserve the
    // authored rectangle and rounded corners instead of approximating it with
    // width/height/rotation, which cannot describe that geometry.
    if (node.parentTransform || source.parentTransform)
      return {
        beforeId,
        node: {
          ...restoreAffineSource(
            source,
            multiply(compoundTransform, source.parentTransform ?? IDENTITY),
          ),
          groupId: node.groupId,
          hidden: node.hidden || source.hidden,
        },
      };
    const center = transform(
      [
        (source.x + source.width / 2) * scale,
        (source.y + source.height / 2) * scale,
      ],
      node,
    );
    return {
      beforeId,
      node: {
        ...structuredClone(source),
        groupId: node.groupId,
        hidden: node.hidden || source.hidden,
        x: center[0] - (source.width * scale) / 2,
        y: center[1] - (source.height * scale) / 2,
        width: source.width * scale,
        height: source.height * scale,
        rotation: source.rotation + node.rotation,
        radius: source.radius * scale,
      },
    };
  });
  if (
    restored.some((source) =>
      doc.elements.some((entry) => entry.id === source.node.id),
    )
  )
    throw new Error("원본 도형 ID가 충돌하여 해제할 수 없습니다.");
  const elements = doc.elements.filter((entry) => entry.id !== id);
  if (preserveStack) {
    for (const source of restored) {
      const anchor = elements.findIndex(
        (entry) => entry.id === source.beforeId,
      );
      elements.splice(anchor < 0 ? elements.length : anchor, 0, source.node);
    }
  } else elements.splice(index, 0, ...restored.map((source) => source.node));
  return {
    doc: { ...doc, elements },
    ids: restored.map((source) => source.node.id),
  };
}

export function copyCompound(
  compound: GraphicCompound,
  copyName: (name: string) => string = (name) => name,
) {
  const copy = structuredClone(compound);
  for (const source of copy.sources) {
    const id = crypto.randomUUID();
    if (source.node.id === copy.baseId) copy.baseId = id;
    source.node.id = id;
    source.node.name = copyName(source.node.name);
    delete source.beforeId;
  }
  delete copy.afterId;
  return copy;
}

/** Reframe edited sources without moving unchanged source geometry in document space. */
export function editCompoundSource(
  node: GraphicElement,
  sourceId: string,
  patch: Partial<GraphicElement>,
) {
  const compound = node.compound;
  if (!compound) return node;
  const sources = compound.sources.map((source) => ({
    ...source,
    node:
      source.node.id === sourceId
        ? { ...source.node, ...patch, id: sourceId, type: "rect" as const }
        : source.node,
  }));
  const bounds = shapeBounds(sources.map((source) => source.node));
  const scale = node.width / compound.width;
  const center = transform(
    [
      (bounds.x + bounds.width / 2) * scale,
      (bounds.y + bounds.height / 2) * scale,
    ],
    { ...node, parentTransform: undefined },
  );
  return {
    ...node,
    x: center[0] - (bounds.width * scale) / 2,
    y: center[1] - (bounds.height * scale) / 2,
    width: bounds.width * scale,
    height: bounds.height * scale,
    compound: {
      ...compound,
      width: bounds.width,
      height: bounds.height,
      sources: sources.map((source) => ({
        ...source,
        node: reframeSource(source.node, bounds.x, bounds.y),
      })),
    },
  };
}
