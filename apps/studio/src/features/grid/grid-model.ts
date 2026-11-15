/** Isolated UI model. Cells share edges; moving one edge preserves all other line positions. */
export type GridRect = { x: number; y: number; width: number; height: number };
export type GridCell = GridRect & { id: string; name: string; kind: "area" };
type LegacyNode =
  | { id: string; name: string; kind: "area" }
  | {
      id: string;
      kind: "split";
      axis: "x" | "y";
      ratio: number;
      first: LegacyNode;
      second: LegacyNode;
    };
export type GridNode = { kind: "layout"; cells: GridCell[] } | LegacyNode;
export type GridDocument = {
  width: number;
  height: number;
  root: GridNode;
  safe: number;
  showSafe: boolean;
  guide: number;
  reference: {
    name: string;
    url: string;
    opacity: number;
    visible: boolean;
  } | null;
};
export type GridPreset = "empty" | "columns" | "four" | "lower";
export const gridAxisLimit = 64;
export const gridAreaLimit = gridAxisLimit * gridAxisLimit;
export const gridPresets: { id: GridPreset; name: string }[] = [
  { id: "empty", name: "빈 화면" },
  { id: "columns", name: "좌우 2분할" },
  { id: "four", name: "4분할" },
  { id: "lower", name: "하단 자막" },
];
export const gridEditorPath = (id: string) =>
  `/grids/${encodeURIComponent(id)}/edit/`;
const cell = (
  id: string,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
): GridCell => ({ id, name, kind: "area", x, y, width, height });
const epsilon = 1e-8;
const near = (a: number, b: number) => Math.abs(a - b) < epsilon;

export function createGrid(
  preset: GridPreset = "columns",
  width = 1920,
  height = 1080,
): GridDocument {
  const cells =
    preset === "empty"
      ? [cell("root", "전체 화면", 0, 0, 1, 1)]
      : preset === "lower"
        ? [
            cell("main", "자료 화면", 0, 0, 1, 0.78),
            cell("caption", "하단 자막", 0, 0.78, 1, 0.22),
          ]
        : preset === "four"
          ? [
              cell("a", "영역 1", 0, 0, 0.5, 0.5),
              cell("b", "영역 2", 0.5, 0, 0.5, 0.5),
              cell("c", "영역 3", 0, 0.5, 0.5, 0.5),
              cell("d", "영역 4", 0.5, 0.5, 0.5, 0.5),
            ]
          : [
              cell("left", "왼쪽 화면", 0, 0, 0.5, 1),
              cell("right", "오른쪽 화면", 0.5, 0, 0.5, 1),
            ];
  return {
    width,
    height,
    root: { kind: "layout", cells },
    safe: 5,
    showSafe: true,
    guide: 0,
    reference: null,
  };
}
export function createUniformGrid(
  columns: number,
  rows: number,
  width = 1920,
  height = 1080,
): GridDocument | null {
  if (
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    columns < 1 ||
    rows < 1 ||
    columns > gridAxisLimit ||
    rows > gridAxisLimit
  )
    return null;
  return {
    ...createGrid("empty", width, height),
    root: {
      kind: "layout",
      cells: Array.from({ length: columns * rows }, (_, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        const x = column / columns;
        const y = row / rows;
        return cell(
          `cell-${row + 1}-${column + 1}`,
          `영역 ${index + 1}`,
          x,
          y,
          (column + 1) / columns - x,
          (row + 1) / rows - y,
        );
      }),
    },
  };
}
/** Read older in-memory examples during hot reload without discarding the user's work. */
function cellsOf(root: GridNode): GridCell[] {
  if (root.kind === "layout") return root.cells;
  const cells: GridCell[] = [];
  const visit = (node: LegacyNode, rect: GridRect) => {
    if (node.kind === "area") {
      cells.push({ ...node, ...rect });
      return;
    }
    if (node.axis === "x") {
      const width = rect.width * node.ratio;
      visit(node.first, { ...rect, width });
      visit(node.second, {
        ...rect,
        x: rect.x + width,
        width: rect.width - width,
      });
    } else {
      const height = rect.height * node.ratio;
      visit(node.first, { ...rect, height });
      visit(node.second, {
        ...rect,
        y: rect.y + height,
        height: rect.height - height,
      });
    }
  };
  visit(root, { x: 0, y: 0, width: 1, height: 1 });
  return cells;
}
export type GridArea = GridRect & { node: GridCell; parent: string | null };
export type GridBoundary = GridRect & {
  node: {
    id: string;
    axis: "x" | "y";
    ratio: number;
    before: string[];
    after: string[];
  };
};
export function gridLayout(root: GridNode) {
  const cells = cellsOf(root);
  type Edge = {
    start: number;
    end: number;
    side: "before" | "after";
    id: string;
  };
  const lines = new Map<
    string,
    { axis: "x" | "y"; at: number; edges: Edge[] }
  >();
  const add = (
    axis: "x" | "y",
    at: number,
    start: number,
    end: number,
    side: Edge["side"],
    id: string,
  ) => {
    if (near(at, 0) || near(at, 1)) return;
    const key = `${axis}:${Math.round(at * 1e8)}`;
    const line = lines.get(key) ?? { axis, at, edges: [] };
    line.edges.push({ start, end, side, id });
    lines.set(key, line);
  };
  for (const cell of cells) {
    add("x", cell.x, cell.y, cell.y + cell.height, "after", cell.id);
    add(
      "x",
      cell.x + cell.width,
      cell.y,
      cell.y + cell.height,
      "before",
      cell.id,
    );
    add("y", cell.y, cell.x, cell.x + cell.width, "after", cell.id);
    add(
      "y",
      cell.y + cell.height,
      cell.x,
      cell.x + cell.width,
      "before",
      cell.id,
    );
  }
  const boundaries: GridBoundary[] = [];
  for (const { axis, at, edges } of lines.values()) {
    const points = [
      ...new Set(
        edges
          .flatMap((edge) => [edge.start, edge.end])
          .map((value) => Math.round(value * 1e8) / 1e8),
      ),
    ].sort((a, b) => a - b);
    type Segment = {
      start: number;
      end: number;
      before: Set<string>;
      after: Set<string>;
    };
    const groups: Segment[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const start = points[i];
      const end = points[i + 1];
      if (start === undefined || end === undefined || near(start, end))
        continue;
      const active = edges.filter(
        (edge) =>
          edge.start < (start + end) / 2 && edge.end > (start + end) / 2,
      );
      const before = active
        .filter((edge) => edge.side === "before")
        .map((edge) => edge.id);
      const after = active
        .filter((edge) => edge.side === "after")
        .map((edge) => edge.id);
      if (!before.length || !after.length) continue;
      const last = groups.at(-1);
      // A T junction shares a whole rectangular cell; its edge moves as one line.
      // Aligned segments touching different cell pairs remain independently movable.
      if (
        last &&
        near(last.end, start) &&
        [...before, ...after].some(
          (id) => last.before.has(id) || last.after.has(id),
        )
      ) {
        last.end = end;
        for (const id of before) last.before.add(id);
        for (const id of after) last.after.add(id);
      } else
        groups.push({
          start,
          end,
          before: new Set(before),
          after: new Set(after),
        });
    }
    for (const group of groups) {
      const before = [...group.before].sort();
      const after = [...group.after].sort();
      const node = {
        id: `${axis}:${before.join(",")}|${after.join(",")}`,
        axis,
        ratio: at,
        before,
        after,
      };
      boundaries.push(
        axis === "x"
          ? {
              x: 0,
              width: 1,
              y: group.start,
              height: group.end - group.start,
              node,
            }
          : {
              y: 0,
              height: 1,
              x: group.start,
              width: group.end - group.start,
              node,
            },
      );
    }
  }
  boundaries.sort(
    (a, b) =>
      a.node.axis.localeCompare(b.node.axis) ||
      a.node.ratio - b.node.ratio ||
      a.y - b.y ||
      a.x - b.x,
  );
  const areas: GridArea[] = cells.map((node) => ({
    ...node,
    node,
    parent:
      boundaries.find(
        (line) =>
          line.node.before.includes(node.id) ||
          line.node.after.includes(node.id),
      )?.node.id ?? null,
  }));
  return { areas, boundaries };
}
export function replaceGridNode(
  root: GridNode,
  id: string,
  change: (node: GridCell) => GridCell,
): GridNode {
  return {
    kind: "layout",
    cells: cellsOf(root).map((node) => (node.id === id ? change(node) : node)),
  };
}
export function splitGridArea(
  doc: GridDocument,
  id: string,
  axis: "x" | "y",
  ratio = 0.5,
): GridDocument {
  const cells = cellsOf(doc.root);
  const selected = cells.find((entry) => entry.id === id);
  const extent = selected
    ? axis === "x"
      ? selected.width * doc.width
      : selected.height * doc.height
    : 0;
  if (
    !selected ||
    cells.length >= gridAreaLimit ||
    !Number.isFinite(ratio) ||
    extent * ratio < 48 - epsilon ||
    extent * (1 - ratio) < 48 - epsilon
  )
    return doc;
  const second = {
    ...selected,
    id: crypto.randomUUID(),
    name: `새 영역 ${cells.length + 1}`,
  };
  const first = { ...selected };
  if (axis === "x") {
    first.width *= ratio;
    second.x += first.width;
    second.width = selected.width - first.width;
  } else {
    first.height *= ratio;
    second.y += first.height;
    second.height = selected.height - first.height;
  }
  return {
    ...doc,
    root: {
      kind: "layout",
      cells: cells.flatMap((entry) =>
        entry.id === id ? [first, second] : [entry],
      ),
    },
  };
}

/** snapDistance is in document pixels (screen tolerance / zoom). Keep exact
 * existing edges, including fractional pixels, so aligned cells share a seam. */
export function gridSplitPreview(
  doc: GridDocument,
  point: { x: number; y: number },
  axis: "x" | "y",
  snapDistance = 0,
) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const cells = cellsOf(doc.root);
  const area = cells.find(
    (cell) =>
      point.x >= cell.x &&
      point.x < cell.x + cell.width &&
      point.y >= cell.y &&
      point.y < cell.y + cell.height,
  );
  if (!area) return null;
  const documentExtent = axis === "x" ? doc.width : doc.height;
  const start = axis === "x" ? area.x : area.y;
  const extent = axis === "x" ? area.width : area.height;
  let coordinate = Math.round(point[axis] * documentExtent) / documentExtent;
  let snapped = false;
  let nearest = Infinity;
  if (Number.isFinite(snapDistance) && snapDistance > 0) {
    for (const cell of cells) {
      const edge = axis === "x" ? cell.x : cell.y;
      const size = axis === "x" ? cell.width : cell.height;
      for (const candidate of [edge, edge + size]) {
        const distance = Math.abs(candidate - point[axis]) * documentExtent;
        if (
          candidate <= 0 ||
          candidate >= 1 ||
          (candidate - start) * documentExtent < 48 - epsilon ||
          (start + extent - candidate) * documentExtent < 48 - epsilon ||
          distance > snapDistance + epsilon
        )
          continue;
        if (
          distance < nearest - epsilon ||
          (Math.abs(distance - nearest) <= epsilon && candidate < coordinate)
        ) {
          nearest = distance;
          coordinate = candidate;
          snapped = true;
        }
      }
    }
  }
  const position = Math.round(coordinate * documentExtent);
  const ratio = (coordinate - start) / extent;
  return {
    area,
    axis,
    position,
    coordinate,
    snapped,
    ratio,
    valid:
      cells.length < gridAreaLimit &&
      extent * documentExtent * ratio >= 48 - epsilon &&
      extent * documentExtent * (1 - ratio) >= 48 - epsilon,
  };
}
export function moveGridBoundary(
  doc: GridDocument,
  id: string,
  position: number,
): GridDocument {
  const boundary = gridLayout(doc.root).boundaries.find(
    (entry) => entry.node.id === id,
  );
  if (!boundary || !Number.isFinite(position)) return doc;
  const cells = cellsOf(doc.root);
  const { axis, before, after } = boundary.node;
  const gap = 24 / (axis === "x" ? doc.width : doc.height);
  const lower = Math.max(
    ...cells
      .filter((cell) => before.includes(cell.id))
      .map((cell) => (axis === "x" ? cell.x + gap : cell.y + gap)),
  );
  const upper = Math.min(
    ...cells
      .filter((cell) => after.includes(cell.id))
      .map((cell) =>
        axis === "x" ? cell.x + cell.width - gap : cell.y + cell.height - gap,
      ),
  );
  if (lower > upper) return doc;
  const at = Math.max(lower, Math.min(upper, position));
  return {
    ...doc,
    root: {
      kind: "layout",
      cells: cells.map((cell) => {
        if (before.includes(cell.id))
          return axis === "x"
            ? { ...cell, width: at - cell.x }
            : { ...cell, height: at - cell.y };
        if (after.includes(cell.id))
          return axis === "x"
            ? { ...cell, x: at, width: cell.x + cell.width - at }
            : { ...cell, y: at, height: cell.y + cell.height - at };
        return cell;
      }),
    },
  };
}
/** Remove one shared edge, extending perpendicular edges at T junctions to keep cells rectangular. */
export function deleteGridBoundary(
  doc: GridDocument,
  id: string,
): GridDocument {
  const boundary = gridLayout(doc.root).boundaries.find(
    (entry) => entry.node.id === id,
  );
  if (!boundary) return doc;
  const cells = cellsOf(doc.root);
  const { axis, before, after } = boundary.node;
  const beforeCells = cells.filter((entry) => before.includes(entry.id));
  const afterCells = cells.filter((entry) => after.includes(entry.id));
  const adjacent = [...beforeCells, ...afterCells];
  const startOf = (entry: GridCell) => (axis === "x" ? entry.y : entry.x);
  const endOf = (entry: GridCell) =>
    axis === "x" ? entry.y + entry.height : entry.x + entry.width;
  const points = adjacent
    .flatMap((entry) => [startOf(entry), endOf(entry)])
    .sort((a, b) => a - b)
    .filter((value, index, all) => {
      const previous = all[index - 1];
      return previous === undefined || !near(value, previous);
    });
  const merged: GridCell[] = [];
  const used = new Set<string>();
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index];
    const end = points[index + 1];
    if (start === undefined || end === undefined) return doc;
    const middle = (start + end) / 2;
    const spans = (entry: GridCell) =>
      startOf(entry) < middle && endOf(entry) > middle;
    const leading = beforeCells.find(spans);
    const trailing = afterCells.find(spans);
    if (!leading || !trailing) return doc;
    const retained = [leading, trailing].find((entry) => !used.has(entry.id));
    if (!retained) return doc;
    used.add(retained.id);
    merged.push(
      axis === "x"
        ? cell(
            retained.id,
            "합친 영역",
            leading.x,
            start,
            trailing.x + trailing.width - leading.x,
            end - start,
          )
        : cell(
            retained.id,
            "합친 영역",
            start,
            leading.y,
            end - start,
            trailing.y + trailing.height - leading.y,
          ),
    );
  }
  const adjacentIds = new Set(adjacent.map((entry) => entry.id));
  // Keep unaffected cells and their ordering; insert the new strips at the first removed cell.
  let inserted = false;
  return {
    ...doc,
    root: {
      kind: "layout",
      cells: cells.flatMap((entry) => {
        if (!adjacentIds.has(entry.id)) return [entry];
        if (inserted) return [];
        inserted = true;
        return merged;
      }),
    },
  };
}
function mergeSelection(doc: GridDocument, ids: string[]) {
  const idsSet = new Set(ids);
  const all = cellsOf(doc.root);
  const selected = all.filter((cell) => idsSet.has(cell.id));
  const x = Math.min(...selected.map((cell) => cell.x));
  const y = Math.min(...selected.map((cell) => cell.y));
  const width = Math.max(...selected.map((cell) => cell.x + cell.width)) - x;
  const height = Math.max(...selected.map((cell) => cell.y + cell.height)) - y;
  return { selected, all, idsSet, x, y, width, height };
}
export function gridMergeIssue(
  doc: GridDocument,
  ids: string[],
): string | null {
  const { selected, all, idsSet, x, y, width, height } = mergeSelection(
    doc,
    ids,
  );
  if (idsSet.size < 2)
    return "Ctrl 또는 Shift를 누르고 합칠 영역을 추가로 선택하세요.";
  if (selected.length !== idsSet.size)
    return "선택한 영역이 변경되었습니다. 다시 선택해 주세요.";
  const first = selected[0];
  if (!first) return "합칠 영역을 선택하세요.";
  const adjacent = (a: GridCell, b: GridCell) =>
    ((near(a.x + a.width, b.x) || near(b.x + b.width, a.x)) &&
      Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) >
        epsilon) ||
    ((near(a.y + a.height, b.y) || near(b.y + b.height, a.y)) &&
      Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > epsilon);
  const reached = new Set([first.id]);
  for (let i = 0; i < selected.length; i++)
    for (const cell of selected)
      if (
        !reached.has(cell.id) &&
        selected.some((other) => reached.has(other.id) && adjacent(cell, other))
      )
        reached.add(cell.id);
  if (reached.size !== selected.length)
    return "서로 맞닿은 영역만 합칠 수 있습니다. 떨어져 있거나 모서리만 닿은 영역은 제외해 주세요.";
  if (
    !near(
      selected.reduce((sum, cell) => sum + cell.width * cell.height, 0),
      width * height,
    ) ||
    all.some(
      (cell) =>
        !idsSet.has(cell.id) &&
        Math.min(x + width, cell.x + cell.width) - Math.max(x, cell.x) >
          epsilon &&
        Math.min(y + height, cell.y + cell.height) - Math.max(y, cell.y) >
          epsilon,
    )
  )
    return "선택한 영역이 빈틈없는 직사각형을 이루어야 합니다. ㄴ자 모양이나 중간이 빈 선택은 합칠 수 없습니다.";
  return null;
}
export function mergeGridAreas(doc: GridDocument, ids: string[]): GridDocument {
  if (gridMergeIssue(doc, ids)) return doc;
  const { selected, all, idsSet, x, y, width, height } = mergeSelection(
    doc,
    ids,
  );
  const first = selected[0];
  if (!first) return doc;
  const merged = cell(first.id, "합친 영역", x, y, width, height);
  return {
    ...doc,
    root: {
      kind: "layout",
      cells: all.flatMap((entry) =>
        entry.id === first.id ? [merged] : idsSet.has(entry.id) ? [] : [entry],
      ),
    },
  };
}
export function gridPixels(
  rect: GridRect,
  doc: Pick<GridDocument, "width" | "height">,
) {
  const x = Math.round(rect.x * doc.width);
  const y = Math.round(rect.y * doc.height);
  return {
    x,
    y,
    width: Math.round((rect.x + rect.width) * doc.width) - x,
    height: Math.round((rect.y + rect.height) * doc.height) - y,
  };
}
