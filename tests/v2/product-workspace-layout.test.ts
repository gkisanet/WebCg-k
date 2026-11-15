import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLayout } from "../../apps/studio/src/features/playout/layout";
import {
  parseProductLayout,
  productLayoutIsModified,
  productLayoutMatches,
  productPreset,
  readProductPreferences,
} from "../../apps/studio/src/features/playout/workspace/product-layout";
import {
  moveWorkspacePanel,
  resolveWorkspace,
} from "../../apps/studio/src/features/playout/workspace/workspace-layout";

const storage = (items: Record<string, string>) =>
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items[key] ?? null,
  });
afterEach(() => vi.unstubAllGlobals());
describe("product workspace device preference migration", () => {
  it("marks arrangement changes but ignores focus, tab selection and hidden-panel history", () => {
    const base = productPreset("작업 수정");
    const interactions = structuredClone(base);
    interactions.focus = "history";
    interactions.active.rightLower = "history";
    interactions.last.html = "secondary";
    interactions.split = 0.8; // No secondary panel is open.
    expect(productLayoutMatches(interactions, base)).toBe(true);
    expect(productLayoutIsModified(interactions, [])).toBe(false);
    expect(productLayoutIsModified({ ...base, left: base.left + 30 }, [])).toBe(
      true,
    );
    expect(productLayoutIsModified({ ...base, pgm: false }, [])).toBe(true);
    const moved = {
      ...base,
      ...moveWorkspacePanel(base, "inspector", "secondary"),
    };
    expect(productLayoutIsModified(moved, [])).toBe(true);
    const saved = [{ name: "내 화면", layout: moved }];
    expect(
      productLayoutIsModified({ ...moved, preset: "내 화면" }, saved),
    ).toBe(false);
    expect(
      productLayoutIsModified(
        { ...moved, preset: "내 화면", split: 0.75 },
        saved,
      ),
    ).toBe(true);
    expect(productLayoutIsModified({ ...moved, preset: "내 화면" }, [])).toBe(
      true,
    );
  });

  it("gives HTML cards the entire work area while preserving both monitors", () => {
    const layout = productPreset("HTML 제어");
    expect(layout.panels.timeline).toBe("hidden");
    expect(layout.panels.html).toBe("main");
    expect(layout.pvw && layout.pgm).toBe(true);
    const resolved = resolveWorkspace(layout, 1440, 850);
    expect(resolved.groups.flatMap((group) => group.panels)).toEqual(["html"]);
    expect(resolved.groups[0]?.rect.width).toBeGreaterThan(1400);
    const expanded = resolveWorkspace(layout, 1440, 850, "html");
    expect(expanded.monitors.height).toBe(0);
    expect(expanded.groups[0]?.rect).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 850,
    });
  });
  it("keeps old named layouts, monitor visibility and panel widths", () => {
    const old = {
      ...defaultLayout(),
      autoOutline: false,
      autoTimeline: false,
      pvw: false,
      right: 420,
    };
    old.panels.inspector = "right";
    old.panels.history = "bottom";
    const items = {
      old: JSON.stringify({
        current: old,
        saved: [{ name: "개인 화면", layout: old }],
      }),
    };
    const raw = items.old;
    storage(items);
    const next = readProductPreferences("old");
    expect(next.current.pvw).toBe(false);
    expect(next.current.right).toBe(420);
    expect(next.current.panels.history).toBe("secondary");
    expect(next.saved[0]?.name).toBe("개인 화면");
    expect(items.old).toBe(raw);
  });
  it("isolates corrupt legacy entries from the current and other saved layouts", () => {
    const current = { ...defaultLayout(), pgm: false, right: 430 };
    storage({
      old: JSON.stringify({
        current,
        saved: [
          null,
          { name: "깨진 배치", layout: { panels: "broken" } },
          { name: "기존 배치", layout: current },
        ],
      }),
    });
    const next = readProductPreferences("old");
    expect(next.current.pgm).toBe(false);
    expect(next.current.right).toBe(430);
    expect(next.saved.map((item) => item.name)).toEqual(["기존 배치"]);
  });
  it("recovers partial v2 settings and independently valid saved views", () => {
    storage({
      "scope:panels:v2": JSON.stringify({
        current: {
          ...productPreset("작업 수정"),
          pvw: false,
          left: "bad",
          panels: {
            inspector: "rightLower",
            timeline: "main",
            whiteboard: "main",
          },
        },
        saved: [
          null,
          { name: "안전한 배치", layout: productPreset() },
          { name: "안전한 배치", layout: productPreset("변경 검토") },
        ],
      }),
    });
    const next = readProductPreferences("scope");
    expect(next.current.left).toBe(240);
    expect(next.current.pvw).toBe(false);
    expect(next.current.panels.inspector).toBe("rightLower");
    expect(next.current.panels.whiteboard).toBe("main");
    expect(next.saved).toHaveLength(1);
    expect(next.saved[0]?.layout.preset).toBe("변경 검토");
  });
  it("recovers unavailable storage and keeps owner/workspace scopes separate", () => {
    storage({
      "first:panels:v2": JSON.stringify({
        current: { ...productPreset(), pgm: false },
        saved: [],
      }),
    });
    expect(readProductPreferences("first").current.pgm).toBe(false);
    expect(readProductPreferences("second").current.pgm).toBe(true);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw Error("disabled");
      },
    });
    expect(readProductPreferences("first").current.panels.timeline).toBe(
      "main",
    );
  });
  it("only resolves automatic outline in the measured wide container and manual movement wins", () => {
    const layout = productPreset();
    expect(
      resolveWorkspace(layout, 1900, 800).groups.some((group) =>
        group.panels.includes("outline"),
      ),
    ).toBe(true);
    expect(
      resolveWorkspace(layout, 1400, 800).groups.some((group) =>
        group.panels.includes("outline"),
      ),
    ).toBe(false);
    expect(layout.panels.outline).toBe("hidden");
    const hidden = moveWorkspacePanel(layout, "outline", "hidden");
    expect(
      resolveWorkspace(hidden, 1900, 800).groups.some((group) =>
        group.panels.includes("outline"),
      ),
    ).toBe(false);
    expect(parseProductLayout({ ...layout, left: 9999 }).left).toBe(440);
  });
});
