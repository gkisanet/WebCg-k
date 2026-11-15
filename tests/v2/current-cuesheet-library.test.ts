import { expect, it } from "vitest";
import {
  bundleInsertionSave,
  canInsert,
  containingSection,
  type GraphicInsertion,
  insertionSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-library";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { usage, publication } = authoringFixture();
  const section = (id: string) =>
    newSection(usage.cuesheetId, usage.workspaceId, id, id);
  const base: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      id: usage.cuesheetId,
      workspaceId: usage.workspaceId,
      revision: 4,
      structureRevision: 2,
      title: "뉴스",
      airDate: null,
      programId: null,
    },
    items: [
      section("first"),
      usage,
      { ...structuredClone(usage), id: "child", parentId: usage.id },
      section("last"),
    ],
  };
  const edit: GraphicInsertion = {
    base,
    id: "new",
    sectionId: "first",
    title: "  긴급 추가  ",
    ref: {
      id: publication.definition.id,
      revision: publication.definition.revision,
    },
  };
  return { edit, publication };
}
it("finds the selected graphic's section without inferring a fallback", () => {
  const { edit } = fixture();
  expect(containingSection(edit.base, "child")).toBe("first");
  expect(containingSection(edit.base, "last")).toBe("last");
  expect(containingSection(edit.base, "gone")).toBeNull();
  expect(
    containingSection(
      { ...edit.base, items: edit.base.items.slice(1) },
      "child",
    ),
  ).toBeNull();
});
it("inserts a standalone fixed publication at the section end, preserving parent/child order and all existing values", () => {
  const { edit, publication } = fixture();
  const before = structuredClone(edit.base);
  const body = insertionSave(edit, publication);
  expect(body?.items.map((i) => i.id)).toEqual([
    "first",
    "item-a",
    "child",
    "new",
    "last",
  ]);
  expect(body?.items[3]).toMatchObject({
    title: "긴급 추가",
    parentId: null,
    data: { values: {} },
    instance: { definitionRef: edit.ref, overrides: {} },
  });
  expect(body?.items.filter((i) => i.id !== "new")).toEqual(before.items);
  expect(body?.itemDesignSources).toEqual({ new: null });
  expect(edit.base).toEqual(before);
  expect(
    insertionSave({ ...edit, sectionId: "last" }, publication)?.items.at(-1)
      ?.id,
  ).toBe("new");
});
it("rebuilds only the insert intent on the reviewed remote revision", () => {
  const { edit, publication } = fixture();
  const remote = structuredClone(edit.base);
  remote.cuesheet.revision = 8;
  remote.cuesheet.title = "바뀐 제목";
  const graphic = remote.items[1];
  if (!graphic || "kind" in graphic) throw new Error("graphic expected");
  graphic.data.values["title-field"] = "동료 입력";
  const body = insertionSave({ ...edit, base: remote }, publication);
  expect(body?.expectedRevision).toBe(8);
  expect(body?.title).toBe("바뀐 제목");
  expect(body?.items[1]).toEqual(graphic);
});
it("blocks missing targets, duplicate ids, cross-workspace inputs, and publication revision drift", () => {
  const { edit, publication } = fixture();
  expect(
    canInsert(edit, { ...edit.base, items: edit.base.items.slice(1) }),
  ).toBe(false);
  expect(insertionSave({ ...edit, id: "child" }, publication)).toBeNull();
  expect(
    canInsert(edit, {
      ...edit.base,
      cuesheet: { ...edit.base.cuesheet, workspaceId: "other" },
    }),
  ).toBe(false);
  expect(
    insertionSave(edit, { ...publication, workspaceId: "other" }),
  ).toBeNull();
  expect(
    insertionSave({ ...edit, ref: { ...edit.ref, revision: 2 } }, publication),
  ).toBeNull();
  expect(insertionSave({ ...edit, title: "  " }, publication)).toBeNull();
  expect(
    insertionSave({ ...edit, title: "가".repeat(161) }, publication),
  ).toBeNull();
});

function bundleFixture() {
  const { edit, publication } = fixture();
  const graphics = ["fresh-parent", "fresh-child"].map((id) =>
    newUsage(
      edit.base.cuesheet.id,
      edit.base.cuesheet.workspaceId,
      publication,
      id,
      id,
    ),
  );
  if (!graphics[1] || !graphics[0]) throw Error("missing fixture");
  graphics[1].parentId = graphics[0].id;
  const sources = Object.fromEntries(graphics.map((i) => [i.id, null]));
  return { base: edit.base, graphics, sources };
}

it("inserts the entire bundle at the chosen section end and retains unrelated sections and branches", () => {
  const { base, graphics, sources } = bundleFixture();
  const before = structuredClone(base);
  const first = bundleInsertionSave(base, graphics, sources, {
    kind: "existing",
    id: "first",
  });
  expect(first?.items.map((i) => i.id)).toEqual([
    "first",
    "item-a",
    "child",
    "fresh-parent",
    "fresh-child",
    "last",
  ]);
  const last = bundleInsertionSave(base, graphics, sources, {
    kind: "existing",
    id: "last",
  });
  expect(last?.items).toEqual([...base.items, ...graphics]);
  expect(last?.itemDesignSources).toEqual(sources);
  expect(last?.expectedRevision).toBe(4);
  expect(base).toEqual(before);
});

it("creates one clean section and all prepared graphics in the same CAS body even on an empty cue", () => {
  const { base, graphics, sources } = bundleFixture();
  for (const items of [[], base.items]) {
    const body = bundleInsertionSave({ ...base, items }, graphics, sources, {
      kind: "new",
      id: "fresh-section",
      title: "  원래 묶음 섹션  ",
    });
    expect(body?.items).toEqual([
      ...items,
      newSection(
        base.cuesheet.id,
        base.cuesheet.workspaceId,
        "fresh-section",
        "원래 묶음 섹션",
      ),
      ...graphics,
    ]);
    expect(body?.itemDesignSources).toEqual(sources);
    expect(body?.expectedRevision).toBe(base.cuesheet.revision);
  }
});

it("rejects stale destinations, duplicate or foreign identities, incomplete provenance and cross-recipe parents", () => {
  const { base, graphics, sources } = bundleFixture();
  const target = { kind: "existing" as const, id: "first" };
  const first = graphics[0];
  if (!first) throw Error("missing fixture");
  expect(
    bundleInsertionSave(base, graphics, sources, { ...target, id: "gone" }),
  ).toBeNull();
  expect(bundleInsertionSave(base, [], {}, target)).toBeNull();
  for (const changed of [
    [...graphics, first],
    [{ ...first, id: "item-a" }, ...graphics.slice(1)],
    [{ ...first, workspaceId: "other" }, ...graphics.slice(1)],
    [{ ...first, cuesheetId: "other" }, ...graphics.slice(1)],
    [{ ...first, parentId: "item-a" }, ...graphics.slice(1)],
    [...graphics].reverse(),
  ])
    expect(bundleInsertionSave(base, changed, sources, target)).toBeNull();
  expect(bundleInsertionSave(base, graphics, {}, target)).toBeNull();
  expect(
    bundleInsertionSave(base, graphics, { ...sources, orphan: null }, target),
  ).toBeNull();
  for (const [id, title] of [
    ["first", "新"],
    ["fresh-child", "新"],
    ["new", " "],
    ["new", "가".repeat(161)],
  ])
    expect(
      bundleInsertionSave(base, graphics, sources, {
        kind: "new",
        id: id ?? "",
        title: title ?? "",
      }),
    ).toBeNull();
});
