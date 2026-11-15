import {
  copyGraphicItems,
  copyPlayoutSequence,
  createPlayoutSequence,
  graphicEditContext,
  graphicFieldEdit,
  materializeNativeMotionUsage,
  playoutLayoutSchema,
  validateGraphicUsage,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  mergeGraphicFields,
  persistedFieldVersions,
} from "../../apps/api/src/cuesheet-fields";
import {
  exportCue,
  importCue,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-exchange";
import {
  editedUsage,
  reviewText,
  type TextDraft,
  textSave,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import { nativeMotionFixture } from "./fixtures/native-motion";

function present<T>(value: T | null | undefined): T {
  if (value == null) throw Error("fixture value missing");
  return value;
}

function fixture() {
  const { request } = nativeMotionFixture();
  const item = request.usage;
  const draft: TextDraft = {
    base: {
      cuesheet: {
        schemaVersion: 1,
        id: item.cuesheetId,
        workspaceId: item.workspaceId,
        revision: 1,
        structureRevision: 1,
        title: "모션",
        airDate: null,
        programId: null,
      },
      items: [item],
    },
    item,
    values: {},
    motionStep: "hold",
  };
  const tokens = { baseline: 1, context: 1, data: {}, overrides: {} };
  return { request, item, draft, tokens };
}
it("defaults old usages to first step and pins explicit start in the materialization key", () => {
  const { request } = fixture();
  const first = materializeNativeMotionUsage(request);
  request.usage.motionStep = "hold";
  const second = materializeNativeMotionUsage(request);
  expect(first.input.startStepId).toBe("intro");
  expect(second.input.startStepId).toBe("hold");
  expect(second.inputKey).not.toBe(first.inputKey);
  request.usage.motionStep = "removed";
  expect(() => materializeNativeMotionUsage(request)).toThrow(
    "native_motion_step_unknown",
  );
});
it("rejects a start step on static publications, even if its name looks valid", () => {
  const { request, item } = fixture();
  delete request.publication.definition.editorSource?.document.motion;
  expect(() =>
    validateGraphicUsage(request.publication, { ...item, motionStep: "intro" }),
  ).toThrow("native_motion_step_unknown");
});
it("saves step alone without changing data, instance or context revisions", () => {
  const { draft, item } = fixture();
  const patch = textSave(draft);
  expect(patch?.changes[0]?.fields).toEqual({
    expectedContextRevision: 1,
    data: [],
    overrides: [],
    motionStep: { expectedRevision: 1 },
  });
  expect(graphicEditContext(editedUsage(draft))).toBe(graphicEditContext(item));
  const result = mergeGraphicFields(
    item,
    editedUsage(draft),
    present(patch?.changes[0]?.fields),
    undefined,
  );
  expect(result.motionStep).toBe("hold");
  expect(result.data).toEqual(item.data);
  expect(result.instance).toEqual(item.instance);
  expect(item.motionStep).toBeUndefined();
});
it("merges independent text/step edits in either order and never imports stale unrelated values", () => {
  for (const reverse of [false, true]) {
    const { item, tokens } = fixture();
    const step = { ...item, motionStep: "hold" };
    const text = {
      ...item,
      data: { ...item.data, values: { headline: "새 문구" } },
    };
    const next = reverse ? [text, step] : [step, text];
    let current = item;
    let versions = { [item.id]: tokens };
    for (const proposed of next) {
      const merged = mergeGraphicFields(
        current,
        proposed,
        present(graphicFieldEdit(item, proposed, tokens)),
        versions,
      );
      merged.revision = current.revision + 1;
      versions = persistedFieldVersions(versions, [current], [merged]);
      current = merged;
    }
    expect(current.motionStep).toBe("hold");
    expect(current.data.values).toEqual({ headline: "새 문구" });
    expect(current.data.revision).toBe(2);
    expect(current.instance.revision).toBe(1);
  }
});
it("detects concurrent start changes and ABA after a full-save reset", () => {
  const { item, tokens } = fixture();
  const changed = { ...item, revision: 2, motionStep: "hold" };
  const restored = { ...item, revision: 3 };
  const versions = persistedFieldVersions(
    persistedFieldVersions(undefined, [item], [changed]),
    [changed],
    [restored],
  );
  expect(versions[item.id]?.context).toBe(1);
  expect(versions[item.id]?.motionStep).toBe(3);
  expect(() =>
    mergeGraphicFields(
      restored,
      changed,
      present(graphicFieldEdit(item, changed, tokens)),
      versions,
    ),
  ).toThrow("revision_conflict");
});
it("selective review retains remote step unless explicitly selected, including reset", () => {
  const { draft } = fixture();
  const remote = structuredClone(draft.base);
  const item = remote.items[0];
  if (!item || "kind" in item) throw Error("fixture");
  item.motionStep = "intro";
  item.data.values.headline = "서버 문구";
  expect(editedUsage(present(reviewText(draft, remote, []))).motionStep).toBe(
    "intro",
  );
  draft.motionStep = null;
  const reviewed = present(reviewText(draft, remote, [], [], [], true));
  expect(Object.hasOwn(editedUsage(reviewed), "motionStep")).toBe(false);
  expect(editedUsage(reviewed).data.values.headline).toBe("서버 문구");
  expect(textSave(reviewed)?.changes[0]?.fields?.motionStep).toEqual({
    expectedRevision: 1,
  });
});
it("preserves start step in independent cue copies, JSON exchange and project/sequence snapshots", () => {
  const { draft, item } = fixture();
  item.motionStep = "hold";
  let n = 0;
  const id = () => `copy-${++n}`;
  expect(copyGraphicItems([item], id)[0]).toMatchObject({ motionStep: "hold" });
  const imported = importCue(
    exportCue(draft.base),
    item.workspaceId,
    "imported",
    id,
  );
  expect(imported.items[0]).toMatchObject({ motionStep: "hold" });
  const sequence = createPlayoutSequence(
    [item],
    playoutLayoutSchema.parse({}),
    id,
    undefined,
    "고정",
    1,
  );
  expect(sequence.blocks[0]?.usage).toMatchObject({ motionStep: "hold" });
  expect(
    copyPlayoutSequence(sequence, "복사", id).blocks[0]?.usage,
  ).toMatchObject({ motionStep: "hold" });
  delete item.motionStep;
  expect(sequence.blocks[0]?.usage).toMatchObject({ motionStep: "hold" });
});
