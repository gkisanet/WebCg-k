import { describe, expect, it } from "vitest";
import {
  canonicalGridDraft,
  gridDraftIdentity,
  gridDraftSignature,
  parseStoredGridDraft,
} from "../../apps/studio/src/features/grid/grid-draft-store";
import { createGrid } from "../../apps/studio/src/features/grid/grid-model";

const now = Date.UTC(2026, 9, 15);
const identity = gridDraftIdentity("actor:workspace:grid", true);
const base = { title: "방송 화면", grid: createGrid() };
const present = { ...base, title: "미저장 편집" };
const record = {
  version: 1,
  token: "test-draft-token",
  identity,
  updated: now,
  baseRevision: 3,
  base,
  present,
};

describe("그리드 초안 복구 경계", () => {
  it("원본 기준 revision과 미저장 편집을 분리해 읽고 반환 문서를 원본과 공유하지 않는다", () => {
    const value = parseStoredGridDraft(record, identity, now);
    expect(value?.baseRevision).toBe(3);
    expect(value?.base.title).toBe("방송 화면");
    expect(value?.present.title).toBe("미저장 편집");
    expect(value?.present.grid).not.toBe(present.grid);
  });

  it("다른 계정·공간·문서와 제품/목업 보관함을 구별한다", () => {
    for (const key of [
      "other:workspace:grid",
      "actor:other:grid",
      "actor:workspace:other",
    ])
      expect(
        parseStoredGridDraft(record, gridDraftIdentity(key, true), now),
      ).toBeNull();
    expect(
      parseStoredGridDraft(
        record,
        gridDraftIdentity("actor:workspace:grid", false),
        now,
      ),
    ).toBeNull();
  });

  it.each([
    { version: 0 },
    { version: 2 },
    { token: undefined },
    { token: "" },
    { updated: now - 30 * 86400000 - 1 },
    { updated: now + 60001 },
    { updated: Infinity },
    { baseRevision: 0 },
    { baseRevision: 1.5 },
    { baseRevision: "3" },
    { base: { title: "x", grid: {} } },
    { present: { title: "x", grid: { ...base.grid, width: -1 } } },
    {
      present: {
        title: "x",
        grid: {
          ...base.grid,
          reference: {
            name: "x",
            url: "javascript:alert(1)",
            opacity: 50,
            visible: true,
          },
        },
      },
    },
  ])("손상·구형·기한 경과 보관본을 복구하지 않는다: %j", (patch) => {
    expect(
      parseStoredGridDraft({ ...record, ...patch }, identity, now),
    ).toBeNull();
  });

  it("저장 전 비어 있는 제목은 초안으로 유지하되 유효하지 않은 영역은 거절한다", () => {
    expect(
      parseStoredGridDraft(
        { ...record, present: { ...present, title: "" } },
        identity,
        now,
      )?.present.title,
    ).toBe("");
    const grid = createGrid();
    if (grid.root.kind !== "layout") throw new Error("Missing layout");
    const first = grid.root.cells[0];
    if (!first) throw new Error("Missing cell");
    grid.root.cells[1] = { ...first, x: 0.9 };
    expect(
      parseStoredGridDraft(
        { ...record, present: { ...present, grid } },
        identity,
        now,
      ),
    ).toBeNull();
  });

  it("옛 분할 트리를 제품의 좌표 문서로 정규화하며 같은 배치의 서명은 같다", () => {
    const legacy = {
      ...base,
      grid: {
        ...base.grid,
        root: {
          id: "split",
          kind: "split" as const,
          axis: "x" as const,
          ratio: 0.5,
          first: { id: "left", name: "왼쪽 화면", kind: "area" as const },
          second: { id: "right", name: "오른쪽 화면", kind: "area" as const },
        },
      },
    };
    expect(gridDraftSignature(legacy)).toBe(gridDraftSignature(base));
    expect(
      parseStoredGridDraft(
        { ...record, present: canonicalGridDraft(legacy) },
        identity,
        now,
      ),
    ).not.toBeNull();
  });
});
