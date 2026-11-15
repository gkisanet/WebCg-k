import { describe, expect, it } from "vitest";
import {
  applyHtmlCodeDraft,
  htmlCodeDraft,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  htmlElectionExample,
  htmlTickerExample,
} from "../../apps/studio/src/features/html-editor/html-operator-examples";
import { htmlDocumentSchema } from "../../packages/contracts/src/catalog-resources";
import { resolveHtmlCuesheetDocument } from "../../packages/contracts/src/html-cuesheet";
import {
  htmlInputIssues,
  htmlTableFromClipboard,
  parseHtmlTable,
} from "../../packages/contracts/src/html-inputs";

const usage = (
  htmlInputs: Record<string, string | number>,
  htmlStep = "results",
) => ({
  schemaVersion: 1,
  kind: "html",
  workspaceId: "workspace",
  cuesheetId: "cue",
  id: "entry",
  revision: 1,
  title: "입력 검증",
  parentId: null,
  ref: { id: "html", revision: 1 },
  htmlInputs,
  htmlStep,
});
describe("manual HTML operator inputs", () => {
  it("round-trips limits, tables, dependent region selection and sum rules", () => {
    for (const doc of [htmlElectionExample(), htmlTickerExample()]) {
      expect(htmlDocumentSchema.parse(doc)).toEqual(doc);
      expect(applyHtmlCodeDraft(doc, htmlCodeDraft(doc))).toEqual(doc);
    }
  });
  it.each([-1, 125, Number.NaN, Number.POSITIVE_INFINITY, "55", ""])(
    "rejects bad percent %s at both document and resolved input boundaries",
    (counted) => {
      const doc = htmlElectionExample();
      expect(
        htmlDocumentSchema.safeParse({
          ...doc,
          values: { ...doc.values, counted },
        }).success,
      ).toBe(false);
      expect(() =>
        resolveHtmlCuesheetDocument(
          doc,
          usage({ counted } as Record<string, number>),
        ),
      ).toThrow();
      expect(doc.values.counted).toBe(82);
    },
  );
  it("preserves legitimate decimals without rounding or changing other values", () => {
    const doc = htmlElectionExample();
    const result = resolveHtmlCuesheetDocument(doc, usage({ counted: 82.7 }));
    expect(result.values.counted).toBe(82.7);
    expect(result.values.candidates).toBe(doc.values.candidates);
  });
  it("rejects row number errors and grouped totals before rendering", () => {
    const doc = htmlElectionExample(),
      field = doc.fields.find((f) => f.key === "candidates");
    if (!field?.table) throw Error("table");
    const table = field.table;
    const rows = parseHtmlTable(table, doc.values.candidates);
    for (const value of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        parseHtmlTable(table, JSON.stringify([{ ...rows[0], votes: value }])),
      ).toThrow();
    }
    expect(() =>
      resolveHtmlCuesheetDocument(
        doc,
        usage({
          candidates: JSON.stringify([{ ...rows[0], percent: 70 }, rows[1]]),
        }),
      ),
    ).toThrow();
    expect(() =>
      parseHtmlTable(
        table,
        JSON.stringify(
          Array.from({ length: 7 }, () => ({ ...rows[0], percent: 1 })),
        ),
      ),
    ).toThrow("최대 6행");
    expect(
      htmlInputIssues(doc, { ...doc.values, region: "없는 지역" })[0],
    ).toContain("표에 있는 값");
    const split = [
      { ...rows[0], region: "A", percent: 60 },
      { ...rows[1], region: "B", percent: 60 },
    ];
    expect(parseHtmlTable(field.table, JSON.stringify(split))).toEqual(split);
  });
  it("rejects excess seat sums atomically instead of trimming the other party", () => {
    const doc = htmlTickerExample();
    doc.fields = [
      {
        id: "dem",
        key: "dem",
        label: "민주당",
        type: "number",
        limits: { min: 0, max: 100, integer: true },
      },
      {
        id: "rep",
        key: "rep",
        label: "공화당",
        type: "number",
        limits: { min: 0, max: 100, integer: true },
      },
    ];
    doc.controls = [];
    doc.values = { dem: 51, rep: 39 };
    doc.inputRules = [
      { label: "상원 의석", fieldIds: ["dem", "rep"], max: 100 },
    ];
    expect(htmlDocumentSchema.safeParse(doc).success).toBe(true);
    expect(() =>
      resolveHtmlCuesheetDocument(doc, usage({ rep: 60 }, "ticker")),
    ).toThrow("합계");
    expect(doc.values).toEqual({ dem: 51, rep: 39 });
    expect(() =>
      resolveHtmlCuesheetDocument(doc, usage({ dem: 40, rep: 60 }, "ticker")),
    ).not.toThrow();
  });
  it("parses Excel quoted tabs, newlines, escaped quotes and CRLF without losing rows", () => {
    const table = {
      minRows: 1,
      maxRows: 20,
      columns: [
        { key: "text", label: "문구", type: "text" as const, required: true },
      ],
    };
    expect(
      htmlTableFromClipboard(
        table,
        '"첫 줄\n다음 줄"\r\n"탭\t문자와 ""인용"""\r\n',
      ),
    ).toEqual([{ text: "첫 줄\n다음 줄" }, { text: '탭\t문자와 "인용"' }]);
    expect(() => htmlTableFromClipboard(table, '"닫히지 않음')).toThrow();
    expect(() => htmlTableFromClipboard(table, "열1\t열2")).toThrow();
    expect(() => htmlTableFromClipboard(table, "\n")).toThrow();
  });
  it("rejects pasted percentages, blank numbers, unknown columns and oversized rows", () => {
    const table = {
      minRows: 1,
      maxRows: 2,
      columns: [
        {
          key: "n",
          label: "수치",
          type: "number" as const,
          limits: { min: 0, max: 100 },
        },
      ],
    };
    for (const input of ["55%", "1,000", " ", "10\n20\n30"])
      expect(() => htmlTableFromClipboard(table, input)).toThrow();
    expect(() => parseHtmlTable(table, '[{"n":1,"extra":"hidden"}]')).toThrow();
  });
});
