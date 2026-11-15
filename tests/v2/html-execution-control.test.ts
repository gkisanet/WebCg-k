import {
  controlHtmlPlayoutSnapshot,
  htmlDocumentSchema,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  parsePlayoutOutputSnapshot,
  playoutOutputSnapshotKey,
  playoutRenderInputKey,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { htmlControlExample } from "../../apps/studio/src/features/html-editor/html-control-examples";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { debateShowcase } from "../../apps/studio/src/features/html-editor/showcases/debate";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function fixture() {
  const snapshot = htmlTransitionFixture().snapshot;
  const layer = snapshot.layers[0];
  if (
    !layer ||
    !isHtmlPlayoutInput(layer.input) ||
    !isCuesheetHtml(layer.block.usage)
  )
    throw Error("fixture");
  const doc = htmlControlExample("timer", createHtmlDocument().layout);
  doc.fields.push({ id: "score", key: "score", type: "number", label: "점수" });
  doc.values.score = 0;
  doc.controls?.push({
    id: "score-up",
    label: "점수 +1",
    kind: "action",
    effects: [
      { op: "increment", fieldId: "score", amount: 1, min: 0, max: 999 },
    ],
  });
  layer.executionId = "activation-a";
  layer.input.document = htmlDocumentSchema.parse(doc);
  layer.input.data = { ...doc.values };
  layer.input.step = doc.steps[0]?.id ?? "intro";
  layer.block.steps = doc.steps;
  layer.block.usage.htmlInputs = {};
  layer.block.usage.htmlStep = layer.input.step;
  layer.inputKey = playoutRenderInputKey(layer.input);
  return parsePlayoutOutputSnapshot(snapshot);
}
function run(
  snapshot: ReturnType<typeof fixture>,
  controlId: string,
  nowMs = 1000,
  executionId = "activation-a",
) {
  return controlHtmlPlayoutSnapshot(
    snapshot,
    {
      kind: "html-control",
      blockId: snapshot.layers[0]?.blockId ?? "",
      executionId,
      operation: { kind: "control", controlId },
    },
    nowMs,
  );
}
const data = (snapshot: ReturnType<typeof fixture>) => {
  const input = snapshot.layers[0]?.input;
  if (!input || !isHtmlPlayoutInput(input))
    throw Error("HTML fixture input missing");
  return input.data;
};
describe("fixed HTML runtime control", () => {
  it("evaluates grouped speaker switches at server time and preserves source defaults", () => {
    const snapshot = fixture(),
      layer = snapshot.layers[0],
      doc = debateShowcase();
    if (
      !layer ||
      !isHtmlPlayoutInput(layer.input) ||
      !isCuesheetHtml(layer.block.usage)
    )
      throw Error("fixture");
    layer.input.document = htmlDocumentSchema.parse(doc);
    layer.input.data = { ...doc.values };
    layer.input.step = "opening";
    layer.block.steps = doc.steps;
    layer.block.usage.htmlStep = "opening";
    layer.inputKey = playoutRenderInputKey(layer.input);
    const running = run(
      parsePlayoutOutputSnapshot(snapshot),
      "running-toggle",
      1000,
    );
    const switched = controlHtmlPlayoutSnapshot(
      running,
      {
        kind: "html-control",
        blockId: layer.blockId,
        executionId: "activation-a",
        operation: {
          kind: "control",
          controlId: "speaker-choice",
          choice: "B",
        },
      },
      4500,
    );
    expect(data(switched)).toMatchObject({
      speaker: "B",
      elapsedA: 3500,
      elapsedB: 0,
      running: true,
      startedAtMs: 4500,
    });
    expect(data(run(switched, "running-toggle", 6500))).toMatchObject({
      elapsedA: 3500,
      elapsedB: 2000,
      running: false,
      startedAtMs: 0,
    });
    expect(doc.values).toMatchObject({
      speaker: "A",
      elapsedA: 0,
      elapsedB: 0,
      running: false,
    });
    expect(data(snapshot)).toEqual(doc.values);
  });
  it("increments latest confirmed values without mutating original material", () => {
    const original = fixture();
    const first = run(original, "score-up");
    const second = run(first, "score-up");
    expect(data(original)?.score).toBe(0);
    expect(data(second)?.score).toBe(2);
    expect(second.paintOrder).toEqual(original.paintOrder);
    expect(second.layers[0]?.executionId).toBe("activation-a");
    expect(second.layers[0]?.preparationId).toBe(
      original.layers[0]?.preparationId,
    );
  });
  it("includes activation identity in the snapshot digest so a warmed old instance cannot masquerade as a new one", () => {
    const current = fixture();
    const replaced = structuredClone(current);
    const layer = replaced.layers[0];
    if (!layer) throw Error("fixture");
    layer.executionId = "new-activation";
    expect(playoutOutputSnapshotKey(replaced)).not.toBe(
      playoutOutputSnapshotKey(current),
    );
    delete layer.executionId;
    expect(playoutOutputSnapshotKey(replaced)).not.toBe(
      playoutOutputSnapshotKey(current),
    );
  });
  it("rejects a replaced activation and unknown controls", () => {
    expect(() => run(fixture(), "score-up", 1000, "old-activation")).toThrow(
      "playout_html_target_changed",
    );
    expect(() => run(fixture(), "arbitrary-function")).toThrow();
  });
  it("stores server-based start, pause, resume and reset independent of renderer clocks", () => {
    const started = run(fixture(), "running-toggle", 10000);
    expect(data(started)).toMatchObject({
      running: true,
      startedAtMs: 10000,
      elapsedMs: 0,
    });
    const changed = run(started, "score-up", 12000);
    expect(data(changed)?.startedAtMs).toBe(10000);
    const paused = run(changed, "running-toggle", 13500);
    expect(data(paused)).toMatchObject({
      running: false,
      startedAtMs: 0,
      elapsedMs: 3500,
    });
    const resumed = run(paused, "running-toggle", 20000);
    expect(data(resumed)).toMatchObject({
      running: true,
      startedAtMs: 20000,
      elapsedMs: 3500,
    });
    expect(data(run(resumed, "reset", 21000))).toMatchObject({
      running: false,
      startedAtMs: 0,
      elapsedMs: 0,
    });
  });
  it("validates field values and keeps execution steps separate from project start", () => {
    const snapshot = fixture();
    const target = {
      kind: "html-control" as const,
      blockId: snapshot.layers[0]?.blockId ?? "",
      executionId: "activation-a",
    };
    expect(() =>
      controlHtmlPlayoutSnapshot(
        snapshot,
        {
          ...target,
          operation: { kind: "field", fieldId: "score", value: "bad" },
        },
        0,
      ),
    ).toThrow();
    expect(() =>
      controlHtmlPlayoutSnapshot(
        snapshot,
        { ...target, operation: { kind: "step", step: "missing" } },
        0,
      ),
    ).toThrow();
  });
});
