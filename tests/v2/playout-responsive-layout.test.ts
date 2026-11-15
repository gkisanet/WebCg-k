import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adjustedLayout,
  defaultLayout,
  presets,
  readWorkspaceLayout,
  responsiveLayout,
} from "../../apps/studio/src/features/playout/layout";

afterEach(() => vi.unstubAllGlobals());

describe("responsive playout preferences", () => {
  it("opens the outline only on wide displays and gives taller screens more tracks", () => {
    const standard = responsiveLayout(defaultLayout(), 1440, 900);
    const wide = responsiveLayout(defaultLayout(), 1920, 1080);
    expect(standard.panels.outline).toBe("hidden");
    expect(wide.panels.outline).toBe("right");
    expect(wide.timeline).toBeGreaterThan(standard.timeline);
    expect(responsiveLayout(defaultLayout(), 1280, 720).timeline).toBe(234);
    expect(responsiveLayout(defaultLayout(), 2560, 3000).timeline).toBe(700);
  });

  it("keeps explicit outline closure and height through viewport changes", () => {
    const current = responsiveLayout(defaultLayout(), 1920, 1080);
    const changed = adjustedLayout(current, {
      ...current,
      panels: { ...current.panels, outline: "hidden" },
      timeline: 450,
    });
    const small = responsiveLayout(changed, 1280, 720);
    const large = responsiveLayout(changed, 2560, 1440);
    expect(small.timeline).toBe(450);
    expect(large.panels.outline).toBe("hidden");
    expect(large.autoOutline).toBe(false);
    expect(large.autoTimeline).toBe(false);
  });

  it("keeps automatic behavior when adjusting unrelated settings", () => {
    const current = responsiveLayout(defaultLayout(), 1440, 900);
    const changed = adjustedLayout(current, {
      ...current,
      pvw: false,
      left: 260,
    });
    expect(responsiveLayout(changed, 1920, 1080).panels.outline).toBe("right");
    expect(changed.autoTimeline).toBe(true);
    expect(changed.pvw).toBe(false);
  });

  it("upgrades only an untouched legacy default and preserves named layouts", () => {
    const {
      autoOutline: _outline,
      autoTimeline: _timeline,
      ...legacy
    } = defaultLayout();
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          current: legacy,
          saved: [{ name: "내 배치", layout: legacy }],
        }),
    });
    const loaded = readWorkspaceLayout("test");
    expect(loaded.current.autoOutline).toBe(true);
    expect(loaded.current.autoTimeline).toBe(true);
    expect(loaded.saved[0]?.layout.autoOutline).toBeUndefined();
    legacy.timeline = 340;
    expect(readWorkspaceLayout("test").current.autoTimeline).toBeUndefined();
  });

  it("preserves custom presets and rejects malformed automatic preferences", () => {
    const custom = presets["작업 수정"];
    if (!custom) throw new Error("preset");
    expect(responsiveLayout(custom, 1280, 720)).toEqual(custom);
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          current: { ...custom, autoOutline: "yes" },
          saved: [],
        }),
    });
    expect(readWorkspaceLayout("test").current).toEqual(defaultLayout());
  });
});
