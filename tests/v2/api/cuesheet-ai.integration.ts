import { randomUUID } from "node:crypto";
import { type GraphicPublication, isCuesheetGraphic } from "@webcg/contracts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApi } from "../../../apps/api/src/app";
import type { CueAiGateway } from "../../../apps/api/src/cuesheet-ai";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { CueProofreadResponse } from "../../../apps/studio/src/connected/cuesheet/cuesheet-ai-client";
import { proofreadSave } from "../../../apps/studio/src/connected/cuesheet/cuesheet-proofread";
import { textSave } from "../../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import { checkAiWire, writeAiWireCoverage } from "../fixtures/ai-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const usage = { inputTokens: 100, outputTokens: 20, costUsd: 0.0001 };
type Input = Parameters<CueAiGateway["generate"]>[0];
const generated = (
  proposal: unknown,
): Awaited<ReturnType<CueAiGateway["generate"]>> => ({
  proposal,
  usage,
});
const generate = vi.fn<CueAiGateway["generate"]>();
const gateway: CueAiGateway = {
  config: () => [
    {
      id: "glm-openrouter",
      label: "검증용 모델",
      configured: true,
    },
  ],
  generate,
};
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  cueAi: gateway,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const call = async (
  url: string,
  payload?: object,
  actor = "fixture-editor",
  target = app,
) => {
  const response = await target.inject({
    method: payload === undefined ? "GET" : "POST",
    url: fixture.base + url,
    headers: {
      authorization: `Bearer ${actor}`,
      "idempotency-key": randomUUID(),
    },
    ...(payload === undefined ? {} : { payload }),
  });
  checkAiWire(
    payload === undefined ? "GET" : "POST",
    fixture.base + url,
    response,
  );
  return response;
};
function proposal(input: Input) {
  const request = JSON.parse(input.messages[1]?.content ?? "{}");
  return input.schemaName === "broadcast_proofread"
    ? {
        requestId: request.requestId,
        changes: [
          {
            id: request.texts[0].id,
            before: request.texts[0].text,
            after: request.texts[0].text.replace("뵈요", "봬요"),
            reason: "맞춤법",
          },
        ],
      }
    : {
        requestId: request.requestId,
        title: "원고 초안",
        sections: [
          {
            id: "news",
            title: "첫 기사",
            notes: "원문 확인",
            items: [
              {
                id: "caption",
                parentId: null,
                templateId: request.templates[0].id,
                inputs: [
                  {
                    fieldId: request.templates[0].fields[0].id,
                    text: "내일 봬요. 3명",
                  },
                ],
                sourceQuote: request.source.slice(0, 1000),
              },
            ],
          },
        ],
      };
}
async function seedCue(extraField = false) {
  if (extraField) {
    fixture.draft.scene.fields.push({
      id: "other-text",
      type: "string",
      label: "다른 문구",
      required: false,
      default: "",
    });
    fixture.draft.form.push({
      fieldId: "other-text",
      help: "",
      semanticId: null,
    });
  }
  const created = await call("/drafts", { draft: fixture.draft });
  expect(created.statusCode).toBe(201);
  const release = await call(`/drafts/${fixture.draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(release.statusCode).toBe(201);
  const publication = release.json().publication as GraphicPublication,
    id = randomUUID(),
    item = newUsage(
      id,
      fixture.workspaceId,
      publication,
      randomUUID(),
      "첫 문구",
    );
  item.data.values["title-field"] = "내일 뵈요. 3명";
  if (extraField) item.data.values["other-text"] = "원래 다른 문구";
  const createdCue = await call("/cuesheets", {
    id,
    title: "교정 검토",
    airDate: null,
    items: [newSection(id, fixture.workspaceId, "first", "기사"), item],
    itemDesignSources: { [item.id]: null },
  });
  expect(createdCue.statusCode).toBe(201);
  return { cue: createdCue.json() as CuesheetRecord, publication, item };
}
const body = (cue: CuesheetRecord) => ({
  requestId: randomUUID(),
  modelId: "glm-openrouter",
  expectedRevision: cue.cuesheet.revision,
  selection: null,
});
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  generate.mockReset();
  generate.mockImplementation(async (input, _signal, _max, report) => {
    report?.(usage);
    return generated(proposal(input));
  });
});
afterAll(async () => {
  writeAiWireCoverage("ai");
  await app.close();
  await pool.end();
});

describe("authenticated cuesheet AI", () => {
  it("derives the saved pinned text, records usage and never applies a suggestion automatically", async () => {
    const { cue, item } = await seedCue(),
      request = body(cue);
    const response = await call(
      `/cuesheets/${cue.cuesheet.id}/proofread`,
      request,
    );
    expect(response.statusCode).toBe(200);
    const review = response.json() as CueProofreadResponse;
    expect(review.texts[0]).toMatchObject({
      itemId: item.id,
      fieldId: "title-field",
      text: "내일 뵈요. 3명",
    });
    expect(review.result.changes[0]?.after).toBe("내일 봬요. 3명");
    expect(review.usage).toEqual(usage);
    expect((await call(`/cuesheets/${cue.cuesheet.id}`)).json()).toEqual(cue);
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "success",
      result: review,
    });
    const log = (await call("/ai/executions")).json();
    expect(log.items[0]).toMatchObject({
      id: request.requestId,
      feature: "proofread",
      status: "success",
      usage,
    });
  });
  it("recovers a lost response without another provider call and keeps receipts private to their actor", async () => {
    const { cue } = await seedCue(),
      request = body(cue),
      url = `/cuesheets/${cue.cuesheet.id}/proofread`;
    const first = await call(url, request),
      second = await call(url, request);
    expect(second.json()).toEqual(first.json());
    expect(generate).toHaveBeenCalledTimes(1);
    expect(
      (
        await call(
          `/ai/executions/${request.requestId}`,
          undefined,
          "fixture-other-editor",
        )
      ).json().status,
    ).toBe("unknown");
    expect(
      (await call(url, { ...request, selection: "first" })).json().error.code,
    ).toBe("cue_ai_request_used");
  });
  it("checks permission, revision and request shape before contacting the provider", async () => {
    const { cue } = await seedCue(),
      request = body(cue),
      url = `/cuesheets/${cue.cuesheet.id}/proofread`;
    expect((await call(url, request, "fixture-viewer")).statusCode).toBe(403);
    expect(
      (await call("/ai/config", undefined, "fixture-viewer")).statusCode,
    ).toBe(403);
    expect(
      (await call(url, { ...request, expectedRevision: 999 })).statusCode,
    ).toBe(409);
    expect(
      (await call(url, { ...request, texts: [{ text: "위조한 문구" }] }))
        .statusCode,
    ).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });
  it("reports unconfigured AI accurately and keeps the cue unchanged", async () => {
    const other = createApi({ pool, authenticate: fixtureAuthentication }),
      { cue } = await seedCue();
    try {
      expect(
        (await call("/ai/config", undefined, "fixture-editor", other)).json()
          .enabled,
      ).toBe(false);
      const response = await call(
        `/cuesheets/${cue.cuesheet.id}/proofread`,
        body(cue),
        "fixture-editor",
        other,
      );
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("cue_ai_not_configured");
      expect((await call(`/cuesheets/${cue.cuesheet.id}`)).json()).toEqual(cue);
    } finally {
      await other.close();
    }
  });
  it("rejects factual changes, preserves consumed usage and refuses a paid retry of a failed request", async () => {
    const { cue } = await seedCue(),
      request = body(cue);
    generate.mockImplementationOnce(async (input, _signal, _max, report) => {
      report?.(usage);
      const bad = proposal(input);
      const change = bad.changes?.[0];
      if (!change) throw Error("fixture proofread proposal");
      change.after = "내일 봬요. 4명";
      return generated(bad);
    });
    const url = `/cuesheets/${cue.cuesheet.id}/proofread`,
      response = await call(url, request);
    expect(response.statusCode).toBe(502);
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "error",
      result: null,
    });
    expect((await call("/ai/executions")).json().items[0].usage).toEqual(usage);
    expect((await call(url, request)).statusCode).toBe(409);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("serializes provider calls across API instances and allows read-only receipt checks while pending", async () => {
    const { cue } = await seedCue(),
      request = body(cue);
    let release: (() => void) | undefined, entered: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    generate.mockImplementationOnce(async (input) => {
      entered?.();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return generated(proposal(input));
    });
    const first = call(`/cuesheets/${cue.cuesheet.id}/proofread`, request);
    await ready;
    const other = createApi({
      pool,
      authenticate: fixtureAuthentication,
      cueAi: gateway,
    });
    try {
      expect(
        (await call(`/ai/executions/${request.requestId}`)).json().status,
      ).toBe("pending");
      expect(
        (
          await call(
            `/cuesheets/${cue.cuesheet.id}/proofread`,
            body(cue),
            "fixture-editor",
            other,
          )
        ).statusCode,
      ).toBe(429);
      release?.();
      expect((await first).statusCode).toBe(200);
      expect(generate).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
      await other.close();
    }
  });
  it("recovers a committed request while a new provider request holds the actor budget", async () => {
    const { cue } = await seedCue();
    const url = `/cuesheets/${cue.cuesheet.id}/proofread`;
    const saved = body(cue);
    const first = await call(url, saved);
    expect(first.statusCode).toBe(200);
    let release = () => {},
      enter = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      enter = resolve;
    });
    generate.mockImplementationOnce(async (input) => {
      enter();
      await gate;
      return generated(proposal(input));
    });
    const pending = call(url, body(cue));
    try {
      await ready;
      const replay = await call(url, saved);
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toEqual(first.json());
      expect(generate).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await pending;
    }
  });
  it("fences a late provider result after lease loss while retaining consumed usage", async () => {
    const { cue } = await seedCue();
    const request = body(cue);
    let release = () => {},
      enter = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      enter = resolve;
    });
    generate.mockImplementationOnce(async (input, _signal, _max, report) => {
      enter();
      await gate;
      report?.(usage);
      return generated(proposal(input));
    });
    const pending = call(`/cuesheets/${cue.cuesheet.id}/proofread`, request);
    try {
      await ready;
      await pool.query(
        "UPDATE v2_authoring.workload_requests SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND workload_group='ai'",
        [fixture.workspaceId],
      );
      const response = await pending;
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("workload_unavailable");
      expect(
        (await call(`/ai/executions/${request.requestId}`)).json(),
      ).toEqual({ status: "error", result: null });
      release();
      await expect
        .poll(async () => (await call("/ai/executions")).json().items[0].usage)
        .toEqual(usage);
      expect(
        (await call(`/ai/executions/${request.requestId}`)).json(),
      ).toEqual({ status: "error", result: null });
    } finally {
      release();
      await pending;
    }
  });
  it("rechecks a revoked grant before exposing or saving the external result", async () => {
    const { cue } = await seedCue(),
      request = body(cue);
    generate.mockImplementationOnce(async (input) => {
      await pool.query(
        "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
        [fixture.workspaceId],
      );
      return generated(proposal(input));
    });
    expect(
      (await call(`/cuesheets/${cue.cuesheet.id}/proofread`, request))
        .statusCode,
    ).toBe(403);
    expect((await call(`/ai/executions/${request.requestId}`)).statusCode).toBe(
      403,
    );
    expect((await call(`/cuesheets/${cue.cuesheet.id}`)).json()).toEqual(cue);
    const stored = await pool.query(
      "SELECT status,result FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND request_id=$2",
      [fixture.workspaceId, request.requestId],
    );
    expect(stored.rows[0]).toEqual({ status: "error", result: null });
  });
  it("builds a validated draft from server-owned pinned templates and requires explicit creation", async () => {
    const { publication } = await seedCue(),
      request = {
        requestId: randomUUID(),
        modelId: "glm-openrouter",
        source: "내일 3명이 참석합니다.",
        brief: "자막",
        templates: [
          { kind: "native", id: publication.definition.id, revision: 1 },
        ],
      };
    const response = await call("/ai/cuesheets", request);
    expect(response.statusCode).toBe(200);
    expect(response.json().input.templates[0]).toMatchObject({
      id: "template-1",
      kind: "graphic",
      fields: [{ id: "title-field", label: "제목", maxLength: 10000 }],
    });
    expect(response.json().result.sections[0].items[0].sourceQuote).toBe(
      request.source,
    );
    expect(
      (
        await call("/ai/cuesheets", {
          ...request,
          requestId: randomUUID(),
          templates: [...request.templates, ...request.templates],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call("/ai/cuesheets", {
          ...request,
          requestId: randomUUID(),
          templates: [{ ...request.templates[0], revision: 999 }],
        })
      ).statusCode,
    ).toBe(422);
  });
  it("applies reviewed native text with field CAS, keeping coauthor input and rejecting changed structure", async () => {
    const { cue, item } = await seedCue(true),
      request = body(cue);
    const review = (
      await call(`/cuesheets/${cue.cuesheet.id}/proofread`, request)
    ).json() as CueProofreadResponse;
    const bodyToSave = proofreadSave(cue, review.texts, review.result.changes);
    if (!bodyToSave) throw Error("fixture proofread save command");
    const otherBody = textSave({
      base: cue,
      item,
      values: { "other-text": "다른 기자가 수정한 문구" },
    });
    if (!otherBody) throw Error("fixture coauthor text save command");
    const other = await app.inject({
      method: "PUT",
      url: `${fixture.base}/cuesheets/${cue.cuesheet.id}/items`,
      headers: {
        authorization: "Bearer fixture-other-editor",
        "idempotency-key": randomUUID(),
      },
      payload: otherBody,
    });
    expect(other.statusCode).toBe(200);
    const response = await app.inject({
      method: "PUT",
      url: `${fixture.base}/cuesheets/${cue.cuesheet.id}/items`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: bodyToSave,
    });
    expect(response.statusCode).toBe(200);
    const saved = response.json() as CuesheetRecord,
      updated = saved.items.find((entry) => entry.id === item.id);
    expect(
      updated &&
        isCuesheetGraphic(updated) &&
        updated.data.values["title-field"],
    ).toBe("내일 봬요. 3명");
    expect(
      updated &&
        isCuesheetGraphic(updated) &&
        updated.data.values["other-text"],
    ).toBe("다른 기자가 수정한 문구");
    const retry = await app.inject({
      method: "PUT",
      url: `${fixture.base}/cuesheets/${cue.cuesheet.id}/items`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: bodyToSave,
    });
    expect(retry.statusCode).toBe(409);
  });
  it("keeps a stale cancellation terminal when the provider finishes later and retains consumed usage", async () => {
    const { cue } = await seedCue(),
      request = body(cue);
    generate.mockImplementationOnce(async (input) => {
      await pool.query(
        "UPDATE v2_authoring.cuesheet_ai_executions SET started_at=now()-interval '3 minutes' WHERE workspace_id=$1 AND request_id=$2",
        [fixture.workspaceId, request.requestId],
      );
      expect(
        (await call(`/ai/executions/${request.requestId}`)).json(),
      ).toEqual({ status: "cancelled", result: null });
      return generated(proposal(input));
    });
    const response = await call(
      `/cuesheets/${cue.cuesheet.id}/proofread`,
      request,
    );
    expect(response.statusCode).toBe(408);
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "cancelled",
      result: null,
    });
    expect((await call("/ai/executions")).json().items[0]).toMatchObject({
      status: "cancelled",
      usage,
    });
    expect(
      (await call(`/cuesheets/${cue.cuesheet.id}/proofread`, request))
        .statusCode,
    ).toBe(409);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it.each([
    "request",
    "model",
    "hash",
    "usage",
    "mapping",
    "facts",
    "revision",
    "terminal",
  ])(
    "rejects damaged %s in stored results and replay without calling the provider",
    async (damage) => {
      const { cue } = await seedCue(),
        request = body(cue),
        url = `/cuesheets/${cue.cuesheet.id}/proofread`;
      expect((await call(url, request)).statusCode).toBe(200);
      const stored = await pool.query(
        "SELECT result FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND request_id=$2",
        [fixture.workspaceId, request.requestId],
      );
      const envelope = stored.rows[0].result;
      if (damage === "request")
        envelope.response.input.requestId = "other-request";
      if (damage === "model") envelope.response.input.modelId = "other-model";
      if (damage === "hash") envelope.request.id = "other-cue";
      if (damage === "usage") envelope.response.usage.costUsd = 999;
      if (damage === "mapping")
        envelope.response.texts[0].itemId = "other-item";
      if (damage === "facts")
        envelope.response.result.changes[0].after = "내일 봬요. 4명";
      if (damage === "revision") envelope.response.baseRevision += 1;
      await pool.query(
        "UPDATE v2_authoring.cuesheet_ai_executions SET result=$3::jsonb WHERE workspace_id=$1 AND request_id=$2",
        [fixture.workspaceId, request.requestId, JSON.stringify(envelope)],
      );
      if (damage === "terminal")
        await pool.query(
          "UPDATE v2_authoring.cuesheet_ai_executions SET status='cancelled' WHERE workspace_id=$1 AND request_id=$2",
          [fixture.workspaceId, request.requestId],
        );
      for (const response of [
        await call(`/ai/executions/${request.requestId}`),
        await call(url, request),
      ]) {
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
      expect(generate).toHaveBeenCalledTimes(1);
    },
  );
  it("reads historical raw results with domain validation, and rejects malformed history metadata", async () => {
    const { cue } = await seedCue(),
      request = body(cue),
      url = `/cuesheets/${cue.cuesheet.id}/proofread`;
    const response = await call(url, request);
    await pool.query(
      "UPDATE v2_authoring.cuesheet_ai_executions SET result=result->'response' WHERE workspace_id=$1 AND request_id=$2",
      [fixture.workspaceId, request.requestId],
    );
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "success",
      result: response.json(),
    });
    expect((await call(url, request)).json()).toEqual(response.json());
    await pool.query(
      'UPDATE v2_authoring.cuesheet_ai_executions SET usage=\'{"inputTokens":-1,"outputTokens":0,"costUsd":null}\'::jsonb WHERE workspace_id=$1 AND request_id=$2',
      [fixture.workspaceId, request.requestId],
    );
    expect((await call("/ai/executions")).statusCode).toBe(503);
    expect((await call(`/ai/executions/${request.requestId}`)).statusCode).toBe(
      503,
    );
  });
  it("binds a stored draft to its original source and fixed template references", async () => {
    const { publication } = await seedCue();
    const request = {
      requestId: randomUUID(),
      modelId: "glm-openrouter",
      source: "내일 3명이 참석합니다.",
      brief: "자막",
      templates: [
        { kind: "native", id: publication.definition.id, revision: 1 },
      ],
    };
    const response = await call("/ai/cuesheets", request);
    expect(response.statusCode).toBe(200);
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "success",
      result: response.json(),
    });
    expect((await call("/ai/cuesheets", request)).json()).toEqual(
      response.json(),
    );
    await pool.query(
      "UPDATE v2_authoring.cuesheet_ai_executions SET result=jsonb_set(result,'{response,templates,0,revision}','2') WHERE workspace_id=$1 AND request_id=$2",
      [fixture.workspaceId, request.requestId],
    );
    expect((await call(`/ai/executions/${request.requestId}`)).statusCode).toBe(
      503,
    );
    expect((await call("/ai/cuesheets", request)).statusCode).toBe(503);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("recovers the original proposal after explicit application changes the cue revision", async () => {
    const { cue } = await seedCue(),
      request = body(cue),
      url = `/cuesheets/${cue.cuesheet.id}/proofread`;
    const response = await call(url, request),
      review = response.json() as CueProofreadResponse;
    const saved = await app.inject({
      method: "PUT",
      url: `${fixture.base}/cuesheets/${cue.cuesheet.id}/items`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: proofreadSave(cue, review.texts, review.result.changes),
    });
    expect(saved.statusCode).toBe(200);
    expect((await call(url, request)).statusCode).toBe(409);
    expect((await call(`/ai/executions/${request.requestId}`)).json()).toEqual({
      status: "success",
      result: review,
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("rejects a damaged pinned publication read without changing append-only storage", async () => {
    const { cue } = await seedCue();
    const proxy = new Proxy(pool, {
      get(target, name) {
        if (name === "connect")
          return async () => {
            const client = await target.connect();
            return new Proxy(client, {
              get(connection, property) {
                if (property === "query")
                  return async (sql: string, parameters?: unknown[]) => {
                    const result = await connection.query(sql, parameters);
                    if (
                      sql.startsWith(
                        "SELECT document FROM v2_authoring.publications ",
                      )
                    )
                      for (const row of result.rows)
                        row.document.workspaceId = "wrong-workspace";
                    return result;
                  };
                const value = Reflect.get(connection, property, connection);
                return typeof value === "function"
                  ? value.bind(connection)
                  : value;
              },
            });
          };
        const value = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const reader = createApi({
      pool: proxy,
      authenticate: fixtureAuthentication,
      cueAi: gateway,
    });
    try {
      const response = await call(
        `/cuesheets/${cue.cuesheet.id}/proofread`,
        body(cue),
        "fixture-editor",
        reader,
      );
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
      expect(generate).not.toHaveBeenCalled();
    } finally {
      await reader.close();
    }
  });
});
