import { cuesheetExchangeSchema, isCuesheetGraphic } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  appendCueImport,
  exportCue,
  importCue,
  parseCueCsv,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-exchange";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture(): CuesheetRecord {
  const { usage } = authoringFixture();
  const child = { ...structuredClone(usage), id: "child", parentId: usage.id };
  return {
    cuesheet: {
      schemaVersion: 1,
      id: usage.cuesheetId,
      workspaceId: usage.workspaceId,
      revision: 3,
      title: "교환할 큐시트",
      programId: null,
      airDate: null,
      designExcludedItemIds: [child.id],
    },
    items: [
      newSection(usage.cuesheetId, usage.workspaceId, "section", "기사"),
      usage,
      child,
    ],
  };
}

describe("reference cuesheet JSON exchange", () => {
  it("round trips pinned input and parent links with new IDs, excluding private/workflow state", () => {
    const record = fixture(),
      file = exportCue(record);
    let n = 0;
    const loaded = importCue(
      file,
      record.cuesheet.workspaceId,
      "new-cue",
      () => `new-${++n}`,
    );
    expect(file).not.toHaveProperty("fieldVersions");
    expect(file).not.toHaveProperty("assigneeActorId");
    expect(loaded.items.map((item) => item.id)).toEqual([
      "new-1",
      "new-2",
      "new-3",
    ]);
    expect(loaded.items[2]?.parentId).toBe("new-2");
    const original = record.items[1],
      copied = loaded.items[1];
    if (
      !original ||
      !copied ||
      !isCuesheetGraphic(original) ||
      !isCuesheetGraphic(copied)
    )
      throw Error("fixture");
    expect(copied.instance.definitionRef).toEqual(
      original.instance.definitionRef,
    );
    expect(copied.data.values).toEqual(original.data.values);
    copied.data.values["title-field"] = "복사본 수정";
    expect(original.data.values["title-field"]).not.toBe("복사본 수정");
    expect(loaded.cuesheet.designExcludedItemIds).toEqual(["new-3"]);
  });
  it("appends independent sections and preserves existing cue metadata", () => {
    const record = fixture();
    let n = 0;
    const imported = importCue(
      exportCue(record, "section"),
      record.cuesheet.workspaceId,
      record.cuesheet.id,
      () => `copy-${++n}`,
    );
    const next = appendCueImport(record, imported);
    expect(next.items).toHaveLength(6);
    expect(next.items.slice(0, 3)).toEqual(record.items);
    expect(next.cuesheet.id).toBe(record.cuesheet.id);
    expect(next.cuesheet.revision).toBe(3);
    imported.items.shift();
    const wrapped = appendCueImport(record, imported, () => "wrapper");
    expect(wrapped.items[3]).toMatchObject({ kind: "section", id: "wrapper" });
  });
  it("rejects another workspace, unknown versions and missing dependencies", () => {
    const record = fixture(),
      file = exportCue(record);
    expect(() => importCue(file, "other-workspace", "new-cue")).toThrow(
      /작업공간/,
    );
    expect(
      cuesheetExchangeSchema.safeParse({ ...file, schemaVersion: 2 }).success,
    ).toBe(false);
    expect(
      cuesheetExchangeSchema.safeParse({ ...file, dependencies: [] }).success,
    ).toBe(false);
    expect(
      cuesheetExchangeSchema.safeParse({ ...file, password: "excluded" })
        .success,
    ).toBe(false);
  });
  it("rejects duplicated IDs, parent cycles, separated branches and excessive depth", () => {
    const file = exportCue(fixture()),
      root = file.items[1],
      child = file.items[2];
    if (!root || !child) throw Error("fixture");
    expect(
      cuesheetExchangeSchema.safeParse({ ...file, items: [root, root] })
        .success,
    ).toBe(false);
    root.parentId = child.id;
    expect(cuesheetExchangeSchema.safeParse(file).success).toBe(false);
    root.parentId = null;
    const grandchild = {
        ...structuredClone(child),
        id: "grandchild",
        parentId: child.id,
      },
      great = {
        ...structuredClone(child),
        id: "great",
        parentId: grandchild.id,
      };
    expect(
      cuesheetExchangeSchema.safeParse({
        ...file,
        items: [...file.items, grandchild, great],
        itemDesignSources: {
          ...file.itemDesignSources,
          grandchild: null,
          great: null,
        },
      }).success,
    ).toBe(false);
    expect(
      cuesheetExchangeSchema.safeParse({
        ...file,
        items: [root, { ...root, id: "other" }, child],
      }).success,
    ).toBe(false);
  });
});

describe("broadcast CSV parser", () => {
  it.each([",", ";", "\t"])(
    "detects %s outside quotes, with BOM and CRLF",
    (delimiter) => {
      const csv = parseCueCsv(
        `\uFEFF섹션${delimiter}문구\r\n기사${delimiter}"쉼표, 포함"\r\n`,
      );
      expect(csv.delimiter).toBe(delimiter);
      expect(csv.rows).toEqual([["기사", "쉼표, 포함"]]);
    },
  );
  it("preserves quoted newlines, escaped quotation marks and trailing empty cells", () => {
    expect(
      parseCueCsv('제목,문구,보조\n기사,"첫 줄\n둘째 ""인용""",').rows,
    ).toEqual([["기사", '첫 줄\n둘째 "인용"', ""]]);
  });
  it.each([
    "제목,제목\n1,2",
    "제목,문구\n1",
    '제목,문구\n1,"닫지 않음',
    '제목,문구\n1,"문구"내용',
    "제목,문구",
  ])(
    "rejects malformed CSV without returning a partial import: %s",
    (source) => {
      expect(() => parseCueCsv(source)).toThrow();
    },
  );
});
