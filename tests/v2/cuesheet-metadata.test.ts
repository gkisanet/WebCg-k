import {
  cuesheetBasicInfoRequestSchema,
  cuesheetScheduleSchema,
  workspaceMemberDirectorySchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";

describe("cuesheet basic-information contract", () => {
  it("keeps partial fields and stable assignment IDs without adding defaults", () => {
    expect(
      cuesheetBasicInfoRequestSchema.parse({
        expectedRevision: 4,
        changes: { title: "  저녁 뉴스  ", assigneeActorId: "actor-a" },
      }),
    ).toEqual({
      expectedRevision: 4,
      changes: { title: "저녁 뉴스", assigneeActorId: "actor-a" },
    });
  });

  it("allows an explicit unscheduled or unassigned value", () => {
    expect(
      cuesheetBasicInfoRequestSchema.parse({
        expectedRevision: 1,
        changes: { assigneeActorId: null, airDate: null, airTime: null },
      }).changes,
    ).toEqual({ assigneeActorId: null, airDate: null, airTime: null });
    expect(
      cuesheetScheduleSchema.safeParse({ airDate: null, airTime: null })
        .success,
    ).toBe(true);
  });

  it("requires a real date and a 24-hour minute value for scheduled time", () => {
    for (const invalid of [
      { airDate: "2026-02-29", airTime: "10:00" },
      { airDate: "2026-10-03", airTime: "24:00" },
      { airDate: "2026-10-03", airTime: "09:60" },
      { airDate: "2026-10-03", airTime: "9:05" },
      { airDate: null, airTime: "09:05" },
    ])
      expect(cuesheetScheduleSchema.safeParse(invalid).success).toBe(false);
    expect(
      cuesheetScheduleSchema.safeParse({
        airDate: "2028-02-29",
        airTime: "00:00",
      }).success,
    ).toBe(true);
  });

  it("rejects an empty patch, an invalid CAS revision, and fields outside the form", () => {
    for (const request of [
      { expectedRevision: 1, changes: {} },
      { expectedRevision: 0, changes: { title: "제목" } },
      { expectedRevision: 1, changes: { owner: "홍길동" } },
      { expectedRevision: 1, changes: { programId: "program" } },
      { expectedRevision: 1, changes: { items: [] } },
      { expectedRevision: 1, changes: { title: "   " } },
      { expectedRevision: 1, changes: { assigneeActorId: "actor\0id" } },
    ])
      expect(cuesheetBasicInfoRequestSchema.safeParse(request).success).toBe(
        false,
      );
  });
});

describe("workspace member directory contract", () => {
  it("exposes display information without membership grants", () => {
    const directory = {
      items: [{ actorId: "a", label: "동명이인", jobRole: "reporter" }],
      nextCursor: null,
    };
    expect(workspaceMemberDirectorySchema.parse(directory)).toEqual(directory);
    expect(
      workspaceMemberDirectorySchema.safeParse({
        ...directory,
        items: [{ ...directory.items[0], capabilities: ["cuesheet.edit"] }],
      }).success,
    ).toBe(false);
  });
});
