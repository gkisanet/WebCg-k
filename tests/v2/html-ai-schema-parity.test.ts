import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  applyHtmlAiResponse,
  htmlAiResponseSchema,
} from "../../apps/studio/src/features/html-editor/html-ai";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { aiHtmlResponseSchema } from "../../packages/contracts/src/ai-api";

// Exercise the schema actually sent to the provider as JSON Schema, independently
// of the server envelope parser and the editor's semantic patch application.
const { fromJSONSchema } = createRequire(
  new URL("../../packages/contracts/package.json", import.meta.url),
)("zod") as {
  fromJSONSchema: (schema: object) => {
    safeParse: (value: unknown) => { success: boolean };
  };
};
const provider = fromJSONSchema(htmlAiResponseSchema);
const envelope = (proposal: unknown) => ({
  proposal,
  model: "fixture",
  provider: "openrouter",
  usage: { inputTokens: null, outputTokens: null, costUsd: null },
});
function proposal() {
  const base = createHtmlDocument();
  const response = {
    requestId: "schema-audit",
    baseRevision: base.revision,
    reply: "점수 조작을 추가했습니다.",
    patch: {
      inputSchema: null,
      html: '<span data-field="score"></span>',
      css: null,
      js: null,
      fields: [
        {
          id: "score-id",
          key: "score",
          label: "점수",
          type: "number",
          options: [],
        },
      ],
      defaults: [{ key: "score", value: 0 }],
      controls: [
        {
          id: "add",
          label: "+1",
          kind: "action",
          effects: [
            {
              op: "increment",
              fieldId: "score-id",
              amount: 1,
              min: 0,
              max: 99,
            },
          ],
        },
      ],
      steps: [{ id: "score", label: "점수" }],
    },
  };
  return { base, response };
}
describe("HTML AI provider, API and editor contracts", () => {
  it("accepts the same complete generated operator patch across all boundaries", () => {
    const { base, response } = proposal();
    expect(provider.safeParse(response).success).toBe(true);
    expect(aiHtmlResponseSchema.safeParse(envelope(response)).success).toBe(
      true,
    );
    expect(
      applyHtmlAiResponse(base, response, response.requestId).doc.values,
    ).toEqual({ score: 0 });
  });
  it.each(["limits", "table", "optionsFrom"])(
    "rejects unsupported generated %s metadata at the API boundary",
    (property) => {
      const { base, response } = proposal();
      const candidate = structuredClone(response);
      Object.assign(candidate.patch.fields[0] ?? {}, { [property]: {} });
      expect(provider.safeParse(candidate).success).toBe(false);
      expect(aiHtmlResponseSchema.safeParse(envelope(candidate)).success).toBe(
        false,
      );
      expect(() =>
        applyHtmlAiResponse(base, candidate, candidate.requestId),
      ).toThrow();
    },
  );
  it("rejects dangling controls semantically even when their JSON shape is valid", () => {
    const { base, response } = proposal();
    const effect = response.patch.controls[0]?.effects[0];
    if (!effect) throw new Error("Missing fixture effect");
    effect.fieldId = "unknown-field";
    expect(provider.safeParse(response).success).toBe(true);
    expect(() =>
      applyHtmlAiResponse(base, response, response.requestId),
    ).toThrow();
  });
  it("bounds field labels and step counts before applying a generated patch", () => {
    const { response } = proposal();
    const field = response.patch.fields[0];
    if (!field) throw new Error("Missing fixture field");
    field.label = "x".repeat(161);
    expect(provider.safeParse(response).success).toBe(false);
    expect(aiHtmlResponseSchema.safeParse(envelope(response)).success).toBe(
      false,
    );
    field.label = "점수";
    response.patch.steps = [];
    expect(provider.safeParse(response).success).toBe(false);
    expect(aiHtmlResponseSchema.safeParse(envelope(response)).success).toBe(
      false,
    );
  });
});
