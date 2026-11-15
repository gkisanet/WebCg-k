import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  applyHtmlAiResponse,
  htmlAiResponseSchema,
} from "../../apps/studio/src/features/html-editor/html-ai";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { aiHtmlResponseSchema } from "../../packages/contracts/src/ai-api";
import { compactHtmlInputMetadata } from "../../packages/contracts/src/html-ai-input-schema";

const { fromJSONSchema } = createRequire(
  new URL("../../packages/contracts/package.json", import.meta.url),
)("zod");
const provider = fromJSONSchema(htmlAiResponseSchema);
function example() {
  const base = createHtmlDocument();
  const metadata = {
    fieldId: "rows-id",
    limits: null,
    optionsFrom: null,
    table: {
      columns: [
        {
          key: "region",
          label: "지역",
          type: "text",
          options: null,
          limits: null,
          required: true,
        },
        {
          key: "percent",
          label: "득표율",
          type: "number",
          options: null,
          limits: { min: 0, max: 100, integer: false },
          required: null,
        },
      ],
      minRows: 1,
      maxRows: 10,
      filterColumn: "region",
      maxRowsPerGroup: { column: "region", max: 6 },
      sums: [{ column: "percent", groupBy: "region", max: 100 }],
    },
  };
  const response = {
    requestId: "input-schema",
    baseRevision: base.revision,
    reply: "지역별 입력 표와 합계 제한을 제안합니다.",
    patch: {
      html: '<span data-field="region"></span>',
      css: null,
      js: null,
      controls: [],
      steps: [{ id: "results", label: "결과" }],
      fields: [
        {
          id: "rows-id",
          key: "rows",
          label: "후보 표",
          type: "multiline",
          options: [],
        },
        {
          id: "region-id",
          key: "region",
          label: "지역",
          type: "text",
          options: [],
        },
      ],
      defaults: [
        {
          key: "rows",
          value:
            '[{"region":"서울","percent":52.5},{"region":"서울","percent":47.5}]',
        },
        { key: "region", value: "서울" },
      ],
      inputSchema: {
        fields: [
          metadata,
          {
            fieldId: "region-id",
            limits: null,
            table: null,
            optionsFrom: { fieldId: "rows-id", column: "region" },
          },
        ],
        rules: null,
      },
    },
  };
  const apply = () => applyHtmlAiResponse(base, response, response.requestId);
  return { base, response, metadata, apply };
}
describe("AI table and constraint proposals", () => {
  it("accepts generated tables across provider, API and editor, always requiring review", () => {
    const { response, apply } = example();
    expect(provider.safeParse(response).success).toBe(true);
    expect(
      aiHtmlResponseSchema.safeParse({
        proposal: response,
        model: "fixture",
        provider: "openrouter",
        usage: { inputTokens: null, outputTokens: null, costUsd: null },
      }).success,
    ).toBe(true);
    const { doc, review } = apply();
    expect(doc.fields[0]?.table?.columns[1]?.limits).toEqual({
      min: 0,
      max: 100,
      integer: false,
    });
    expect(doc.fields[1]?.optionsFrom).toEqual({
      fieldId: "rows-id",
      column: "region",
    });
    expect(review).toContain("입력 제약 변경: 후보 표");
    expect(review).toContain("입력 제약 변경: 지역");
  });
  it.each([
    "duplicate",
    "reference",
    "column",
    "total",
    "defaults",
    "type",
    "range",
  ])("rejects invalid %s atomically", (problem) => {
    const { base, response, metadata, apply } = example();
    const before = structuredClone(base);
    const sum = metadata.table.sums[0],
      selected = response.patch.defaults[1],
      field = response.patch.fields[0],
      limits = metadata.table.columns[1]?.limits;
    if (!sum || !selected || !field || !limits) throw Error("fixture");
    if (problem === "duplicate")
      response.patch.inputSchema.fields.push(metadata);
    if (problem === "reference") metadata.fieldId = "unknown";
    if (problem === "column") metadata.table.filterColumn = "unknown";
    if (problem === "total") sum.max = 90;
    if (problem === "defaults") selected.value = "부산";
    if (problem === "type") field.type = "number";
    if (problem === "range") limits.min = 101;
    expect(() => apply()).toThrow();
    expect(base).toEqual(before);
  });
  it("preserves metadata by default and explicitly reviews removal", () => {
    const { apply } = example();
    const base = apply().doc;
    const response = {
      requestId: "preserve",
      baseRevision: base.revision,
      reply: "유지",
      patch: { css: "span{color:white}" },
    };
    expect(applyHtmlAiResponse(base, response, "preserve").doc.fields).toEqual(
      base.fields,
    );
    const removal = {
      ...response,
      patch: {
        inputSchema: {
          fields: base.fields.map((f) => ({
            fieldId: f.id,
            limits: null,
            table: null,
            optionsFrom: null,
          })),
          rules: null,
        },
      },
    };
    const result = applyHtmlAiResponse(base, removal, "preserve");
    expect(result.doc.fields[0]?.table).toBeUndefined();
    expect(
      result.review.filter((r) => r.startsWith("입력 제약 변경")),
    ).toHaveLength(2);
  });
  it("validates cross-field sums and reviews explicit rule removal", () => {
    const base = createHtmlDocument();
    base.fields = ["a", "b"].map((key) => ({
      id: key,
      key,
      label: key,
      type: "number",
    }));
    base.controls = [];
    base.values = { a: 40, b: 50 };
    const response = {
      requestId: "sum",
      baseRevision: base.revision,
      reply: "합계",
      patch: {
        inputSchema: {
          fields: [],
          rules: [{ label: "합계", fieldIds: ["a", "b"], max: 100 }],
        },
      },
    };
    const applied = applyHtmlAiResponse(base, response, "sum");
    expect(applied.review).toContain("입력 합계 조건 변경");
    const rule = response.patch.inputSchema.rules[0];
    if (!rule) throw Error("fixture");
    rule.max = 80;
    expect(() => applyHtmlAiResponse(base, response, "sum")).toThrow();
    response.patch.inputSchema.rules = [];
    expect(
      applyHtmlAiResponse(applied.doc, response, "sum").doc.inputRules,
    ).toEqual([]);
  });
  it("does not discard zero or false when converting nullable provider metadata", () => {
    expect(
      compactHtmlInputMetadata({ min: 0, integer: false, max: null }),
    ).toEqual({ min: 0, integer: false });
  });
});
