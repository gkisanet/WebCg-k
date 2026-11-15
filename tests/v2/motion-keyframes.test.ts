import {
  canonicalJson,
  compileStaticEditor,
  type MotionDocument,
  MotionPlayback,
  type MotionTrack,
  parseGraphicDraft,
  sampleMotionCurve,
  sampleMotionStep,
  staticEditorSourceSchema,
  staticGraphicMotionSchema,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { staticEditorDocumentForDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-document";
import { projectStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import {
  duplicateGraphicElements,
  removeGraphicElements,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { staticEditorFixture } from "./fixtures/static-editor";

const track = (patch: Partial<MotionTrack> = {}): MotionTrack => ({
  id: "move",
  nodeId: "name",
  kind: "change",
  preset: "fade",
  easing: "linear",
  delayMs: 100,
  durationMs: 1000,
  to: { x: 100, y: 0, scale: 1, rotation: 0, opacity: 1 },
  ...patch,
});
const doc = (t = track()): MotionDocument => ({
  elements: [{ id: "name", hidden: false }],
  motion: {
    steps: [{ id: "one", name: "첫 단계", tracks: [t] }],
    out: { preset: "fade", easing: "linear", durationMs: 400 },
  },
});
const key = (at: number, value: number, id = String(at)) => ({ id, at, value });
const sample = (source: MotionDocument, time: number) =>
  sampleMotionStep(source, "one", time).name;
function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture missing");
  return value;
}

it("preserves legacy linear timing, delay, zero duration and input immutability", () => {
  const source = doc(),
    before = canonicalJson(source);
  expect(sample(source, 99)?.x).toBe(0);
  expect(sample(source, 600)?.x).toBe(50);
  expect(sample(source, 1100)?.x).toBe(100);
  expect(sample(doc(track({ durationMs: 0 })), 100)?.x).toBe(100);
  expect(canonicalJson(source)).toBe(before);
});
it("interpolates independent properties through normalized keys and inherited endpoints", () => {
  const source = doc(
    track({
      keyframes: {
        x: [key(0.25, 80), key(0.75, -40)],
        scale: [key(0.5, 2)],
        opacity: [key(0.5, 0.2)],
      },
    }),
  );
  expect(sample(source, 350)).toMatchObject({
    x: 80,
    scale: 1.5,
    opacity: 0.6,
  });
  expect(sample(source, 600)?.x).toBe(20);
  expect(sample(source, 850)?.x).toBe(-40);
  expect(sample(source, 1100)?.x).toBe(100);
  const twice = structuredClone(source);
  required(twice.motion?.steps[0]?.tracks[0]).durationMs = 2000;
  expect(sample(twice, 1100)).toEqual(sample(source, 600));
});
it("supports explicit start/end keys and carries the final pose to the next step", () => {
  const source = doc(track({ keyframes: { x: [key(0, 25), key(1, 180)] } }));
  required(source.motion).steps.push({
    id: "two",
    name: "둘",
    tracks: [
      track({ id: "later", delayMs: 0, keyframes: { y: [key(0.5, 40)] } }),
    ],
  });
  expect(sample(source, 100)?.x).toBe(25);
  expect(sample(source, 1100)?.x).toBe(180);
  expect(sampleMotionStep(source, "two", 0).name?.x).toBe(180);
  expect(sampleMotionStep(source, "two", 500).name).toMatchObject({
    x: 140,
    y: 40,
  });
});
it("inverts cubic time instead of treating a bezier parameter as time", () => {
  expect(
    sampleMotionCurve(0.5, { x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 }),
  ).toBeCloseTo(0.5, 7);
  expect(sampleMotionCurve(0.5, { x1: 0, y1: 0, x2: 0, y2: 1 })).toBeCloseTo(
    3 * Math.cbrt(0.5) ** 2 - 1,
    7,
  );
  for (const curve of [
    { x1: 1, y1: 0, x2: 0, y2: 1 },
    { x1: 0, y1: 1, x2: 1, y2: 0 },
  ])
    for (let i = 0; i <= 100; i++) {
      const value = sampleMotionCurve(i / 100, curve);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
});
it("applies a track curve and per-key outgoing curve independently", () => {
  const fast = { x1: 0, y1: 0, x2: 0, y2: 1 };
  const source = doc(
    track({
      curve: fast,
      keyframes: {
        x: [{ ...key(0.5, 50), curve: { x1: 0, y1: 0, x2: 1, y2: 1 } }],
      },
    }),
  );
  expect(sample(source, 350)?.x).toBeCloseTo(sampleMotionCurve(0.5, fast) * 50);
  expect(sample(source, 850)?.x).toBeCloseTo(75, 6);
});
it("entry/exit keyframes preserve visibility, and OUT starts at the currently sampled pose", () => {
  const source = doc(
    track({
      kind: "enter",
      delayMs: 0,
      keyframes: { x: [key(0.5, 250)], scale: [key(0.5, 2)] },
    }),
  );
  expect(sample(source, 0)?.visible).toBe(true);
  expect(sample(source, 500)).toMatchObject({ x: 250, opacity: 0.5, scale: 2 });
  const player = new MotionPlayback("test", source);
  player.playStep("one", 0);
  const before = player.sample(500);
  const during = player.out(500);
  expect(during.frame).toEqual(before.frame);
  expect(player.sample(700).frame?.name?.opacity).toBeCloseTo(0.25);
  expect(player.cut(750).frame?.name?.visible).toBe(false);
  const exit = doc(track({ kind: "exit", keyframes: { x: [key(0.5, 200)] } }));
  expect(sample(exit, 600)?.x).toBe(200);
  expect(sample(exit, 1100)?.visible).toBe(false);
});
it("pause, seek and restored state evaluate the same curve and keys", () => {
  const source = doc(track({ keyframes: { rotation: [key(0.5, 180)] } }));
  const a = new MotionPlayback("same", source);
  a.playStep("one", 10);
  a.pause(610);
  const snap = a.sample(900).snapshot,
    b = new MotionPlayback("same", source);
  expect(b.restore(JSON.parse(JSON.stringify(snap)), 2000).frame).toEqual(
    a.sample(1000).frame,
  );
  expect(a.seek("one", 600, 1100).frame?.name?.rotation).toBe(180);
  const different = structuredClone(source);
  required(required(different.motion).steps[0]?.tracks[0]).keyframes = {
    rotation: [key(0.5, 90)],
  };
  expect(() =>
    new MotionPlayback("same", different).restore(snap, 100),
  ).toThrow("source_mismatch");
});
it("rejects unsorted, duplicate, out-of-range and excessive frames and invalid curves", () => {
  for (const keys of [
    [key(0.8, 1), key(0.2, 2)],
    [key(0.5, 1), key(0.5, 2)],
    [key(-0.1, 0)],
    [key(0.5, Infinity)],
    Array.from({ length: 33 }, (_, i) => key(i / 33, 0)),
  ])
    expect(
      staticGraphicMotionSchema.safeParse(
        doc(track({ keyframes: { x: keys } })).motion,
      ).success,
    ).toBe(false);
  expect(
    staticGraphicMotionSchema.safeParse(
      doc(track({ keyframes: { opacity: [key(0.5, 1.1)] } })).motion,
    ).success,
  ).toBe(false);
  expect(
    staticGraphicMotionSchema.safeParse(
      doc(track({ curve: { x1: -1, y1: 0, x2: 1, y2: 1 } })).motion,
    ).success,
  ).toBe(false);
});
it("survives the real save/reopen projection, independent duplication and deletion", () => {
  const fixture = staticEditorFixture();
  const motion = required(
    doc(
      track({
        keyframes: { x: [key(0.5, 300, "middle")] },
        curve: { x1: 0, y1: 0, x2: 1, y2: 1 },
      }),
    ).motion,
  );
  fixture.source.document.motion = motion;
  const source = staticEditorSourceSchema.parse(fixture.source);
  const saved = projectStaticEditorDraft(
    fixture.draft,
    source,
    compileStaticEditor(source, fixture.draft.scene),
    "키프레임 원본",
  );
  const reopened = parseGraphicDraft(JSON.parse(JSON.stringify(saved)));
  const actual = staticEditorDocumentForDraft(
    reopened,
    required(reopened.editorSource),
  );
  expect(actual.motion).toEqual(motion);
  const copied = duplicateGraphicElements(actual, ["name"]);
  expect(copied.doc.motion?.steps[0]?.tracks).toHaveLength(2);
  expect(copied.doc.motion?.steps[0]?.tracks[1]?.keyframes).toEqual(
    motion.steps[0]?.tracks[0]?.keyframes,
  );
  expect(removeGraphicElements(copied.doc, copied.ids).motion).toEqual(
    actual.motion,
  );
});
