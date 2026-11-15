import {
  compileStaticEditor,
  editorTextFormattingSchema,
  formatEditorTextRange,
  parseGraphicDraft,
  parseRenderInput,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  rebaseEditorTextFormatting,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { layoutStaticRichText } from "@webcg/scene/static-rich-text";
import { describe, expect, it } from "vitest";
import { patchElements } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { staticEditorFixture } from "./fixtures/static-editor";

describe("partial text in reviewed static authoring", () => {
  it("retains named faces and only changes selected graphemes through typing, reset and copy", () => {
    const text = "방송 👩‍👩‍👧‍👦 안내";
    const familyStart = text.indexOf("👩");
    const formatting = formatEditorTextRange(
      text,
      null,
      familyStart + 1,
      familyStart + 2,
      {
        font: { family: "suit", weight: 700 },
        color: "#ff0000",
        highlight: "#ffe58a",
        underline: true,
      },
    );
    expect(formatting?.runs[0]).toMatchObject({
      start: familyStart,
      end: familyStart + "👩‍👩‍👧‍👦".length,
    });
    const before = JSON.stringify(formatting);
    const next = `긴급 ${text}`;
    const rebased = rebaseEditorTextFormatting(text, next, formatting);
    expect(rebased?.runs[0]?.start).toBe(familyStart + 3);
    expect(
      formatEditorTextRange(
        next,
        rebased,
        familyStart + 3,
        familyStart + 3 + "👩‍👩‍👧‍👦".length,
        null,
      ),
    ).toBeNull();
    expect(JSON.stringify(formatting)).toBe(before);
  });

  it("source edits preserve partial color while explicit formatting reset remains an explicit edit", () => {
    const { source } = staticEditorFixture();
    const name = source.document.elements.find((n) => n.id === "name");
    if (!name) throw Error("name");
    name.textFormatting = formatEditorTextRange(name.text, null, 0, 1, {
      color: "#ff0000",
    });
    const changed = patchElements(source.document, [name.id], {
      text: "김민서 기자",
    });
    expect(
      changed.elements.find((n) => n.id === name.id)?.textFormatting
        ?.sourceText,
    ).toBe("김민서 기자");
    expect(
      changed.elements.find((n) => n.id === name.id)?.textFormatting?.runs[0],
    ).toMatchObject({ start: 0, end: 1 });
    expect(
      patchElements(changed, [name.id], { textFormatting: null }).elements.find(
        (n) => n.id === name.id,
      )?.textFormatting,
    ).toBeNull();
    expect(name.textFormatting?.sourceText).toBe("김민서");
  });

  it("saves, publishes and reopens partial type against registered faces without flattening it", () => {
    const { draft, source } = staticEditorFixture();
    const name = source.document.elements.find((n) => n.id === "name");
    if (!name) throw Error("name");
    name.textFormatting = formatEditorTextRange(name.text, null, 0, 1, {
      font: { family: "suit", weight: 400 },
      color: "#ff0000",
      highlight: "#ffe58a",
      underline: true,
    });
    const scene = compileStaticEditor(source, draft.scene);
    const saved = parseGraphicDraft({ ...draft, editorSource: source, scene });
    const publication = prepareGraphicPublication(saved, 1, 1);
    expect(publication.definition.editorSource).toEqual(source);
    const output = scene.elements.find(
      (n) => n.type === "text" && n.id === "name",
    );
    if (output?.type !== "text") throw Error("output");
    expect(output.textFormatting?.runs[0]?.style.font).toEqual(
      source.fonts.find((f) => f.weight === 400)?.font,
    );
    const input = {
      document: scene,
      data: { revision: 1, values: {} },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    expect(() => parseRenderInput(input)).not.toThrow();
    expect(() =>
      parseRenderInput({
        ...input,
        data: { revision: 2, values: { headline: "새 문구" } },
      }),
    ).toThrow(/서식 원문과 적용 데이터/);
    expect(
      saved.editorSource?.document.elements.find((n) => n.id === name.id)
        ?.textFormatting,
    ).toEqual(name.textFormatting);
  });

  it("rejects malformed offsets, unavailable weights, missing registered faces and mismatched source text", () => {
    expect(() =>
      editorTextFormattingSchema.parse({
        sourceText: "👩‍👧",
        runs: [{ start: 1, end: 2, style: { color: "#ff0000" } }],
      }),
    ).toThrow();
    expect(() =>
      editorTextFormattingSchema.parse({
        sourceText: "문구",
        runs: [
          {
            start: 0,
            end: 1,
            style: { font: { family: "black", weight: 700 } },
          },
        ],
      }),
    ).toThrow();
    const { draft, source } = staticEditorFixture();
    const name = source.document.elements.find((n) => n.id === "name");
    if (!name) throw Error("name");
    name.textFormatting = formatEditorTextRange(name.text, null, 0, 1, {
      font: { family: "gowun", weight: 700 },
    });
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      /editor_font_unresolved/,
    );
    name.textFormatting = { sourceText: "다른 문구", runs: [] };
    expect(() => staticEditorSourceSchema.parse(source)).toThrow(/현재 원문/);
  });

  it("fits mixed-face widths at a shared baseline and scales tracking without changing nominal type", () => {
    const text = "가나다라";
    const source = {
      text,
      width: 170,
      height: 150,
      fontSize: 40,
      bold: false,
      align: "center" as const,
      textFit: "shrink" as const,
      minFontSize: 8,
      letterSpacing: 0,
      lineHeight: 125,
      textFormatting: formatEditorTextRange(text, null, 0, 2, {
        font: { family: "suit", weight: 700 },
      }),
    };
    if (!source.textFormatting) throw Error("formatting");
    const original = JSON.stringify(source);
    const layout = layoutStaticRichText(
      { ...source, textFormatting: source.textFormatting },
      (text, size, spacing, style) => ({
        width:
          [...text].length *
          (size * (style.font?.weight === 700 ? 1.5 : 1) + spacing),
        ascent: size,
        descent: size * 0.2,
      }),
    );
    expect(layout.fontSize).toBe(34);
    expect(layout.overflow).toBe(false);
    expect(layout.lines[0]?.runs.map((r) => r.width)).toEqual([102, 68]);
    expect(layout.lines[0]?.runs.map((r) => r.sourceStart)).toEqual([0, 2]);
    expect(JSON.stringify(source)).toBe(original);
  });

  it("keeps original offsets across CRLF, shrink and wrapped repeated text", () => {
    const text = "가가\r\n가가 👩‍👧 가가";
    const formatting = formatEditorTextRange(text, null, 4, 6, {
      color: "#ff0000",
    });
    if (!formatting) throw Error("formatting");
    const base = {
      text,
      width: 70,
      height: 400,
      fontSize: 20,
      bold: false,
      align: "left" as const,
      minFontSize: 20,
      maxLines: 8,
      textFormatting: formatting,
    };
    const measure = (value: string, size: number) => ({
      width:
        [
          ...new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(
            value,
          ),
        ].length * size,
      ascent: size,
      descent: 0,
    });
    const wrapped = layoutStaticRichText({ ...base, textFit: "wrap" }, measure);
    expect(wrapped.lines[1]?.runs[0]).toMatchObject({
      sourceStart: 4,
      style: { color: "#ff0000" },
    });
    expect(
      wrapped.lines.flatMap((l) => l.runs.map((r) => r.text)).join(""),
    ).toContain("👩‍👧");
    const shrink = layoutStaticRichText(
      { ...base, width: 500, textFit: "shrink" },
      measure,
    );
    expect(shrink.lines[0]?.text).toBe(text.replace("\r\n", " "));
    expect(shrink.lines[0]?.runs.find((r) => r.style.color)?.sourceStart).toBe(
      4,
    );
  });
});
