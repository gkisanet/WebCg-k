import { describe, expect, it } from "vitest";
import { groupParticipants } from "../../apps/studio/src/features/playout/presence-groups";

describe("project participants", () => {
  it("deduplicates accounts while retaining the actual main window and separating viewers", () => {
    const base = {
      label: "김",
      actorId: "a",
      qualified: true,
      lastSeenAtMs: 1,
      role: "backup" as const,
    };
    const groups = groupParticipants([
      { ...base, controllerId: "a-preview" },
      { ...base, controllerId: "a-main", role: "main" },
      { ...base, actorId: "b", controllerId: "b-window", label: "이" },
      {
        ...base,
        actorId: "v",
        controllerId: "v-window",
        label: "박",
        qualified: false,
        role: "viewer",
      },
    ]);
    expect(groups.operators).toHaveLength(2);
    expect(groups.operators[0]).toMatchObject({
      actorId: "a",
      windows: 2,
      main: true,
      controllerId: "a-main",
    });
    expect(groups.viewers).toEqual([
      expect.objectContaining({ actorId: "v", qualified: false }),
    ]);
  });
  it("does not offer a second window of the current operator as another person", () => {
    const groups = groupParticipants(
      ["main", "backup"].map((role, i) => ({
        actorId: "a",
        label: "김",
        qualified: true,
        lastSeenAtMs: 1,
        controllerId: String(i),
        role: role as "main" | "backup",
      })),
    );
    expect(groups.operators.filter((p) => !p.main)).toEqual([]);
  });
});
