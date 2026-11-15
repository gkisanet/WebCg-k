import type { CuesheetFieldVersions, GraphicUsage } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  mergeGraphicFields,
  persistedFieldVersions,
} from "../../apps/api/src/cuesheet-fields";
import {
  adjustText,
  canReviewText,
  editedUsage,
  reviewText,
  type TextDraft,
  textSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture(): TextDraft {
  const item = authoringFixture().usage;
  item.data.values = { headline: "고정된 문구" };
  const base: CuesheetRecord = {
    cuesheet: {
      id: item.cuesheetId,
      schemaVersion: 1,
      workspaceId: item.workspaceId,
      revision: 1,
      structureRevision: 1,
      title: "정적 보정 검증",
      airDate: null,
      programId: null,
      fieldVersions: {
        [item.id]: {
          baseline: 1,
          context: 1,
          data: {},
          overrides: {},
          editorOverrides: {},
        },
      },
    },
    items: [item],
  };
  return { base, item, values: {} };
}
function graphic(record: CuesheetRecord): GraphicUsage {
  const item = record.items[0];
  if (!item || "kind" in item) throw Error("graphic expected");
  return item;
}
function tokens(draft: TextDraft) {
  const value = draft.base.cuesheet.fieldVersions?.[draft.item.id];
  if (!value) throw Error("field versions expected");
  return value;
}

describe("connected authoring correction deltas", () => {
  it("saves editor-only changes with their own original CAS token and preserves all fixed usage context", () => {
    const draft = fixture();
    draft.item.instance.editorOverrides = { "name.fontSize": 56 };
    tokens(draft).editorOverrides = { "name.fontSize": 9 };
    draft.editorOverrides = { "name.fontSize": 72 };
    const original = structuredClone(draft.base);
    const patch = textSave(draft);
    expect(patch?.changes[0]?.fields).toEqual({
      expectedContextRevision: 1,
      data: [],
      overrides: [],
      editorOverrides: [{ key: "name.fontSize", expectedRevision: 9 }],
    });
    expect(patch?.changes[0]?.item).toEqual({
      ...draft.item,
      instance: {
        ...draft.item.instance,
        editorOverrides: { "name.fontSize": 72 },
      },
    });
    expect(draft.base).toEqual(original);
    expect(patch?.changes[0]?.expectedRevision).toBe(draft.item.revision);
  });

  it("keeps the same public ID independent across data, native and editor namespaces", () => {
    const draft = fixture();
    draft.item.data.values.shared = "처음";
    draft.item.instance.overrides.shared = 40;
    draft.item.instance.editorOverrides = { shared: true };
    tokens(draft).data.shared = 3;
    tokens(draft).overrides.shared = 5;
    tokens(draft).editorOverrides = { shared: 7 };
    draft.values.shared = "수정";
    draft.overrides = { shared: 48 };
    draft.editorOverrides = { shared: false };
    expect(textSave(draft)?.changes[0]?.fields).toEqual({
      expectedContextRevision: 1,
      data: [{ key: "shared", expectedRevision: 3 }],
      overrides: [{ key: "shared", expectedRevision: 5 }],
      editorOverrides: [{ key: "shared", expectedRevision: 7 }],
    });
    const result = editedUsage(draft);
    expect(result.data.values.shared).toBe("수정");
    expect(result.instance.overrides.shared).toBe(48);
    expect(result.instance.editorOverrides?.shared).toBe(false);
  });

  it("distinguishes explicit undefined reset from null and retains unrelated compound values", () => {
    const draft = fixture();
    const crop = { x: 0.1, y: 0.2, width: 0.8, height: 0.7 };
    draft.item.instance.editorOverrides = {
      "name.fontSize": 88,
      "name.stroke": { enabled: true, color: "#ffffff", opacity: 1, width: 3 },
      "photo.imageCrop": crop,
    };
    draft.editorOverrides = { "name.fontSize": undefined, "name.stroke": null };
    const result = editedUsage(draft);
    expect(
      Object.hasOwn(result.instance.editorOverrides ?? {}, "name.fontSize"),
    ).toBe(false);
    expect(result.instance.editorOverrides?.["name.stroke"]).toBeNull();
    expect(result.instance.editorOverrides?.["photo.imageCrop"]).toEqual(crop);
    expect(textSave(draft)?.changes[0]?.fields?.editorOverrides).toEqual([
      { key: "name.fontSize", expectedRevision: 1 },
      { key: "name.stroke", expectedRevision: 1 },
    ]);
    expect(draft.item.instance.editorOverrides?.["name.fontSize"]).toBe(88);
    expect(draft.item.instance.editorOverrides?.["name.stroke"]).not.toBeNull();
  });

  it("keeps legacy optional absence and treats unchanged corrections as no save", () => {
    const draft = fixture();
    expect(Object.hasOwn(editedUsage(draft).instance, "editorOverrides")).toBe(
      false,
    );
    expect(textSave(draft)).toBeNull();
    draft.editorOverrides = {};
    expect(Object.hasOwn(editedUsage(draft).instance, "editorOverrides")).toBe(
      false,
    );
    expect(textSave(draft)).toBeNull();
    draft.item.instance.editorOverrides = { "name.fontSize": 72 };
    draft.editorOverrides = { "name.fontSize": 72 };
    expect(textSave(draft)).toBeNull();
  });

  it("reviews only selected editor/native/data deltas on the latest remote record, including explicit reset", () => {
    const draft = fixture();
    const crop = { x: 0, y: 0, width: 0.5, height: 1 };
    draft.item.instance.overrides = { fit: "cover" };
    draft.item.instance.editorOverrides = { size: 56, crop };
    draft.values = { headline: "선택한 문구" };
    draft.overrides = { fit: "contain", unselected: 0.3 };
    draft.editorOverrides = { size: 80, crop: undefined, unselected: 0.3 };
    const remote = structuredClone(draft.base);
    const item = graphic(remote);
    item.revision = 2;
    item.data.values.other = "다른 기자 입력";
    item.instance.overrides = { fit: "cover", unselected: 0.8, other: 0.9 };
    item.instance.editorOverrides = {
      size: 64,
      crop,
      unselected: 0.8,
      other: 0.9,
    };
    remote.cuesheet.fieldVersions = {
      [item.id]: {
        baseline: 1,
        context: 1,
        data: { headline: 2 },
        overrides: { fit: 3 },
        editorOverrides: { size: 5, crop: 6 },
      },
    };
    const reviewed = reviewText(
      draft,
      remote,
      ["headline"],
      ["fit"],
      ["size", "crop"],
    );
    expect(reviewed?.base).toBe(remote);
    expect(reviewed?.item).toBe(item);
    expect(reviewed?.editorOverrides).toEqual({ size: 80, crop: undefined });
    expect(Object.hasOwn(reviewed?.editorOverrides ?? {}, "crop")).toBe(true);
    expect(reviewed && editedUsage(reviewed).data.values).toEqual({
      headline: "선택한 문구",
      other: "다른 기자 입력",
    });
    expect(reviewed && editedUsage(reviewed).instance.editorOverrides).toEqual({
      size: 80,
      unselected: 0.8,
      other: 0.9,
    });
    expect(reviewed && editedUsage(reviewed).instance.overrides).toEqual({
      fit: "contain",
      unselected: 0.8,
      other: 0.9,
    });
    expect(reviewed && textSave(reviewed)?.changes[0]?.fields).toEqual({
      expectedContextRevision: 1,
      data: [{ key: "headline", expectedRevision: 2 }],
      overrides: [{ key: "fit", expectedRevision: 3 }],
      editorOverrides: [
        { key: "size", expectedRevision: 5 },
        { key: "crop", expectedRevision: 6 },
      ],
    });
  });

  it("rejects editor review after a pinned-definition change or context ABA", () => {
    const draft = fixture();
    draft.editorOverrides = { size: 80 };
    const remote = structuredClone(draft.base);
    const item = graphic(remote);
    item.instance.definitionRef.revision = 2;
    expect(canReviewText(draft, remote)).toBe(false);
    expect(reviewText(draft, remote, [], [], ["size"])).toBeNull();
    item.instance.definitionRef.revision = 1;
    const token = remote.cuesheet.fieldVersions?.[item.id];
    if (!token) throw Error("context token expected");
    token.context = 3;
    expect(reviewText(draft, remote, [], [], ["size"])).toBeNull();
  });

  it("preserves own reserved IDs through editing, selective review and CAS fields without changing prototypes", () => {
    const draft = fixture();
    const keys = ["__proto__", "constructor"];
    draft.item.data.values = Object.fromEntries(
      keys.map((key) => [key, "기존"]),
    );
    draft.item.instance.overrides = Object.fromEntries(
      keys.map((key) => [key, 40]),
    );
    draft.item.instance.editorOverrides = Object.fromEntries(
      keys.map((key) => [key, 56]),
    );
    draft.values = Object.fromEntries(keys.map((key) => [key, "수정"]));
    draft.overrides = Object.fromEntries(keys.map((key) => [key, 48]));
    draft.editorOverrides = Object.fromEntries(keys.map((key) => [key, 72]));
    tokens(draft).data = Object.fromEntries(keys.map((key) => [key, 3]));
    tokens(draft).overrides = Object.fromEntries(keys.map((key) => [key, 5]));
    tokens(draft).editorOverrides = Object.fromEntries(
      keys.map((key) => [key, 7]),
    );
    const reviewed = reviewText(draft, draft.base, keys, keys, keys);
    if (!reviewed) throw Error("review expected");
    const result = editedUsage(reviewed);
    for (const values of [
      result.data.values,
      result.instance.overrides,
      result.instance.editorOverrides,
    ]) {
      expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
      for (const key of keys)
        expect(Object.hasOwn(values ?? {}, key)).toBe(true);
    }
    expect(textSave(reviewed)?.changes[0]?.fields?.editorOverrides).toEqual(
      keys.map((key) => ({ key, expectedRevision: 7 })),
    );
    draft.values = Object.fromEntries(keys.map((key) => [key, undefined]));
    draft.overrides = Object.fromEntries(keys.map((key) => [key, undefined]));
    draft.editorOverrides = Object.fromEntries(
      keys.map((key) => [key, undefined]),
    );
    const reset = editedUsage(draft);
    for (const values of [
      reset.data.values,
      reset.instance.overrides,
      reset.instance.editorOverrides,
    ])
      for (const key of keys)
        expect(Object.hasOwn(values ?? {}, key)).toBe(false);
    expect(
      Object.hasOwn(draft.item.instance.editorOverrides, "__proto__"),
    ).toBe(true);
  });

  it("combines corrections safely and removes a delta only when it returns to its own original value", () => {
    const draft = fixture();
    draft.item.instance.editorOverrides = {
      "photo.imageCrop": { x: 0, y: 0, width: 1, height: 1 },
    };
    const first = adjustText(draft, {
      editorOverrides: Object.fromEntries([
        ["__proto__", 72],
        ["constructor", 80],
        ["photo.imageCrop", undefined],
      ]),
    });
    expect(Object.hasOwn(first.editorOverrides ?? {}, "__proto__")).toBe(true);
    expect(Object.hasOwn(first.editorOverrides ?? {}, "photo.imageCrop")).toBe(
      true,
    );
    const next = adjustText(first, {
      overrides: Object.fromEntries([["__proto__", 42]]),
      editorOverrides: Object.fromEntries([
        ["__proto__", undefined],
        ["constructor", 90],
      ]),
    });
    expect(next.overrides).toEqual(Object.fromEntries([["__proto__", 42]]));
    expect(next.editorOverrides).toEqual({
      constructor: 90,
      "photo.imageCrop": undefined,
    });
    const originalCrop = draft.item.instance.editorOverrides["photo.imageCrop"];
    const reverted = adjustText(next, {
      editorOverrides: { "photo.imageCrop": originalCrop },
    });
    expect(
      Object.hasOwn(reverted.editorOverrides ?? {}, "photo.imageCrop"),
    ).toBe(false);
    expect(draft.overrides).toBeUndefined();
    expect(draft.editorOverrides).toBeUndefined();
    expect(draft.item.instance.editorOverrides).toEqual({
      "photo.imageCrop": { x: 0, y: 0, width: 1, height: 1 },
    });
  });

  it("merges independent edits with real field CAS and rejects a stale edit to the same editor property", () => {
    const draft = fixture();
    draft.item.instance.editorOverrides = {};
    const first = { ...draft, editorOverrides: { size: 72 } };
    const independent = {
      ...draft,
      values: { headline: "다른 기자 문구" },
      editorOverrides: { opacity: 0.5 },
    };
    const firstFields = textSave(first)?.changes[0]?.fields,
      independentFields = textSave(independent)?.changes[0]?.fields;
    if (!firstFields || !independentFields) throw Error("field patch expected");
    const saved = {
      ...mergeGraphicFields(
        draft.item,
        editedUsage(first),
        firstFields,
        draft.base.cuesheet.fieldVersions,
      ),
      revision: 2,
    };
    const versions: CuesheetFieldVersions = persistedFieldVersions(
      draft.base.cuesheet.fieldVersions,
      [draft.item],
      [saved],
    );
    const merged = mergeGraphicFields(
      saved,
      editedUsage(independent),
      independentFields,
      versions,
    );
    expect(merged.instance.editorOverrides).toEqual({ size: 72, opacity: 0.5 });
    expect(merged.data.values.headline).toBe("다른 기자 문구");
    const stale = { ...draft, editorOverrides: { size: 90 } };
    const staleFields = textSave(stale)?.changes[0]?.fields;
    if (!staleFields) throw Error("stale patch expected");
    expect(() =>
      mergeGraphicFields(saved, editedUsage(stale), staleFields, versions),
    ).toThrow(/revision_conflict/);
    expect(saved.instance.editorOverrides).toEqual({ size: 72 });
  });
});
