import {
  canonicalJson,
  compileStaticEditor,
  inspectGraphicDraft,
  parseGraphicDraft,
  prepareGraphicPublication,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { staticEditorDocumentForDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-document";
import { projectStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import {
  emptyMotion,
  newMotionTrack,
  sampleMotionStep,
} from "../../apps/studio/src/features/graphic-editor/graphic-motion";
import { staticEditorFixture } from "./fixtures/static-editor";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("Motion fixture missing");
  return value;
}

function fixture() {
  const f = staticEditorFixture();
  f.source.document.motion = {
    ...emptyMotion(),
    steps: [
      {
        id: "intro",
        name: "소개",
        tracks: [
          {
            ...newMotionTrack("name"),
            id: "enter",
            delayMs: 100,
            durationMs: 800,
            easing: "linear",
          },
        ],
      },
      {
        id: "detail",
        name: "상세",
        tracks: [
          {
            ...newMotionTrack("name"),
            id: "move",
            kind: "change",
            durationMs: 400,
            easing: "linear",
            to: { x: 240, y: -30, scale: 1.2, rotation: 20, opacity: 0.7 },
          },
        ],
      },
    ],
    out: { preset: "left", easing: "easeIn", durationMs: 700 },
  };
  return f;
}

it("retains authored motion, timing and fields through the real editor save projection and reopening", () => {
  const f = fixture();
  const saved = projectStaticEditorDraft(
    f.draft,
    f.source,
    compileStaticEditor(f.source, f.draft.scene),
    "모션 제작",
  );
  const reopened = parseGraphicDraft(JSON.parse(JSON.stringify(saved)));
  expect(
    staticEditorDocumentForDraft(reopened, required(reopened.editorSource))
      .motion,
  ).toEqual(f.source.document.motion);
  expect(reopened.scene).toEqual(f.draft.scene);
  expect(reopened.editorSource?.document.fields).toEqual(
    f.source.document.fields,
  );
  const before = canonicalJson(reopened);
  expect(
    sampleMotionStep(
      staticEditorDocumentForDraft(reopened, required(reopened.editorSource)),
      "intro",
      500,
    ).name?.opacity,
  ).toBeCloseTo(0.5);
  expect(
    sampleMotionStep(
      staticEditorDocumentForDraft(reopened, required(reopened.editorSource)),
      "detail",
      200,
    ).name?.x,
  ).toBe(120);
  expect(canonicalJson(reopened)).toBe(before);
});

it("pins authored motion in an immutable publication rather than losing it in the still projection", () => {
  const f = fixture();
  const saved = projectStaticEditorDraft(
    f.draft,
    f.source,
    compileStaticEditor(f.source, f.draft.scene),
    "모션 제작",
  );
  expect(() => parseGraphicDraft(saved)).not.toThrow();
  expect(
    inspectGraphicDraft(saved).filter((d) => d.severity === "error"),
  ).toEqual([]);
  const publication = prepareGraphicPublication(saved, saved.revision, 1);
  expect(publication.definition.editorSource?.document.motion).toEqual(
    f.source.document.motion,
  );
  required(required(saved.editorSource).document.motion).steps = [];
  expect(
    publication.definition.editorSource?.document.motion?.steps,
  ).toHaveLength(2);
});

it("rejects stale or duplicate motion targets and transient playback state at the source boundary", () => {
  const f = fixture();
  const badTarget = structuredClone(f.source);
  required(
    required(required(badTarget.document.motion).steps[0]).tracks[0],
  ).nodeId = "removed-node";
  expect(() => staticEditorSourceSchema.parse(badTarget)).toThrow();
  const duplicate = structuredClone(f.source);
  required(
    required(required(duplicate.document.motion).steps[1]).tracks[0],
  ).id = "enter";
  expect(() => staticEditorSourceSchema.parse(duplicate)).toThrow();
  expect(() =>
    staticEditorSourceSchema.parse({
      ...f.source,
      playback: { time: 500, playing: true },
    }),
  ).toThrow();
});
