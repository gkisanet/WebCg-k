import { expect, it } from "vitest";
import {
  canApplySection,
  preserveGraphicDrafts,
  type SectionDraft,
  sectionSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-sections";
import { textSave } from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture(): SectionDraft {
  const graphic = authoringFixture().usage;
  const base: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      id: graphic.cuesheetId,
      workspaceId: graphic.workspaceId,
      revision: 4,
      structureRevision: 2,
      title: "뉴스",
      airDate: null,
      programId: null,
    },
    items: [
      newSection(graphic.cuesheetId, graphic.workspaceId, "section", "현장"),
      graphic,
    ],
  };
  return { base, id: "section", title: "  현장 수정  ", mode: "rename" };
}
it("renames only the selected section, retaining all saved graphic data and envelope metadata", () => {
  const edit = fixture();
  const body = sectionSave(edit);
  expect(body?.expectedRevision).toBe(4);
  expect(body?.items[0]?.title).toBe("현장 수정");
  expect(body?.items[1]).toEqual(edit.base.items[1]);
  expect(edit.base.items[0]?.title).toBe("현장");
  expect(sectionSave({ ...edit, title: "  " })).toBeNull();
  expect(sectionSave({ ...edit, title: "가".repeat(161) })).toBeNull();
});
it("appends once with a stable id and rebuilds only the section intent on a reviewed record", () => {
  const edit = fixture();
  const remote = structuredClone(edit.base);
  remote.cuesheet.revision = 6;
  const graphic = remote.items[1];
  if (!graphic || "kind" in graphic) throw new Error("graphic expected");
  graphic.data.values["title-field"] = "새 서버 문구";
  const next = { ...edit, id: "new", mode: "add" as const, base: remote };
  const body = sectionSave(next);
  expect(body?.items.at(-1)?.id).toBe("new");
  expect(body?.items[1]).toEqual(graphic);
  expect(body?.expectedRevision).toBe(6);
  expect(canApplySection(next, { ...remote, items: body?.items ?? [] })).toBe(
    false,
  );
  expect(canApplySection(edit, { ...remote, items: [graphic] })).toBe(false);
});
it("own section writes advance only the structure token of matching graphic drafts", () => {
  const { base } = fixture();
  const item = base.items[1];
  if (!item || "kind" in item) throw new Error("graphic expected");
  const draft = { base, item, values: { "title-field": "미저장" } };
  const after = structuredClone(base);
  after.cuesheet.revision = 5;
  after.cuesheet.structureRevision = 3;
  const result = preserveGraphicDrafts({ [item.id]: draft }, base, after)[
    item.id
  ];
  expect(result?.values).toEqual(draft.values);
  expect(result?.item).toEqual(item);
  expect(result?.base.cuesheet.revision).toBe(4);
  expect(result && textSave(result)?.expectedStructureRevision).toBe(3);
  const unrelated = {
    ...base,
    cuesheet: { ...base.cuesheet, structureRevision: 4 },
  };
  expect(
    preserveGraphicDrafts({ [item.id]: draft }, unrelated, after)[item.id],
  ).toBe(draft);
});
