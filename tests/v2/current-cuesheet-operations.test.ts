import {
  type CuesheetItem,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  commitCueHistory,
  cueHistoryTarget,
  duplicateCueBranch,
  emptyCueHistory,
  restoreCueHistory,
  travelCueHistory,
  wholeCueSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-operations";
import {
  cuePreviewLayers,
  cuePreviewScope,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-preview";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { usage } = authoringFixture();
  const graphic = (id: string, parentId: string | null = null) => ({
    ...structuredClone(usage),
    id,
    title: id,
    parentId,
    revision: 7,
    instance: {
      ...structuredClone(usage.instance),
      id: `instance-${id}`,
      revision: 5,
    },
    data: { revision: 4, values: { "title-field": `${id} 문구` } },
  });
  const record: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      id: usage.cuesheetId,
      workspaceId: usage.workspaceId,
      revision: 10,
      title: "작업 검증",
      airDate: null,
      programId: null,
      designSourceRefs: {
        a: { programId: "program", design: { id: "design", revision: 2 } },
        c: null,
      },
      designExcludedItemIds: ["b"],
    },
    items: [
      graphic("intro"),
      newSection(usage.cuesheetId, usage.workspaceId, "section-a", "첫 섹션"),
      graphic("a"),
      graphic("b", "a"),
      graphic("c", "b"),
      graphic("d"),
      newSection(usage.cuesheetId, usage.workspaceId, "section-b", "둘째 섹션"),
      graphic("other"),
    ],
  };
  let id = 0;
  return { record, ids: () => `copy-${++id}` };
}

describe("current cuesheet branch copy and saved history", () => {
  it("copies a complete section with fresh IDs, internal parents and pinned values", () => {
    const { record, ids } = fixture();
    const before = structuredClone(record);
    const copy = duplicateCueBranch(
      record,
      "section-a",
      "독립 섹션",
      null,
      ids,
    );
    expect(record).toEqual(before);
    const children = copy.record.items.slice(6, 11);
    expect(children.map((i) => i.id)).toEqual([
      "copy-1",
      "copy-2",
      "copy-3",
      "copy-4",
      "copy-5",
    ]);
    expect(children.map((i) => i.parentId)).toEqual([
      null,
      null,
      "copy-2",
      "copy-3",
      null,
    ]);
    const graphic = children[1];
    expect(
      graphic &&
        isCuesheetGraphic(graphic) &&
        graphic.data.values["title-field"],
    ).toBe("a 문구");
    const original = record.items[2];
    if (!original || !isCuesheetGraphic(original)) throw Error("fixture");
    expect(
      graphic && isCuesheetGraphic(graphic) && graphic.instance.definitionRef,
    ).toEqual(original.instance.definitionRef);
    expect(copy.record.cuesheet.designExcludedItemIds).toContain("copy-3");
    expect(copy.record.cuesheet.designSourceRefs?.["copy-2"]).toEqual(
      record.cuesheet.designSourceRefs?.a,
    );
    expect(wholeCueSave(record, copy.record).itemDesignSources).toMatchObject({
      "copy-2": record.cuesheet.designSourceRefs?.a,
      "copy-3": "unknown",
      "copy-4": null,
    });
  });
  it("keeps a copied child's parent in its own section and detaches it in another", () => {
    const { record, ids } = fixture();
    const local = duplicateCueBranch(
      record,
      "b",
      "복사 문구",
      "section-a",
      ids,
    );
    expect(
      local.record.items.find((i) => i.id === local.selected)?.parentId,
    ).toBe("a");
    const moved = duplicateCueBranch(
      record,
      "b",
      "복사 문구",
      "section-b",
      ids,
    );
    expect(moved.record.items.at(-2)?.id).toBe(moved.selected);
    expect(moved.record.items.at(-2)?.parentId).toBeNull();
    expect(moved.record.items.at(-1)?.parentId).toBe(moved.selected);
  });
  it("supports graphics before any section and copies HTML inputs independently", () => {
    const { record, ids } = fixture();
    const intro = duplicateCueBranch(record, "intro", "새 시작", null, ids);
    expect(intro.record.items[1]?.id).toBe(intro.selected);
    record.items.push({
      schemaVersion: 1,
      kind: "html",
      workspaceId: record.cuesheet.workspaceId,
      cuesheetId: record.cuesheet.id,
      id: "html",
      revision: 6,
      title: "HTML",
      parentId: "other",
      ref: { id: "html-source", revision: 3 },
      htmlInputs: { headline: "원문" },
      htmlStep: "intro",
    } as CuesheetItem);
    const copied = duplicateCueBranch(
      record,
      "other",
      "혼합 가지",
      "section-a",
      ids,
    );
    const html = copied.record.items.find(
      (i) => i.parentId === copied.selected && "htmlInputs" in i,
    );
    expect(html && "htmlInputs" in html && html.htmlInputs).toEqual({
      headline: "원문",
    });
    if (html && "htmlInputs" in html) html.htmlInputs.headline = "복사본 수정";
    expect(record.items.at(-1)).toMatchObject({
      htmlInputs: { headline: "원문" },
    });
  });
  it("rejects invalid targets, duplicate IDs and item overflow before submitting", () => {
    const { record } = fixture();
    expect(() => duplicateCueBranch(record, "a", "", "section-a")).toThrow();
    expect(() => duplicateCueBranch(record, "a", "복제", "missing")).toThrow();
    expect(() =>
      duplicateCueBranch(record, "a", "복제", "section-a", () => "a"),
    ).toThrow();
    const oversized = {
      ...record,
      items: Array.from({ length: 500 }, (_, n) => ({
        ...record.items[0],
        id: `item-${n}`,
      })) as CuesheetItem[],
    };
    expect(() =>
      duplicateCueBranch(oversized, "item-0", "복제", null),
    ).toThrow();
    expect(() =>
      wholeCueSave(record, {
        ...record,
        cuesheet: { ...record.cuesheet, workspaceId: "other" },
      }),
    ).toThrow();
  });
  it("undoes only acknowledged own saves and retains optimistic concurrency", () => {
    const { record, ids } = fixture();
    const after = duplicateCueBranch(
      record,
      "a",
      "복제",
      "section-a",
      ids,
    ).record;
    after.cuesheet.revision++;
    const history = commitCueHistory(emptyCueHistory(), record, after, "a");
    const undo = cueHistoryTarget(history, after, "undo");
    expect(undo.record.items).toEqual(record.items);
    expect(wholeCueSave(after, undo.record).expectedRevision).toBe(11);
    const reverted = {
      ...undo.record,
      cuesheet: { ...undo.record.cuesheet, revision: 12 },
    };
    const travelled = travelCueHistory(history, "undo", reverted);
    const redo = cueHistoryTarget(travelled, reverted, "redo");
    expect(redo.record.items).toEqual(after.items);
    expect(wholeCueSave(reverted, redo.record).expectedRevision).toBe(12);
    expect(() => cueHistoryTarget(history, reverted, "undo")).toThrow();
    after.cuesheet.revision = 13;
    expect(commitCueHistory(history, record, after, "a").past).toHaveLength(0);
  });
  it("invalidates stale history when a new own edit follows another person's save", () => {
    const { record } = fixture();
    const first = structuredClone(record);
    first.cuesheet.revision++;
    const firstItem = first.items[0];
    if (!firstItem) throw Error("fixture");
    firstItem.title = "내 수정";
    const history = commitCueHistory(emptyCueHistory(), record, first, "intro");
    const remote = structuredClone(first);
    remote.cuesheet.revision++;
    const remoteItem = remote.items[2];
    if (!remoteItem) throw Error("fixture");
    remoteItem.title = "동료 수정";
    const next = structuredClone(remote);
    next.cuesheet.revision++;
    const nextItem = next.items[0];
    if (!nextItem) throw Error("fixture");
    nextItem.title = "내 다음 수정";
    const committed = commitCueHistory(history, remote, next, "intro");
    expect(committed.past).toHaveLength(1);
    expect(
      cueHistoryTarget(committed, next, "undo").record.items[2]?.title,
    ).toBe("동료 수정");
  });
  it("restores acknowledged history while an unresolved write receipt is pending", () => {
    const { record } = fixture();
    const changed = structuredClone(record);
    const item = changed.items[0];
    if (!item) throw Error("fixture");
    item.title = "저장 문구";
    changed.cuesheet.revision++;
    const history = commitCueHistory(
      emptyCueHistory(),
      record,
      changed,
      "intro",
    );
    const remote = structuredClone(changed);
    remote.cuesheet.revision++;
    expect(restoreCueHistory(history, remote, false).past).toHaveLength(0);
    expect(restoreCueHistory(history, remote, true)).toEqual(history);
    expect(restoreCueHistory(undefined, remote, true)).toEqual(
      emptyCueHistory(),
    );
  });
  it("rejects another workspace or malformed frames in browser history", () => {
    const { record } = fixture();
    const history = {
      expected: record.cuesheet.revision,
      future: [],
      past: [{ before: record, after: structuredClone(record), selected: "a" }],
    };
    const frame = history.past[0];
    if (!frame) throw Error("fixture");
    frame.after.cuesheet.workspaceId = "another-workspace";
    expect(() => restoreCueHistory(history, record, true)).toThrow();
    expect(() =>
      restoreCueHistory(
        { ...emptyCueHistory(), past: null } as unknown as typeof history,
        record,
        true,
      ),
    ).toThrow();
  });
});

describe("current cuesheet preview layers", () => {
  it("renders ancestors in output order and keeps each pending input", () => {
    const { record } = fixture();
    const item = record.items[2];
    if (!item || !isCuesheetGraphic(item)) throw Error("fixture");
    const drafts = {
      a: { base: record, item, values: { "title-field": "미저장 문구" } },
    };
    const composite = cuePreviewLayers(record.items, "c", true, drafts);
    expect(composite.layers.map((l) => l.id)).toEqual(["a", "b", "c"]);
    const parent = composite.layers[0]?.usage;
    expect(
      parent && isCuesheetGraphic(parent) && parent.data.values["title-field"],
    ).toBe("미저장 문구");
    expect(
      cuePreviewLayers(record.items, "c", false, drafts).layers.map(
        (l) => l.id,
      ),
    ).toEqual(["c"]);
  });
  it("reports broken or cyclic parent links without rendering a partial composite", () => {
    const { record } = fixture();
    const item = record.items[2];
    if (!item) throw Error("fixture");
    item.parentId = "c";
    expect(cuePreviewLayers(record.items, "c", true, {}).error).toBeTruthy();
    item.parentId = "missing";
    expect(cuePreviewLayers(record.items, "c", true, {}).layers).toHaveLength(
      0,
    );
  });
  it("keeps mixed ancestor pins, native drafts and HTML drafts in parent-first order", () => {
    const { record } = fixture();
    const first = record.items[2];
    if (!first || !isCuesheetGraphic(first)) throw Error("fixture");
    const html: HtmlCuesheetUsage = {
      schemaVersion: 1,
      kind: "html",
      workspaceId: first.workspaceId,
      cuesheetId: first.cuesheetId,
      id: "b",
      revision: 3,
      title: "HTML",
      parentId: "a",
      ref: { id: "html-publication", revision: 2 },
      htmlInputs: { title: "저장된 입력" },
      htmlStep: "intro",
    };
    record.items[3] = html;
    const draft = {
      ...html,
      htmlInputs: { title: "미저장 HTML" },
      htmlStep: "hold",
    };
    const result = cuePreviewLayers(
      record.items,
      "c",
      true,
      {
        a: {
          base: record,
          item: first,
          values: { "title-field": "미저장 원본" },
        },
      },
      { b: { base: record, item: draft } },
    );
    expect(result.error).toBe("");
    expect(result.layers.map((l) => l.id)).toEqual(["a", "b", "c"]);
    expect(result.layers[1]?.usage).toEqual(draft);
    expect(isCuesheetHtml(result.layers[1]?.usage as HtmlCuesheetUsage)).toBe(
      true,
    );
    expect(
      cuePreviewLayers(
        record.items,
        "b",
        false,
        {},
        { b: { base: record, item: draft } },
      ).layers,
    ).toEqual([{ id: "b", usage: draft }]);
    expect(record.items[3]).toEqual(html);
  });
  it("debounces only HTML text; photos, colors, choices, pins and start steps invalidate immediately", () => {
    const doc = createHtmlDocument();
    doc.fields = [
      { id: "title", key: "title", label: "문구", type: "text" },
      { id: "photo", key: "photo", label: "사진", type: "image" },
      { id: "color", key: "color", label: "색상", type: "color" },
      {
        id: "choice",
        key: "choice",
        label: "선택",
        type: "select",
        options: ["a", "b"],
      },
    ];
    const publication = {
      id: "html",
      revision: 1,
      document: doc,
    } as HtmlGraphicPublication;
    const publications = new Map([["html@1", publication]]);
    const usage: HtmlCuesheetUsage = {
      schemaVersion: 1,
      kind: "html",
      workspaceId: "w",
      cuesheetId: "cue",
      id: "b",
      revision: 1,
      title: "HTML",
      parentId: null,
      ref: { id: "html", revision: 1 },
      htmlInputs: { title: "이전", photo: "", color: "#ff0000", choice: "a" },
      htmlStep: "intro",
    };
    const scope = (item: HtmlCuesheetUsage) =>
      cuePreviewScope([{ id: item.id, usage: item }], publications);
    expect(
      scope({ ...usage, htmlInputs: { ...usage.htmlInputs, title: "최종" } }),
    ).toBe(scope(usage));
    for (const htmlInputs of [
      { ...usage.htmlInputs, photo: "data:image/png;base64,YQ==" },
      { ...usage.htmlInputs, color: "#00ff00" },
      { ...usage.htmlInputs, choice: "b" },
    ])
      expect(scope({ ...usage, htmlInputs })).not.toBe(scope(usage));
    expect(scope({ ...usage, htmlStep: "hold" })).not.toBe(scope(usage));
    expect(scope({ ...usage, ref: { id: "html", revision: 2 } })).not.toBe(
      scope(usage),
    );
  });
});
