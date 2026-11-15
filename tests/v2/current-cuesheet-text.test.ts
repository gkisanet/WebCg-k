import { expect, it } from "vitest";
import {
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
  item.data.values = { headline: "처음 문구", role: "처음 직함" };
  const base: CuesheetRecord = {
    cuesheet: {
      id: item.cuesheetId,
      schemaVersion: 1,
      workspaceId: item.workspaceId,
      revision: 1,
      structureRevision: 1,
      title: "검증 큐시트",
      airDate: null,
      programId: null,
      fieldVersions: {
        [item.id]: { baseline: 1, context: 1, data: {}, overrides: {} },
      },
    },
    items: [item],
  };
  return { base, item, values: { headline: "수정 문구" } };
}
it("saves only edited fields with their original tokens and leaves fixed usage identity intact", () => {
  const draft = fixture();
  const patch = textSave(draft);
  expect(patch?.changes[0]?.fields?.data).toEqual([
    { key: "headline", expectedRevision: 1 },
  ]);
  expect(editedUsage(draft).instance).toEqual(draft.item.instance);
  expect(draft.item.data.values.headline).toBe("처음 문구");
});
it("review copies only selected text onto the latest record, preserving another editor's fields", () => {
  const draft = fixture();
  draft.values.role = "내 직함";
  const remote = structuredClone(draft.base);
  const item = remote.items[0];
  if (!item || "kind" in item) throw new Error("graphic expected");
  item.revision = 2;
  item.data.values.role = "다른 기자 직함";
  const next = reviewText(draft, remote, ["headline"]);
  expect(next && editedUsage(next).data.values).toEqual({
    headline: "수정 문구",
    role: "다른 기자 직함",
  });
  expect(next && textSave(next)?.changes[0]?.fields?.data).toHaveLength(1);
});
it("rejects structural changes and context ABA even if the visible graphic became equal again", () => {
  const draft = fixture();
  const remote = structuredClone(draft.base);
  remote.cuesheet.structureRevision = 2;
  expect(canReviewText(draft, remote)).toBe(false);
  remote.cuesheet.structureRevision = 1;
  const token = remote.cuesheet.fieldVersions?.[draft.item.id];
  if (!token) throw new Error("token expected");
  token.context = 3;
  expect(reviewText(draft, remote, ["headline"])).toBeNull();
});

it("photo replacement/removal uses field deltas and preserves instance adjustments", () => {
  const draft = fixture();
  const original = {
    type: "asset" as const,
    asset: { id: "before", revision: 1 },
  };
  const next = { type: "asset" as const, asset: { id: "after", revision: 1 } };
  draft.item.data.values.photo = original;
  draft.item.instance.overrides = { fit: "cover" };
  draft.values = { photo: next };
  expect(textSave(draft)?.changes[0]?.fields?.data).toEqual([
    { key: "photo", expectedRevision: 1 },
  ]);
  expect(editedUsage(draft).instance.overrides).toEqual({ fit: "cover" });
  draft.values = { photo: undefined };
  expect(Object.hasOwn(editedUsage(draft).data.values, "photo")).toBe(false);
  expect(textSave(draft)?.changes[0]?.fields?.data).toHaveLength(1);
  expect(draft.item.data.values.photo).toEqual(original);
});
it("selective photo review retains remote text and explicit photo deletion", () => {
  const draft = fixture();
  draft.item.data.values.photo = {
    type: "asset",
    asset: { id: "before", revision: 1 },
  };
  draft.values.photo = undefined;
  const remote = structuredClone(draft.base);
  const item = remote.items[0];
  if (!item || "kind" in item) throw new Error("graphic expected");
  item.data.values.headline = "서버 문구";
  const next = reviewText(draft, remote, ["photo"]);
  expect(next && editedUsage(next).data.values.headline).toBe("서버 문구");
  expect(next && Object.hasOwn(editedUsage(next).data.values, "photo")).toBe(
    false,
  );
});

it("adjustments have independent revision tokens from data, including the same public id", () => {
  const draft = fixture();
  draft.overrides = { headline: 48, fit: undefined };
  draft.item.instance.overrides = { fit: "cover" };
  const token = draft.base.cuesheet.fieldVersions?.[draft.item.id];
  if (!token) throw new Error("token expected");
  token.overrides.headline = 7;
  expect(textSave(draft)?.changes[0]?.fields?.overrides).toEqual([
    { key: "fit", expectedRevision: 1 },
    { key: "headline", expectedRevision: 7 },
  ]);
  const remote = structuredClone(draft.base);
  const item = remote.items[0];
  if (!item || "kind" in item) throw new Error("graphic expected");
  item.data.values.headline = "서버 입력";
  item.instance.overrides.other = 0.4;
  const next = reviewText(draft, remote, [], ["headline", "fit"]);
  expect(next && editedUsage(next).data.values.headline).toBe("서버 입력");
  expect(next && editedUsage(next).instance.overrides).toEqual({
    headline: 48,
    other: 0.4,
  });
});
