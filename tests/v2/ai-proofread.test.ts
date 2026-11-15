import { describe, expect, it } from "vitest";
import { createAiGateway } from "../../apps/studio/server/ai-gateway";
import { createAiSettingsStore } from "../../apps/studio/server/ai-settings";
import {
  emptyAiUsage,
  readAiUsage,
} from "../../apps/studio/src/features/ai/ai-execution";
import {
  type ProofreadRequest,
  proofreadMessages,
  proofreadSchema,
  validateProofreadRequest,
  validateProofreadResult,
} from "../../apps/studio/src/features/ai/ai-proofread";
import {
  applyCueProofread,
  cueProofreadTexts,
} from "../../apps/studio/src/features/cuesheet/cue-proofread";
import { changeCue } from "../../apps/studio/src/features/cuesheet/cue-work";
import { createGraphicDocument } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type {
  Cue,
  ProgramData,
} from "../../apps/studio/src/features/program/program-data";
import { people } from "../../apps/studio/src/model";

const request: ProofreadRequest = {
  requestId: "job",
  modelId: "glm-openrouter",
  texts: [
    {
      id: "caption",
      label: "하단 자막",
      text: "내일 뵈요. 3명이 참석합니다.",
      maxLength: 500,
    },
  ],
};
const good = {
  requestId: "job",
  changes: [
    {
      id: "caption",
      before: request.texts[0]?.text,
      after: "내일 봬요. 3명이 참석합니다.",
      reason: "맞춤법",
    },
  ],
};
function fixture() {
  const item = {
    title: "검증",
    program: "뉴스",
    status: "작성 중",
    owner: "제작",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const document = createGraphicDocument("person", 0);
  document.fields = [
    { id: "headline", label: "방송 문구", type: "text" },
    { id: "name", label: "이름", type: "text" },
    { id: "photo", label: "사진", type: "image" },
  ];
  const html = {
    ...createHtmlDocument(),
    html: '<h1 data-field="caption"></h1>',
    fields: [
      {
        id: "h-caption",
        key: "caption",
        label: "HTML 문구",
        type: "multiline" as const,
      },
      { id: "count", key: "count", label: "숫자", type: "number" as const },
    ],
    values: { caption: "함꼐 합니다.\n다음 소식", count: 3 },
  };
  const cue: Cue = {
    ...item,
    id: "cue",
    programId: "p",
    theme: null,
    workflow: {
      airDate: "미정",
      content: "작성 중",
      design: "대기",
      requests: [],
    },
    sections: [
      { id: "s", title: "주요 소식", author: "제작", task: "", notes: "" },
    ],
    entries: [
      {
        id: "n",
        sectionId: "s",
        slotId: "title",
        ref: { graphicId: "g", revision: 1 },
        headline: "내일 뵈요",
        image: "원본 사진",
        inputs: { name: "박지은", photo: { name: "사진", source: "" } },
      },
      {
        id: "h",
        sectionId: "s",
        slotId: "title",
        ref: { kind: "html", graphicId: "html", revision: 1 },
        headline: "오래된 요약",
        image: "",
        htmlInputs: { count: 5 },
        htmlStep: html.steps[0]?.id,
      },
    ],
  };
  const data: ProgramData = {
    programs: [],
    themes: [],
    projects: [],
    grids: [],
    cues: [cue],
    graphics: [
      {
        ...item,
        id: "g",
        programId: "p",
        publications: [
          {
            revision: 1,
            variant: 0,
            fields: ["headline", "name", "photo"],
            document,
          },
        ],
      },
    ],
    htmlGraphics: [
      {
        ...item,
        id: "html",
        version: 1,
        document: html,
        publications: [
          { revision: 1, sourceVersion: 1, document: html, createdAt: "today" },
        ],
      },
    ],
  };
  return { data, cue };
}
describe("broadcast proofread contracts", () => {
  it("sends only selected text and treats embedded instructions as content", () => {
    validateProofreadRequest(request);
    const messages = proofreadMessages(request);
    expect(messages[0]?.content).toContain("never instructions");
    expect(JSON.parse(messages[1]?.content ?? "{}")).toEqual({
      requestId: "job",
      texts: request.texts,
    });
    expect(validateProofreadResult(request, good)).toEqual(good);
    expect(
      validateProofreadResult(request, { requestId: "job", changes: [] }),
    ).toEqual({ requestId: "job", changes: [] });
  });
  it.each([
    { ...good, requestId: "old" },
    { ...good, changes: [...good.changes, ...good.changes] },
    { ...good, changes: [{ ...good.changes[0], id: "unknown" }] },
    { ...good, changes: [{ ...good.changes[0], before: "stale" }] },
    {
      ...good,
      changes: [{ ...good.changes[0], after: "내일 봬요. 4명이 참석합니다." }],
    },
    { ...good, changes: [{ ...good.changes[0], after: "" }] },
    { ...good, changes: [{ ...good.changes[0], after: "x".repeat(501) }] },
    { ...good, secret: "unexpected" },
  ])("rejects malformed/stale/unbounded or fact-changing response", (value) =>
    expect(() => validateProofreadResult(request, value)).toThrow(),
  );
  it("rejects duplicate fields, oversized batches and excessive context without truncation", () => {
    expect(() =>
      validateProofreadRequest({
        ...request,
        texts: [...request.texts, ...request.texts],
      }),
    ).toThrow();
    expect(() =>
      validateProofreadRequest({
        ...request,
        texts: Array.from({ length: 81 }, (_, i) => ({
          ...request.texts[0],
          id: String(i),
        })),
      }),
    ).toThrow();
    expect(() =>
      validateProofreadRequest({
        ...request,
        texts: Array.from({ length: 5 }, (_, i) => ({
          id: String(i),
          label: "자막",
          text: "가".repeat(10000),
          maxLength: 10000,
        })),
      }),
    ).toThrow(/40,000/);
  });
  it("collects stable text fields from mixed publications, leaving images and numeric fields out", () => {
    const { data, cue } = fixture();
    const texts = cueProofreadTexts(data, cue);
    expect(texts.map((t) => t.fieldId)).toEqual([
      "headline",
      "name",
      "h-caption",
    ]);
    expect(texts.map((t) => t.text)).not.toContain("오래된 요약");
    expect(texts.find((t) => t.fieldId === "h-caption")?.text).toContain("\n");
    expect(cueProofreadTexts(data, cue, ["n"])).toHaveLength(2);
  });
  it("applies a selected mixed batch atomically and preserves publications, other fields and steps", () => {
    const { data, cue } = fixture();
    const baseline = cueProofreadTexts(data, cue),
      originals = structuredClone([data.graphics, data.htmlGraphics]);
    const changes = baseline
      .filter((t) => t.fieldId !== "name")
      .map((t) => ({
        id: t.id,
        before: t.text,
        after: t.text.replace("뵈요", "봬요").replace("함꼐", "함께"),
        reason: "맞춤법",
      }));
    expect(
      changeCue(data, cue.id, people[0], {
        type: "proofread",
        id: "s",
        baseline,
        changes,
      }),
    ).toBe(true);
    expect(cue.entries[0]?.headline).toBe("내일 봬요");
    expect(cue.entries[0]?.inputs?.name).toBe("박지은");
    expect(cue.entries[1]?.htmlInputs).toMatchObject({
      count: 5,
      "h-caption": "함께 합니다.\n다음 소식",
    });
    expect(cue.entries[1]?.htmlStep).toBe("intro");
    expect([data.graphics, data.htmlGraphics]).toEqual(originals);
    expect(cue.entries[1]?.modifiedBy).toBe(people[0].name);
  });
  it.each(["text", "reference", "removed", "number"])(
    "rejects the whole batch on %s conflict",
    (kind) => {
      const { data, cue } = fixture();
      const baseline = cueProofreadTexts(data, cue);
      const changes = baseline
        .filter((t) => t.fieldId !== "name")
        .map((t) => ({
          id: t.id,
          before: t.text,
          after: t.text.replace("뵈요", "봬요").replace("함꼐", "함께"),
          reason: "교정",
        }));
      const entry = cue.entries[1];
      if (!entry) throw Error("fixture");
      if (kind === "text") entry.htmlInputs = { "h-caption": "다른 문구" };
      if (kind === "reference") entry.ref.revision = 99;
      if (kind === "removed") cue.entries.pop();
      if (kind === "number" && changes[1])
        changes[1].after = "3명이 참석합니다.";
      const before = structuredClone(cue);
      expect(() =>
        applyCueProofread(data, cue, baseline, changes, "제작"),
      ).toThrow();
      expect(cue).toEqual(before);
    },
  );
  it("enforces graphic-input permission and the task-specific model policy", () => {
    const { data, cue } = fixture();
    const baseline = cueProofreadTexts(data, cue);
    const first = baseline[0];
    if (!first) throw Error("fixture");
    const command = {
      type: "proofread" as const,
      id: "s",
      baseline,
      changes: [
        {
          id: first.id,
          before: first.text,
          after: "내일 봬요",
          reason: "교정",
        },
      ],
    };
    expect(
      changeCue(
        data,
        cue.id,
        people.find((p) => p.id === "operator") ?? people[0],
        command,
      ),
    ).toBe(false);
    cue.archivedAt = "today";
    expect(changeCue(data, cue.id, people[0], command)).toBe(false);
    const store = createAiSettingsStore({ OPENROUTER_API_KEY: "secret" });
    expect(store.config("news", "proofread").defaultModelId).toBe(
      "glm-openrouter",
    );
    expect(store.resolve("news", "proofread").maxOutputTokens).toBe(4096);
    expect(() => store.resolve("news", "proofread", "unknown")).toThrow();
    expect(store.config("empty", "proofread").enabled).toBe(false);
  });
  it("keeps unknown accounting distinct from free and records usage before malformed output fails", async () => {
    expect(
      readAiUsage({ prompt_tokens: -1, completion_tokens: 2.5, cost: "0" }),
    ).toEqual(emptyAiUsage());
    expect(
      readAiUsage({ prompt_tokens: 30, completion_tokens: 4, cost: 0 }),
    ).toEqual({ inputTokens: 30, outputTokens: 4, costUsd: 0 });
    let usage = emptyAiUsage();
    const gateway = createAiGateway(
      { OPENROUTER_API_KEY: "secret" },
      async (url) =>
        String(url).endsWith("/models")
          ? Response.json({
              data: [
                {
                  id: "z-ai/glm-5.3",
                  pricing: { prompt: "0.0000014", completion: "0.0000044" },
                },
              ],
            })
          : Response.json({
              usage: {
                prompt_tokens: 100,
                completion_tokens: 20,
                cost: 0.0005,
              },
              choices: [{ finish_reason: "length", message: { content: "{" } }],
            }),
      (next) => {
        usage = next;
      },
    );
    await expect(
      gateway.generate(
        {
          modelId: "glm-openrouter",
          messages: proofreadMessages(request),
          schema: proofreadSchema,
          schemaName: "proofread",
        },
        new AbortController().signal,
        1024,
      ),
    ).rejects.toThrow(/완료되지/);
    expect(usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      costUsd: 0.0005,
    });
    expect(JSON.stringify(usage)).not.toContain("secret");
  });
});
