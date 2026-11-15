export type GraphicSnapPoint = { x: number; y: number };
export type GraphicSnapBox = GraphicSnapPoint & {
  width: number;
  height: number;
};
export type GraphicSnapLines = {
  vertical: number[];
  horizontal: number[];
};

// The v1 tolerance is measured in document pixels, independently of canvas zoom.
export const GRAPHIC_SNAP_DISTANCE = 8;
const uniqueSorted = (values: number[]) =>
  [...new Set(values)].sort((a, b) => a - b);

/** All boxes are in document coordinates. The caller supplies world bounds for
 * transformed elements and omits hidden elements from the target list. */
export function collectGraphicSnapLines({
  elements,
  excludedIds,
  zones,
  width,
  height,
}: {
  elements: readonly (GraphicSnapBox & { id: string })[];
  excludedIds: readonly string[];
  zones: readonly GraphicSnapBox[];
  width: number;
  height: number;
}): GraphicSnapLines {
  const excluded = new Set(excludedIds);
  const vertical = [width / 2],
    horizontal = [height / 2];
  for (const box of [
    ...zones,
    ...elements.filter((element) => !excluded.has(element.id)),
  ]) {
    vertical.push(box.x, box.x + box.width);
    horizontal.push(box.y, box.y + box.height);
  }
  return {
    vertical: uniqueSorted(vertical),
    horizontal: uniqueSorted(horizontal),
  };
}

function snapAxis(edges: readonly number[], lines: readonly number[]) {
  let best:
    | { delta: number; distance: number; line: number; edge: number }
    | undefined;
  for (const [edge, position] of edges.entries()) {
    for (const line of lines) {
      const delta = line - position,
        distance = Math.abs(delta);
      if (distance >= GRAPHIC_SNAP_DISTANCE) continue;
      if (
        !best ||
        distance < best.distance ||
        (distance === best.distance &&
          (line < best.line || (line === best.line && edge < best.edge)))
      )
        best = { delta, distance, line, edge };
    }
  }
  if (!best) return { delta: 0, guides: [] };
  const delta = best.delta;
  // Both edges may agree on one translation. Show only lines that agree with
  // the chosen result, instead of every nearby but conflicting candidate.
  const guides = uniqueSorted(
    lines.filter((line) =>
      edges.some((position) => Math.abs(position + delta - line) < 1e-8),
    ),
  );
  return { delta, guides };
}

/** Move a selection's world box by one common delta; member spacing is retained. */
export function snapGraphicMove(
  box: GraphicSnapBox,
  lines: GraphicSnapLines,
): { delta: GraphicSnapPoint; guides: GraphicSnapLines } {
  const x = snapAxis([box.x, box.x + box.width], lines.vertical),
    y = snapAxis([box.y, box.y + box.height], lines.horizontal);
  return {
    delta: { x: x.delta, y: y.delta },
    guides: { vertical: x.guides, horizontal: y.guides },
  };
}

/** Snap only the moving resize edge coordinates. An empty axis target list keeps
 * that coordinate unchanged. Proportional resize bypasses this helper. */
export function snapGraphicResize(
  point: GraphicSnapPoint,
  lines: GraphicSnapLines,
): { point: GraphicSnapPoint; guides: GraphicSnapLines } {
  const x = snapAxis([point.x], lines.vertical),
    y = snapAxis([point.y], lines.horizontal);
  return {
    point: { x: point.x + x.delta, y: point.y + y.delta },
    guides: { vertical: x.guides, horizontal: y.guides },
  };
}
