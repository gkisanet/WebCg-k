import {
  canonicalJson,
  createPlayoutOutputSnapshot,
  cutPlayoutOutputSnapshot,
  isNativeMotionPlayoutInput,
  nativeMotionPlayoutInputSchema,
  nativeMotionPreparationInput,
  nativeMotionRenderInputSchema,
  nextPlayoutOutputSnapshot,
  outPlayoutOutputSnapshot,
  parsePlayoutOutputCandidate,
  parsePlayoutOutputSnapshot,
  parseRenderInput,
  playoutOutputSnapshotKey,
  playoutRenderInputKey,
  playoutRenderInputSchema,
  takePlayoutOutputSnapshot,
  updatePlayoutOutputSnapshot,
  validatePlayoutMotionSamples,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";

function motion(
  input: import("@webcg/contracts").PlayoutRenderInput | undefined,
) {
  if (!input || !isNativeMotionPlayoutInput(input))
    throw Error("motion fixture missing");
  return input;
}
const blank = (f: ReturnType<typeof nativeMotionSessionFixture>) =>
  createPlayoutOutputSnapshot({
    workspaceId: f.project.workspaceId,
    projectId: f.project.id,
    profile: "hd",
  });

describe("fixed native motion session planning", () => {
  it("requires a complete valid receipt of the fixed current step and bounded playing position", () => {
    const f = nativeMotionSessionFixture();
    const snapshot = takePlayoutOutputSnapshot(blank(f), f.prepare());
    const valid = [
      { blockId: f.block().id, step: "intro", timeMs: 150, playing: true },
    ];
    expect(validatePlayoutMotionSamples(snapshot, valid)).toEqual(valid);
    for (const invalid of [
      undefined,
      [],
      [valid[0], valid[0]],
      [{ ...valid[0], step: "hold" }],
      [{ ...valid[0], timeMs: 301 }],
      [{ ...valid[0], timeMs: 300 }],
      [{ ...valid[0], timeMs: -1 }],
    ])
      expect(() => validatePlayoutMotionSamples(snapshot, invalid)).toThrow();
    expect(
      validatePlayoutMotionSamples(snapshot, [
        { ...valid[0], timeMs: 300, playing: false },
      ]),
    ).toHaveLength(1);
  });
  it("explicitly converts fixed session material for motion preparation and rejects static fallback", () => {
    const f = nativeMotionSessionFixture();
    const preparation = f.prepare();
    const input = motion(preparation.candidate.layers.at(-1)?.input);
    expect(playoutRenderInputSchema.parse(input)).toEqual(input);
    const converted = nativeMotionPreparationInput(input);
    expect(nativeMotionRenderInputSchema.parse(converted)).toEqual(converted);
    expect(converted.startStepId).toBe("intro");
    expect(() => parseRenderInput(input)).toThrow();
    expect(() => playoutRenderInputSchema.parse(converted)).toThrow();
    for (const patch of [
      { version: 2 },
      { playing: true },
      { timeMs: 10 },
      { runtimeVersion: "scene/0.10.0" },
      { step: "missing" },
    ])
      expect(() =>
        nativeMotionPlayoutInputSchema.parse({ ...input, ...patch }),
      ).toThrow();
  });

  it("pins default and explicit steps at HD/UHD without changing the project or publication", () => {
    const f = nativeMotionSessionFixture();
    const before = canonicalJson(f.project);
    const source = canonicalJson(f.publication);
    expect(motion(f.prepare().candidate.layers.at(-1)?.input).step).toBe(
      "intro",
    );
    expect(canonicalJson(f.project)).toBe(before);
    f.block().usage.motionStep = "detail";
    for (const profile of ["hd", "uhd"] as const) {
      const input = motion(
        f.prepare("animated", profile).candidate.layers.at(-1)?.input,
      );
      expect(input.step).toBe("detail");
      expect(input.output.width).toBe(profile === "hd" ? 1920 : 3840);
      expect(input.output.imageQuality).toBe("strict");
    }
    expect(canonicalJson(f.publication)).toBe(source);
    f.block().usage.motionStep = "missing";
    expect(() => f.prepare()).toThrow();
  });

  it.each([
    "workspace",
    "reference",
    "usage",
    "instance",
    "data",
    "initial-step",
    "targets",
  ])("rejects forged candidate %s identity", (field) => {
    const f = nativeMotionSessionFixture();
    const candidate = structuredClone(f.prepare().candidate);
    const layer = candidate.layers.at(-1);
    if (!layer) throw Error("fixture layer missing");
    const input = motion(layer.input);
    if (field === "workspace") input.workspaceId = "other-space";
    if (field === "reference") input.publication.revision++;
    if (field === "usage") input.usage.revision++;
    if (field === "instance") input.usage.instance.id = "other-instance";
    if (field === "data") input.data.revision++;
    if (field === "initial-step") input.step = "detail";
    if (field === "targets") {
      const target = input.program.elements[0];
      if (!target) throw Error("fixture target missing");
      target.id = "missing";
    }
    expect(() => parsePlayoutOutputCandidate(candidate)).toThrow();
  });

  it("TAKE retains active parents and independent branches with their exact pinned inputs", () => {
    const f = nativeMotionSessionFixture();
    let current = takePlayoutOutputSnapshot(blank(f), f.prepare("parent"));
    current = takePlayoutOutputSnapshot(current, f.prepare("other"));
    const before = structuredClone(current);
    const next = takePlayoutOutputSnapshot(current, f.prepare());
    for (const layer of before.layers)
      expect(
        next.layers.find((value) => value.blockId === layer.blockId),
      ).toEqual(layer);
    expect(next.layers).toHaveLength(3);
    expect(current).toEqual(before);
  });

  it("NEXT advances one fixed motion step, preserves editorial start and GU, and final NEXT plans OUT", () => {
    const f = nativeMotionSessionFixture();
    let current = takePlayoutOutputSnapshot(blank(f), f.prepare("other"));
    current = takePlayoutOutputSnapshot(current, f.prepare());
    const original = structuredClone(current);
    const editorial = canonicalJson(f.project);
    const id = f.block().id;
    for (const [previous, next] of [
      ["intro", "hold"],
      ["hold", "detail"],
    ]) {
      const before = playoutOutputSnapshotKey(current);
      const advanced = nextPlayoutOutputSnapshot(current, id, previous ?? "");
      const layer = advanced.layers.find((layer) => layer.blockId === id);
      expect(motion(layer?.input).step).toBe(next);
      expect(layer?.block).toEqual(
        original.layers.find((layer) => layer.blockId === id)?.block,
      );
      expect(playoutOutputSnapshotKey(advanced)).not.toBe(before);
      expect(() =>
        nextPlayoutOutputSnapshot(advanced, id, previous ?? ""),
      ).toThrow("playout_next_step_conflict");
      current = advanced;
    }
    const ended = nextPlayoutOutputSnapshot(current, id, "detail");
    expect(ended.layers).toEqual(
      original.layers.filter((layer) => layer.blockId !== id),
    );
    expect(
      motion(current.layers.find((layer) => layer.blockId === id)?.input).step,
    ).toBe("detail");
    expect(canonicalJson(f.project)).toBe(editorial);
  });

  it("UPDATE preserves the active step while applying reviewed input and future editorial start changes", () => {
    const f = nativeMotionSessionFixture();
    const id = f.block().id;
    const active = nextPlayoutOutputSnapshot(
      takePlayoutOutputSnapshot(blank(f), f.prepare()),
      id,
      "intro",
    );
    const before = canonicalJson(active);
    f.project.revision++;
    f.sequence.revision++;
    const block = f.block();
    block.revision++;
    block.usage.revision++;
    block.usage.data.revision++;
    block.usage.data.values.headline = "검토한 문구";
    block.usage.motionStep = "detail";
    const preparation = f.prepare();
    expect(motion(preparation.candidate.layers.at(-1)?.input).step).toBe(
      "detail",
    );
    const updated = updatePlayoutOutputSnapshot(active, preparation);
    const layer = updated.layers.find((layer) => layer.blockId === id);
    expect(motion(layer?.input).step).toBe("hold");
    expect(motion(layer?.input).data.values.headline).toBe("검토한 문구");
    expect(layer?.block.usage).toMatchObject({ motionStep: "detail" });
    expect(updated.layers.find((layer) => layer.blockId !== id)).toEqual(
      active.layers.find((layer) => layer.blockId !== id),
    );
    expect(canonicalJson(active)).toBe(before);
    const changed = structuredClone(preparation);
    const input = motion(changed.candidate.layers.at(-1)?.input);
    input.program.motion.out = {
      preset: "fade",
      easing: "linear",
      durationMs: 500,
    };
    expect(() => updatePlayoutOutputSnapshot(active, changed)).toThrow(
      "playout_update_design_changed",
    );
  });

  it("OUT and CUT only plan removal and clear the appropriate forest", () => {
    const f = nativeMotionSessionFixture();
    let active = takePlayoutOutputSnapshot(blank(f), f.prepare("other"));
    active = takePlayoutOutputSnapshot(active, f.prepare());
    const ended = outPlayoutOutputSnapshot(active, f.block().id);
    expect(ended.layers).toHaveLength(2);
    const branch = outPlayoutOutputSnapshot(active, f.block("parent").id);
    expect(branch.layers.map((layer) => layer.blockId)).toEqual([
      f.block("other").id,
    ]);
    expect(cutPlayoutOutputSnapshot(active)).toEqual(blank(f));
    expect(active.layers).toHaveLength(3);
  });

  it("snapshot integrity binds step, input key, program and profile", () => {
    const f = nativeMotionSessionFixture();
    const active = takePlayoutOutputSnapshot(blank(f), f.prepare());
    const layer = active.layers.at(-1);
    if (!layer) throw Error("fixture layer missing");
    const originalKey = playoutOutputSnapshotKey(active);
    const input = motion(layer.input);
    input.step = "hold";
    expect(() => parsePlayoutOutputSnapshot(active)).toThrow();
    layer.inputKey = playoutRenderInputKey(input);
    expect(playoutOutputSnapshotKey(active)).not.toBe(originalKey);
    input.output.width = 3840;
    layer.inputKey = playoutRenderInputKey(input);
    expect(() => parsePlayoutOutputSnapshot(active)).toThrow();
  });
});
