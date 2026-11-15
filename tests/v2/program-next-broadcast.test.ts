import { describe, expect, it } from "vitest";
import { nextBroadcastProject } from "../../apps/studio/src/connected/program/next-broadcast";

const project = (id: string, airDate: string | null, outlet = "1TV") => ({
  id,
  airDate,
  outlet,
});

describe("program next broadcast", () => {
  it("chooses the nearest date including today regardless of API ID order", () => {
    const rows = [
      project("a-past", "2026-10-14"),
      project("b-later", "2026-10-20"),
      project("c-today", "2026-10-15"),
      project("d-tomorrow", "2026-10-16"),
    ];
    const before = structuredClone(rows);
    expect(nextBroadcastProject(rows, "2026-10-15")?.id).toBe("c-today");
    expect(rows).toEqual(before);
  });

  it("does not show past, undated or invalid dates as the next broadcast", () => {
    expect(
      nextBroadcastProject(
        [
          project("past", "2026-10-14"),
          project("undated", null),
          project("invalid", "2026-99-99"),
        ],
        "2026-10-15",
      ),
    ).toBeUndefined();
  });

  it("uses the date supplied by the caller across month and year boundaries", () => {
    const rows = [
      project("past", "2026-12-31"),
      project("next", "2027-01-01"),
      project("later", "2027-02-01"),
    ];
    expect(nextBroadcastProject(rows, "2027-01-01")?.id).toBe("next");
  });

  it("keeps selection stable for multiple outlets on the same day", () => {
    const rows = [
      project("b", "2026-10-15", "2TV"),
      project("c", "2026-10-15", "1TV"),
      project("a", "2026-10-15", "1TV"),
    ];
    expect(nextBroadcastProject(rows, "2026-10-15")?.id).toBe("a");
    expect(nextBroadcastProject([...rows].reverse(), "2026-10-15")?.id).toBe(
      "a",
    );
  });
});
