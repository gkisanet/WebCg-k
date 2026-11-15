import { cuesheetStructure, isCuesheetGraphic } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  canReviewStructure,
  movedItems,
  preserveMovedDrafts,
  type StructureDraft,
  structureSave,
  validStructure,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-structure";
import { textSave } from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture(): CuesheetRecord {
  const { usage } = authoringFixture();
  const graphic = (id: string, parentId: string | null = null) => ({
    ...structuredClone(usage),
    id,
    parentId,
  });
  const section = (id: string) =>
    newSection(usage.cuesheetId, usage.workspaceId, id, id);
  return {
    cuesheet: {
      schemaVersion: 1,
      id: usage.cuesheetId,
      workspaceId: usage.workspaceId,
      title: "뉴스",
      airDate: null,
      programId: null,
      revision: 4,
      structureRevision: 2,
    },
    items: [
      section("s1"),
      graphic("a"),
      graphic("b", "a"),
      graphic("c", "a"),
      graphic("d"),
      section("s2"),
      graphic("e"),
    ],
  };
}
it("moves sections and graphic branches as complete runs without changing saved payloads", () => {
  const base = fixture();
  const next = movedItems(base.items, {
    type: "move-entry",
    id: "a",
    offset: 1,
  });
  expect(next?.map((i) => i.id)).toEqual(["s1", "d", "a", "b", "c", "s2", "e"]);
  expect(new Map(next?.map((i) => [i.id, i]))).toEqual(
    new Map(base.items.map((i) => [i.id, i])),
  );
  expect(
    movedItems(base.items, { type: "move-section", id: "s2", offset: -1 })?.map(
      (i) => i.id,
    ),
  ).toEqual(["s2", "e", "s1", "a", "b", "c", "d"]);
  expect(
    movedItems(base.items, { type: "move-entry", id: "d", offset: 1 }),
  ).toBeNull();
  expect(
    movedItems(base.items, { type: "move-section", id: "s1", offset: -1 }),
  ).toBeNull();
});
it("indents/outdents whole branches, puts them after former siblings, and handles cross-section drops", () => {
  const { items } = fixture();
  const indented = movedItems(items, { type: "indent-entry", id: "d" });
  expect(indented?.find((i) => i.id === "d")?.parentId).toBe("a");
  const out = movedItems(items, { type: "outdent-entry", id: "b" });
  expect(out?.map((i) => i.id)).toEqual(["s1", "a", "c", "b", "d", "s2", "e"]);
  expect(out?.find((i) => i.id === "b")?.parentId).toBeNull();
  const cross = movedItems(items, {
    type: "reorder",
    id: "a",
    targetId: "s2",
    placement: "inside",
  });
  expect(cross?.map((i) => i.id)).toEqual([
    "s1",
    "d",
    "s2",
    "e",
    "a",
    "b",
    "c",
  ]);
  expect(cross?.find((i) => i.id === "b")?.parentId).toBe("a");
});
it("rejects cycles, invalid drop targets, split trees, no-ops and depth beyond three graphic levels", () => {
  const { items } = fixture();
  for (const [id, targetId, placement] of [
    ["a", "b", "inside"],
    ["a", "a", "after"],
    ["s1", "a", "after"],
    ["s1", "s2", "inside"],
    ["a", "s2", "before"],
    ["gone", "a", "after"],
  ] as const)
    expect(
      movedItems(items, { type: "reorder", id, targetId, placement }),
    ).toBeNull();
  const third = movedItems(items, { type: "indent-entry", id: "c" });
  expect(third?.find((i) => i.id === "c")?.parentId).toBe("b");
  expect(
    third &&
      movedItems(third, {
        type: "reorder",
        id: "d",
        targetId: "c",
        placement: "inside",
      }),
  ).toBeNull();
  expect(validStructure([...items, items[1] as (typeof items)[number]])).toBe(
    false,
  );
  expect(
    validStructure(
      items.map((i) =>
        i.id === "b" && isCuesheetGraphic(i) ? { ...i, parentId: "e" } : i,
      ),
    ),
  ).toBe(false);
  expect(cuesheetStructure(items)).toBe(cuesheetStructure(fixture().items));
});
it("replays a reviewed move only over unchanged structure, preserving newer field data and rejecting ABA moves", () => {
  const base = fixture();
  const edit: StructureDraft = {
    base,
    command: { type: "move-entry", id: "a", offset: 1 },
  };
  const remote = structuredClone(base);
  remote.cuesheet.revision = 8;
  const item = remote.items.find((i) => i.id === "b");
  if (!item || !isCuesheetGraphic(item)) throw new Error("missing");
  item.data.values["title-field"] = "동료 최신 문구";
  const body = structureSave(edit, remote);
  expect(body?.expectedRevision).toBe(8);
  expect(body?.items.find((i) => i.id === "b")).toEqual(item);
  remote.cuesheet.structureRevision = 3;
  expect(canReviewStructure(edit, remote)).toBe(false);
  expect(structureSave(edit, remote)).toBeNull();
  expect(
    canReviewStructure(edit, { ...base, items: base.items.slice(1) }),
  ).toBe(false);
  expect(
    canReviewStructure(edit, {
      ...base,
      cuesheet: { ...base.cuesheet, workspaceId: "other" },
    }),
  ).toBe(false);
});
it("own reparenting advances structure/context only, retaining old conflict tokens for drafts", () => {
  const before = fixture();
  const item = before.items.find((i) => i.id === "d");
  if (!item || !isCuesheetGraphic(item)) throw new Error("missing");
  before.cuesheet.fieldVersions = {
    d: { baseline: 1, context: 2, data: { "title-field": 3 }, overrides: {} },
  };
  const draft = { base: before, item, values: { "title-field": "내 초안" } };
  const after = structuredClone(before);
  after.items =
    movedItems(after.items, { type: "indent-entry", id: "d" }) ?? [];
  after.cuesheet.structureRevision = 3;
  after.cuesheet.fieldVersions = {
    d: { baseline: 1, context: 6, data: { "title-field": 5 }, overrides: {} },
  };
  const kept = preserveMovedDrafts({ d: draft }, before, after).d;
  expect(kept?.item.parentId).toBe("a");
  expect(kept?.values).toEqual(draft.values);
  const request = kept && textSave(kept);
  expect(request?.expectedStructureRevision).toBe(3);
  expect(request?.changes[0]?.fields).toMatchObject({
    expectedContextRevision: 6,
    data: [{ key: "title-field", expectedRevision: 3 }],
  });
  const stale = {
    ...before,
    cuesheet: { ...before.cuesheet, structureRevision: 9 },
  };
  expect(preserveMovedDrafts({ d: draft }, stale, after).d).toBe(draft);
});
it("deletes a reviewed branch/section from latest DTOs without erasing unrelated saved values", () => {
  const base = fixture();
  const branch = movedItems(base.items, { type: "remove-entry", id: "a" });
  expect(branch?.map((i) => i.id)).toEqual(["s1", "d", "s2", "e"]);
  expect(branch).toEqual(
    base.items.filter((i) => !["a", "b", "c"].includes(i.id)),
  );
  expect(
    movedItems(base.items, { type: "remove-section", id: "s1" })?.map(
      (i) => i.id,
    ),
  ).toEqual(["s2", "e"]);
  expect(
    movedItems(base.items, { type: "remove-section", id: "a" }),
  ).toBeNull();
  const edit: StructureDraft = {
    base,
    command: { type: "remove-entry", id: "a" },
  };
  const changed = structuredClone(base);
  changed.cuesheet.revision++;
  const peer = changed.items.find((i) => i.id === "d");
  if (!peer || !isCuesheetGraphic(peer)) throw Error("peer missing");
  peer.data.values["title-field"] = "다른 기자 최신 값";
  const saved = structureSave(edit, changed);
  expect(saved?.items.find((i) => i.id === "d")).toEqual(peer);
  expect(saved?.expectedRevision).toBe(changed.cuesheet.revision);
  changed.cuesheet.structureRevision = 3;
  expect(structureSave(edit, changed)).toBeNull();
});
