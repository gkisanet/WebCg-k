import { tr } from "../../i18n";

export const panelNames = {
  get outline() {
    return tr("방송 순서");
  },
  get inspector() {
    return tr("선택 그래픽");
  },
  get changes() {
    return tr("큐시트 변경");
  },
  get history() {
    return tr("조작 기록");
  },
  get markers() {
    return tr("마커");
  },
};
export type PanelId = keyof typeof panelNames;
export type PanelPosition = "hidden" | "left" | "right" | "bottom";
export type DockPosition = Exclude<PanelPosition, "hidden">;
export type WorkspaceLayout = {
  panels: Record<PanelId, PanelPosition>;
  left: number;
  right: number;
  monitors: number;
  timeline: number;
  pvw: boolean;
  pgm: boolean;
  autoOutline?: boolean;
  autoTimeline?: boolean;
};
export const presets: Record<string, WorkspaceLayout> = {
  송출: {
    autoOutline: true,
    autoTimeline: true,
    panels: {
      outline: "hidden",
      inspector: "hidden",
      changes: "hidden",
      history: "hidden",
      markers: "hidden",
    },
    left: 220,
    right: 320,
    monitors: 300,
    timeline: 300,
    pvw: true,
    pgm: true,
  },
  "작업 수정": {
    panels: {
      outline: "left",
      inspector: "right",
      changes: "hidden",
      history: "hidden",
      markers: "hidden",
    },
    left: 220,
    right: 320,
    monitors: 230,
    timeline: 320,
    pvw: true,
    pgm: true,
  },
  "변경 검토": {
    panels: {
      outline: "hidden",
      inspector: "hidden",
      changes: "right",
      history: "bottom",
      markers: "hidden",
    },
    left: 220,
    right: 400,
    monitors: 260,
    timeline: 210,
    pvw: true,
    pgm: true,
  },
};
export const defaultLayout = () =>
  structuredClone(presets.송출 as WorkspaceLayout);

/** Automatic defaults are resolved separately from device preferences. */
export function responsiveLayout(
  value: WorkspaceLayout,
  width: number,
  height: number,
): WorkspaceLayout {
  return {
    ...value,
    panels: {
      ...value.panels,
      ...(value.autoOutline
        ? { outline: width >= 1800 ? ("right" as const) : ("hidden" as const) }
        : {}),
    },
    timeline: value.autoTimeline
      ? Math.max(230, Math.min(700, Math.round(height * 0.45 - 90)))
      : value.timeline,
  };
}

/** A direct adjustment takes priority over the corresponding automatic rule. */
export function adjustedLayout(
  current: WorkspaceLayout,
  next: WorkspaceLayout,
): WorkspaceLayout {
  return {
    ...next,
    autoOutline:
      !!next.autoOutline && next.panels.outline === current.panels.outline,
    autoTimeline: !!next.autoTimeline && next.timeline === current.timeline,
  };
}
/** A dock shows its chosen tab, or its first panel once that tab has left it. */
export function activeDockPanel(
  panels: WorkspaceLayout["panels"],
  tabs: Partial<Record<string, PanelId>>,
  position: DockPosition,
) {
  const docked = (Object.keys(panelNames) as PanelId[]).filter(
    (p) => panels[p] === position,
  );
  return docked.find((p) => p === tabs[position]) ?? docked[0];
}
/** A docked panel behind another tab is not shown, so its toggle opens it. */
export function panelShown(
  panels: WorkspaceLayout["panels"],
  tabs: Partial<Record<string, PanelId>>,
  panel: PanelId,
) {
  const position = panels[panel];
  return (
    position !== "hidden" && activeDockPanel(panels, tabs, position) === panel
  );
}
function validLayout(value: unknown): value is WorkspaceLayout {
  if (!value || typeof value !== "object") return false;
  const v = value as WorkspaceLayout;
  return (
    !!v.panels &&
    (Object.keys(panelNames) as PanelId[]).every((p) =>
      ["hidden", "left", "right", "bottom"].includes(v.panels[p]),
    ) &&
    typeof v.pvw === "boolean" &&
    typeof v.pgm === "boolean" &&
    (v.autoOutline === undefined || typeof v.autoOutline === "boolean") &&
    (v.autoTimeline === undefined || typeof v.autoTimeline === "boolean") &&
    (
      [
        ["left", 180, 480],
        ["right", 240, 600],
        ["monitors", 160, 620],
        ["timeline", 160, 700],
      ] as const
    ).every(
      ([key, min, max]) =>
        Number.isFinite(v[key]) && v[key] >= min && v[key] <= max,
    )
  );
}
export function readWorkspaceLayout(key: string): {
  current: WorkspaceLayout;
  saved: Array<{ name: string; layout: WorkspaceLayout }>;
} {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as {
      current?: unknown;
      saved?: unknown;
    } | null;
    if (value) {
      const upgrade = (layout: unknown) => {
        if (layout && typeof layout === "object" && "panels" in layout) {
          const panels = (layout as WorkspaceLayout).panels;
          if (panels && typeof panels === "object" && !("markers" in panels))
            (panels as WorkspaceLayout["panels"]).markers = "hidden";
        }
      };
      upgrade(value.current);
      if (Array.isArray(value.saved))
        value.saved.forEach((entry) => {
          upgrade(entry?.layout);
        });
    }
    if (value && typeof value === "object") {
      const saved = new Map<string, WorkspaceLayout>();
      if (Array.isArray(value.saved))
        for (const item of value.saved) {
          if (
            typeof item?.name !== "string" ||
            !item.name.trim() ||
            item.name.trim().length > 40 ||
            !validLayout(item.layout)
          )
            continue;
          saved.set(item.name.trim(), item.layout);
        }
      const current = validLayout(value.current)
        ? value.current
        : defaultLayout();
      // Upgrade only the untouched old broadcast default, never a custom layout.
      const baseline = defaultLayout();
      if (
        current.autoOutline === undefined &&
        current.autoTimeline === undefined &&
        (Object.keys(baseline.panels) as PanelId[]).every(
          (id) => current.panels[id] === baseline.panels[id],
        ) &&
        (
          ["left", "right", "monitors", "timeline", "pvw", "pgm"] as const
        ).every((key) => current[key] === baseline[key])
      ) {
        current.autoOutline = true;
        current.autoTimeline = true;
      }
      return {
        current,
        saved: [...saved]
          .slice(-12)
          .map(([name, layout]) => ({ name, layout })),
      };
    }
  } catch {
    /* Optional device preference. */
  }
  return { current: defaultLayout(), saved: [] };
}
