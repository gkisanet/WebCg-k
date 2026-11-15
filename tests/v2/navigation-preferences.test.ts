import { describe, expect, it } from "vitest";
import {
  type MenuPreferences,
  moveNavigationPreference,
  pageById,
} from "../../apps/studio/src/shell/navigation-catalog";

const menu = (order: string[]): MenuPreferences => ({
  favorites: ["graphics"],
  hidden: ["grids"],
  order,
});

describe("navigation preferences while page access changes", () => {
  it("reorders available pages while preserving unavailable page positions", () => {
    const before = menu([
      "devices",
      "graphics",
      "playout",
      "html",
      "cuesheets",
    ]);
    const snapshot = structuredClone(before);
    const result = moveNavigationPreference(
      before,
      [pageById("graphics"), pageById("html")],
      0,
      1,
    );
    expect(result.order).toEqual([
      "devices",
      "html",
      "playout",
      "graphics",
      "cuesheets",
    ]);
    expect(result.favorites).toEqual(before.favorites);
    expect(result.hidden).toEqual(before.hidden);
    expect(before).toEqual(snapshot);
  });

  it("keeps previous preferences when newly available pages get their first order", () => {
    const result = moveNavigationPreference(
      menu(["devices", "playout"]),
      [pageById("graphics"), pageById("html")],
      1,
      -1,
    );
    expect(result.order).toEqual(["devices", "playout", "html", "graphics"]);
  });

  it("prevents moves across navigation groups", () => {
    const before = menu(["cuesheets", "graphics"]);
    expect(
      moveNavigationPreference(
        before,
        [pageById("cuesheets"), pageById("graphics")],
        0,
        1,
      ),
    ).toBe(before);
  });

  it("leaves preferences untouched when a boundary has no neighbor", () => {
    const before = menu(["graphics"]);
    expect(
      moveNavigationPreference(before, [pageById("graphics")], 0, -1),
    ).toBe(before);
    expect(moveNavigationPreference(before, [pageById("graphics")], 0, 1)).toBe(
      before,
    );
  });

  it("normalizes duplicate old order entries without dropping inaccessible pages", () => {
    const result = moveNavigationPreference(
      menu(["devices", "graphics", "graphics", "html"]),
      [pageById("graphics"), pageById("html")],
      0,
      1,
    );
    expect(result.order).toEqual(["devices", "html", "graphics"]);
  });
});
