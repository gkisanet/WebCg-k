import { randomBytes, randomUUID } from "node:crypto";
import { type AiSettings, broadcastAiModels } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AiSettingsService } from "../../../apps/api/src/ai-settings";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { htmlAiRequest } from "../../../apps/studio/src/features/html-editor/html-ai";
import {
  createHtmlDocument,
  type HtmlGraphic,
  newHtmlSession,
} from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import { checkAiWire, writeAiWireCoverage } from "../fixtures/ai-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  master = randomBytes(32);
const secret = "fixture-key-only-12345678",
  replacement = "fixture-replacement-87654321";
const fetcher = vi.fn<typeof fetch>(async (url, options) => {
  if (String(url).endsWith("/models"))
    return Response.json({
      data: broadcastAiModels.map((m) => ({
        id: m.model,
        pricing: {
          prompt: String(m.maxPrice.prompt / 1000000),
          completion: String(m.maxPrice.completion / 1000000),
        },
      })),
    });
  const body = JSON.parse(String(options?.body)),
    input = JSON.parse(body.messages[1].content);
  const proposal =
    body.response_format.json_schema.name === "html_graphic_patch"
      ? {
          requestId: input.requestId,
          baseRevision: input.document.revision,
          reply: "검증용 변경안",
          patch: {
            html: null,
            css: ":host { color: white; }",
            js: null,
            fields: null,
            defaults: null,
            steps: null,
          },
        }
      : {
          requestId: input.requestId,
          title: "검증 큐시트",
          sections: [
            {
              id: "section",
              title: "기사",
              notes: "",
              items: [
                {
                  id: "caption",
                  parentId: null,
                  templateId: input.templates[0].id,
                  inputs: input.templates[0].fields.map(
                    (f: { id: string }) => ({
                      fieldId: f.id,
                      text: "내일 함께",
                    }),
                  ),
                  sourceQuote: input.source,
                },
              ],
            },
          ],
        };
  return Response.json({
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(proposal) } },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 },
  });
});
const service = () => new AiSettingsService(pool, {}, master, fetcher);
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  aiSettings: service(),
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const call = async (
  path: string,
  body?: object,
  actor = "fixture-editor",
  target = app,
) => {
  const response = await target.inject({
    method: body === undefined ? "GET" : "POST",
    url: fixture.base + path,
    headers: {
      authorization: `Bearer ${actor}`,
      "idempotency-key": randomUUID(),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  checkAiWire(
    body === undefined ? "GET" : "POST",
    fixture.base + path,
    response,
  );
  return response;
};
const snapshot = async () =>
  (await call("/ai/settings")).json().settings as AiSettings;
const change = async (command: unknown) =>
  call("/ai/settings", { revision: (await snapshot()).revision, command });
const saveKey = (value = secret) =>
  change({
    type: "save-key",
    value: {
      id: "key",
      name: "제작 키",
      provider: "openrouter",
      enabled: true,
    },
    secret: value,
  });
async function configured() {
  expect((await saveKey()).statusCode).toBe(200);
  const model = (await snapshot()).models.find(
    (m) => m.id === "glm-openrouter",
  );
  expect(
    (await change({ type: "save-model", value: { ...model, keyId: "key" } }))
      .statusCode,
  ).toBe(200);
}
function htmlInput() {
  const graphic: HtmlGraphic = {
    id: "html",
    title: "검증",
    program: "",
    owner: "",
    date: "",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document: createHtmlDocument(),
  };
  return htmlAiRequest(
    { ...newHtmlSession(graphic), aiModel: "glm-openrouter" },
    randomUUID(),
    "밝게 수정",
    { step: "", error: "", outdated: false },
  );
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  fetcher.mockClear();
});
afterAll(async () => {
  writeAiWireCoverage("ai-settings");
  await app.close();
  await pool.end();
});

it("requires authenticated current workspace ownership, irrespective of client role headers", async () => {
  expect(
    (await app.inject({ url: `${fixture.base}/ai/settings` })).statusCode,
  ).toBe(401);
  expect(
    (await call("/ai/settings", undefined, "fixture-viewer")).statusCode,
  ).toBe(403);
  expect(
    (await call("/ai/settings", undefined, "fixture-other-editor")).statusCode,
  ).toBe(403);
  expect(
    (
      await call(
        "/ai/settings",
        { revision: 0, command: { type: "delete-key", id: "key" } },
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(403);
  expect((await call("/ai/settings")).statusCode).toBe(200);
});
it("encrypts keys and audits only metadata; settings and keys survive service recreation", async () => {
  await configured();
  const row = (
    await pool.query(
      "SELECT document,secrets FROM v2_authoring.ai_settings WHERE workspace_id=$1",
      [fixture.workspaceId],
    )
  ).rows[0];
  expect(JSON.stringify(row)).not.toContain(secret);
  expect(row.secrets.key).toBeTruthy();
  expect((await snapshot()).keys.find((k) => k.id === "key")?.source).toBe(
    "encrypted",
  );
  const audit = await pool.query(
    "SELECT * FROM v2_authoring.audit WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(audit.rows).toHaveLength(2);
  expect(JSON.stringify(audit.rows)).not.toContain(secret);
  const restarted = createApi({
    pool,
    authenticate: fixtureAuthentication,
    aiSettings: service(),
  });
  try {
    expect(
      (await call("/ai/settings", undefined, "fixture-editor", restarted)).body,
    ).not.toContain(secret);
    const result = await call(
      "/ai/html/generate",
      htmlInput(),
      "fixture-editor",
      restarted,
    );
    expect(result.statusCode, result.body).toBe(200);
    expect(
      fetcher.mock.calls.find(([url]) =>
        String(url).endsWith("/chat/completions"),
      )?.[1]?.headers,
    ).toMatchObject({ Authorization: `Bearer ${secret}` });
    expect(result.body).not.toContain(secret);
  } finally {
    await restarted.close();
  }
});
it("applies separate task models and output limits to actual cue and HTML requests", async () => {
  await configured();
  const settings = await snapshot(),
    model = settings.models.find((m) => m.id === "dots");
  expect(
    (await change({ type: "save-model", value: { ...model, keyId: "key" } }))
      .statusCode,
  ).toBe(200);
  const assignment = settings.assignments.find((a) => a.id === "cuesheet");
  expect(
    (
      await change({
        type: "save-assignment",
        value: {
          ...assignment,
          modelId: "dots",
          allowedModelIds: ["dots"],
          allowOverride: false,
          maxOutputTokens: 512,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect((await call("/ai/config")).json().defaultModelId).toBe("dots");
  expect((await call("/ai/html/config")).json().defaultModelId).toBe(
    "glm-openrouter",
  );
  const created = await call("/drafts", { draft: fixture.draft });
  expect(created.statusCode).toBe(201);
  const published = await call(`/drafts/${fixture.draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(published.statusCode, published.body).toBe(201);
  const pub = published.json().publication;
  const cue = await call("/ai/cuesheets", {
    requestId: randomUUID(),
    modelId: "dots",
    source: "내일 함께",
    brief: "",
    templates: [
      {
        kind: "native",
        id: pub.definition.id,
        revision: pub.definition.revision,
      },
    ],
  });
  expect(cue.statusCode, cue.body).toBe(200);
  expect((await call("/ai/html/generate", htmlInput())).statusCode).toBe(200);
  const requests = fetcher.mock.calls
    .filter(([url]) => String(url).endsWith("/chat/completions"))
    .map(([, options]) => JSON.parse(String(options?.body)));
  expect(requests.map((r) => [r.model, r.max_tokens])).toEqual([
    [broadcastAiModels[0].model, 512],
    [broadcastAiModels[1].model, 16000],
  ]);
});
it("replays successful HTML without another provider call and scopes recovery to actor/workspace", async () => {
  await configured();
  const input = htmlInput(),
    response = await call("/ai/html/generate", input);
  expect(response.statusCode, response.body).toBe(200);
  const count = fetcher.mock.calls.length;
  expect((await call("/ai/html/generate", input)).json()).toEqual(
    response.json(),
  );
  expect(fetcher.mock.calls.length).toBe(count);
  expect(
    (await call(`/ai/html/executions/${input.requestId}`)).json().status,
  ).toBe("success");
  expect(
    (
      await call(
        `/ai/html/executions/${input.requestId}`,
        undefined,
        "fixture-other-editor",
      )
    ).json().status,
  ).toBe("unknown");
  expect(
    (await call("/ai/html/generate", { ...input, request: "다른 요청" }))
      .statusCode,
  ).toBe(409);
  expect(fetcher.mock.calls.length).toBe(count);
});
it("rotates and disables keys immediately; rejects referenced deletion and stale writes", async () => {
  await configured();
  expect((await change({ type: "delete-key", id: "key" })).statusCode).toBe(
    400,
  );
  const revision = (await snapshot()).revision;
  expect((await saveKey(replacement)).statusCode).toBe(200);
  expect(
    (
      await call("/ai/settings", {
        revision,
        command: { type: "delete-model", id: "glm-openrouter" },
      })
    ).statusCode,
  ).toBe(409);
  expect((await call("/ai/html/generate", htmlInput())).statusCode).toBe(200);
  expect(
    fetcher.mock.calls.find(([url]) =>
      String(url).endsWith("/chat/completions"),
    )?.[1]?.headers,
  ).toMatchObject({ Authorization: `Bearer ${replacement}` });
  expect(
    (
      await change({
        type: "save-key",
        value: {
          id: "key",
          name: "제작 키",
          provider: "openrouter",
          enabled: false,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect((await call("/ai/html/config")).json().enabled).toBe(false);
  const count = fetcher.mock.calls.length;
  expect((await call("/ai/html/generate", htmlInput())).statusCode).toBe(503);
  expect(fetcher.mock.calls.length).toBe(count);
});
it("does not expose another workspace's configuration or retain raw secrets in errors", async () => {
  await configured();
  const other = await seedWorkspace(pool);
  const response = await app.inject({
    url: `${other.base}/ai/settings`,
    headers: { authorization: "Bearer fixture-editor" },
  });
  expect(response.statusCode).toBe(403);
  expect(response.body).not.toContain(secret);
  expect(
    (
      await call("/ai/settings", {
        revision: (await snapshot()).revision,
        command: {
          type: "save-key",
          value: {
            id: "bad",
            name: "bad",
            provider: "openrouter",
            enabled: true,
          },
          secret: `bad key ${secret}`,
        },
      })
    ).body,
  ).not.toContain(secret);
});

it("serializes concurrent first writes and keeps the losing revision from overwriting settings", async () => {
  const request = (id: string) =>
    call("/ai/settings", {
      revision: 0,
      command: {
        type: "save-key",
        value: { id, name: id, provider: "openrouter", enabled: true },
        secret,
      },
    });
  const results = await Promise.all([request("first"), request("second")]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const current = await snapshot();
  expect(current.revision).toBe(1);
  expect(current.keys.filter((k) => k.source === "encrypted")).toHaveLength(1);
});
it("preserves failed HTML request IDs without another provider call and isolates disabled tasks", async () => {
  await configured();
  const input = htmlInput();
  fetcher.mockImplementationOnce(async () =>
    Response.json({}, { status: 503 }),
  );
  expect((await call("/ai/html/generate", input)).statusCode).toBe(502);
  expect((await call(`/ai/html/executions/${input.requestId}`)).json()).toEqual(
    { status: "error", result: null },
  );
  const count = fetcher.mock.calls.length;
  expect((await call("/ai/html/generate", input)).statusCode).toBe(409);
  expect(fetcher.mock.calls.length).toBe(count);
  const assignment = (await snapshot()).assignments.find(
    (a) => a.id === "html",
  );
  expect(
    (
      await change({
        type: "save-assignment",
        value: { ...assignment, enabled: false },
      })
    ).statusCode,
  ).toBe(200);
  expect((await call("/ai/html/config")).json().enabled).toBe(false);
  expect((await call("/ai/config")).json().enabled).toBe(true);
  expect((await call("/ai/config?feature=proofread")).json().enabled).toBe(
    true,
  );
  expect((await call("/ai/html/generate", htmlInput())).statusCode).toBe(503);
  expect(fetcher.mock.calls.length).toBe(count);
});

it("never replaces an unavailable default with another configured model", async () => {
  await configured();
  const settings = await snapshot();
  const dots = settings.models.find((m) => m.id === "dots");
  const glm = settings.models.find((m) => m.id === "glm-openrouter");
  expect(
    (await change({ type: "save-model", value: { ...dots, keyId: "key" } }))
      .statusCode,
  ).toBe(200);
  expect(
    (await change({ type: "save-model", value: { ...glm, enabled: false } }))
      .statusCode,
  ).toBe(200);
  const config = (await call("/ai/html/config")).json();
  expect(config.enabled).toBe(true);
  expect(config.defaultModelId).toBe("");
  expect(
    config.models.some(
      (m: { id: string; configured: boolean }) =>
        m.id === "dots" && m.configured,
    ),
  ).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    (await call("/ai/html/generate", { ...htmlInput(), modelId: "dots" }))
      .statusCode,
  ).toBe(200);
});
