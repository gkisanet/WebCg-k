import {
  type AutoBox,
  autoBoxControlsProperty,
  autoBoxSchema,
  staticEditorGroupMatrix,
} from "@webcg/contracts";
import { layoutAutoBox, multiply } from "@webcg/scene";
import { graphicElementCount } from "./graphic-boolean";
import {
  type GraphicDocument,
  type GraphicElement,
  newGraphicElement,
} from "./graphic-document";
import { resolveGraphicFlows } from "./graphic-flow";
import {
  nodeIsLocked,
  patchGraphicGroup,
  selectedGraphicLeafIds,
} from "./graphic-groups";
import { nextGraphicName } from "./graphic-names";
import type { GraphicTextLayout } from "./graphic-text";

const projections = new WeakSet<GraphicDocument>();
export type MeasureGraphicText = (node: GraphicElement) => GraphicTextLayout;

/** Derived geometry is shared by artwork, hit testing and inspectors, never saved implicitly. */
export function resolveGraphicAutoBoxes(
  doc: GraphicDocument,
  measure: MeasureGraphicText,
): GraphicDocument {
  if (projections.has(doc) || !doc.groups.some((g) => g.autoBox || g.flow))
    return doc;
  const elements = new Map(doc.elements.map((node) => [node.id, node]));
  const groups = doc.groups.map((group) => {
    const rule = group.autoBox,
      frame = group.frame;
    if (!rule || !frame) return group;
    const text = elements.get(rule.textId),
      background = elements.get(rule.backgroundId);
    if (!text || !background) return group;
    const result = layoutAutoBox(
      rule,
      { width: frame.baseWidth, height: frame.baseHeight },
      (area) => measure({ ...text, ...area, textMetrics: undefined }),
    );
    const desired = multiply(
      staticEditorGroupMatrix({ ...group, parentTransform: undefined }),
      [1, 0, 0, 1, result.offset.x, result.offset.y],
    );
    const nextFrame = {
      ...frame,
      x: 0,
      y: 0,
      baseWidth: result.width,
      baseHeight: result.height,
      width: (frame.width / frame.baseWidth) * result.width,
      height: (frame.height / frame.baseHeight) * result.height,
    };
    const candidate = staticEditorGroupMatrix({
      ...group,
      parentTransform: undefined,
      frame: nextFrame,
    });
    nextFrame.x = desired[4] - candidate[4];
    nextFrame.y = desired[5] - candidate[5];
    elements.set(background.id, {
      ...background,
      x: 0,
      y: 0,
      width: result.width,
      height: result.height,
    });
    elements.set(text.id, { ...text, ...result.text, textMetrics: undefined });
    return { ...group, frame: nextFrame };
  });
  const result = resolveGraphicFlows(
    {
      ...doc,
      groups,
      elements: doc.elements.map((node) => elements.get(node.id) ?? node),
    },
    measure,
  );
  projections.add(result);
  return result;
}

export function autoBoxSelectionError(
  doc: GraphicDocument,
  ids: string[],
): string | null {
  const nodes = doc.elements.filter((n) =>
    selectedGraphicLeafIds(doc, ids).includes(n.id),
  );
  if (
    nodes.filter((n) => n.type === "text").length !== 1 ||
    nodes.length > 2 ||
    nodes.some((n) => n.type === "image")
  )
    return "텍스트 하나 또는 사각형과 텍스트를 선택하세요.";
  if (
    doc.groups.length >= 100 ||
    (nodes.length === 1 && graphicElementCount(doc) >= 100)
  )
    return "요소와 그룹은 최대 100개입니다.";
  if (
    nodes.some(
      (n) =>
        nodeIsLocked(doc, n) ||
        n.hidden ||
        n.rotation ||
        n.parentTransform ||
        n.compound,
    ) ||
    new Set(nodes.map((n) => n.groupId)).size !== 1
  )
    return "같은 그룹 안의 잠기지 않은 텍스트와 사각형을 선택하세요. 개별 회전·변형은 먼저 해제하세요.";
  if (
    nodes.some((n) =>
      doc.groups.some((g) => g.id === n.groupId && (g.autoBox || g.flow)),
    )
  )
    return "이미 자동 상자에 속한 요소입니다.";
  return null;
}

export function createGraphicAutoBox(
  doc: GraphicDocument,
  ids: string[],
  measure: MeasureGraphicText,
) {
  const error = autoBoxSelectionError(doc, ids);
  if (error) throw Error(error);
  const nodes = doc.elements.filter((n) =>
    selectedGraphicLeafIds(doc, ids).includes(n.id),
  );
  const text = nodes.find((n) => n.type === "text");
  if (!text) throw Error("텍스트를 선택하세요.");
  const existing = nodes.find((n) => n.type === "rect");
  const natural = measure({
    ...text,
    width: 1_000_000,
    height: 1_000_000,
    textFit: "none",
    textMetrics: undefined,
  });
  const background = existing ?? {
    ...newGraphicElement("rect"),
    x: text.x - 16,
    y: text.y - 8,
    width: (natural.contentWidth ?? text.width) + 32,
    height: (natural.contentHeight ?? text.fontSize) + 16,
    name: nextGraphicName(doc, "배경"),
  };
  const left = Math.max(0, Math.min(1000, text.x - background.x)),
    top = Math.max(0, Math.min(1000, text.y - background.y));
  const padding = {
    left,
    top,
    right: existing
      ? Math.max(
          0,
          Math.min(
            1000,
            background.x +
              background.width -
              text.x -
              (natural.contentWidth ?? text.width),
          ),
        )
      : 16,
    bottom: existing
      ? Math.max(
          0,
          Math.min(
            1000,
            background.y +
              background.height -
              text.y -
              (natural.contentHeight ?? text.fontSize),
          ),
        )
      : 8,
  };
  const rule: AutoBox = autoBoxSchema.parse({
    textId: text.id,
    backgroundId: background.id,
    width: "hug",
    height: "hug",
    padding,
    minWidth: 1,
    maxWidth: Math.max(doc.width, padding.left + padding.right + 1),
    minHeight: 1,
    maxHeight: Math.max(doc.height, padding.top + padding.bottom + 1),
    anchor: { x: 0, y: 0 },
    verticalAlign: "top",
    textFit: "wrap",
    minFontSize: Math.min(text.fontSize, text.minFontSize ?? 12),
    maxLines: text.maxLines ?? 3,
  });
  const id = crypto.randomUUID();
  const group = {
    id,
    name: nextGraphicName(doc, "자동 상자"),
    groupId: text.groupId,
    autoBox: rule,
    frame: {
      x: background.x,
      y: background.y,
      width: background.width,
      height: background.height,
      baseX: 0,
      baseY: 0,
      baseWidth: background.width,
      baseHeight: background.height,
      rotation: 0,
      opacity: 100,
      origin: { x: 0 as const, y: 0 as const },
    },
  };
  const exposed = (node: GraphicElement) =>
    node.exposed?.filter((key) => !autoBoxControlsProperty(key));
  const children = [
    { ...background, exposed: exposed(background), groupId: id, x: 0, y: 0 },
    {
      ...text,
      exposed: exposed(text),
      textFit: undefined,
      minFontSize: undefined,
      maxLines: undefined,
      groupId: id,
      x: padding.left,
      y: padding.top,
      textMetrics: undefined,
    },
  ];
  // Insert at the text layer; keep the pair contiguous in document stacking order.
  return {
    id,
    document: {
      ...doc,
      groups: [...doc.groups, group],
      elements: doc.elements.flatMap((node) =>
        node.id === text.id
          ? children
          : node.id === background.id
            ? []
            : [node],
      ),
    },
  };
}

/** Explicitly freezing the current geometry is the only path that persists a projection. */
export function freezeGraphicAutoBox(
  doc: GraphicDocument,
  id: string,
  measure: MeasureGraphicText,
): GraphicDocument {
  const group = doc.groups.find((g) => g.id === id);
  if (
    !(group?.autoBox || group?.flow) ||
    doc.elements.some((n) => n.groupId === id && nodeIsLocked(doc, n))
  )
    return doc;
  const projected = resolveGraphicAutoBoxes(doc, measure);
  return {
    ...doc,
    groups: doc.groups.map((g) => {
      if (g.id !== id) return g;
      const {
        autoBox: _rule,
        flow: _flow,
        ...frozen
      } = projected.groups.find((p) => p.id === id) ?? g;
      return {
        ...frozen,
        // Replace generated labels, including copied boxes; retain authored names.
        name: /^자동 상자(?: [1-9]\d*)?(?: 복사(?: [1-9]\d*)?)*$/.test(
          frozen.name,
        )
          ? nextGraphicName(doc, "그룹")
          : frozen.name,
      };
    }),
    elements: doc.elements.map((n) =>
      n.groupId === id
        ? (projected.elements.find((p) => p.id === n.id) ?? n)
        : n,
    ),
  };
}

/** Dragging fixes the resized axes, preserving the displayed top-left, font and group scale. */
export function resizeGraphicAutoBox(
  doc: GraphicDocument,
  id: string,
  width: number,
  height: number,
  measure: MeasureGraphicText,
) {
  const group = doc.groups.find((g) => g.id === id),
    rule = group?.autoBox,
    frame = group?.frame;
  if (!group || !rule || !frame) return doc;
  const shown = resolveGraphicAutoBoxes(doc, measure).groups.find(
    (g) => g.id === id,
  );
  if (!shown?.frame) return doc;
  const changeWidth = Math.abs(width - shown.frame.width) > 0.0001;
  const changeHeight = Math.abs(height - shown.frame.height) > 0.0001;
  if (!changeWidth && !changeHeight) return doc;
  const w = Math.max(
    rule.minWidth,
    rule.padding.left + rule.padding.right + 1,
    Math.min(7680, (width * frame.baseWidth) / frame.width),
  );
  const h = Math.max(
    rule.minHeight,
    rule.padding.top + rule.padding.bottom + 1,
    Math.min(7680, (height * frame.baseHeight) / frame.height),
  );
  const resized = {
    ...shown.frame,
    x: 0,
    y: 0,
    width: (w * frame.width) / frame.baseWidth,
    height: (h * frame.height) / frame.baseHeight,
    baseWidth: w,
    baseHeight: h,
  };
  const desired = staticEditorGroupMatrix({
    ...shown,
    parentTransform: undefined,
  });
  const candidate = staticEditorGroupMatrix({
    ...shown,
    parentTransform: undefined,
    frame: resized,
  });
  resized.x = desired[4] - candidate[4];
  resized.y = desired[5] - candidate[5];
  return patchGraphicGroup(doc, id, {
    autoBox: {
      ...rule,
      width: changeWidth ? "fixed" : rule.width,
      height: changeHeight ? "fixed" : rule.height,
      maxWidth: Math.max(rule.maxWidth, w),
      maxHeight: Math.max(rule.maxHeight, h),
    },
    frame: resized,
  });
}

/** Apply frame controls around the displayed pivot, then convert back to authored reference geometry. */
export function patchGraphicAutoBoxFrame(
  doc: GraphicDocument,
  id: string,
  delta: Partial<NonNullable<GraphicDocument["groups"][number]["frame"]>>,
  measure: MeasureGraphicText,
) {
  const original = doc.groups.find((g) => g.id === id);
  if (original?.flow && original.frame) {
    const projected = resolveGraphicAutoBoxes(doc, measure),
      changed = patchGraphicGroup(projected, id, { frame: delta });
    const displayed = changed.groups.find((g) => g.id === id)?.frame;
    if (!displayed) return doc;
    const desired = staticEditorGroupMatrix({
      ...original,
      frame: displayed,
      parentTransform: undefined,
    });
    const frame = {
      ...original.frame,
      width: (displayed.width * original.frame.baseWidth) / displayed.baseWidth,
      height:
        (displayed.height * original.frame.baseHeight) / displayed.baseHeight,
      rotation: displayed.rotation,
      origin: displayed.origin,
      opacity: displayed.opacity,
      x: 0,
      y: 0,
    };
    const matrix = staticEditorGroupMatrix({
      ...original,
      frame,
      parentTransform: undefined,
    });
    frame.x = desired[4] - matrix[4];
    frame.y = desired[5] - matrix[5];
    return patchGraphicGroup(doc, id, { frame });
  }
  if (!original?.autoBox || !original.frame)
    return patchGraphicGroup(doc, id, { frame: delta });
  const projected = resolveGraphicAutoBoxes(doc, measure);
  const changed = patchGraphicGroup(projected, id, { frame: delta });
  if (changed === projected) return doc;
  const displayed = changed.groups.find((g) => g.id === id);
  if (!displayed?.frame) return doc;
  const desired = staticEditorGroupMatrix({
    ...displayed,
    parentTransform: undefined,
  });
  const frame = {
    ...original.frame,
    rotation: displayed.frame.rotation,
    origin: displayed.frame.origin,
    opacity: displayed.frame.opacity,
    x: 0,
    y: 0,
  };
  const matrix = multiply(
    staticEditorGroupMatrix({ ...original, parentTransform: undefined, frame }),
    [
      1,
      0,
      0,
      1,
      (frame.baseWidth - displayed.frame.baseWidth) * original.autoBox.anchor.x,
      (frame.baseHeight - displayed.frame.baseHeight) *
        original.autoBox.anchor.y,
    ],
  );
  frame.x = desired[4] - matrix[4];
  frame.y = desired[5] - matrix[5];
  return patchGraphicGroup(doc, id, { frame });
}

function autoBoxReferenceFrame(
  group: GraphicDocument["groups"][number],
  width: number,
  height: number,
) {
  const before = group.frame,
    rule = group.autoBox;
  if (!before || !rule) throw Error("자동 상자 기준 프레임이 없습니다.");
  const desired = multiply(
    staticEditorGroupMatrix({ ...group, parentTransform: undefined }),
    [
      1,
      0,
      0,
      1,
      (before.baseWidth - width) * rule.anchor.x,
      (before.baseHeight - height) * rule.anchor.y,
    ],
  );
  const frame = {
    ...before,
    x: 0,
    y: 0,
    width: (before.width * width) / before.baseWidth,
    height: (before.height * height) / before.baseHeight,
    baseWidth: width,
    baseHeight: height,
  };
  const candidate = staticEditorGroupMatrix({
    ...group,
    parentTransform: undefined,
    frame,
  });
  frame.x = desired[4] - candidate[4];
  frame.y = desired[5] - candidate[5];
  return frame;
}
export function setGraphicAutoBoxSize(
  doc: GraphicDocument,
  id: string,
  axis: "width" | "height",
  value: number,
) {
  const group = doc.groups.find((g) => g.id === id);
  if (!group?.autoBox || !group.frame) return doc;
  const rule = group.autoBox;
  const size = Math.max(
    axis === "width" ? rule.minWidth : rule.minHeight,
    (axis === "width"
      ? rule.padding.left + rule.padding.right
      : rule.padding.top + rule.padding.bottom) + 1,
    Math.min(7680, value),
  );
  return patchGraphicGroup(doc, id, {
    autoBox: {
      ...rule,
      [axis]: "fixed",
      ...(axis === "width"
        ? { maxWidth: Math.max(rule.maxWidth, size) }
        : { maxHeight: Math.max(rule.maxHeight, size) }),
    },
    frame: autoBoxReferenceFrame(
      group,
      axis === "width" ? size : group.frame.baseWidth,
      axis === "height" ? size : group.frame.baseHeight,
    ),
  });
}
