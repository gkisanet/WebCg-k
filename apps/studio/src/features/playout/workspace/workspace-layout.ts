import { tr } from "../../../i18n";
import type { WorkspaceLayout } from "../layout";

export const workspacePanels = {
  timeline: {
    get label() {
      return tr("타임라인");
    },
    minWidth: 520,
    home: "main",
  },
  whiteboard: {
    get label() {
      return tr("판서");
    },
    minWidth: 480,
    home: "main",
  },
  html: {
    get label() {
      return tr("HTML 제어");
    },
    minWidth: 320,
    home: "secondary",
  },
  outline: {
    get label() {
      return tr("방송 순서");
    },
    minWidth: 240,
    home: "left",
  },
  inspector: {
    get label() {
      return tr("선택 그래픽");
    },
    minWidth: 280,
    home: "right",
  },
  changes: {
    get label() {
      return tr("큐시트 변경");
    },
    minWidth: 280,
    home: "right",
  },
  history: {
    get label() {
      return tr("조작 기록");
    },
    minWidth: 240,
    home: "rightLower",
  },
  markers: {
    get label() {
      return tr("마커");
    },
    minWidth: 240,
    home: "secondary",
  },
} as const;
export type WorkspacePanel = keyof typeof workspacePanels;
export const panelIds = Object.keys(workspacePanels) as WorkspacePanel[];
export const groupNames = {
  left: "왼쪽 위",
  leftLower: "왼쪽 아래",
  right: "오른쪽 위",
  rightLower: "오른쪽 아래",
  main: "하단 왼쪽",
  secondary: "하단 오른쪽",
};
export type WorkspaceGroup = keyof typeof groupNames;
export const groupIds = Object.keys(groupNames) as WorkspaceGroup[];
export type PanelLocation = WorkspaceGroup | "hidden";
export type PanelLayout = {
  version: 2;
  autoOutline?: boolean;
  preset: string;
  panels: Record<WorkspacePanel, PanelLocation>;
  order: WorkspacePanel[];
  active: Partial<Record<WorkspaceGroup, WorkspacePanel>>;
  last: Partial<Record<WorkspacePanel, WorkspaceGroup>>;
  focus: WorkspacePanel;
  left: number;
  right: number;
  bottom: number;
  split: number;
  leftSplit: number;
  rightSplit: number;
};
export const workspacePresetNames = [
  "송출",
  "판서",
  "HTML 제어",
  "작업 수정",
  "변경 검토",
] as const;
export type WorkspacePreset = (typeof workspacePresetNames)[number];
export function workspacePreset(name: WorkspacePreset = "송출"): PanelLayout {
  const layout: PanelLayout = {
    version: 2,
    preset: name,
    panels: Object.fromEntries(
      panelIds.map((id) => [id, "hidden"]),
    ) as PanelLayout["panels"],
    order: [...panelIds],
    active: { main: "timeline" },
    last: {},
    focus: "timeline",
    left: 240,
    right: 320,
    bottom: 0.53,
    split: 0.64,
    leftSplit: 0.5,
    rightSplit: 0.55,
  };
  layout.panels.timeline = "main";
  if (name === "판서") {
    layout.panels.whiteboard = "main";
    layout.panels.timeline = "secondary";
    layout.active = { main: "whiteboard", secondary: "timeline" };
    layout.focus = "whiteboard";
    layout.bottom = 0.62;
  } else if (name === "HTML 제어") {
    layout.panels.timeline = "hidden";
    layout.panels.html = "main";
    layout.active = { main: "html" };
    layout.focus = "html";
    layout.bottom = 0.68;
  } else if (name === "작업 수정") {
    layout.panels.outline = "left";
    layout.panels.inspector = "right";
    layout.panels.history = "rightLower";
    layout.active.left = "outline";
    layout.active.right = "inspector";
    layout.active.rightLower = "history";
  } else if (name === "변경 검토") {
    layout.panels.changes = "right";
    layout.panels.history = "rightLower";
    layout.active.right = "changes";
    layout.active.rightLower = "history";
    layout.right = 360;
  }
  for (const id of panelIds) {
    const location = layout.panels[id];
    if (location !== "hidden") layout.last[id] = location;
  }
  return layout;
}

export function canPlacePanel(id: WorkspacePanel, group: WorkspaceGroup) {
  if (id === "timeline" || id === "whiteboard")
    return group === "main" || group === "secondary";
  if (id === "html") return !group.startsWith("left");
  return true;
}
export function moveWorkspacePanel(
  layout: PanelLayout,
  id: WorkspacePanel,
  to: PanelLocation,
): PanelLayout {
  if (to !== "hidden" && !canPlacePanel(id, to)) return layout;
  const previous = layout.panels[id];
  const next = structuredClone(layout);
  if (id === "outline") next.autoOutline = false;
  if (previous !== "hidden") next.last[id] = previous;
  next.panels[id] = to;
  if (to !== "hidden") {
    next.active[to] = id;
    next.last[id] = to;
    next.focus = id;
  }
  return next;
}
export function openWorkspacePanel(layout: PanelLayout, id: WorkspacePanel) {
  return moveWorkspacePanel(
    layout,
    id,
    layout.panels[id] === "hidden"
      ? (layout.last[id] ?? workspacePanels[id].home)
      : layout.panels[id],
  );
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));
export type PanelRect = { x: number; y: number; width: number; height: number };
export type ResolvedGroup = {
  id: WorkspaceGroup;
  panels: WorkspacePanel[];
  active: WorkspacePanel;
  rect: PanelRect;
};
export type ResolvedWorkspace = {
  groups: ResolvedGroup[];
  monitors: PanelRect;
  compact: boolean;
  upperHeight: number;
  bottomHeight: number;
  splitWidth: number | null;
  leftWidth: number;
  rightWidth: number;
};
/** Resolves device preferences without mutating them. Panel bodies keep stable DOM parents. */
export function resolveWorkspace(
  layout: PanelLayout,
  width: number,
  height: number,
  expanded?: WorkspacePanel | null,
): ResolvedWorkspace {
  const w = Math.max(1, width),
    h = Math.max(1, height),
    gap = 6,
    heading = 34;
  if (expanded === "html")
    return {
      groups: [
        {
          id: "main",
          panels: ["html"],
          active: "html",
          rect: { x: 0, y: 0, width: w, height: h },
        },
      ],
      monitors: { x: 0, y: 0, width: w, height: 0 },
      compact: false,
      upperHeight: 0,
      bottomHeight: h,
      splitWidth: null,
      leftWidth: 0,
      rightWidth: 0,
    };
  const slots = Object.fromEntries(
    groupIds.map((id) => [
      id,
      layout.order.filter((p) => layout.panels[p] === id),
    ]),
  ) as Record<WorkspaceGroup, WorkspacePanel[]>;
  if (layout.autoOutline && w >= 1780 && layout.panels.outline === "hidden")
    slots.right.push("outline");
  let compact = false;
  const fold = (from: WorkspaceGroup, to: WorkspaceGroup) => {
    if (slots[from].length) {
      slots[to].push(...slots[from]);
      slots[from] = [];
      compact = true;
    }
  };
  if (expanded) {
    for (const id of groupIds) slots[id] = [];
    slots.main = [expanded];
  }
  const hasBottom = slots.main.length + slots.secondary.length > 0;
  const bottomMin =
    slots.main.includes("whiteboard") || slots.secondary.includes("whiteboard")
      ? 372
      : 240;
  const upperMin = Math.min(150, h * 0.35);
  const bottomHeight = hasBottom
    ? clamp(
        h * (expanded ? 0.72 : layout.bottom),
        Math.min(bottomMin, h - upperMin - gap),
        h - upperMin - gap,
      )
    : 0;
  const upperHeight = h - (hasBottom ? bottomHeight + gap : 0);
  const hasLeft = slots.left.length + slots.leftLower.length > 0;
  const hasRight = slots.right.length + slots.rightLower.length > 0;
  const minWidth = (ids: WorkspacePanel[]) =>
    Math.max(240, ...ids.map((id) => workspacePanels[id].minWidth));
  const leftMin = minWidth([...slots.left, ...slots.leftLower]);
  const rightMin = Math.max(
    280,
    minWidth([...slots.right, ...slots.rightLower]),
  );
  let leftWidth = hasLeft ? clamp(layout.left, leftMin, 440) : 0;
  let rightWidth = hasRight ? clamp(layout.right, rightMin, 560) : 0;
  // Spend optional panel width before folding a group; retain saved preferences.
  let deficit = Math.max(
    0,
    560 +
      leftWidth +
      rightWidth +
      (hasLeft ? gap : 0) +
      (hasRight ? gap : 0) -
      w,
  );
  const rightReduction = hasRight
    ? Math.min(deficit, rightWidth - rightMin)
    : 0;
  rightWidth -= rightReduction;
  deficit -= rightReduction;
  if (hasLeft) leftWidth -= Math.min(deficit, leftWidth - leftMin);
  if (
    w - leftWidth - rightWidth - (hasLeft ? gap : 0) - (hasRight ? gap : 0) <
    560
  ) {
    fold("leftLower", "left");
    fold("left", "main");
    leftWidth = 0;
  }
  if (w - rightWidth - (hasRight ? gap : 0) < 560) {
    fold("rightLower", "right");
    fold("right", "main");
    rightWidth = 0;
  }
  if (upperHeight < 300) {
    fold("leftLower", "left");
    fold("rightLower", "right");
  }
  // Folding a side into a previously empty work area needs a fresh height budget.
  if (!hasBottom && slots.main.length) {
    return {
      ...resolveWorkspace(
        {
          ...layout,
          panels: {
            ...layout.panels,
            ...Object.fromEntries(slots.main.map((p) => [p, "main"])),
          },
        },
        w,
        h,
        expanded,
      ),
      compact: true,
    };
  }
  if (
    slots.main.length &&
    slots.secondary.length &&
    w < minWidth(slots.main) + minWidth(slots.secondary) + gap + 24
  )
    fold("secondary", "main");
  const groups: ResolvedGroup[] = [];
  const add = (id: WorkspaceGroup, rect: PanelRect) => {
    const panels = slots[id];
    if (!panels.length) return;
    const preferred = layout.active[id];
    const active =
      compact && panels.includes(layout.focus)
        ? layout.focus
        : preferred && panels.includes(preferred)
          ? preferred
          : panels[0];
    if (active)
      groups.push({
        id,
        panels,
        active,
        rect: { ...rect, height: Math.max(heading + 1, rect.height) },
      });
  };
  const side = (
    top: "left" | "right",
    lower: "leftLower" | "rightLower",
    x: number,
    sideWidth: number,
    ratio: number,
  ) => {
    if (!sideWidth) return;
    const split = slots[top].length && slots[lower].length;
    const firstHeight = split
      ? clamp(upperHeight * ratio, 140, upperHeight - 146)
      : upperHeight;
    add(top, { x, y: 0, width: sideWidth, height: firstHeight });
    add(lower, {
      x,
      y: split ? firstHeight + gap : 0,
      width: sideWidth,
      height: split ? upperHeight - firstHeight - gap : upperHeight,
    });
  };
  side("left", "leftLower", 0, leftWidth, layout.leftSplit);
  side("right", "rightLower", w - rightWidth, rightWidth, layout.rightSplit);
  const splitWidth =
    slots.main.length && slots.secondary.length
      ? clamp(
          w * layout.split,
          minWidth(slots.main),
          w - minWidth(slots.secondary) - gap,
        )
      : null;
  add("main", {
    x: 0,
    y: upperHeight + gap,
    width: splitWidth ?? w,
    height: bottomHeight,
  });
  add("secondary", {
    x: splitWidth === null ? 0 : splitWidth + gap,
    y: upperHeight + gap,
    width: splitWidth === null ? w : w - splitWidth - gap,
    height: bottomHeight,
  });
  return {
    groups,
    compact,
    upperHeight,
    bottomHeight,
    splitWidth,
    leftWidth,
    rightWidth,
    monitors: {
      x: leftWidth ? leftWidth + gap : 0,
      y: 0,
      width: Math.max(
        1,
        w -
          leftWidth -
          rightWidth -
          (leftWidth ? gap : 0) -
          (rightWidth ? gap : 0),
      ),
      height: upperHeight,
    },
  };
}

/** Recover valid fields independently; one damaged saved view must not erase other views. */
export function parsePanelLayout(value: unknown): PanelLayout {
  const fallback = workspacePreset();
  if (!value || typeof value !== "object") return fallback;
  const v = value as Partial<PanelLayout>;
  if (v.version !== 2) return fallback;
  const next = { ...fallback };
  if (typeof v.autoOutline === "boolean") next.autoOutline = v.autoOutline;
  next.preset =
    typeof v.preset === "string" ? v.preset.slice(0, 40) : fallback.preset;
  for (const id of panelIds) {
    const position = v.panels?.[id];
    if (
      position === "hidden" ||
      (groupIds.includes(position as WorkspaceGroup) &&
        canPlacePanel(id, position as WorkspaceGroup))
    )
      next.panels[id] = position as PanelLocation;
    const last = v.last?.[id];
    if (last && groupIds.includes(last) && canPlacePanel(id, last))
      next.last[id] = last;
  }
  next.order = [
    ...new Set([
      ...(Array.isArray(v.order)
        ? v.order.filter((id) => panelIds.includes(id))
        : []),
      ...panelIds,
    ]),
  ];
  for (const id of groupIds)
    if (v.active?.[id] && panelIds.includes(v.active[id]))
      next.active[id] = v.active[id];
  if (v.focus && panelIds.includes(v.focus)) next.focus = v.focus;
  for (const [key, min, max] of [
    ["left", 240, 440],
    ["right", 280, 560],
    ["bottom", 0.3, 0.8],
    ["split", 0.2, 0.8],
    ["leftSplit", 0.25, 0.75],
    ["rightSplit", 0.25, 0.75],
  ] as const) {
    const n = v[key];
    if (typeof n === "number" && Number.isFinite(n))
      next[key] = clamp(n, min, max);
  }
  return next;
}

export function migrateWorkspaceLayout(legacy: WorkspaceLayout): PanelLayout {
  const next = workspacePreset();
  for (const [id, location] of Object.entries(legacy.panels)) {
    if (!panelIds.includes(id as WorkspacePanel)) continue;
    next.panels[id as WorkspacePanel] =
      location === "bottom" ? "secondary" : location;
  }
  next.left = clamp(legacy.left, 240, 440);
  next.right = clamp(legacy.right, 280, 560);
  next.bottom = clamp(
    legacy.timeline / (legacy.timeline + legacy.monitors),
    0.3,
    0.8,
  );
  return next;
}
