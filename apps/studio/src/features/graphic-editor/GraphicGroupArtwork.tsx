import { staticEditorGroupMatrix } from "@webcg/contracts";
import { Children, isValidElement, type ReactNode } from "react";
import type { GraphicDocument } from "./graphic-document";

/** The same atomic group order and opacity boundary as the compiled Scene. */
export function GraphicGroupArtwork({
  document: doc,
  children,
}: {
  document: GraphicDocument;
  children: ReactNode;
}) {
  const content = new Map<string, ReactNode>();
  for (const child of Children.toArray(children))
    if (isValidElement<{ "data-element-id": string }>(child))
      content.set(child.props["data-element-id"], child);
  const groups = new Map(doc.groups.map((g) => [g.id, g]));
  const rendered = new Set(
    doc.groups
      .filter((g) => g.frame || g.parentTransform || g.hidden)
      .map((g) => g.id),
  );
  const effectiveParent = (id: string | undefined) => {
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      if (rendered.has(id)) return id;
      seen.add(id);
      id = groups.get(id)?.groupId;
    }
    return undefined;
  };
  const positions = new Map(doc.elements.map((n, i) => [n.id, i]));
  const first = (id: string): number =>
    Math.min(
      ...doc.elements
        .filter((n) => {
          let parent = n.groupId;
          const seen = new Set<string>();
          while (parent && !seen.has(parent)) {
            if (parent === id) return true;
            seen.add(parent);
            parent = groups.get(parent)?.groupId;
          }
          return false;
        })
        .map((n) => positions.get(n.id) ?? 0),
    );
  const draw = (parent: string | undefined, depth: number): ReactNode => {
    if (depth > 16) return null;
    const units = [
      ...doc.elements
        .filter((n) => effectiveParent(n.groupId) === parent)
        .map((n) => ({
          id: n.id,
          group: false,
          position: positions.get(n.id) ?? 0,
        })),
      ...doc.groups
        .filter(
          (g) => rendered.has(g.id) && effectiveParent(g.groupId) === parent,
        )
        .map((g) => ({ id: g.id, group: true, position: first(g.id) })),
    ].sort((a, b) => a.position - b.position);
    return units.map((unit) => {
      if (!unit.group) return content.get(unit.id) ?? null;
      const group = groups.get(unit.id);
      if (!group) return null;
      return (
        <g
          key={group.id}
          data-group-id={group.id}
          transform={`matrix(${staticEditorGroupMatrix(group).join(" ")})`}
          opacity={group.hidden ? 0 : (group.frame?.opacity ?? 100) / 100}
        >
          {draw(group.id, depth + 1)}
        </g>
      );
    });
  };
  return <>{draw(undefined, 0)}</>;
}
