import {
  buildPlayoutOutputCandidate,
  createPlayoutSequence,
  defaultPlayoutTransitions,
  isHtmlPlayoutInput,
  parsePlayoutOutputSnapshot,
  playoutBlockSchema,
  playoutLayoutSchema,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { htmlBuildSignature } from "../../packages/scene/src/html-runtime";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

it("defaults newly placed blocks to independent 300ms fades without migrating saved blocks", () => {
  const f = htmlTransitionFixture();
  let id = 0;
  const sequence = createPlayoutSequence(
    [f.block.usage],
    playoutLayoutSchema.parse({}),
    () => `new-${++id}`,
    () => f.publication.document.steps,
  );
  expect(sequence.blocks[0]?.transitions).toEqual(defaultPlayoutTransitions());
  const legacy = structuredClone(f.block);
  delete legacy.transitions;
  expect(playoutBlockSchema.parse(legacy).transitions).toBeUndefined();
  legacy.transitions = {
    in: { kind: "cut" },
    out: { kind: "fade", durationMs: 500 },
  };
  expect(playoutBlockSchema.parse(legacy).transitions).toEqual(
    legacy.transitions,
  );
  const first = defaultPlayoutTransitions();
  first.in = { kind: "cut" };
  expect(defaultPlayoutTransitions().in.kind).toBe("fade");
});

it("validates built-in motion against each pinned publication direction and snapshot", () => {
  const f = htmlTransitionFixture({
    in: { kind: "builtin" },
    out: { kind: "builtin" },
  });
  expect(parsePlayoutOutputSnapshot(f.snapshot).layers).toHaveLength(1);
  f.publication.document.playoutMotion = { in: true, out: false };
  expect(() =>
    buildPlayoutOutputCandidate(f.project, f.request, f.materials),
  ).toThrow();
  const layer = f.snapshot.layers[0];
  if (!layer || !isHtmlPlayoutInput(layer.input)) throw Error("HTML fixture");
  delete layer.input.document.playoutMotion;
  expect(() => parsePlayoutOutputSnapshot(f.snapshot)).toThrow();
});

it("motion capability is part of the executable signature while undeclared legacy signatures remain unchanged", () => {
  const doc = htmlTransitionFixture().publication.document;
  const declared = htmlBuildSignature(doc);
  delete doc.playoutMotion;
  expect(htmlBuildSignature(doc)).not.toBe(declared);
  expect(htmlBuildSignature(doc)).toBe(
    JSON.stringify([
      doc.html,
      doc.css,
      doc.js,
      doc.fields,
      doc.steps,
      doc.layout,
    ]),
  );
});
