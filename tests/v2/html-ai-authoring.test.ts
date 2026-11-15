import { describe, expect, it } from "vitest";
import { createHtmlAiGateway } from "../../apps/studio/server/html-ai";
import { createGrid } from "../../apps/studio/src/features/grid/grid-model";
import {
  applyHtmlAiResponse,
  type HtmlAiResponse,
  htmlAiMessages,
  htmlAiRequest,
} from "../../apps/studio/src/features/html-editor/html-ai";
import {
  commitHtmlSession,
  createHtmlDocument,
  type HtmlGraphic,
  htmlCodeDraft,
  htmlLayout,
  newHtmlSession,
  personExample,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";

function fixture() {
  const document = personExample(
    createHtmlDocument(htmlLayout(createGrid("lower"), ["caption"])),
  );
  const graphic: HtmlGraphic = {
    id: "h",
    title: "인물",
    program: "뉴스",
    owner: "디자인",
    date: "오늘",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document,
  };
  const session = {
    ...newHtmlSession(graphic),
    aiModel: "dots",
    brief: "브랜드 색은 파랑. 이름을 자르지 않기.",
    inputMode: "test" as const,
    testValues: { "field-name": "시험 이름" },
  };
  return { document, session };
}
function response(
  doc: ReturnType<typeof fixture>["document"],
  patch: Partial<HtmlAiResponse["patch"]> = {},
): HtmlAiResponse {
  return {
    requestId: "job",
    baseRevision: doc.revision,
    reply: "요청한 부분을 수정했습니다.",
    patch: {
      html: null,
      css: null,
      js: null,
      fields: null,
      defaults: null,
      steps: null,
      ...patch,
    },
  };
}
const runtime = { step: "intro", error: "", outdated: false };

describe("HTML AI context and atomic changes", () => {
  it("uses defaults for AI preview when test mode is off without discarding private values", () => {
    const { session, document } = fixture();
    const input = htmlAiRequest(
      { ...session, inputMode: "defaults" },
      "defaults",
      "수정",
      runtime,
    );
    const context = JSON.parse(htmlAiMessages(input)[1]?.content ?? "{}");
    expect(context.previewData.personName).toBe(document.values.personName);
    expect(input.testValues).toEqual({});
    expect(session.testValues["field-name"]).toBe("시험 이름");
  });
  it("sends uncommitted repair source separately with diagnostics and preserves grid/schema/test context", () => {
    const { session, document } = fixture();
    const draft = {
      ...htmlCodeDraft(document),
      css: `${document.css}\n/* 아직 적용하지 않은 디자인 */`,
      js: "export default () => ({",
    };
    const input = htmlAiRequest(session, "repair", "괄호 수정", runtime, {
      language: "js",
      draft,
      diagnostics: ["JS 1행: 닫는 괄호를 확인하세요."],
    });
    const context = JSON.parse(htmlAiMessages(input)[1]?.content ?? "{}");
    expect(context.codeEdit.draft).toEqual(draft);
    expect(context.codeEdit.diagnostics).toEqual([
      "JS 1행: 닫는 괄호를 확인하세요.",
    ]);
    expect(context.document).toEqual(document);
    expect(context.targets[0]).toMatchObject({
      x: 0,
      y: 842,
      width: 1920,
      height: 238,
    });
    expect(context.previewData.personName).toBe("시험 이름");
    draft.js = "later edit";
    expect(input.codeEdit?.draft?.js).toBe("export default () => ({");
  });
  it("rejects stale/malformed/oversized repair context without truncating the draft", () => {
    const { session, document } = fixture();
    const input = htmlAiRequest(session, "repair", "수정", runtime, {
      language: "js",
      draft: { ...htmlCodeDraft(document), baseRevision: "old" },
      diagnostics: [],
    });
    expect(() => htmlAiMessages(input)).toThrow(/코드/);
    Object.assign(input.codeEdit ?? {}, { draft: { js: "broken" } });
    expect(() => htmlAiMessages(input)).toThrow(/코드/);
    Object.assign(input.codeEdit ?? {}, { draft: null, language: ["js"] });
    expect(() => htmlAiMessages(input)).toThrow(/코드/);
    const draft = { ...htmlCodeDraft(document), js: "x".repeat(180_000) };
    input.codeEdit = { language: "js", draft, diagnostics: [] };
    expect(() => htmlAiMessages(input)).toThrow(/잘라 보내지/);
    expect(draft.js).toHaveLength(180_000);
  });
  it("13 turns retain exact grid/current manual source, personal values, brief and previous-version provenance", () => {
    const { session: first } = fixture();
    let session: ReturnType<typeof newHtmlSession> = first;
    for (let i = 0; i < 13; i++) {
      const base = session.history[session.cursor]?.doc;
      if (!base) throw new Error("fixture");
      session = {
        ...commitHtmlSession(
          session,
          { ...base, css: `${base.css}\n/* turn ${i} */` },
          `${i} 수정`,
        ),
        aiModel: "dots",
        brief: first.brief,
        testValues: first.testValues,
      };
      session.turns.push({
        id: `t${i}`,
        request: `제목 ${i}`,
        reply: `${i} 반영`,
        status: "applied",
        baseRevision: base.revision,
        resultRevision: session.history[session.cursor]?.doc.revision,
        context: {
          layout: base.layout,
          fieldIds: base.fields.map((f) => f.id),
          stepIds: ["intro"],
          target: "all",
        },
      });
    }
    session.cursor -= 1;
    const doc = session.history[session.cursor]?.doc;
    if (!doc) throw new Error("fixture");
    doc.css += "\n/* latest manual edit */";
    const input = htmlAiRequest(session, "job", "배경만 바꿔줘", runtime);
    const context = JSON.parse(htmlAiMessages(input)[1]?.content ?? "{}");
    expect(context.recent).toHaveLength(6);
    expect(context.earlier).toHaveLength(7);
    expect(context.recent.at(-1).status).toContain("previous-version");
    expect(context.document.css).toContain("latest manual edit");
    expect(context.document.layout.selectedIds).toEqual(["caption"]);
    expect(context.targets[0]).toMatchObject({
      x: 0,
      y: 842,
      width: 1920,
      height: 238,
    });
    expect(context.previewData.personName).toBe("시험 이름");
    expect(context.document.values.personName).not.toBe("시험 이름");
    expect(context.brief).toBe(first.brief);
    expect(context.document).not.toHaveProperty("history");
  });
  it("visual edits preserve fields, defaults, steps, layout and source input", () => {
    const { document } = fixture();
    const before = structuredClone(document);
    const result = applyHtmlAiResponse(
      document,
      response(document, { css: "body{background:blue}" }),
      "job",
    );
    expect(result.review).toEqual([]);
    expect(result.doc).toEqual({ ...before, css: "body{background:blue}" });
    expect(document).toEqual(before);
  });
  it("field migration retains values by stable ID and exposes deletion/type/default/step impacts", () => {
    const { document } = fixture();
    const renamed = document.fields.map((f) =>
      f.id === "field-name" ? { ...f, key: "speaker" } : f,
    );
    const result = applyHtmlAiResponse(
      document,
      response(document, { fields: renamed }),
      "job",
    );
    expect(result.doc.values.speaker).toBe(document.values.personName);
    expect(result.review).toContain("입력 key 변경: personName → speaker");
    const changed = applyHtmlAiResponse(
      document,
      response(document, {
        defaults: [{ key: "personName", value: "AI 이름" }],
        steps: [{ id: "new", label: "새 단계" }],
      }),
      "job",
    );
    expect(changed.review).toEqual([
      "기본값 변경: 이름",
      "기존 단계 삭제 또는 순서 변경",
    ]);
    const deleted = applyHtmlAiResponse(
      document,
      response(document, { fields: document.fields.slice(1) }),
      "job",
    );
    expect(deleted.review).toContain("입력 삭제: 이름");
  });
  it("new field and step are one revision; invalid schema, partial identity and injected layout are rejected", () => {
    const { document } = fixture();
    const fields = [
      ...document.fields,
      {
        id: "career",
        key: "career",
        type: "multiline" as const,
        label: "경력",
      },
    ];
    expect(() =>
      applyHtmlAiResponse(document, response(document, { fields }), "job"),
    ).toThrow(/구조/);
    const valid = response(document, {
      fields,
      defaults: [{ key: "career", value: "첫째\n둘째\n셋째" }],
      steps: [...document.steps, { id: "career", label: "경력" }],
    });
    expect(applyHtmlAiResponse(document, valid, "job").doc.steps).toHaveLength(
      2,
    );
    expect(() =>
      applyHtmlAiResponse(document, { ...valid, baseRevision: "stale" }, "job"),
    ).toThrow(/기준 문서/);
    expect(() =>
      applyHtmlAiResponse(
        document,
        { ...valid, patch: { layout: document.layout } },
        "job",
      ),
    ).toThrow(/지원하지 않는/);
    expect(() =>
      applyHtmlAiResponse(
        document,
        response(document, { defaults: [{ key: "personName", value: false }] }),
        "job",
      ),
    ).toThrow(/구조/);
    expect(() =>
      applyHtmlAiResponse(
        document,
        response(document, {
          fields: [...document.fields, ...document.fields],
        }),
        "job",
      ),
    ).toThrow(/구조/);
  });
  it("context budget errors preserve required source rather than truncating it", () => {
    const { session } = fixture();
    const input = htmlAiRequest(session, "job", "수정", runtime);
    input.document.css = "x".repeat(180_000);
    expect(() => htmlAiMessages(input)).toThrow(/잘라 보내지/);
    expect(input.document.css).toHaveLength(180_000);
  });
});

describe("server-only model gateway with explicit price ceilings", () => {
  it("uses only fixed endpoint, zero-price model, schema and server credential", async () => {
    const { session, document } = fixture();
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return String(url).endsWith("/models")
        ? Response.json({
            data: [
              {
                id: "dots-studio/dots-3-note-preview:free",
                pricing: { prompt: "0", completion: "0" },
              },
            ],
          })
        : Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify(
                    response(document, { css: "body{color:red}" }),
                  ),
                },
              },
            ],
          });
    };
    const gateway = createHtmlAiGateway(
      { OPENROUTER_API_KEY: "test-secret" },
      fetcher,
    );
    expect(JSON.stringify(gateway.config())).not.toContain("test-secret");
    const input = htmlAiRequest(session, "job", "색만 변경", runtime);
    await gateway.generate(input, new AbortController().signal);
    expect(calls.map((c) => c.url)).toEqual([
      "https://openrouter.ai/api/v1/models",
      "https://openrouter.ai/api/v1/chat/completions",
    ]);
    expect(calls[0]?.init?.headers).toBeUndefined();
    expect(calls[1]?.init?.headers).toHaveProperty(
      "Authorization",
      "Bearer test-secret",
    );
    const sent = JSON.parse(String(calls[1]?.init?.body));
    expect(sent.model).toBe("dots-studio/dots-3-note-preview:free");
    expect(sent.provider).toEqual({
      require_parameters: true,
      allow_fallbacks: false,
      max_price: { prompt: 0, completion: 0 },
    });
    expect(sent.response_format.json_schema.strict).toBe(true);
  });
  it.each(["paid", "missing", "request-fee"])(
    "refuses inference when live free pricing changes: %s",
    async (kind) => {
      const { session } = fixture();
      let calls = 0;
      const gateway = createHtmlAiGateway(
        { OPENROUTER_API_KEY: "key" },
        async () => {
          calls++;
          return Response.json({
            data:
              kind === "missing"
                ? []
                : [
                    {
                      id: "dots-studio/dots-3-note-preview:free",
                      pricing: {
                        prompt: kind === "paid" ? "0.0001" : "0",
                        completion: "0",
                        ...(kind === "request-fee" ? { request: "1" } : {}),
                      },
                    },
                  ],
          });
        },
      );
      await expect(
        gateway.generate(
          htmlAiRequest(session, "job", "생성", runtime),
          new AbortController().signal,
        ),
      ).rejects.toThrow(/요금/);
      expect(calls).toBe(1);
    },
  );
  it.each(["length", "json", "quota", "credit", "secret"])(
    "keeps malformed or rejected results out of the document: %s",
    async (kind) => {
      const { session } = fixture();
      session.aiModel = "glm-openrouter";
      let count = 0;
      const gateway = createHtmlAiGateway(
        { OPENROUTER_API_KEY: "hidden-key" },
        async () => {
          count++;
          if (count === 1)
            return Response.json({
              data: [
                {
                  id: "z-ai/glm-5.3",
                  pricing: { prompt: "0.0000014", completion: "0.0000044" },
                },
              ],
            });
          if (kind === "quota")
            return Response.json({ error: {} }, { status: 429 });
          if (kind === "credit")
            return Response.json(
              { error: { message: "insufficient credit hidden-key" } },
              { status: 402 },
            );
          if (kind === "secret")
            return new Response("provider leaked hidden-key", { status: 401 });
          return Response.json({
            choices: [
              {
                finish_reason: kind === "length" ? "length" : "stop",
                message: { content: "{broken" },
              },
            ],
          });
        },
      );
      const promise = gateway.generate(
        htmlAiRequest(session, "job", "수정", runtime),
        new AbortController().signal,
      );
      await expect(promise).rejects.toThrow();
      await expect(promise).rejects.not.toThrow("hidden-key");
      if (kind === "credit") await expect(promise).rejects.toThrow(/잔액/);
      expect(count).toBe(2);
    },
  );
  it("routes the explicit GLM selection with paid caps, bounded reasoning and strict schema", async () => {
    const { session, document } = fixture();
    session.aiModel = "glm-openrouter";
    let sent: unknown = {};
    const gateway = createHtmlAiGateway(
      { OPENROUTER_API_KEY: "secret" },
      async (url, init) => {
        if (String(url).endsWith("/models"))
          return Response.json({
            data: [
              {
                id: "z-ai/glm-5.3",
                pricing: {
                  prompt: "0.0000014",
                  completion: "0.0000044",
                  input_cache_read: "0.00000026",
                },
              },
            ],
          });
        sent = JSON.parse(String(init?.body));
        return Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify(
                  response(document, { css: "body{color:blue}" }),
                ),
              },
            },
          ],
        });
      },
    );
    await gateway.generate(
      htmlAiRequest(session, "job", "수정", runtime),
      new AbortController().signal,
      2048,
    );
    expect(sent).toMatchObject({
      model: "z-ai/glm-5.3",
      max_tokens: 2048,
      reasoning: { effort: "low", exclude: true },
      provider: {
        require_parameters: true,
        allow_fallbacks: false,
        max_price: { prompt: 1.4, completion: 4.4 },
      },
      response_format: { type: "json_schema", json_schema: { strict: true } },
    });
  });
  it.each([
    { prompt: "0.0000015", completion: "0.0000044" },
    { prompt: "0.0000014", completion: "0.0000045" },
    { prompt: "0.0000014", completion: "0.0000044", request: "0.01" },
    { prompt: "", completion: "0.0000044" },
    { prompt: "-1", completion: "0.0000044" },
    { prompt: "NaN", completion: "0.0000044" },
  ])(
    "blocks GLM inference for invalid or excessive pricing: %j",
    async (pricing) => {
      const { session } = fixture();
      session.aiModel = "glm-openrouter";
      let calls = 0;
      const gateway = createHtmlAiGateway(
        { OPENROUTER_API_KEY: "secret" },
        async () => {
          calls++;
          return Response.json({ data: [{ id: "z-ai/glm-5.3", pricing }] });
        },
      );
      await expect(
        gateway.generate(
          htmlAiRequest(session, "job", "수정", runtime),
          new AbortController().signal,
        ),
      ).rejects.toThrow(/요금/);
      expect(calls).toBe(1);
    },
  );
});
