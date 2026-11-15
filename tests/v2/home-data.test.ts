import type { PlayoutSummary } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  assignedHomeRows,
  calendarDate,
  latestHomeRequests,
  scheduledHomeRows,
} from "../../apps/studio/src/connected/dashboard/home-data";
import type { CuesheetSummary } from "../../apps/studio/src/services/api";

const cue = (
  id: string,
  assigneeActorId: string | null,
  airDate: string | null = "2026-10-04",
) =>
  ({
    id,
    title: id,
    revision: 2,
    airDate,
    airTime: null,
    programId: null,
    itemCount: 1,
    updatedAt: "2026-10-03T00:00:00Z",
    assigneeActorId,
  }) satisfies CuesheetSummary & { assigneeActorId: string | null };
const project = (
  id: string,
  source: string,
  assigneeActorId: string | null,
  airDate: string | null = "2026-10-04",
) =>
  ({
    id,
    title: id,
    revision: 1,
    outlet: "1TV",
    airDate,
    status: "preparing",
    updatedAt: "2026-10-03T00:00:00Z",
    sequenceCount: 1,
    source: { cuesheetId: source, title: source, revision: 2 },
    assigneeActorId,
  }) satisfies PlayoutSummary & { assigneeActorId: string | null };

describe("actual workspace home assignment and calendar projection", () => {
  it("uses exact actor assignment and leaves legacy/unassigned or other actors outside my work", () => {
    const cues = [
        cue("owned", "actor-a"),
        cue("legacy", null),
        cue("someone", "actor-b"),
      ],
      projects = [
        project("my-project", "different", "actor-a"),
        project("legacy-project", "legacy", null),
      ];
    const before = structuredClone({ cues, projects });
    expect(
      assignedHomeRows(cues, projects, "actor-a").map((row) => row.key),
    ).toEqual(["playout:my-project", "cuesheets:owned"]);
    expect({ cues, projects }).toEqual(before);
  });
  it("shows a person's cue once when the same person also owns its prepared project", () => {
    const rows = assignedHomeRows(
      [cue("news", "actor-a")],
      [project("show", "news", "actor-a")],
      "actor-a",
    );
    expect(rows.map((row) => row.key)).toEqual(["cuesheets:news"]);
    expect(rows[0]).toMatchObject({ status: "저장 r2", when: "2026-10-04" });
  });
  it("calendar rows deduplicate dated source cues, exclude shown work, and omit unknown or past dates", () => {
    const cues = [
        cue("news", "other"),
        cue("own", "actor-a"),
        cue("unlinked", null),
        cue("past", null, "2026-10-02"),
        cue("unknown", null, null),
      ],
      projects = [
        project("show", "news", "other"),
        project("own-show", "own", "other"),
        project("undated", "unknown", null, null),
      ];
    const work = assignedHomeRows(cues, [], "actor-a");
    expect(
      scheduledHomeRows(cues, projects, work, "2026-10-03").map(
        (row) => row.key,
      ),
    ).toEqual(["playout:show", "cuesheets:unlinked"]);
  });
  it("limits upcoming rows after chronological ordering and formats the operator's local calendar date", () => {
    const cues = Array.from({ length: 6 }, (_, index) =>
      cue(`cue-${index}`, null, `2026-10-0${8 - index}`),
    );
    expect(
      scheduledHomeRows(cues, [], [], "2026-10-03").map((row) => row.id),
    ).toEqual(["cue-5", "cue-4", "cue-3", "cue-2"]);
    expect(calendarDate(new Date(2026, 9, 3, 23, 59))).toBe("2026-10-03");
  });
  it("uses the saved cue time to order a shared date without inventing a project time", () => {
    const early = { ...cue("z-early", null), airTime: "09:00" },
      late = { ...cue("a-late", null), airTime: "18:30" };
    const rows = scheduledHomeRows(
      [late, early, cue("unknown-time", null)],
      [project("prepared", "source-outside", null)],
      [],
      "2026-10-03",
    );
    expect(rows.map((row) => row.id)).toEqual([
      "z-early",
      "a-late",
      "prepared",
      "unknown-time",
    ]);
    expect(rows[0]?.when).toBe("2026-10-04 · 09:00");
    expect(rows[2]?.airTime).toBeNull();
    expect(rows[2]?.when).toBe("1TV · 2026-10-04");
  });
  it("represents repeated section deliveries by the latest visible request for each episode", () => {
    const receipts = [
      { id: "new-a", cuesheetId: "episode-a", sectionId: "section-2" },
      { id: "new-b", cuesheetId: "episode-b", sectionId: "section-1" },
      { id: "old-a", cuesheetId: "episode-a", sectionId: "section-1" },
    ];
    const before = structuredClone(receipts);
    expect(latestHomeRequests(receipts).map((item) => item.id)).toEqual([
      "new-a",
      "new-b",
    ]);
    expect(receipts).toEqual(before);
  });
});
