import { describe, expect, it } from "vitest";
import type { GraphicUsage } from "../../packages/contracts/src/authoring";
import {
  copyPlayoutSequence,
  createPlayoutSequence,
  playoutLayoutSchema,
  playoutSequenceSchema,
  validatePlayoutSequence,
} from "../../packages/contracts/src/playout";
import { nativePlayoutUsage } from "./helpers/native-playout";

const item = (): GraphicUsage => ({
  schemaVersion: 1,
  workspaceId: "workspace",
  cuesheetId: "cue",
  id: "source-item",
  revision: 7,
  title: "기자 문구",
  parentId: null,
  instance: {
    id: "source-instance",
    revision: 2,
    definitionRef: { id: "graphic", revision: 1 },
    variantId: null,
    overrides: {},
  },
  data: { revision: 3, values: { headline: "원천" } },
});
const ids = (prefix: string) => {
  let value = 0;
  return () => `${prefix}-${++value}`;
};
const create = (sourceRevision?: number) =>
  createPlayoutSequence(
    [item()],
    playoutLayoutSchema.parse({}),
    ids("main"),
    undefined,
    "프로젝트",
    sourceRevision,
  );
const block = (sequence: ReturnType<typeof create>) => {
  const value = sequence.blocks[0];
  if (!value) throw new Error("fixture");
  return value;
};
const checkpoint = (sequence: ReturnType<typeof create>) => {
  const value = block(sequence).sourceCheckpoint;
  if (!value) throw new Error("fixture");
  return value;
};

describe("playout block source checkpoints", () => {
  it("pins exact original source identity and both versions without duplicating values", () => {
    const original = item();
    const sequence = create(2);
    expect(checkpoint(sequence)).toEqual({
      schemaVersion: 1,
      origin: {
        workspaceId: "workspace",
        cuesheetId: "cue",
        sourceItemId: "source-item",
      },
      seed: { cuesheetRevision: 2, itemRevision: 7 },
      acknowledgements: [],
    });
    expect(nativePlayoutUsage(block(sequence).usage).data).toEqual(
      original.data,
    );
    expect(block(sequence).sourceItemRevision).toBe(7);
    expect(block(sequence).id).not.toBe(original.id);
    expect(nativePlayoutUsage(block(sequence).usage).instance.id).not.toBe(
      original.instance.id,
    );
  });

  it("keeps the 2 GU layout and original input unchanged when attaching a checkpoint", () => {
    const old = create();
    const prepared = create(2);
    const { sourceCheckpoint: _checkpoint, ...preparedBlock } = block(prepared);
    expect({ ...prepared, blocks: [preparedBlock] }).toEqual(old);
    expect(block(prepared).widthGu).toBe(2);
    expect(block(prepared).startGu).toBe(1);
  });

  it("does not seed or rewrite older stored sequences during parsing or copying", () => {
    const old = create();
    const original = structuredClone(old);
    expect(playoutSequenceSchema.parse(old)).toEqual(original);
    expect(Object.hasOwn(block(old), "sourceCheckpoint")).toBe(false);
    const copied = copyPlayoutSequence(old, "긴급", ids("copy"));
    expect(Object.hasOwn(block(copied), "sourceCheckpoint")).toBe(false);
    expect(old).toEqual(original);
  });

  it("copies accepted source provenance independently while assigning fresh timeline identities", () => {
    const main = create(2);
    checkpoint(main).acknowledgements.push({
      facet: { kind: "data", key: "headline" },
      cell: { state: "value", value: "반영 확인한 기자 수정" },
      sourceVersion: { cuesheetRevision: 3, itemRevision: 8 },
    });
    const original = structuredClone(main);
    const copy = copyPlayoutSequence(main, "긴급", ids("copy"));
    expect(checkpoint(copy)).toEqual(checkpoint(main));
    expect(block(copy).id).not.toBe(block(main).id);
    expect(nativePlayoutUsage(block(copy).usage).instance.id).not.toBe(
      nativePlayoutUsage(block(main).usage).instance.id,
    );
    expect(copy.id).not.toBe(main.id);
    const accepted = checkpoint(copy).acknowledgements[0];
    if (!accepted) throw new Error("fixture");
    accepted.cell = { state: "value", value: "복사 시퀀스의 별도 기준" };
    expect(main).toEqual(original);
  });

  it.each(["workspaceId", "cuesheetId", "sourceItemId"] as const)(
    "rejects a checkpoint bound to a different source %s",
    (key) => {
      const sequence = create(2);
      checkpoint(sequence).origin[key] = "another";
      expect(() => validatePlayoutSequence(sequence)).toThrow(
        "timeline_source_checkpoint",
      );
    },
  );

  it("rejects a seed from a later item incarnation while retaining cue/item version independence", () => {
    const sequence = create(2);
    expect(() => validatePlayoutSequence(sequence)).not.toThrow();
    checkpoint(sequence).seed.itemRevision = 8;
    expect(() => validatePlayoutSequence(sequence)).toThrow(
      "timeline_source_checkpoint",
    );
  });

  it("rejects invalid explicitly supplied source revisions", () => {
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => create(value)).toThrow();
  });
});
