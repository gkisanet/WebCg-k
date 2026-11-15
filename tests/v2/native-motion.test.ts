import {
  canonicalJson,
  inspectGraphicDraft,
  materializeNativeMotionUsage,
  nativeMotionInputKey,
  nativeMotionRenderInputSchema,
  parseRenderInput,
  playoutRenderInputSchema,
  prepareGraphicPublication,
  prepareGraphicPublicationPreview,
  projectSceneMotionFrame,
  sampleMotionStep,
} from "@webcg/contracts";
import { imageOutputScales, motionImageOutputScales } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import { itemPreview } from "../../apps/studio/src/services/usage";
import { nativeMotionFixture } from "./fixtures/native-motion";
import { group } from "./fixtures/nested";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("fixture value missing");
  return value;
}

describe("fixed native motion preparation", () => {
  it("pins the publication, starting step and source independently of future edits", () => {
    const { request } = nativeMotionFixture();
    const before = canonicalJson(request);
    const prepared = materializeNativeMotionUsage(request, "hold");
    expect(prepared.input.startStepId).toBe("hold");
    expect(prepared.input.publication).toEqual(
      request.usage.instance.definitionRef,
    );
    expect(canonicalJson(request)).toBe(before);
    const source = request.publication.definition.editorSource;
    if (!source?.document.motion) throw Error("fixture");
    required(source.document.motion.steps[0]).name = "나중 변경";
    expect(prepared.input.program.motion.steps[0]?.name).toBe("등장");
    expect(materializeNativeMotionUsage(request, "hold").inputKey).not.toBe(
      prepared.inputKey,
    );
    expect(() => materializeNativeMotionUsage(request, "missing")).toThrow();
    request.usage.instance.definitionRef.revision++;
    expect(() => materializeNativeMotionUsage(request)).toThrow();
  });

  it("keys publication, data revision, photo catalog, profile and stage separately", () => {
    const { input } = nativeMotionFixture();
    const original = nativeMotionInputKey(input);
    for (const mutate of [
      (value: typeof input) => {
        value.publication.revision++;
      },
      (value: typeof input) => {
        value.usage.id = "another-use-of-the-same-graphic";
      },
      (value: typeof input) => {
        value.startStepId = "hold";
      },
      (value: typeof input) => {
        value.input.data.revision++;
      },
      (value: typeof input) => {
        required(value.input.document.assets[0]).url = "/different-photo.png";
      },
      (value: typeof input) => {
        value.input.output.width = 3840;
      },
    ]) {
      const changed = structuredClone(input);
      mutate(changed);
      expect(nativeMotionInputKey(changed)).not.toBe(original);
    }
    expect(() =>
      nativeMotionRenderInputSchema.parse({ ...input, version: 2 }),
    ).toThrow();
    expect(() =>
      nativeMotionRenderInputSchema.parse({ ...input, playing: true }),
    ).toThrow();
  });

  it("rejects mismatched targets, duplicate steps and implicit static session fallback", () => {
    const { input, draft } = nativeMotionFixture();
    const changed = structuredClone(input);
    required(changed.program.elements[0]).id = "wrong";
    expect(() => nativeMotionRenderInputSchema.parse(changed)).toThrow();
    changed.program = structuredClone(input.program);
    changed.program.motion.steps.push(
      structuredClone(required(changed.program.motion.steps[0])),
    );
    expect(() => nativeMotionRenderInputSchema.parse(changed)).toThrow();
    expect(() => parseRenderInput(input)).toThrow();
    expect(() => playoutRenderInputSchema.parse(input)).toThrow();
    required(draft.editorSource).document.motion = input.program.motion;
    const candidate = prepareGraphicPublicationPreview(
      draft,
      draft.revision,
      1,
    );
    expect(candidate.definition.editorSource?.document.motion).toEqual(
      input.program.motion,
    );
    expect(candidate.sourceDraft.revision).toBe(draft.revision);
    expect(() =>
      prepareGraphicPublicationPreview(draft, draft.revision + 1, 1),
    ).toThrow(/draft_revision_conflict/);
    expect(
      inspectGraphicDraft(draft).filter((d) => d.severity === "error"),
    ).toEqual([]);
    expect(prepareGraphicPublication(draft, draft.revision, 1)).toEqual(
      candidate,
    );
  });

  it.each([1920, 3840])(
    "reserves intermediate scale peaks at %i independently of preview size",
    (width) => {
      const { input } = nativeMotionFixture(width);
      const demand = motionImageOutputScales(input.input, input.program);
      expect(demand.get("photo")).toEqual({
        width: (3 * width) / 1920,
        height: (3 * width) / 1920,
      });
      expect(demand.get("band")).toEqual(
        imageOutputScales(input.input).get("band"),
      );
    },
  );

  it("bounds inherited scale and rotation beneath a sheared/non-uniform ancestor at every sample", () => {
    const { input } = nativeMotionFixture();
    const photo = required(input.input.document.elements[0]);
    input.input.document.elements = [
      group("scaled-parent", [photo], {
        affineTransform: [1, 0.2, 0.4, 3, 0, 0],
      }),
      ...input.input.document.elements.slice(1),
    ];
    const track = required(required(input.program.motion.steps[0]).tracks[0]);
    track.to.rotation = 180;
    required(required(track.keyframes).scale).push({
      id: "end",
      at: 1,
      value: 2,
    });
    const demand = required(
      motionImageOutputScales(input.input, input.program).get("photo"),
    );
    for (const step of ["intro", "hold"])
      for (let ms = 0; ms <= 1000; ms += 20) {
        const frame = sampleMotionStep(input.program, step, ms);
        const document = projectSceneMotionFrame(
          input.input.document,
          frame,
        ).document;
        const actual = required(
          imageOutputScales({ ...input.input, document }).get("photo"),
        );
        expect(actual.width).toBeLessThanOrEqual(demand.width + 1e-10);
        expect(actual.height).toBeLessThanOrEqual(demand.height + 1e-10);
      }
    expect(sampleMotionStep(input.program, "hold", 0).photo?.scale).toBe(2);
  });
});

it("personal usage preview selects the fixed motion input with strict photo readiness", () => {
  const { request } = nativeMotionFixture();
  const preview = itemPreview(request.publication, request.usage);
  expect(preview.status).toBe("ready");
  if (preview.status !== "ready") throw Error(preview.reason);
  expect(preview.motionInput?.kind).toBe("native-motion");
  expect(preview.motionInput?.input.output.imageQuality).toBe("strict");
  expect(preview.motionInput?.usage.id).toBe(request.usage.id);
  expect(preview.motionInput?.startStepId).toBe("intro");
});
