import { staticEditorGroupMatrix } from "@webcg/contracts";
import type { GraphicDocument } from "./graphic-document";
import type { GraphicTextLayout } from "./graphic-text";

/** Source remains intact; this projection is shared by hit testing and artwork. */
export function resolveGraphicFlows(
  doc: GraphicDocument,
  measure: (node: GraphicDocument["elements"][number]) => GraphicTextLayout,
): GraphicDocument {
  if (!doc.groups.some((g) => g.flow)) return doc;
  const nodes = new Map(doc.elements.map((n) => [n.id, n]));
  const groups = new Map(doc.groups.map((g) => [g.id, g]));
  for (const group of doc.groups) {
    if (!group.flow || !group.frame) continue;
    const children = doc.elements.filter((n) => n.groupId === group.id);
    const height = Math.max(
      group.frame.baseHeight,
      ...children.map((n) => Math.max(n.height, n.fontSize * 1.8)),
    );
    const frame = {
      ...group.frame,
      baseHeight: height,
      height: (height * group.frame.height) / group.frame.baseHeight,
    };
    const desired = staticEditorGroupMatrix({
      ...group,
      parentTransform: undefined,
    });
    const candidate = staticEditorGroupMatrix({
      ...group,
      frame,
      parentTransform: undefined,
    });
    frame.x += desired[4] - candidate[4];
    frame.y += desired[5] - candidate[5];
    groups.set(group.id, { ...group, frame });
    const layouts = children.map((n) =>
      measure({
        ...n,
        width: 1_000_000,
        textFit: "none",
        textMetrics: undefined,
      }),
    );
    const baseline = Math.max(
      0,
      ...layouts.map((l) => l.lines[0]?.y ?? l.fontSize),
    );
    let x = 0;
    children.forEach((n, i) => {
      const layout = layouts[i];
      if (!layout) return;
      const childHeight = Math.max(n.height, n.fontSize * 1.8),
        width = Math.min(
          group.frame?.baseWidth ?? doc.width,
          Math.max(1, layout.contentWidth ?? n.width),
        );
      const y =
        group.flow?.align === "baseline"
          ? baseline - (layout.lines[0]?.y ?? layout.fontSize)
          : group.flow?.align === "middle"
            ? height / 2 - childHeight / 2
            : group.flow?.align === "bottom"
              ? height - childHeight
              : 0;
      nodes.set(n.id, { ...n, x, y, width, height: childHeight });
      x += width + (group.flow?.gap ?? 0);
    });
  }
  return {
    ...doc,
    groups: doc.groups.map((g) => groups.get(g.id) ?? g),
    elements: doc.elements.map((n) => nodes.get(n.id) ?? n),
  };
}
