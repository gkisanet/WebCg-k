import {
  MotionPlayback,
  type NativeMotionProgram,
  nativeMotionProgramSchema,
  projectSceneMotionFrame,
} from "@webcg/contracts";
import { IDENTITY, planCompositing, planMotionCompositing } from "@webcg/scene";
import { expect, it } from "vitest";
import { compositeFixture, rect } from "./fixtures/compositing";
import { group } from "./fixtures/nested";

function program(id = "shape"): NativeMotionProgram {
  return nativeMotionProgramSchema.parse({
    version: 1,
    elements: [{ id, hidden: false }],
    motion: {
      steps: [
        {
          id: "intro",
          name: "등장",
          tracks: [
            {
              id: "move",
              nodeId: id,
              kind: "change",
              preset: "fade",
              easing: "easeInOut",
              delayMs: 50,
              durationMs: 1000,
              to: { x: 50, y: -40, scale: 1.5, rotation: 0, opacity: 1 },
              keyframes: {
                scale: [{ id: "peak", at: 0.43, value: 3 }],
                rotation: [{ id: "turn", at: 0.65, value: 90 }],
                x: [{ id: "slide", at: 0.2, value: -120 }],
              },
            },
          ],
        },
        { id: "hold", name: "유지", tracks: [] },
        {
          id: "more",
          name: "상세",
          tracks: [
            {
              id: "exit",
              nodeId: id,
              kind: "exit",
              preset: "up",
              easing: "linear",
              delayMs: 0,
              durationMs: 300,
              to: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0 },
            },
          ],
        },
      ],
      out: { preset: "right", easing: "easeIn", durationMs: 200 },
    },
  });
}

it("bounds unsampled scale/rotation keys, inherited steps and mid-step OUT under effects and nonuniform ancestors", () => {
  const input = compositeFixture();
  input.document.elements = [
    group(
      "parent",
      [
        rect("shape", 20, 30, 120, 80, "#fff", {
          origin: { x: 0.3, y: 0.7 },
          affineTransform: [1, 0.2, 0.4, 1, 20, 30],
          mask: {
            type: "rect",
            x: 0,
            y: 0,
            width: 120,
            height: 80,
            feather: 0,
          },
          effects: [
            {
              id: "shadow",
              type: "dropShadow",
              enabled: true,
              sigma: 3,
              offsetX: 10,
              offsetY: -4,
              color: "#00000080",
            },
          ],
          appearance: {
            gradient: {
              type: "linear",
              start: { x: 0, y: 0.1 },
              end: { x: 1, y: 0.9 },
              stops: [
                { offset: 0, color: "#fff", opacity: 1 },
                { offset: 1, color: "#000", opacity: 1 },
              ],
            },
          },
        }),
      ],
      {
        width: 200,
        height: 150,
        background: "#ffffff",
        opacity: 0.6,
        affineTransform: [1.8, 0.1, -0.3, 0.8, 0, 0],
      },
    ),
  ];
  const motion = program();
  const view: typeof IDENTITY = [1.1, 0, 0, 1.1, 0.2, -0.5];
  const max = planMotionCompositing(
    input.document,
    motion,
    { width: 640, height: 360 },
    view,
  );
  const actual = (sample: ReturnType<MotionPlayback["sample"]>) => {
    if (!sample.frame) throw Error("sample missing");
    const projected = projectSceneMotionFrame(
      input.document,
      sample.frame,
      sample.background,
    );
    const plan = planCompositing(
      projected.document,
      { width: 640, height: 360 },
      view,
      sample.background,
    );
    expect(plan.peakPixels).toBeLessThanOrEqual(max.peakPixels);
    for (const node of plan.nodes.values()) {
      const bound = max.nodes.get(node.id)?.buffer;
      if (node.buffer) {
        expect(bound).not.toBeNull();
        expect(node.buffer.width).toBeLessThanOrEqual(bound?.width ?? -1);
        expect(node.buffer.height).toBeLessThanOrEqual(bound?.height ?? -1);
      }
    }
  };
  for (const step of motion.motion.steps)
    for (const t of [0, 13, 190, 321, 480, 711, 1000, 1050]) {
      const player = new MotionPlayback("unit", motion);
      player.playStep(step.id, 0);
      actual(player.sample(t));
      player.out(t);
      for (const outTime of [0, 7, 55, 121, 199, 200])
        actual(player.sample(t + outTime));
    }
});

it("rejects an intermediate enlarged buffer before a small resting frame can be admitted", () => {
  const input = compositeFixture();
  input.document.elements = [rect("shape", 0, 0, 4000, 2000, "#fff")];
  const motion = program();
  const track = motion.motion.steps[0]?.tracks[0];
  if (!track) throw Error("track missing");
  track.keyframes = { scale: [{ id: "large", at: 0.5, value: 4 }] };
  expect(() =>
    planCompositing(input.document, { width: 640, height: 360 }, IDENTITY),
  ).not.toThrow();
  expect(() =>
    planMotionCompositing(
      input.document,
      motion,
      { width: 640, height: 360 },
      IDENTITY,
    ),
  ).toThrow(/render_budget_exceeded/);
});

it("reserves an entrance slide and OUT even when their start/end are invisible", () => {
  const input = compositeFixture();
  input.document.elements = [rect("shape", 0, 0, 100, 50, "#fff")];
  const motion = program();
  const track = motion.motion.steps[0]?.tracks[0];
  if (!track) throw Error("track missing");
  track.kind = "enter";
  track.preset = "left";
  track.keyframes = undefined;
  track.to = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  const bound = planMotionCompositing(
    input.document,
    motion,
    { width: 640, height: 360 },
    IDENTITY,
  ).nodes.get("shape")?.buffer;
  expect(bound?.x).toBe(-121);
  expect(bound?.width).toBe(342);
});
