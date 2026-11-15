import { describe, expect, it } from "vitest";
import {
  activeDockPanel,
  defaultLayout,
  panelShown,
  presets,
} from "../../apps/studio/src/features/playout/layout";

describe("playout panel toggles", () => {
  it("treat hidden panels as closed in the default broadcast layout", () => {
    const { panels } = defaultLayout();
    for (const panel of ["outline", "inspector", "changes"] as const)
      expect(panelShown(panels, {}, panel)).toBe(false);
  });

  it("show panels that are the visible tab of their own dock", () => {
    const panels = structuredClone(presets["작업 수정"]?.panels);
    if (!panels) throw new Error("preset missing");
    expect(panelShown(panels, {}, "outline")).toBe(true);
    expect(panelShown(panels, {}, "inspector")).toBe(true);
    expect(panelShown(panels, {}, "changes")).toBe(false);
  });

  it("treat a panel behind another tab as closed so the button brings it forward", () => {
    const panels = {
      ...defaultLayout().panels,
      outline: "right" as const,
      inspector: "right" as const,
    };
    expect(activeDockPanel(panels, {}, "right")).toBe("outline");
    expect(panelShown(panels, {}, "inspector")).toBe(false);
    const tabs = { right: "inspector" as const };
    expect(panelShown(panels, tabs, "inspector")).toBe(true);
    expect(panelShown(panels, tabs, "outline")).toBe(false);
  });

  it("fall back to the first docked panel when the chosen tab moved away", () => {
    const panels = {
      ...defaultLayout().panels,
      outline: "left" as const,
      changes: "right" as const,
    };
    const tabs = { right: "outline" as const };
    expect(activeDockPanel(panels, tabs, "right")).toBe("changes");
    expect(panelShown(panels, tabs, "changes")).toBe(true);
    expect(panelShown(panels, tabs, "outline")).toBe(true);
    expect(activeDockPanel(panels, tabs, "bottom")).toBeUndefined();
  });
});
