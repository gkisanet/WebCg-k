import { describe, expect, it } from "vitest";
import {
  type CuesheetItem,
  type CuesheetSection,
  type GraphicUsage,
  isCuesheetGraphic,
} from "../../packages/contracts/src/authoring";
import type {
  PlayoutSequence,
  PlayoutStep,
} from "../../packages/contracts/src/playout";
import {
  copyPlayoutSequence,
  createPlayoutSequence,
  defaultPlayoutTransitions,
  placePlayoutBlock,
  playoutEditSchema,
  playoutLayoutSchema,
  playoutSequenceSchema,
  previewPlayoutBlocks,
  swapPlayoutBlocks,
  validatePlayoutSequence,
} from "../../packages/contracts/src/playout";
import { nativePlayoutUsage } from "./helpers/native-playout";

const fixture = (): GraphicUsage => ({
  schemaVersion: 1,
  workspaceId: "w",
  cuesheetId: "c",
  id: "a",
  revision: 2,
  title: "유지",
  parentId: null,
  instance: {
    id: "i",
    revision: 1,
    definitionRef: { id: "g", revision: 1 },
    variantId: null,
    overrides: {},
  },
  data: { revision: 1, values: {} },
});
const items = (): CuesheetItem[] => [
  fixture(),
  { ...fixture(), id: "b", title: "첫 자막", parentId: "a" },
  { ...fixture(), id: "c", title: "둘째 자막", parentId: "a" },
  { ...fixture(), id: "d", title: "다음 꼭지" },
];
const layout = playoutLayoutSchema.parse({});
const make = () => {
  let n = 0;
  return createPlayoutSequence(items(), layout, () => `id-${++n}`);
};
const nextId = (prefix: string) => {
  let n = 0;
  return () => `${prefix}-${++n}`;
};
const stepsForItem = (item: CuesheetItem): PlayoutStep[] =>
  item.id === "b"
    ? [
        { id: "intro", label: "도입" },
        { id: "detail", label: "상세" },
        { id: "outro", label: "마무리" },
      ]
    : [{ id: "show", label: "표시" }];
const richSequence = () => {
  const graphics = items().filter(isCuesheetGraphic);
  const [a, b, c, d] = graphics;
  if (!a || !b || !c || !d) throw Error("fixture");
  const grandchild = {
    ...fixture(),
    id: "b-child",
    parentId: "b",
    title: "하위 자막",
  };
  const section = (id: string): CuesheetSection => ({
    schemaVersion: 1,
    kind: "section",
    workspaceId: "w",
    cuesheetId: "c",
    id,
    revision: 3,
    title: id,
    parentId: null,
  });
  const source = [
    section("first-section"),
    a,
    b,
    grandchild,
    c,
    section("second-section"),
    d,
  ];
  for (const usage of source.filter(isCuesheetGraphic)) {
    usage.instance.definitionRef = { id: "fixed-graphic", revision: 4 };
    usage.instance.revision = 8;
    usage.instance.overrides = {
      opacity: 0.6,
      crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 },
    };
    usage.instance.editorOverrides = {
      align: "right",
      stroke: { enabled: true, color: "#123456", opacity: 80, width: 3 },
    };
    usage.data = {
      revision: 9,
      values: {
        headline: `${usage.id} 저장 문구`,
        photo: { type: "asset", asset: { id: "pinned-photo", revision: 2 } },
      },
    };
  }
  const sequence = createPlayoutSequence(
    source,
    playoutLayoutSchema.parse({ gapGu: 3, paddingGu: 2 }),
    nextId("source"),
    stepsForItem,
  );
  sequence.revision = 7;
  for (const [index, block] of sequence.blocks.entries())
    block.revision = index + 3;
  return sequence;
};
const identities = (sequence: PlayoutSequence) => [
  sequence.id,
  ...sequence.tracks.map((track) => track.id),
  ...sequence.blocks.map((block) => block.id),
  ...sequence.blocks.map(
    (block) => nativePlayoutUsage(block.usage).instance.id,
  ),
];
describe("playout preparation", () => {
  it("creates one explicitly named sequence, trims its title and preserves the fourth-position steps callback", () => {
    const input = items();
    const before = structuredClone(input);
    const sequence = createPlayoutSequence(
      input,
      layout,
      nextId("named"),
      stepsForItem,
      "  저녁 뉴스 송출  ",
    );
    expect(sequence.title).toBe("저녁 뉴스 송출");
    expect(Array.isArray(sequence)).toBe(false);
    expect(sequence.copiedFrom).toBeNull();
    expect(sequence.blocks.map((block) => block.sourceItemId)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(sequence.tracks).toHaveLength(2);
    expect(sequence.blocks[1]?.steps).toEqual(
      stepsForItem(input[1] as CuesheetItem),
    );
    expect(input).toEqual(before);
    const existingCall = createPlayoutSequence(
      input,
      layout,
      nextId("default"),
      stepsForItem,
    );
    expect(existingCall.title).toBe("기본 순서");
    expect(existingCall.blocks[1]?.steps).toEqual(sequence.blocks[1]?.steps);
  });
  it.each(["", " \t\n "])(
    "rejects a blank initial sequence title %j",
    (title) => {
      expect(() =>
        createPlayoutSequence(
          items(),
          layout,
          nextId("empty"),
          stepsForItem,
          title,
        ),
      ).toThrow();
    },
  );
  it("exchanges sibling blocks atomically without changing the parent or other items", () => {
    const s = make(),
      a = s.blocks[1],
      b = s.blocks[2];
    if (!a || !b) throw new Error("fixture");
    const changed = swapPlayoutBlocks(s, a.id, b.id);
    expect(changed.blocks[1]?.startGu).toBe(b.startGu);
    expect(changed.blocks[2]?.startGu).toBe(a.startGu);
    expect(changed.blocks[0]).toEqual(s.blocks[0]);
    expect(changed.blocks[3]).toEqual(s.blocks[3]);
  });
  it("pads parent ranges and gaps siblings without using empty tracks", () => {
    const s = make(),
      [a, b, c, d] = s.blocks;
    expect(s.tracks).toHaveLength(2);
    expect(b?.startGu).toBe((a?.startGu ?? 0) + layout.paddingGu);
    expect(c?.startGu).toBe((b?.startGu ?? 0) + layout.blockGu + layout.gapGu);
    expect((a?.startGu ?? 0) + (a?.widthGu ?? 0)).toBe(
      (c?.startGu ?? 0) + layout.blockGu + layout.paddingGu,
    );
    expect(a?.startGu).toBe(1);
    expect(d?.startGu).toBe(
      (a?.startGu ?? 0) + (a?.widthGu ?? 0) + layout.gapGu,
    );
    expect(s.blocks.map((b) => b.sourceItemId)).toEqual(["a", "b", "c", "d"]);
  });
  it("moves only the selected block and rejects overlap or leaving a parent", () => {
    const s = make(),
      b = s.blocks[1];
    if (!b) throw new Error("fixture");
    const edit = {
      kind: "block.place" as const,
      sequenceId: s.id,
      blockId: b.id,
      startGu: b.startGu + 1,
      widthGu: b.widthGu,
      trackId: b.trackId,
    };
    const moved = placePlayoutBlock(s, edit);
    expect(moved.blocks.filter((v) => v.id !== b.id)).toEqual(
      s.blocks.filter((v) => v.id !== b.id),
    );
    expect(s.blocks[1]?.startGu).toBe(b.startGu);
    expect(() =>
      placePlayoutBlock(s, { ...edit, startGu: s.blocks[2]?.startGu ?? 0 }),
    ).toThrow("timeline_overlap");
    expect(() =>
      placePlayoutBlock(s, { ...edit, startGu: s.blocks[0]?.startGu ?? 0 }),
    ).not.toThrow();
    expect(() => placePlayoutBlock(s, { ...edit, startGu: 1000 })).toThrow(
      "timeline_parent_range",
    );
  });
  it("copies values and provenance but assigns separate sequence/block/instance identities", () => {
    const s = make();
    let n = 0;
    const c = copyPlayoutSequence(s, "긴급안", () => `copy-${++n}`);
    expect(c.copiedFrom).toEqual({ id: s.id, revision: 1 });
    expect(c.blocks.map((b) => b.sourceItemId)).toEqual(
      s.blocks.map((b) => b.sourceItemId),
    );
    expect(c.blocks[1]?.parentBlockId).toBe(c.blocks[0]?.id);
    expect(
      new Set(
        [...s.blocks, ...c.blocks].map(
          (b) => nativePlayoutUsage(b.usage).instance.id,
        ),
      ).size,
    ).toBe(8);
    if (c.blocks[0])
      nativePlayoutUsage(c.blocks[0].usage).data.values.title = "긴급";
    expect(nativePlayoutUsage(s.blocks[0]?.usage).data.values).toEqual({});
  });
  it("copies the requested title, GU layout, steps, tracks, hierarchy and pinned content with fresh identities", () => {
    const source = richSequence();
    const before = structuredClone(source);
    const copy = copyPlayoutSequence(
      source,
      "  긴급 대체 순서  ",
      nextId("copy"),
    );
    expect(copy.title).toBe("긴급 대체 순서");
    expect(copy.revision).toBe(1);
    expect(copy.copiedFrom).toEqual({ id: source.id, revision: 7 });
    expect(copy.layout).toEqual(source.layout);
    expect(copy.layout).not.toBe(source.layout);
    expect(copy.tracks.map((track) => track.title)).toEqual(
      source.tracks.map((track) => track.title),
    );
    expect(copy.tracks).toHaveLength(3);
    expect(copy.blocks).toHaveLength(source.blocks.length);
    const allIds = [...identities(source), ...identities(copy)];
    expect(new Set(allIds).size).toBe(allIds.length);
    for (const [index, block] of source.blocks.entries()) {
      const cloned = copy.blocks[index];
      if (!cloned) throw Error("missing copied block");
      expect([cloned.startGu, cloned.widthGu, cloned.steps]).toEqual([
        block.startGu,
        block.widthGu,
        block.steps,
      ]);
      expect([
        cloned.sourceItemId,
        cloned.sourceItemRevision,
        cloned.sourceSectionId,
      ]).toEqual([
        block.sourceItemId,
        block.sourceItemRevision,
        block.sourceSectionId,
      ]);
      expect(cloned.trackId).toBe(
        copy.tracks[
          source.tracks.findIndex((track) => track.id === block.trackId)
        ]?.id,
      );
      const parentIndex = source.blocks.findIndex(
        (parent) => parent.id === block.parentBlockId,
      );
      expect(cloned.parentBlockId).toBe(
        parentIndex < 0 ? null : copy.blocks[parentIndex]?.id,
      );
      expect(cloned.usage.id).toBe(cloned.id);
      expect(cloned.usage.parentId).toBe(cloned.parentBlockId);
      expect(cloned.revision).toBe(1);
      expect(cloned.usage.revision).toBe(1);
      expect(nativePlayoutUsage(cloned.usage).instance.revision).toBe(1);
      expect(nativePlayoutUsage(cloned.usage).instance.definitionRef).toEqual({
        id: "fixed-graphic",
        revision: 4,
      });
      expect(nativePlayoutUsage(cloned.usage).instance.variantId).toBe(
        nativePlayoutUsage(block.usage).instance.variantId,
      );
      expect(nativePlayoutUsage(cloned.usage).instance.overrides).toEqual(
        nativePlayoutUsage(block.usage).instance.overrides,
      );
      expect(nativePlayoutUsage(cloned.usage).instance.editorOverrides).toEqual(
        nativePlayoutUsage(block.usage).instance.editorOverrides,
      );
      expect(nativePlayoutUsage(cloned.usage).data).toEqual(
        nativePlayoutUsage(block.usage).data,
      );
      expect(cloned.steps).not.toBe(block.steps);
      expect(nativePlayoutUsage(cloned.usage).data.values).not.toBe(
        nativePlayoutUsage(block.usage).data.values,
      );
    }
    const first = copy.blocks[0];
    if (!first) throw Error("fixture");
    copy.layout.gapGu = 6;
    if (copy.tracks[0]) copy.tracks[0].title = "복사본 트랙";
    if (first.steps[0]) first.steps[0].label = "복사본 단계";
    nativePlayoutUsage(first.usage).data.values.headline = "복사본 문구";
    const photo = nativePlayoutUsage(first.usage).data.values.photo;
    if (!photo || typeof photo === "string" || photo.type !== "asset")
      throw Error("fixture photo");
    photo.asset.revision = 9;
    const crop = nativePlayoutUsage(first.usage).instance.overrides.crop;
    if (!crop || typeof crop !== "object") throw Error("fixture crop");
    crop.x = 0.3;
    const stroke = nativePlayoutUsage(first.usage).instance.editorOverrides
      ?.stroke;
    if (!stroke || typeof stroke !== "object" || !("width" in stroke))
      throw Error("fixture stroke");
    stroke.width = 8;
    nativePlayoutUsage(first.usage).instance.definitionRef.revision = 10;
    expect(source).toEqual(before);
  });
  it.each(["", " \t\n "])(
    "rejects a blank explicitly copied sequence title %j",
    (title) => {
      expect(() =>
        copyPlayoutSequence(richSequence(), title, nextId("empty-copy")),
      ).toThrow();
    },
  );
  it.each([
    ["sequence", "runtime"],
    ["sequence", "lease"],
    ["block", "runtime"],
    ["block", "lease"],
  ] as const)(
    "rejects extraneous %s %s state instead of copying it",
    (scope, field) => {
      const source = richSequence();
      const target = scope === "sequence" ? source : source.blocks[0];
      if (!target) throw Error("fixture");
      Object.assign(target, {
        [field]: { deviceId: "on-air-device", token: "ephemeral" },
      });
      const before = structuredClone(source);
      expect(() =>
        copyPlayoutSequence(source, "검증 복제", nextId("rejected")),
      ).toThrow();
      expect(source).toEqual(before);
    },
  );
  it("previews selected graphics with retained parents, independently of selection order", () => {
    const s = make();
    expect(
      previewPlayoutBlocks(s, s.blocks[2]?.id ?? null).map(
        (b) => b.sourceItemId,
      ),
    ).toEqual(["a", "c"]);
    expect(previewPlayoutBlocks(s, null)).toEqual([]);
  });
  it("rejects invalid relationships and track collisions", () => {
    const value = items();
    value[0] = { ...fixture(), parentId: "c" };
    expect(() => createPlayoutSequence(value, layout, () => "id")).toThrow();
    const s = make();
    if (s.blocks[1] && s.blocks[0]) s.blocks[1].trackId = s.blocks[0].trackId;
    expect(() => validatePlayoutSequence(s)).toThrow("timeline_overlap");
  });
});

it("validates independent project fade timings, markers and GU range without adding defaults to older sequences", () => {
  const sequence = createPlayoutSequence(
    items(),
    playoutLayoutSchema.parse({}),
    (() => {
      let n = 0;
      return () => `annotation-${++n}`;
    })(),
  );
  expect(playoutSequenceSchema.parse(sequence)).not.toHaveProperty("markers");
  expect(playoutSequenceSchema.parse(sequence)).not.toHaveProperty("range");
  const target = sequence.blocks[0];
  if (!target) throw Error("block missing");
  const transitions = {
    in: { kind: "fade", durationMs: 300 },
    out: { kind: "cut" },
  };
  expect(
    playoutEditSchema.safeParse({
      expectedRevision: 1,
      edit: {
        kind: "block.transitions",
        sequenceId: sequence.id,
        blockId: target.id,
        transitions,
      },
    }).success,
  ).toBe(true);
  for (const durationMs of [0, 49, 5001, Infinity])
    expect(
      playoutEditSchema.safeParse({
        expectedRevision: 1,
        edit: {
          kind: "block.transitions",
          sequenceId: sequence.id,
          blockId: target.id,
          transitions: { ...transitions, in: { kind: "fade", durationMs } },
        },
      }).success,
    ).toBe(false);
  expect(
    playoutEditSchema.safeParse({
      expectedRevision: 1,
      edit: {
        kind: "sequence.range",
        sequenceId: sequence.id,
        range: { inGu: 5, outGu: 2 },
      },
    }).success,
  ).toBe(false);
  sequence.markers = [
    {
      id: "marker-a",
      gu: 3,
      label: "긴급",
      color: "#ff9900",
      note: "방송 전 확인",
    },
  ];
  sequence.range = { inGu: 1, outGu: 8 };
  target.transitions = {
    in: { kind: "fade", durationMs: 300 },
    out: { kind: "cut" },
  };
  let n = 0;
  const copy = copyPlayoutSequence(
    sequence,
    "다른 순서",
    () => `annotation-copy-${++n}`,
  );
  expect(copy.markers?.[0]).toMatchObject({
    gu: 3,
    label: "긴급",
    color: "#ff9900",
    note: "방송 전 확인",
  });
  expect(copy.markers?.[0]?.id).not.toBe("marker-a");
  expect(copy.range).toEqual(sequence.range);
  expect(copy.blocks[0]?.transitions).toEqual(target.transitions);
  if (copy.markers?.[0]) copy.markers[0].label = "복사본에서만 수정";
  expect(sequence.markers[0]?.label).toBe("긴급");
  expect(
    playoutSequenceSchema.safeParse({
      ...sequence,
      markers: [...sequence.markers, ...sequence.markers],
    }).success,
  ).toBe(false);
});

it("defaults each supported HTML direction to builtin and falls back to FADE", () => {
  expect(defaultPlayoutTransitions()).toEqual({
    in: { kind: "fade", durationMs: 300 },
    out: { kind: "fade", durationMs: 300 },
  });
  for (const inside of [false, true])
    for (const outside of [false, true]) {
      expect(defaultPlayoutTransitions({ in: inside, out: outside })).toEqual({
        in: inside ? { kind: "builtin" } : { kind: "fade", durationMs: 300 },
        out: outside ? { kind: "builtin" } : { kind: "fade", durationMs: 300 },
      });
    }
});
