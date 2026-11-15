import { describe, expect, it } from "vitest";
import { defaultLayout } from "../../apps/studio/src/features/playout/layout";
import { inkPoint } from "../../apps/studio/src/features/playout/workspace/PreviewWhiteboard";
import {
  migrateWorkspaceLayout,
  moveWorkspacePanel,
  openWorkspacePanel,
  parsePanelLayout,
  resolveWorkspace,
  workspacePreset,
  workspacePresetNames,
} from "../../apps/studio/src/features/playout/workspace/workspace-layout";

describe("panel workspace geometry and persistence", () => {
  it.each(workspacePresetNames)(
    "fits %s without overlap at desktop and zoomed container sizes",
    (name) => {
      for (const [width, height] of [
        [1280, 580],
        [1366, 630],
        [1440, 760],
        [1920, 940],
        [2560, 1300],
        [850, 360],
      ]) {
        const layout = workspacePreset(name);
        const before = structuredClone(layout);
        const result = resolveWorkspace(layout, width ?? 0, height ?? 0);
        const rects = [
          result.monitors,
          ...result.groups.map((group) => group.rect),
        ];
        for (const rect of rects) {
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.y).toBeGreaterThanOrEqual(0);
          expect(rect.width).toBeGreaterThan(0);
          expect(rect.height).toBeGreaterThan(0);
          expect(rect.x + rect.width).toBeLessThanOrEqual((width ?? 0) + 0.01);
          expect(rect.y + rect.height).toBeLessThanOrEqual(
            (height ?? 0) + 0.01,
          );
        }
        for (const [index, a] of rects.entries())
          for (const b of rects.slice(index + 1)) {
            const overlap =
              Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0 &&
              Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0;
            expect(overlap).toBe(false);
          }
        expect(layout).toEqual(before);
      }
    },
  );
  it("folds three concurrent tools into tabs and restores the preferred layout", () => {
    let layout = workspacePreset("판서");
    layout = moveWorkspacePanel(layout, "html", "right");
    const wide = resolveWorkspace(layout, 1920, 940);
    expect(wide.groups.map((g) => g.active)).toEqual(
      expect.arrayContaining(["timeline", "whiteboard", "html"]),
    );
    const small = resolveWorkspace(layout, 800, 400);
    expect(small.compact).toBe(true);
    expect(small.groups).toHaveLength(1);
    expect(small.groups[0]?.panels).toEqual(
      expect.arrayContaining(["timeline", "whiteboard", "html"]),
    );
    expect(small.groups[0]?.active).toBe("html");
    expect(resolveWorkspace(layout, 1920, 940)).toEqual(wide);
  });
  it("uses spare side widths before folding and preserves each panel minimum", () => {
    const layout = workspacePreset("작업 수정");
    const resolved = resolveWorkspace(layout, 1100, 760);
    expect(resolved.leftWidth).toBe(240);
    expect(resolved.rightWidth).toBe(288);
    expect(resolved.monitors.width).toBe(560);
    expect(resolved.groups.some((group) => group.id === "left")).toBe(true);
    expect(layout.right).toBe(320);
    const moved = moveWorkspacePanel(workspacePreset(), "inspector", "left");
    expect(resolveWorkspace(moved, 1440, 760).leftWidth).toBe(280);
  });
  it("never docks a drawing canvas to a narrow side and reopens hidden controls in place", () => {
    const start = workspacePreset("판서");
    expect(moveWorkspacePanel(start, "whiteboard", "left")).toBe(start);
    const side = moveWorkspacePanel(start, "html", "rightLower");
    const hidden = moveWorkspacePanel(side, "html", "hidden");
    expect(openWorkspacePanel(hidden, "html").panels.html).toBe("rightLower");
    expect(start.panels.html).toBe("hidden");
  });
  it("recovers corrupted fields, removes unknown tabs, and keeps valid custom settings", () => {
    const parsed = parsePanelLayout({
      ...workspacePreset("작업 수정"),
      panels: { timeline: "main", whiteboard: "left", html: "right" },
      right: Number.NaN,
      left: 300,
      active: { right: "html" },
      order: ["html", "unknown", "html"],
    });
    expect(parsed.left).toBe(300);
    expect(parsed.right).toBe(320);
    expect(parsed.panels.whiteboard).toBe("hidden");
    expect(parsed.order[0]).toBe("html");
    expect(new Set(parsed.order).size).toBe(parsed.order.length);
    expect(parsePanelLayout(null)).toEqual(workspacePreset());
  });
  it("migrates the original panel locations and timeline preference", () => {
    const original = defaultLayout();
    original.panels.history = "bottom";
    original.panels.inspector = "right";
    const migrated = migrateWorkspaceLayout(original);
    expect(migrated.panels.history).toBe("secondary");
    expect(migrated.panels.inspector).toBe("right");
    expect(migrated.panels.timeline).toBe("main");
    expect(migrated.bottom).toBe(0.5);
  });
  it("maps drawing coordinates using the actual video rectangle at any display size", () => {
    expect(
      inkPoint(500, 300, { left: 20, top: 30, width: 960, height: 540 }),
    ).toEqual({ x: 960, y: 540, pressure: 0.5 });
    expect(
      inkPoint(260, 165, { left: 20, top: 30, width: 480, height: 270 }, 0.7),
    ).toEqual({ x: 960, y: 540, pressure: 0.7 });
    expect(
      inkPoint(-50, 2000, { left: 0, top: 0, width: 480, height: 270 }),
    ).toEqual({ x: 0, y: 1080, pressure: 0.5 });
  });
});
