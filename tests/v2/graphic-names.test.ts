import { describe, expect, it } from "vitest";
import {
  createGraphicAutoBox,
  freezeGraphicAutoBox,
} from "../../apps/studio/src/features/graphic-editor/graphic-auto-box";
import {
  combineGraphicElements,
  releaseGraphicCompound,
} from "../../apps/studio/src/features/graphic-editor/graphic-boolean";
import {
  type GraphicDocument,
  newGraphicElement,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  duplicateGraphicSelection,
  groupGraphicSelection,
} from "../../apps/studio/src/features/graphic-editor/graphic-groups";
import {
  graphicCopyName,
  graphicNameAllocator,
  nextGraphicName,
} from "../../apps/studio/src/features/graphic-editor/graphic-names";
import { autoBoxFixture, measureAutoBoxNode } from "./fixtures/auto-box";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture missing");
  return value;
}

const node = (name: string) => ({ ...newGraphicElement("rect"), name });
const doc = (names: string[] = []): GraphicDocument => ({
  width: 1920,
  height: 1080,
  elements: names.map(node),
  groups: [],
});

describe("graphic layer numbering", () => {
  it("uses the next number per exact base and reserves names across elements and groups", () => {
    const document = doc([
      "텍스트 1",
      "텍스트 7",
      "텍스트 3",
      "텍스트 99 안내",
      "사각형 2",
    ]);
    document.groups = [{ id: "g", name: "텍스트 8" }];
    const allocate = graphicNameAllocator(document);
    expect(allocate("텍스트")).toBe("텍스트 9");
    expect(allocate("텍스트")).toBe("텍스트 10");
    expect(allocate("사각형")).toBe("사각형 3");
    expect(allocate("이미지")).toBe("이미지 1");
    expect(allocate("그룹")).toBe("그룹 1");
    expect(document.elements[0]?.name).toBe("텍스트 1");
  });

  it("allocates independent names for repeated copies and copies of copies", () => {
    const original = doc(["방송 제목", "방송 제목 복사 1", "방송 제목 복사 3"]);
    const allocate = graphicNameAllocator(original);
    expect(graphicCopyName(allocate, "방송 제목")).toBe("방송 제목 복사 4");
    expect(graphicCopyName(allocate, "방송 제목 복사 4")).toBe(
      "방송 제목 복사 5",
    );
    const first = duplicateGraphicSelection(original, [
      required(original.elements[0]).id,
    ]);
    const second = duplicateGraphicSelection(first.doc, [
      required(original.elements[0]).id,
    ]);
    expect(second.doc.elements.map((n) => n.name)).toContain(
      "방송 제목 복사 5",
    );
    expect(new Set(second.doc.elements.map((n) => n.name)).size).toBe(
      second.doc.elements.length,
    );
  });

  it("skips occupied group numbers when creating a group and converting an auto box", () => {
    const original = doc(["도형 A", "도형 B"]);
    original.groups = [{ id: "existing", name: "그룹 2" }];
    const grouped = groupGraphicSelection(
      original,
      original.elements.map((n) => n.id),
    );
    expect(grouped.groups.at(-1)?.name).toBe("그룹 3");
    const f = autoBoxFixture();
    f.source.document.elements.push(node("그룹 9"));
    const converted = freezeGraphicAutoBox(
      f.source.document,
      f.id,
      measureAutoBoxNode,
    );
    expect(converted.groups.find((g) => g.id === f.id)?.name).toBe("그룹 10");
  });

  it("numbers multiple auto boxes and their generated backgrounds", () => {
    const original = doc();
    original.elements = [
      newGraphicElement("text"),
      { ...newGraphicElement("text"), x: 500 },
    ];
    const first = createGraphicAutoBox(
      original,
      [required(original.elements[0]).id],
      measureAutoBoxNode,
    );
    const second = createGraphicAutoBox(
      first.document,
      [required(original.elements[1]).id],
      measureAutoBoxNode,
    );
    expect(second.document.groups.map((g) => g.name)).toEqual([
      "자동 상자 1",
      "자동 상자 2",
    ]);
    expect(
      second.document.elements
        .filter((n) => n.type === "rect")
        .map((n) => n.name),
    ).toEqual(["배경 1", "배경 2"]);
  });

  it("reserves retained compound source names and numbers copied sources before release", () => {
    const original = doc(["사각형 1", "사각형 2"]);
    const combined = combineGraphicElements(
      original,
      original.elements.map((n) => n.id),
      "union",
    );
    expect(combined.doc.elements[0]?.name).toBe("결합 도형 1");
    expect(nextGraphicName(combined.doc, "사각형")).toBe("사각형 3");
    const copied = duplicateGraphicSelection(combined.doc, [combined.id]);
    const copy = copied.doc.elements.find((n) => n.id !== combined.id);
    if (!copy) throw Error("copy fixture");
    expect(copy.compound?.sources.map((s) => s.node.name)).toEqual([
      "사각형 1 복사 1",
      "사각형 2 복사 1",
    ]);
    const released = releaseGraphicCompound(copied.doc, copy.id);
    expect(new Set(released.doc.elements.map((n) => n.name)).size).toBe(
      released.doc.elements.length,
    );
  });

  it("supports literal punctuation and bounded Unicode names without changing existing labels", () => {
    expect(nextGraphicName(doc(["하단 (A)+ 2"]), "하단 (A)+")).toBe(
      "하단 (A)+ 3",
    );
    const allocate = graphicNameAllocator(doc());
    const first = allocate("🛰️".repeat(160));
    const second = allocate("🛰️".repeat(160));
    expect(Array.from(first).length).toBeLessThanOrEqual(160);
    expect(second).not.toBe(first);
    expect(first).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    const copy = graphicCopyName(allocate, "🛰️".repeat(160));
    expect(copy).toMatch(/ 복사 1$/);
    expect(Array.from(copy).length).toBeLessThanOrEqual(160);
    expect(graphicCopyName(allocate, copy)).toMatch(/ 복사 2$/);
  });
});
