import {
  copyPlayoutSequence,
  createPlayoutSequence,
  type LegacyPlayoutProject,
  minimumPlayoutWidth,
  type PlayoutStep,
  playoutEditSchema,
  playoutLayoutSchema,
  playoutProjectSchema,
  playoutStepCells,
  proposePlayoutGuConversion,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import type { GraphicUsage } from "../../packages/contracts/src/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

const usage = (id: string, parentId: string | null = null): GraphicUsage => ({
  schemaVersion: 1,
  id,
  workspaceId: "w",
  cuesheetId: "c",
  revision: 1,
  title: id,
  parentId,
  instance: {
    id: `i-${id}`,
    revision: 1,
    definitionRef: { id: "g", revision: 1 },
    variantId: null,
    overrides: {},
  },
  data: { revision: 1, values: { title: "본문" } },
});
const steps: PlayoutStep[] = [
  { id: "title", label: "제목" },
  { id: "map", label: "지도" },
  { id: "action", label: "행동요령" },
];
let n = 0;
const ids = () => `id-${++n}`;
const sequence = () =>
  createPlayoutSequence(
    [usage("parent"), usage("a", "parent"), usage("b", "parent")],
    playoutLayoutSchema.parse({}),
    ids,
  );
function legacy(): LegacyPlayoutProject {
  const s = sequence();
  return {
    schemaVersion: 1,
    id: "p",
    workspaceId: "w",
    programId: null,
    title: "old",
    revision: 7,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "old",
    updatedAt: "old",
    source: {
      cuesheetId: "c",
      title: "source",
      revision: 3,
      capturedAt: "old",
      items: [usage("parent"), usage("a", "parent"), usage("b", "parent")],
    },
    sequences: [
      {
        ...s,
        layout: {
          fps: "30",
          gapFrames: 15,
          paddingFrames: 15,
          blockFrames: 150,
        },
        blocks: s.blocks.map(({ startGu, widthGu, steps: _steps, ...b }) => ({
          ...b,
          startFrame: startGu * 150,
          durationFrames: widthGu * 150,
        })),
      },
    ],
  };
}
describe("GU layout is independent of runtime time", () => {
  it("uses a 2 GU default and 1 GU gap/padding; rejects old frame requests and fractional grids", () => {
    expect(playoutLayoutSchema.parse({})).toEqual({
      unit: "gu",
      blockGu: 2,
      gapGu: 1,
      paddingGu: 1,
    });
    for (const invalid of [
      { fps: "30" },
      { gapFrames: 15 },
      { blockGu: 3 },
      { gapGu: 0.5 },
    ])
      expect(() => playoutLayoutSchema.parse(invalid)).toThrow();
    const s = sequence(),
      b = s.blocks[1];
    expect(b).toBeDefined();
    const edit = {
      kind: "block.place",
      sequenceId: s.id,
      blockId: b?.id,
      trackId: b?.trackId,
      startGu: 1,
      widthGu: 2,
    };
    expect(() =>
      playoutEditSchema.parse({
        expectedRevision: 1,
        edit: { ...edit, startGu: 0.5 },
      }),
    ).toThrow();
    expect(() =>
      playoutEditSchema.parse({
        expectedRevision: 1,
        edit: { ...edit, startFrame: 15 },
      }),
    ).toThrow();
  });
  it("allocates the first HTML step 2 GU and each following step 1 GU without creating extra instances", () => {
    expect(
      [0, 1, 2, 3].map((count) => minimumPlayoutWidth(steps.slice(0, count))),
    ).toEqual([2, 2, 3, 4]);
    expect(playoutStepCells(steps).map((s) => [s.offsetGu, s.widthGu])).toEqual(
      [
        [0, 2],
        [2, 1],
        [3, 1],
      ],
    );
    const s = createPlayoutSequence(
      [usage("html")],
      playoutLayoutSchema.parse({}),
      ids,
      () => steps,
    );
    expect(s.blocks).toHaveLength(1);
    expect(s.blocks[0]?.widthGu).toBe(4);
    expect(s.blocks[0]?.steps).toEqual(steps);
    const copy = copyPlayoutSequence(s, "copy", ids);
    expect(copy.blocks[0]?.steps).toEqual(steps);
    expect(nativePlayoutUsage(copy.blocks[0]?.usage).instance.id).not.toBe(
      nativePlayoutUsage(s.blocks[0]?.usage).instance.id,
    );
  });
  it("grows parent ranges for initial step layouts and rejects later overlaps/undersized blocks/duplicate step IDs", () => {
    const s = createPlayoutSequence(
      [usage("p"), usage("a", "p"), usage("b", "p")],
      playoutLayoutSchema.parse({}),
      ids,
      (item) => (item.id === "a" ? steps : []),
    );
    expect(s.blocks.map((b) => [b.startGu, b.widthGu])).toEqual([
      [1, 9],
      [2, 4],
      [7, 2],
    ]);
    const a = s.blocks[1];
    if (!a) throw new Error("fixture");
    a.widthGu = 3;
    expect(() => validatePlayoutSequence(s)).toThrow("timeline_invalid");
    a.widthGu = 6;
    expect(() => validatePlayoutSequence(s)).toThrow("timeline_overlap");
    a.widthGu = 4;
    a.steps = [must(steps[0]), must(steps[0])];
    expect(() => validatePlayoutSequence(s)).toThrow("timeline_invalid");
  });
  it("proposes conversion without mutating the original or interpreting its fps as a scale", () => {
    const old = legacy(),
      before = structuredClone(old),
      converted = proposePlayoutGuConversion(old);
    expect(old).toEqual(before);
    expect(converted.schemaVersion).toBe(2);
    expect(converted.source).toEqual(old.source);
    expect(converted.revision).toBe(7);
    expect(
      converted.sequences[0]?.blocks.map((b) => [b.startGu, b.widthGu]),
    ).toEqual([
      [1, 7],
      [2, 2],
      [5, 2],
    ]);
    must(old.sequences[0]).layout.fps = "60";
    expect(proposePlayoutGuConversion(old)).toEqual(converted);
    expect(() => playoutProjectSchema.parse(before)).toThrow();
    expect(converted.sequences[0]?.blocks.map((b) => b.usage)).toEqual(
      before.sequences[0]?.blocks.map((b) => b.usage),
    );
  });
  it("preserves equal endpoints, positive gaps and nested containment in irregular legacy coordinates", () => {
    const old = legacy(),
      blocks = must(old.sequences[0]).blocks;
    must(blocks[0]).startFrame = 9;
    must(blocks[0]).durationFrames = 30;
    must(blocks[1]).startFrame = 10;
    must(blocks[1]).durationFrames = 7;
    must(blocks[2]).startFrame = 17;
    must(blocks[2]).durationFrames = 21;
    const p = proposePlayoutGuConversion(old),
      [parent, a, b] = must(p.sequences[0]).blocks;
    expect(must(a).startGu + must(a).widthGu).toBe(must(b).startGu);
    expect(must(parent).startGu).toBeLessThan(must(a).startGu);
    expect(must(parent).startGu + must(parent).widthGu).toBeGreaterThan(
      must(b).startGu + must(b).widthGu,
    );
    expect(must(a).widthGu).toBeGreaterThanOrEqual(2);
    expect(must(b).widthGu).toBeGreaterThanOrEqual(2);
    must(blocks[2]).startFrame = 16;
    expect(() => proposePlayoutGuConversion(old)).toThrow("timeline_overlap");
  });
});

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing fixture value");
  return value;
}
