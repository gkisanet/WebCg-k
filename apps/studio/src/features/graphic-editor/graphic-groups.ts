import {
  affineTransformSchema,
  autoBoxChildrenError,
  MAX_SCENE_DEPTH,
  staticEditorGroupMatrix,
  staticEditorGroupSchema,
} from "@webcg/contracts";
import {
  boxCorners,
  IDENTITY,
  inverse,
  localMatrix,
  type Matrix,
  multiply,
  transformDelta,
} from "@webcg/scene";
import { copyCompound, graphicElementCount } from "./graphic-boolean";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicGroup,
} from "./graphic-document";
import { reconcileMotion } from "./graphic-motion";
import {
  graphicCopyName,
  graphicNameAllocator,
  nextGraphicName,
} from "./graphic-names";

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Frame = NonNullable<GraphicGroup["frame"]>;
type GroupPatch = Omit<Partial<GraphicGroup>, "id" | "frame"> & {
  frame?: Partial<Frame>;
};
type Root = { id: string; kind: "group" | "node"; parent?: string };

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("편집 대상의 참조가 없습니다.");
  return value;
}

function bounds(points: Point[]): Box {
  if (!points.length) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...points.map((p) => p.x)),
    y = Math.min(...points.map((p) => p.y));
  return {
    x,
    y,
    width: Math.max(...points.map((p) => p.x)) - x,
    height: Math.max(...points.map((p) => p.y)) - y,
  };
}

function chain(doc: GraphicDocument, id?: string): GraphicGroup[] {
  const result: GraphicGroup[] = [],
    seen = new Set<string>();
  while (id !== undefined) {
    if (seen.has(id) || result.length >= MAX_SCENE_DEPTH - 1)
      throw Error("그룹의 순환 또는 최대 중첩 깊이를 확인하세요.");
    const group = doc.groups.find((entry) => entry.id === id);
    if (!group) throw Error("상위 그룹이 없습니다.");
    seen.add(id);
    result.push(group);
    id = group.groupId;
  }
  return result;
}

function assertGraph(doc: GraphicDocument) {
  if (doc.groups.length > 100 || graphicElementCount(doc) > 100)
    throw Error("요소와 그룹은 각각 최대 100개입니다.");
  const ids = new Set<string>();
  for (const item of [
    ...doc.groups,
    ...doc.elements.flatMap((n) => [
      n,
      ...(n.compound?.sources.map((s) => s.node) ?? []),
    ]),
  ]) {
    if (!item.id || ids.has(item.id))
      throw Error("요소 또는 그룹 ID가 중복되었습니다.");
    ids.add(item.id);
  }
  for (const group of doc.groups) chain(doc, group.id);
  for (const node of doc.elements) chain(doc, node.groupId);
}

function group(doc: GraphicDocument, id: string) {
  const item = doc.groups.find((entry) => entry.id === id);
  if (!item) throw Error("그룹을 찾을 수 없습니다.");
  return item;
}

/** The group's own matrix, including retained transforms from ungrouping. */
export const groupMatrix = (item: GraphicGroup): Matrix =>
  staticEditorGroupMatrix(item);

function ancestorsMatrix(doc: GraphicDocument, id?: string): Matrix {
  return chain(doc, id)
    .reverse()
    .reduce<Matrix>(
      (parent, item) => multiply(parent, groupMatrix(item)),
      [...IDENTITY],
    );
}

/** Frame editing uses this coordinate system: ancestors followed by the group's
 * retained parentTransform, before its editable frame. */
export function groupParentMatrix(doc: GraphicDocument, id: string): Matrix {
  const item = group(doc, id);
  return multiply(
    ancestorsMatrix(doc, item.groupId),
    item.parentTransform ?? IDENTITY,
  );
}

export function groupWorldMatrix(doc: GraphicDocument, id: string): Matrix {
  const item = group(doc, id);
  return multiply(ancestorsMatrix(doc, item.groupId), groupMatrix(item));
}

export function nodeParentMatrix(
  doc: GraphicDocument,
  node: GraphicElement,
): Matrix {
  return multiply(
    ancestorsMatrix(doc, node.groupId),
    node.parentTransform ?? IDENTITY,
  );
}

export function graphicNodeGeometry(
  doc: GraphicDocument,
  node: GraphicElement,
) {
  const parentWorld = nodeParentMatrix(doc, node);
  const world = multiply(
    parentWorld,
    localMatrix({
      ...node,
      rotationDeg: node.rotation,
      origin: { x: 0.5, y: 0.5 },
    }),
  );
  return {
    world,
    parentWorld,
    box: bounds(boxCorners({ width: node.width, height: node.height }, world)),
  };
}

/** For an already scaled HTML element; only translation needs canvas zoom. */
export function cssMatrix(matrix: Matrix, scale: number) {
  return `matrix(${matrix.slice(0, 4).join(",")},${matrix[4] * scale},${matrix[5] * scale})`;
}

/** Leaf IDs only, in document stacking order. Child groups are traversed through
 * ancestry rather than flattened into the authored local coordinates. */
export function groupDescendantIds(doc: GraphicDocument, id: string): string[] {
  group(doc, id);
  return doc.elements
    .filter((node) =>
      chain(doc, node.groupId).some((parent) => parent.id === id),
    )
    .map((node) => node.id);
}

export function selectedGraphicLeafIds(doc: GraphicDocument, ids: string[]) {
  const leaves = new Set<string>();
  for (const id of ids) {
    if (doc.groups.some((item) => item.id === id))
      for (const leaf of groupDescendantIds(doc, id)) leaves.add(leaf);
    else if (doc.elements.some((item) => item.id === id)) leaves.add(id);
  }
  return doc.elements
    .filter((node) => leaves.has(node.id))
    .map((node) => node.id);
}

export function selectedGraphicGroup(doc: GraphicDocument, ids: string[]) {
  const explicit = doc.groups.filter((item) => ids.includes(item.id));
  if (explicit.length === 1) {
    const chosen = required(explicit[0]);
    const children = new Set(groupDescendantIds(doc, chosen.id));
    return selectedGraphicLeafIds(doc, ids).every((id) => children.has(id))
      ? chosen
      : undefined;
  }
  if (explicit.length > 1) return undefined;
  const leaves = selectedGraphicLeafIds(doc, ids);
  if (leaves.length < 2) return undefined;
  return doc.groups
    .filter((item) => {
      const children = groupDescendantIds(doc, item.id);
      return (
        children.length === leaves.length &&
        children.every((id) => leaves.includes(id))
      );
    })
    .sort((a, b) => chain(doc, b.id).length - chain(doc, a.id).length)[0];
}

/** Additive selection toggles effective leaves, rather than the raw group ID.
 * A removed descendant decomposes its selected ancestor into the remaining
 * roots. Explicit complete inner groups retain their selection identity. */
export function toggleGraphicSelection(
  doc: GraphicDocument,
  current: string[],
  added: string[],
): string[] {
  try {
    assertGraph(doc);
    const selected = new Set(selectedGraphicLeafIds(doc, current));
    const incoming = selectedGraphicLeafIds(doc, added);
    const remove =
      incoming.length > 0 && incoming.every((id) => selected.has(id));
    for (const id of incoming) {
      if (remove) selected.delete(id);
      else selected.add(id);
    }
    const explicit = [...new Set([...current, ...added])].filter((id) => {
      if (!doc.groups.some((item) => item.id === id)) return false;
      const descendants = groupDescendantIds(doc, id);
      return (
        descendants.length > 0 &&
        descendants.every((leaf) => selected.has(leaf))
      );
    });
    return rootsOf(doc, [...explicit, ...selected]).map((root) => root.id);
  } catch {
    return [...current];
  }
}

export function groupIsLocked(doc: GraphicDocument, id?: string): boolean {
  return chain(doc, id).some((item) => item.locked);
}

export function groupIsHidden(doc: GraphicDocument, id?: string): boolean {
  return chain(doc, id).some((item) => item.hidden);
}

export const nodeIsLocked = (doc: GraphicDocument, node: GraphicElement) =>
  node.locked || groupIsLocked(doc, node.groupId);
export const nodeIsHidden = (doc: GraphicDocument, node: GraphicElement) =>
  node.hidden || groupIsHidden(doc, node.groupId);

export function selectionWorldBounds(doc: GraphicDocument, ids: string[]): Box {
  const leaves = new Set(selectedGraphicLeafIds(doc, ids));
  return bounds(
    doc.elements
      .filter((node) => leaves.has(node.id))
      .flatMap((node) => {
        const { world } = graphicNodeGeometry(doc, node);
        return boxCorners({ width: node.width, height: node.height }, world);
      }),
  );
}

/** Initialize an identity frame from current descendant geometry in the frame's
 * parent coordinate system. Merely reading a frame never changes the source. */
export function graphicGroupFrame(doc: GraphicDocument, id: string): Frame {
  const item = group(doc, id);
  if (item.frame) return structuredClone(item.frame);
  const parentInverse = inverse(groupParentMatrix(doc, id)),
    leaves = new Set(groupDescendantIds(doc, id));
  const base = bounds(
    doc.elements
      .filter((node) => leaves.has(node.id))
      .flatMap((node) =>
        boxCorners(
          { width: node.width, height: node.height },
          multiply(parentInverse, graphicNodeGeometry(doc, node).world),
        ),
      ),
  );
  return {
    ...base,
    width: Math.max(1, base.width),
    height: Math.max(1, base.height),
    baseX: base.x,
    baseY: base.y,
    baseWidth: Math.max(1, base.width),
    baseHeight: Math.max(1, base.height),
    rotation: 0,
    opacity: 100,
    origin: { x: 0.5, y: 0.5 },
  };
}

function contiguous(doc: GraphicDocument, id: string) {
  const descendants = new Set(groupDescendantIds(doc, id));
  const indexes = doc.elements.flatMap((node, i) =>
    descendants.has(node.id) ? [i] : [],
  );
  const first = indexes[0],
    last = indexes.at(-1);
  return (
    first === undefined ||
    last === undefined ||
    last - first + 1 === indexes.length
  );
}

/** Explicit group operations make a subtree one stacking unit at its first
 * member. Reading an old identity group never changes document order. */
function atomicGroupOrder(
  doc: GraphicDocument,
  ids: string[],
): GraphicDocument {
  let elements = doc.elements;
  for (const id of [...ids].sort(
    (a, b) => chain(doc, b).length - chain(doc, a).length,
  )) {
    const leaves = new Set(groupDescendantIds({ ...doc, elements }, id));
    const members = elements.filter((node) => leaves.has(node.id));
    let placed = false;
    elements = elements.flatMap((node) => {
      if (!leaves.has(node.id)) return [node];
      if (placed) return [];
      placed = true;
      return members;
    });
  }
  return { ...doc, elements };
}

function validNext(doc: GraphicDocument): boolean {
  try {
    assertGraph(doc);
    for (const item of doc.groups) {
      if (!staticEditorGroupSchema.safeParse(item).success) return false;
      if (item.frame && !contiguous(doc, item.id)) return false;
      if (
        item.autoBox &&
        autoBoxChildrenError(item.autoBox, [
          ...doc.elements.filter((n) => n.groupId === item.id),
          ...doc.groups
            .filter((g) => g.groupId === item.id)
            .map((g) => ({ ...g, type: "group" })),
        ])
      )
        return false;
    }
    for (const node of doc.elements) {
      if (
        ![node.x, node.y].every(
          (n) => Number.isFinite(n) && Math.abs(n) <= 1_000_000,
        ) ||
        (node.parentTransform &&
          !affineTransformSchema.safeParse(node.parentTransform).success)
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

function rootsOf(doc: GraphicDocument, ids: string[]): Root[] {
  if (
    new Set(ids).size !== ids.length ||
    ids.some(
      (id) =>
        !doc.groups.some((g) => g.id === id) &&
        !doc.elements.some((n) => n.id === id),
    )
  )
    throw Error("선택한 편집 대상이 없습니다.");
  const leaves = new Set(selectedGraphicLeafIds(doc, ids));
  const explicit = new Set(
    ids.filter((id) => doc.groups.some((g) => g.id === id)),
  );
  const complete = doc.groups
    .filter((item) => {
      const descendants = groupDescendantIds(doc, item.id);
      return (
        (ids.includes(item.id) || descendants.length > 0) &&
        descendants.every((id) => leaves.has(id))
      );
    })
    .map((item) => item.id);
  const whole = new Set(
    complete.filter((id) => {
      if (explicit.has(id)) return true;
      const size = groupDescendantIds(doc, id).length;
      return !complete.some(
        (child) =>
          child !== id &&
          chain(doc, child).some((g) => g.id === id) &&
          (explicit.has(child) ||
            groupDescendantIds(doc, child).length === size),
      );
    }),
  );
  const roots: Root[] = doc.groups
    .filter(
      (item) =>
        whole.has(item.id) &&
        !chain(doc, item.groupId).some((parent) => whole.has(parent.id)),
    )
    .map((item) => ({ id: item.id, kind: "group", parent: item.groupId }));
  roots.push(
    ...doc.elements
      .filter(
        (node) =>
          leaves.has(node.id) &&
          !chain(doc, node.groupId).some((parent) => whole.has(parent.id)),
      )
      .map((node) => ({
        id: node.id,
        kind: "node" as const,
        parent: node.groupId,
      })),
  );
  return roots;
}

function canEdit(doc: GraphicDocument, roots: Root[]) {
  if (!roots.length) return false;
  for (const root of roots) {
    if (root.kind === "node") {
      const node = doc.elements.find((item) => item.id === root.id);
      if (
        !node ||
        nodeIsLocked(doc, node) ||
        doc.groups.some((g) => g.id === node.groupId && g.autoBox)
      )
        return false;
    } else {
      if (groupIsLocked(doc, root.id)) return false;
      if (
        doc.groups.some(
          (item) =>
            chain(doc, item.id).some((g) => g.id === root.id) && item.locked,
        )
      )
        return false;
      const leaves = new Set(groupDescendantIds(doc, root.id));
      if (
        doc.elements.some(
          (node) => leaves.has(node.id) && nodeIsLocked(doc, node),
        )
      )
        return false;
    }
  }
  return true;
}

export function patchGraphicGroup(
  doc: GraphicDocument,
  id: string,
  patch: GroupPatch,
): GraphicDocument {
  try {
    assertGraph(doc);
    const before = group(doc, id);
    if (groupIsLocked(doc, before.groupId)) return doc;
    const onlyUnlock = Object.keys(patch).every((key) => key === "locked");
    if (before.locked && !onlyUnlock) return doc;
    if (
      patch.frame &&
      !canEdit(doc, [{ id, kind: "group", parent: before.groupId }])
    )
      return doc;
    const { frame: _framePatch, ...metadata } = patch;
    const next: GraphicGroup = { ...before, ...metadata, id };
    if (patch.frame) {
      const current = graphicGroupFrame(doc, id);
      const frame = { ...current, ...patch.frame };
      if (patch.frame.origin) {
        const dx = frame.origin.x - current.origin.x,
          dy = frame.origin.y - current.origin.y;
        // A different pivot represents the same pose until another frame value
        // is explicitly edited. Compensate for its change in frame translation.
        const matrix = groupMatrix({ id, name: before.name, frame });
        if (patch.frame.x === undefined)
          frame.x +=
            -dx * frame.width +
            matrix[0] * dx * frame.baseWidth +
            matrix[2] * dy * frame.baseHeight;
        if (patch.frame.y === undefined)
          frame.y +=
            -dy * frame.height +
            matrix[1] * dx * frame.baseWidth +
            matrix[3] * dy * frame.baseHeight;
      }
      next.frame = frame;
    }
    let result = {
      ...doc,
      groups: doc.groups.map((item) => (item.id === id ? next : item)),
    };
    if (patch.frame) result = atomicGroupOrder(result, [id]);
    return validNext(result) ? result : doc;
  } catch {
    return doc;
  }
}

export function moveGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
  worldDelta: Point,
): GraphicDocument {
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids);
    if (
      !canEdit(doc, roots) ||
      ![worldDelta.x, worldDelta.y].every(Number.isFinite)
    )
      return doc;
    const groups = new Map<string, GraphicGroup>(),
      nodes = new Map<string, GraphicElement>();
    for (const root of roots) {
      if (root.kind === "group") {
        const item = group(doc, root.id),
          frame = graphicGroupFrame(doc, root.id);
        const delta = transformDelta(
          worldDelta,
          inverse(groupParentMatrix(doc, root.id)),
        );
        groups.set(root.id, {
          ...item,
          frame: { ...frame, x: frame.x + delta.x, y: frame.y + delta.y },
        });
      } else {
        const node = doc.elements.find((item) => item.id === root.id);
        if (!node) continue;
        const delta = transformDelta(
          worldDelta,
          inverse(nodeParentMatrix(doc, node)),
        );
        nodes.set(root.id, {
          ...node,
          x: node.x + delta.x,
          y: node.y + delta.y,
        });
      }
    }
    const result = atomicGroupOrder(
      {
        ...doc,
        groups: doc.groups.map((item) => groups.get(item.id) ?? item),
        elements: doc.elements.map((node) => nodes.get(node.id) ?? node),
      },
      [...groups.keys()],
    );
    return validNext(result) ? result : doc;
  } catch {
    return doc;
  }
}

export function groupGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
): GraphicDocument {
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids);
    if (
      roots.length < 2 ||
      doc.groups.length >= 100 ||
      !canEdit(doc, roots) ||
      new Set(roots.map((r) => r.parent)).size !== 1
    )
      return doc;
    const id = crypto.randomUUID(),
      parent = roots[0]?.parent;
    const groupIds = new Set(
      roots.filter((r) => r.kind === "group").map((r) => r.id),
    );
    const nodeIds = new Set(
      roots.filter((r) => r.kind === "node").map((r) => r.id),
    );
    const result: GraphicDocument = {
      ...doc,
      groups: [
        ...doc.groups.map((item) =>
          groupIds.has(item.id) ? { ...item, groupId: id } : item,
        ),
        {
          id,
          name: nextGraphicName(doc, "그룹"),
          ...(parent ? { groupId: parent } : {}),
        },
      ],
      elements: doc.elements.map((node) =>
        nodeIds.has(node.id) ? { ...node, groupId: id } : node,
      ),
    };
    const ordered = atomicGroupOrder(result, [id]);
    return validNext(ordered) ? ordered : doc;
  } catch {
    return doc;
  }
}

export function ungroupGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
): GraphicDocument {
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids).filter((r) => r.kind === "group");
    if (!canEdit(doc, roots)) return doc;
    let result = doc;
    for (const root of roots) {
      const removed = group(result, root.id),
        matrix = groupMatrix(removed),
        opacity = (removed.frame?.opacity ?? 100) / 100,
        translationOnly =
          matrix[0] === 1 &&
          matrix[1] === 0 &&
          matrix[2] === 0 &&
          matrix[3] === 1,
        identity = translationOnly && matrix[4] === 0 && matrix[5] === 0,
        parent = removed.groupId ? { groupId: removed.groupId } : {};
      result = {
        ...result,
        groups: result.groups
          .filter((item) => item.id !== root.id)
          .map((item) => {
            if (item.groupId !== root.id) return item;
            const { groupId: _oldParent, ...raw } = item;
            return {
              ...raw,
              ...parent,
              ...(!identity
                ? {
                    parentTransform: multiply(
                      matrix,
                      item.parentTransform ?? IDENTITY,
                    ),
                  }
                : {}),
              ...(opacity !== 1
                ? {
                    frame: {
                      ...graphicGroupFrame(result, item.id),
                      opacity: (item.frame?.opacity ?? 100) * opacity,
                    },
                  }
                : {}),
              ...(removed.hidden ? { hidden: true } : {}),
            };
          }),
        elements: result.elements.map((node) => {
          if (node.groupId !== root.id) return node;
          const { groupId: _oldParent, ...raw } = node;
          // Removing an identity group retains optional keys exactly. A simple
          // translation can be folded into authored x/y, preserving ordinary
          // single-element editing after a moved legacy group is released.
          const geometry = identity
            ? {}
            : translationOnly && !node.parentTransform
              ? { x: node.x + matrix[4], y: node.y + matrix[5] }
              : {
                  parentTransform: multiply(
                    matrix,
                    node.parentTransform ?? IDENTITY,
                  ),
                };
          return {
            ...raw,
            ...parent,
            ...geometry,
            opacity: node.opacity * opacity,
            hidden: node.hidden || !!removed.hidden,
            ...(node.compound && opacity !== 1
              ? {
                  compound: {
                    ...node.compound,
                    sources: node.compound.sources.map((source) => ({
                      ...source,
                      node: {
                        ...source.node,
                        opacity: source.node.opacity * opacity,
                      },
                    })),
                  },
                }
              : {}),
          };
        }),
      };
    }
    return validNext(result) ? result : doc;
  } catch {
    return doc;
  }
}

export function duplicateGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
): { doc: GraphicDocument; ids: string[] } {
  const unchanged = { doc, ids: [] };
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids);
    if (!canEdit(doc, roots)) return unchanged;
    const groupRoots = roots.filter((r) => r.kind === "group").map((r) => r.id);
    const sourceGroups = doc.groups.filter((item) =>
      chain(doc, item.id).some((g) => groupRoots.includes(g.id)),
    );
    const leaves = new Set(selectedGraphicLeafIds(doc, ids)),
      source = doc.elements.filter((node) => leaves.has(node.id));
    if (
      doc.groups.length + sourceGroups.length > 100 ||
      graphicElementCount(doc) +
        graphicElementCount({ ...doc, elements: source }) >
        100
    )
      return unchanged;
    const groupIds = new Map(
      sourceGroups.map((item) => [item.id, crypto.randomUUID()]),
    );
    const allocate = graphicNameAllocator(doc);
    const copyName = (name: string) => graphicCopyName(allocate, name);
    const copies = source.map((node) => ({
      ...structuredClone(node),
      id: crypto.randomUUID(),
      name: copyName(node.name),
      groupId: node.groupId
        ? (groupIds.get(node.groupId) ?? node.groupId)
        : undefined,
      ...(node.compound
        ? { compound: copyCompound(node.compound, copyName) }
        : {}),
    }));
    const nodeIds = new Map(
      source.map((node, i) => [node.id, copies[i]?.id ?? node.id]),
    );
    const rootLeaves = (root: Root) =>
      new Set(
        root.kind === "group" ? groupDescendantIds(doc, root.id) : [root.id],
      );
    const nestedUnits = roots
      .filter((root) => root.parent !== undefined)
      .map((root) => {
        const members = rootLeaves(root);
        return {
          members,
          last: doc.elements.reduce(
            (last, element, index) => (members.has(element.id) ? index : last),
            -1,
          ),
        };
      });
    const topLevelLeaves = new Set(
      roots
        .filter((root) => root.parent === undefined)
        .flatMap((root) => [...rootLeaves(root)]),
    );
    const matchingCopies = (members: Set<string>) =>
      copies.filter((_copy, index) => members.has(required(source[index]).id));
    let result = reconcileMotion(
      {
        ...doc,
        groups: [
          ...doc.groups,
          ...sourceGroups.map((item) => ({
            ...structuredClone(item),
            id: required(groupIds.get(item.id)),
            ...(item.autoBox
              ? {
                  autoBox: {
                    ...item.autoBox,
                    textId: required(nodeIds.get(item.autoBox.textId)),
                    backgroundId: required(
                      nodeIds.get(item.autoBox.backgroundId),
                    ),
                  },
                }
              : {}),
            name: copyName(item.name),
            groupId: item.groupId
              ? (groupIds.get(item.groupId) ?? item.groupId)
              : undefined,
          })),
        ],
        // Root copies retain the original stack and append above it. Nested
        // copies stay next to their source unit inside the parent's subtree.
        elements: [
          ...doc.elements.flatMap((node, index) => {
            const result = [node];
            for (const unit of nestedUnits) {
              if (index === unit.last)
                result.push(...matchingCopies(unit.members));
            }
            return result;
          }),
          ...matchingCopies(topLevelLeaves),
        ],
      },
      Object.fromEntries(nodeIds),
    );
    const selected = roots.map((root) =>
      root.kind === "group"
        ? required(groupIds.get(root.id))
        : required(nodeIds.get(root.id)),
    );
    result = moveGraphicSelection(result, selected, { x: 24, y: 24 });
    return validNext(result)
      ? { doc: result, ids: copies.map((node) => node.id) }
      : unchanged;
  } catch {
    return unchanged;
  }
}

export function removeGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
): GraphicDocument {
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids);
    if (!canEdit(doc, roots)) return doc;
    const leaves = new Set(selectedGraphicLeafIds(doc, ids)),
      removedGroups = roots.filter((r) => r.kind === "group").map((r) => r.id);
    let result = {
      ...doc,
      elements: doc.elements.filter((node) => !leaves.has(node.id)),
      groups: doc.groups.filter(
        (item) =>
          !chain(doc, item.id).some((g) => removedGroups.includes(g.id)),
      ),
    };
    result = {
      ...result,
      groups: result.groups.filter(
        (item) => groupDescendantIds(result, item.id).length > 0,
      ),
    };
    return validNext(result) ? reconcileMotion(result) : doc;
  } catch {
    return doc;
  }
}

export function alignGraphicSelection(
  doc: GraphicDocument,
  ids: string[],
  mode: "left" | "center" | "right" | "top" | "middle" | "bottom",
  geometry = doc,
): GraphicDocument {
  try {
    assertGraph(doc);
    const roots = rootsOf(doc, ids);
    if (!canEdit(doc, roots)) return doc;
    const target =
      roots.length === 1
        ? { x: 0, y: 0, width: doc.width, height: doc.height }
        : selectionWorldBounds(geometry, ids);
    let result = doc;
    for (const root of roots) {
      const box = selectionWorldBounds(geometry, [root.id]);
      const x =
        mode === "left"
          ? target.x
          : mode === "center"
            ? target.x + (target.width - box.width) / 2
            : mode === "right"
              ? target.x + target.width - box.width
              : box.x;
      const y =
        mode === "top"
          ? target.y
          : mode === "middle"
            ? target.y + (target.height - box.height) / 2
            : mode === "bottom"
              ? target.y + target.height - box.height
              : box.y;
      const next = moveGraphicSelection(result, [root.id], {
        x: x - box.x,
        y: y - box.y,
      });
      if (next === result && (x !== box.x || y !== box.y)) return doc;
      result = next;
    }
    return validNext(result) ? result : doc;
  } catch {
    return doc;
  }
}

export function moveGraphicSelectionLayer(
  doc: GraphicDocument,
  ids: string[],
  direction: 1 | -1,
): GraphicDocument {
  try {
    assertGraph(doc);
    const selected = rootsOf(doc, ids);
    if (
      !canEdit(doc, selected) ||
      new Set(selected.map((root) => root.parent)).size !== 1
    )
      return doc;
    const parent = selected[0]?.parent;
    const siblings: Root[] = [
      ...doc.groups
        .filter((item) => item.groupId === parent)
        .map((item) => ({ id: item.id, kind: "group" as const, parent })),
      ...doc.elements
        .filter((node) => node.groupId === parent)
        .map((node) => ({ id: node.id, kind: "node" as const, parent })),
    ];
    const ordered = atomicGroupOrder(
      doc,
      siblings.filter((root) => root.kind === "group").map((root) => root.id),
    );
    const units = siblings
      .map((root) => ({
        root,
        ids:
          root.kind === "group" ? groupDescendantIds(doc, root.id) : [root.id],
      }))
      .filter((unit) => unit.ids.length);
    const index = (unit: { ids: string[] }) =>
      ordered.elements.findIndex((node) => unit.ids.includes(node.id));
    units.sort((a, b) => index(a) - index(b));
    const selectedRoots = new Set(selected.map((root) => root.id));
    const start = direction === 1 ? units.length - 2 : 1;
    for (
      let i = start;
      direction === 1 ? i >= 0 : i < units.length;
      i -= direction
    ) {
      const a = units[i],
        b = units[i + direction];
      if (
        a &&
        b &&
        selectedRoots.has(a.root.id) &&
        !selectedRoots.has(b.root.id)
      ) {
        units[i] = b;
        units[i + direction] = a;
      }
    }
    const siblingIds = new Set(units.flatMap((unit) => unit.ids));
    const reordered = units.flatMap((unit) =>
      ordered.elements.filter((node) => unit.ids.includes(node.id)),
    );
    let at = 0;
    const result = {
      ...doc,
      elements: ordered.elements.map((node) =>
        siblingIds.has(node.id) ? required(reordered[at++]) : node,
      ),
    };
    return validNext(result) ? result : doc;
  } catch {
    return doc;
  }
}
