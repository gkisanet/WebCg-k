import {
  type AxisSize,
  type SceneElement as LayoutElement,
  type SceneGroup as LayoutGroup,
  type TextElement as LayoutText,
  sceneDocumentSchema,
  type TextStyle,
} from "@webcg/contracts";
import { measureTextLines } from "./text";

export const LAYOUT_EPSILON = 1e-8;
type Axis = "width" | "height";
type Path = (string | number)[];
export interface LayoutDiagnostic {
  code:
    | "layout_cycle"
    | "layout_overflow"
    | "layout_measurement"
    | "layout_limit";
  nodeId: string;
  path: Path;
  required: number | null;
  available: number | null;
  unit: "width" | "height" | "lines" | "dependency";
  message: string;
}
export class LayoutError extends Error {
  constructor(public readonly diagnostics: LayoutDiagnostic[]) {
    super(
      diagnostics
        .map((entry) => `${entry.code}: ${entry.nodeId} ${entry.message}`)
        .join("; "),
    );
    this.name = "LayoutError";
  }
}
type Box = Pick<LayoutElement, "x" | "y" | "width" | "height">;
export interface LayoutReceipt {
  nodeId: string;
  path: Path;
  authored: Box;
  resolved: Box;
  policy: LayoutElement["layoutItem"];
  textPolicy: LayoutText["layoutText"];
  lines: { text: string; width: number }[] | null;
}
export interface LayoutStats {
  nodes: number;
  tasks: number;
  edges: number;
  evaluatedTasks: number;
  visitedEdges: number;
  fillRounds: number;
  fillRoundLimit: number;
}
interface Location {
  node: LayoutElement;
  path: Path;
}
interface Task {
  entry: Location;
  property: Axis | "lines" | "naturalWidth" | "fill";
  deps: Task[];
  next: Task[];
  pending: number;
  value: number;
  run: () => number;
}
interface Entry extends Location {
  parent: Entry | null;
  flow: Entry[];
  tasks: Record<Axis, Task>;
  natural?: Task;
  linesTask?: Task;
  fill?: Task;
  lines: LayoutReceipt["lines"];
  allocation: Map<Entry, number>;
}
const axes = ["width", "height"] as const;
const box = ({ x, y, width, height }: LayoutElement): Box => ({
  x,
  y,
  width,
  height,
});
const clamp = (value: number, policy: AxisSize) =>
  Math.min(policy.max, Math.max(policy.min, value));
function mainAxis(node: LayoutGroup): Axis {
  return node.layout?.direction === "row" ? "width" : "height";
}
function padding(node: LayoutGroup, axis: Axis): [number, number] {
  const p = node.layout?.padding;
  return axis === "width"
    ? [p?.left ?? 0, p?.right ?? 0]
    : [p?.top ?? 0, p?.bottom ?? 0];
}
function fail(
  entry: Location,
  code: LayoutDiagnostic["code"],
  property: string,
  unit: LayoutDiagnostic["unit"],
  required: number | null,
  available: number | null,
  message: string,
): never {
  throw new LayoutError([
    {
      code,
      nodeId: entry.node.id,
      path: [...entry.path, property],
      required,
      available,
      unit,
      message,
    },
  ]);
}

/** Pure document-unit solver. The caller supplies already resolved text and a
 * deterministic width measurement including the prepared font/letterSpacing.
 * No output resolution, DOM, image download, or authored-tree mutation occurs here.
 */
export function solveLayout(
  value: unknown,
  measure: (node: LayoutText, text: string, style?: TextStyle) => number,
  textValues: ReadonlyMap<string, string> = new Map(),
  measureBaseline?: (node: LayoutText, text: string) => number,
): {
  tree: LayoutElement[];
  receipts: LayoutReceipt[];
  diagnostics: LayoutDiagnostic[];
  stats: LayoutStats;
} {
  const document = sceneDocumentSchema.parse(value);
  const entries: Entry[] = [];
  const tasks: Task[] = [];
  const stats: LayoutStats = {
    nodes: 0,
    tasks: 0,
    edges: 0,
    evaluatedTasks: 0,
    visitedEdges: 0,
    fillRounds: 0,
    fillRoundLimit: 0,
  };
  function task(entry: Location, property: Task["property"]): Task {
    const result: Task = {
      entry,
      property,
      deps: [],
      next: [],
      pending: 0,
      value: 0,
      run: () => 0,
    };
    tasks.push(result);
    return result;
  }
  function visit(nodes: LayoutElement[], parent: Entry | null, path: Path) {
    for (const [index, node] of nodes.entries()) {
      const location = { node, path: [...path, index] };
      const entry: Entry = {
        ...location,
        parent,
        flow: [],
        lines: null,
        allocation: new Map(),
        tasks: {
          width: task(location, "width"),
          height: task(location, "height"),
        },
      };
      if (node.type === "text" && node.layoutText) {
        entry.linesTask = task(entry, "lines");
        if (node.layoutItem?.width.mode === "hug")
          entry.natural = task(entry, "naturalWidth");
      }
      if (node.type === "group" && node.layout)
        entry.fill = task(entry, "fill");
      entries.push(entry);
      if (node.layoutItem) parent?.flow.push(entry);
      if (node.type === "group")
        visit(node.children, entry, [...entry.path, "children"]);
    }
  }
  visit(document.elements, null, ["elements"]);
  const inner = (entry: Entry, axis: Axis): number => {
    const p = padding(entry.node as LayoutGroup, axis);
    return entry.tasks[axis].value - p[0] - p[1];
  };
  const gaps = (entry: Entry) =>
    ((entry.node as LayoutGroup).layout?.gap ?? 0) *
    Math.max(0, entry.flow.length - 1);
  function check(
    entry: Entry,
    axis: Axis,
    required: number,
    available: number,
  ) {
    if (required - available > LAYOUT_EPSILON)
      fail(
        entry,
        "layout_overflow",
        axis,
        axis,
        required,
        available,
        "배치에 필요한 크기가 허용 영역을 초과했습니다.",
      );
  }
  function textInput(entry: Entry, node: LayoutText): string {
    const text =
      textValues.get(node.id) ??
      (node.fieldId === null ? node.text : undefined);
    if (typeof text !== "string" || text.length > 20_000)
      fail(
        entry,
        "layout_measurement",
        "text",
        "lines",
        null,
        null,
        "검증·해결된 문자열 데이터가 필요합니다.",
      );
    return text;
  }
  function measurement(
    entry: Entry,
    node: LayoutText,
    text: string,
    style?: TextStyle,
  ): number {
    const width = measure(node, text, style);
    if (!Number.isFinite(width) || width < 0)
      fail(
        entry,
        "layout_measurement",
        "text",
        "width",
        null,
        null,
        "폰트 측정 폭은 유한한 음수 아닌 값이어야 합니다.",
      );
    return width;
  }
  for (const entry of entries) {
    const { node, parent } = entry;
    if (node.type === "text" && entry.linesTask) {
      const text = textInput(entry, node);
      const widthOf = (text: string, style?: TextStyle) =>
        measurement(entry, node, text, style);
      if (entry.natural)
        entry.natural.run = () =>
          Math.max(
            ...measureTextLines({ ...node, wrap: "none" }, text, widthOf).map(
              (line) => line.width,
            ),
          );
      entry.linesTask.deps = [entry.tasks.width];
      entry.linesTask.run = () => {
        entry.lines = measureTextLines(
          { ...node, width: entry.tasks.width.value },
          text,
          widthOf,
        );
        return entry.lines.length;
      };
    }
    for (const axis of axes) {
      const current = entry.tasks[axis];
      const policy = node.layoutItem?.[axis];
      if (!policy || policy.mode === "fixed") current.run = () => node[axis];
      else if (policy.mode === "fill" && parent) {
        if (axis === mainAxis(parent.node as LayoutGroup)) {
          current.deps = [parent.fill as Task];
          current.run = () => entry.parent?.allocation.get(entry) as number;
        } else {
          current.deps = [parent.tasks[axis]];
          current.run = () => clamp(inner(parent, axis), policy);
        }
      } else if (node.type === "text") {
        const dependency = (
          axis === "width" ? entry.natural : entry.linesTask
        ) as Task;
        current.deps = [dependency];
        current.run = () =>
          clamp(
            dependency.value * (axis === "height" ? node.lineHeight : 1),
            policy,
          );
      } else if (node.type === "group") {
        current.deps = entry.flow.map((child) => child.tasks[axis]);
        current.run = () => {
          const sizes = current.deps.map((dependency) => dependency.value);
          const content =
            axis === mainAxis(node)
              ? sizes.reduce((sum, size) => sum + size, 0) + gaps(entry)
              : Math.max(0, ...sizes);
          const p = padding(node, axis);
          return clamp(content + p[0] + p[1], policy);
        };
      }
    }
    if (node.type === "group" && node.layout && entry.fill) {
      const axis = mainAxis(node);
      const fills = entry.flow.filter(
        (child) => child.node.layoutItem?.[axis].mode === "fill",
      );
      const rest = entry.flow.filter(
        (child) => child.node.layoutItem?.[axis].mode !== "fill",
      );
      entry.fill.deps = [
        entry.tasks[axis],
        ...rest.map((child) => child.tasks[axis]),
      ];
      stats.fillRoundLimit += fills.length ? fills.length + 1 : 0;
      entry.fill.run = () => {
        const occupied = rest.reduce(
          (sum, child) => sum + child.tasks[axis].value,
          gaps(entry),
        );
        const minimum = fills.reduce(
          (sum, child) => sum + (child.node.layoutItem?.[axis].min ?? 0),
          occupied,
        );
        check(entry, axis, minimum, inner(entry, axis));
        let remaining = inner(entry, axis) - occupied;
        let pending = fills;
        while (pending.length) {
          stats.fillRounds++;
          const share = remaining / pending.length;
          const proposed = pending.map((child) => ({
            child,
            policy: child.node.layoutItem?.[axis] as AxisSize,
          }));
          const total = proposed.reduce(
            (sum, { policy }) => sum + clamp(share, policy),
            0,
          );
          // Freeze only the bounds in the direction of the aggregate violation.
          // Freezing both min and max together can under-allocate a feasible row.
          const low = total > remaining;
          const pinned = proposed.filter(({ policy }) =>
            low ? policy.min > share : policy.max < share,
          );
          if (!pinned.length) {
            for (const { child, policy } of proposed)
              entry.allocation.set(child, clamp(share, policy));
            break;
          }
          const frozen = new Set(pinned.map(({ child }) => child));
          for (const { child, policy } of pinned) {
            const size = low ? policy.min : policy.max;
            entry.allocation.set(child, size);
            remaining -= size;
          }
          pending = pending.filter((child) => !frozen.has(child));
        }
        return 0;
      };
    }
  }
  // Build and sort first, so cycles fail before measuring or partially solving.
  for (const current of tasks) {
    current.pending = current.deps.length;
    stats.edges += current.deps.length;
    for (const dependency of current.deps) dependency.next.push(current);
  }
  const sorted = tasks.filter((current) => current.pending === 0);
  for (let index = 0; index < sorted.length; index++) {
    const current = sorted[index] as Task;
    for (const dependent of current.next) {
      stats.visitedEdges++;
      dependent.pending--;
      if (!dependent.pending) sorted.push(dependent);
    }
  }
  if (sorted.length !== tasks.length)
    throw new LayoutError(
      tasks
        .filter((current) => current.pending > 0)
        .map((current) => ({
          code: "layout_cycle",
          nodeId: current.entry.node.id,
          path: [
            ...current.entry.path,
            ...(current.property === "naturalWidth"
              ? ["layoutItem", "width"]
              : [
                  current.property === "fill"
                    ? "layout"
                    : current.property === "lines"
                      ? "layoutText"
                      : current.property,
                ]),
          ],
          required: null,
          available: null,
          unit: "dependency",
          message: "순환 의존성으로 이 속성을 해결할 수 없습니다.",
        })),
    );
  for (const current of sorted) {
    current.value = current.run();
    stats.evaluatedTasks++;
    if (current.property === "width" || current.property === "height") {
      if (
        !Number.isFinite(current.value) ||
        current.value <= 0 ||
        current.value > 1_000_000
      )
        fail(
          current.entry,
          "layout_limit",
          current.property,
          current.property,
          Number.isFinite(current.value) ? current.value : null,
          1_000_000,
          "해결 크기가 문서 한도를 벗어났습니다.",
        );
    }
  }
  const authored = new Map(entries.map((entry) => [entry, box(entry.node)]));
  for (const entry of entries) {
    const { node } = entry;
    node.width = entry.tasks.width.value;
    node.height = entry.tasks.height.value;
    if (node.type === "text" && node.layoutText && entry.lines) {
      if (entry.lines.length > node.layoutText.maxLines)
        fail(
          entry,
          "layout_overflow",
          "layoutText",
          "lines",
          entry.lines.length,
          node.layoutText.maxLines,
          "허용 줄 수를 초과했습니다.",
        );
      check(
        entry,
        "width",
        Math.max(...entry.lines.map((line) => line.width)),
        node.width,
      );
      check(entry, "height", entry.lines.length * node.lineHeight, node.height);
    }
    if (node.type !== "group" || !node.layout) continue;
    const main = mainAxis(node);
    const cross = main === "width" ? "height" : "width";
    check(
      entry,
      main,
      entry.flow.reduce(
        (sum, child) => sum + child.tasks[main].value,
        gaps(entry),
      ),
      inner(entry, main),
    );
    check(
      entry,
      cross,
      Math.max(0, ...entry.flow.map((child) => child.tasks[cross].value)),
      inner(entry, cross),
    );
    let cursor = padding(node, main)[0];
    for (const child of entry.flow) {
      const extra = inner(entry, cross) - child.tasks[cross].value;
      const offset =
        node.layout.align === "center"
          ? extra / 2
          : node.layout.align === "end"
            ? extra
            : 0;
      child.node[main === "width" ? "x" : "y"] = cursor;
      child.node[cross === "width" ? "x" : "y"] =
        padding(node, cross)[0] + offset;
      cursor += child.tasks[main].value + node.layout.gap;
    }
  }
  for (const entry of entries) {
    const node = entry.node;
    if (node.type !== "group" || !node.flowBaseline) continue;
    if (!measureBaseline)
      fail(
        entry,
        "layout_measurement",
        "flowBaseline",
        "height",
        null,
        null,
        "기준선 측정이 필요합니다.",
      );
    const children = node.children.filter(
      (n): n is LayoutText => n.type === "text",
    );
    const baselines = children.map((n) =>
      measureBaseline(n, textValues.get(n.id) ?? n.text),
    );
    const baseline = Math.max(0, ...baselines);
    children.forEach((child, index) => {
      child.y += baseline - (baselines[index] ?? baseline);
    });
  }
  for (const entry of entries)
    for (const key of ["x", "y"] as const) {
      const position = entry.node[key];
      if (!Number.isFinite(position) || Math.abs(position) > 1_000_000)
        fail(
          entry,
          "layout_limit",
          key,
          key === "x" ? "width" : "height",
          Number.isFinite(position) ? position : null,
          1_000_000,
          "해결 좌표가 문서 한도를 벗어났습니다.",
        );
    }
  stats.nodes = entries.length;
  stats.tasks = tasks.length;
  return {
    tree: document.elements,
    stats,
    diagnostics: [],
    receipts: entries.map((entry) => ({
      nodeId: entry.node.id,
      path: entry.path,
      authored: authored.get(entry) as Box,
      resolved: box(entry.node),
      policy: entry.node.layoutItem,
      textPolicy: entry.node.type === "text" ? entry.node.layoutText : null,
      lines: entry.lines,
    })),
  };
}
