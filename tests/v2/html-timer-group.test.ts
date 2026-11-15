import { describe, expect, it } from "vitest";
import { debateShowcase } from "../../apps/studio/src/features/html-editor/showcases/debate";
import { htmlDocumentSchema } from "../../packages/contracts/src/catalog-resources";
import {
  applyHtmlControl,
  validHtmlControls,
} from "../../packages/contracts/src/html-controls";

function clock() {
  const doc = debateShowcase();
  const run = (id: string, now: number, choice?: string) => {
    const c = doc.controls?.find((c) => c.id === id);
    if (!c) throw Error(id);
    const patch = applyHtmlControl(c, doc.fields, doc.values, choice, now);
    for (const f of doc.fields) {
      const value = patch[f.id];
      if (value !== undefined) doc.values[f.key] = value;
    }
    return { ...doc.values };
  };
  return { doc, run };
}
describe("shared debate clocks", () => {
  it("snapshots the old speaker atomically and resumes without losing elapsed time", () => {
    const { run } = clock();
    expect(run("running-toggle", 1000)).toMatchObject({
      running: true,
      elapsedA: 0,
      startedAtMs: 1000,
    });
    expect(run("speaker-choice", 4500, "B")).toMatchObject({
      speaker: "B",
      elapsedA: 3500,
      elapsedB: 0,
      startedAtMs: 4500,
      running: true,
    });
    expect(run("running-toggle", 6500)).toMatchObject({
      elapsedA: 3500,
      elapsedB: 2000,
      startedAtMs: 0,
      running: false,
    });
    expect(run("running-toggle", 10000)).toMatchObject({
      elapsedB: 2000,
      startedAtMs: 10000,
      running: true,
    });
    expect(run("speaker-choice", 13000, "A")).toMatchObject({
      elapsedA: 3500,
      elapsedB: 5000,
      startedAtMs: 13000,
    });
    expect(run("running-toggle", 14000)).toMatchObject({
      elapsedA: 4500,
      elapsedB: 5000,
      running: false,
    });
  });
  it("captures time before adjusting budgets; adding after expiry stays paused", () => {
    const { run } = clock();
    run("running-toggle", 1000);
    expect(run("durationA-30", 3000)).toMatchObject({
      durationA: 150,
      elapsedA: 2000,
      startedAtMs: 3000,
      running: true,
    });
    expect(run("durationB-30", 5000)).toMatchObject({
      durationB: 150,
      elapsedA: 4000,
      startedAtMs: 5000,
    });
    expect(run("durationA-30", 200000)).toMatchObject({
      durationA: 180,
      elapsedA: 150000,
      startedAtMs: 0,
      running: false,
    });
    expect(run("running-toggle", 210000)).toMatchObject({
      elapsedA: 150000,
      startedAtMs: 210000,
      running: true,
    });
    expect(run("reset-clocks", 220000)).toMatchObject({
      elapsedA: 0,
      elapsedB: 0,
      running: false,
      startedAtMs: 0,
      durationA: 180,
      durationB: 150,
    });
  });
  it("clamps expiry and protects a future start time from negative elapsed", () => {
    const { doc, run } = clock();
    run("running-toggle", 10000);
    expect(run("speaker-choice", 9000, "B").elapsedA).toBe(0);
    expect(run("speaker-choice", 200000, "A")).toMatchObject({
      elapsedB: 120000,
      running: true,
    });
    expect(run("running-toggle", 400000)).toMatchObject({
      elapsedA: 120000,
      running: false,
    });
    expect(htmlDocumentSchema.safeParse(doc).success).toBe(true);
  });
  it("rejects broken references, conflicting bounds and malformed state without mutation", () => {
    const { doc, run } = clock();
    const c = doc.controls?.find((c) => c.id === "durationA-30");
    if (c?.kind !== "timer-group") throw Error("control");
    expect(
      validHtmlControls(
        [{ ...c, startedAtFieldId: c.runningFieldId }],
        doc.fields,
      ),
    ).toBe(false);
    const duration = doc.fields.find((f) => f.key === "durationA");
    if (!duration) throw Error("field");
    duration.limits = { min: 0, max: 1000 };
    expect(validHtmlControls([c], doc.fields)).toBe(false);
    delete duration.limits;
    expect(() => run("speaker-choice", 1000, "C")).toThrow();
    doc.values.elapsedB = -1;
    const before = structuredClone(doc);
    expect(() => run("running-toggle", 1000)).toThrow();
    expect(doc).toEqual(before);
  });
});
