import {
  findElement,
  formatTextRange,
  graphemeBoundaries,
  parseRenderInput,
  rebaseTextFormatting,
  snapTextRange,
  type TextElement,
  textFormattingSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { parseLayoutDocument as parseV4 } from "../../packages/contracts/src/layout-v4";
import { solveLayout } from "../../packages/scene/src/layout";
import { layoutText, measureTextLines } from "../../packages/scene/src/text";
import { graphicFonts } from "./fixtures/fonts";
import { fixture, legacyFixture } from "./fixtures/scene";

const red = { color: "#ff0000" };
function title() {
  const input = fixture();
  input.document.fonts = graphicFonts;
  const node = findElement(input.document.elements, "title");
  if (node?.type !== "text") throw new Error("Missing title");
  return { input, node };
}

describe("rich text boundary and editing", () => {
  it("upgrades 1–4 to 5, preserves plain text, and keeps old readers strict", () => {
    const v4 = parseV4(legacyFixture().document);
    const input = parseRenderInput({ ...legacyFixture(), document: v4 });
    expect(input.document.schemaVersion).toBe(5);
    expect(findElement(input.document.elements, "title")).toMatchObject({
      textFormatting: null,
    });
    expect(() => parseV4(input.document)).toThrow();
    expect(() =>
      parseRenderInput({ ...input, runtimeVersion: "scene/0.6.0" }),
    ).toThrow();
    expect(parseRenderInput(input)).toEqual(input);
  });
  it("validates sorted disjoint ranges, graphemes, fonts and unknown keys", () => {
    const sourceText = "한👨‍👩‍👧‍👦é글";
    for (const runs of [
      [{ start: 1, end: 2, style: red }],
      [{ start: 0, end: 1, style: {} }],
      [
        { start: 0, end: 1, style: red },
        { start: 0, end: 1, style: red },
      ],
      [{ start: 0, end: 30, style: red }],
      [{ start: 0, end: 1, style: { html: "<b>x</b>" } }],
    ])
      expect(() => textFormattingSchema.parse({ sourceText, runs })).toThrow();
    const { input, node } = title();
    node.textFormatting = formatTextRange(node.text, null, 0, 1, {
      font: { id: "missing", revision: 1 },
    });
    expect(() => parseRenderInput(input)).toThrow(/폰트/);
  });
  it("rejects stale field formatting when external data changes", () => {
    const input = fixture();
    const node = findElement(input.document.elements, "subtitle");
    if (node?.type !== "text") throw new Error("Missing text");
    node.textFormatting = formatTextRange(
      String(input.data.values.subtitle),
      null,
      0,
      2,
      red,
    );
    expect(parseRenderInput(input).document.schemaVersion).toBe(5);
    input.data.values.subtitle = "외부에서 교체된 원문";
    expect(() => parseRenderInput(input)).toThrow(/서식 원문/);
  });
  it("applies overlapping properties to only the selection and merges compatible runs", () => {
    let formatting = formatTextRange("가나다라마", null, 1, 4, red);
    formatting = formatTextRange("가나다라마", formatting, 2, 5, {
      underline: true,
    });
    expect(formatting?.runs).toEqual([
      { start: 1, end: 2, style: red },
      { start: 2, end: 4, style: { ...red, underline: true } },
      { start: 4, end: 5, style: { underline: true } },
    ]);
    formatting = formatTextRange("가나다라마", formatting, 0, 5, null);
    expect(formatting).toBeNull();
  });
  it("snaps selection to whole combining and emoji graphemes", () => {
    const value = "한👨‍👩‍👧‍👦é글";
    const boundaries = graphemeBoundaries(value);
    expect(snapTextRange(value, 2, 3)).toEqual({
      start: 1,
      end: boundaries[2],
    });
    expect(formatTextRange(value, null, 2, 3, red)?.runs).toEqual([
      { start: 1, end: boundaries[2], style: red },
    ]);
  });
  it("rebases local insertion, replacement and deletion without styling unrelated text", () => {
    const before = "앞 강조 뒤";
    const formatting = formatTextRange(before, null, 2, 4, red);
    expect(
      rebaseTextFormatting(before, "앞 강조문 뒤", formatting)?.runs,
    ).toEqual([{ start: 2, end: 5, style: red }]);
    expect(
      rebaseTextFormatting(before, "새앞 강조 뒤", formatting)?.runs,
    ).toEqual([{ start: 3, end: 5, style: red }]);
    expect(
      rebaseTextFormatting(before, "앞 대체문 뒤", formatting)?.runs,
    ).toEqual([{ start: 2, end: 5, style: red }]);
    expect(rebaseTextFormatting(before, "앞  뒤", formatting)).toBeNull();
    expect(rebaseTextFormatting(before, "", formatting)).toBeNull();
  });
});

describe("mixed-font line measurement", () => {
  const measure = (text: string, style?: { font?: { id: string } }) =>
    Array.from(text).length * (style?.font?.id === "suit-bold" ? 20 : 10);
  function mixed(): TextElement {
    const { node } = title();
    return {
      ...node,
      text: "가나다라",
      fieldId: null,
      width: 35,
      height: 100,
      fontSize: 10,
      lineHeight: 20,
      align: "left",
      verticalAlign: "top",
      wrap: "grapheme",
      textFormatting: formatTextRange("가나다라", null, 1, 3, {
        font: { id: "suit-bold", revision: 1 },
        ...red,
      }),
    };
  }
  it("wraps with each real font advance and aligns complete lines", () => {
    const node = mixed();
    const lines = measureTextLines(node, node.text, measure);
    expect(lines.map((line) => [line.text, line.width])).toEqual([
      ["가나", 30],
      ["다라", 30],
    ]);
    expect(lines[0]?.runs?.map((run) => run.x)).toEqual([0, 10]);
    const result = layoutText({ ...node, align: "center" }, node.text, measure);
    expect(result.lines[0]?.x).toBe(17.5);
    expect(result.overflow).toBe(false);
    expect(
      layoutText({ ...node, height: 20 }, node.text, measure).overflow,
    ).toBe(true);
  });
  it("uses identical run-aware metrics for auto-layout hug and explicit newlines", () => {
    const { input } = title();
    const node = mixed();
    node.layoutText = { overflow: "error", maxLines: 5 };
    input.document.elements = [node];
    const result = solveLayout(input.document, (_node, text, style) =>
      measure(text, style),
    );
    expect(result.receipts[0]?.lines?.map((line) => line.text)).toEqual([
      "가나",
      "다라",
    ]);
    const value = "가\r\n나";
    expect(
      measureTextLines(
        { ...node, textFormatting: formatTextRange(value, null, 3, 4, red) },
        value,
        measure,
      ).map((line) => line.text),
    ).toEqual(["가", "나"]);
  });
});
