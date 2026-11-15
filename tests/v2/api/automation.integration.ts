import { randomUUID } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
  type AlertReference,
  type automationRecipeSchema,
  automationRunSchema,
  capturePlayoutProjectSourceSeed,
  playoutProjectSchema,
  playoutWaitingEntrySchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { AutomationStore } from "../../../apps/api/src/automation";
import { AutomationApprovalWorker } from "../../../apps/api/src/automation-approval-worker";
import { AutomationEventProjectStore } from "../../../apps/api/src/automation-event-project";
import { AutomationJobWorker } from "../../../apps/api/src/automation-job-worker";
import { AutomationOutputWorker } from "../../../apps/api/src/automation-output-worker";
import { CuesheetStore } from "../../../apps/api/src/cuesheets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { PlayoutProjectStore } from "../../../apps/api/src/playout-projects";
import { PlayoutSessionStore } from "../../../apps/api/src/playout-sessions";
import { PlayoutUrgentStore } from "../../../apps/api/src/playout-urgent";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { createWebCgMcp } from "../../../apps/mcp/src/server";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  checkAutomationWire,
  writeAutomationWireCoverage,
} from "../fixtures/automation-wire-contract";
import { mcpData } from "../fixtures/mcp-result";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let recipeValue: ReturnType<typeof automationRecipeSchema.parse>["value"];
const req = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(payload ? { payload } : {}),
  });
  checkAutomationWire(method, fixture.base + path, response);
  return response;
};
const scope = () => ({ workspaceId: fixture.workspaceId, actorId: "editor" });
const newRun = (id: string = randomUUID()) => ({
  id,
  recipe: { id: "recipe", revision: 1 },
  title: "첫 사건",
  inputs: { headline: "첫 입력" },
  target: {
    kind: "new-round",
    roundId: "round",
    cuesheetId: "cue",
    projectId: "project",
    title: "시험 회차",
    airDate: null,
    programId: null,
  },
});
const existingRun = (id: string = randomUUID()) => ({
  ...newRun(id),
  title: "두 번째 사건",
  inputs: { headline: "두 번째 입력" },
  target: { kind: "existing-round", roundId: "round" },
});
async function start(
  body: Omit<
    ReturnType<typeof newRun> | ReturnType<typeof existingRun>,
    "inputs"
  > & {
    inputs: Record<string, string>;
    alert?: AlertReference;
    alertAction?: "withdraw";
  } = newRun(),
) {
  const r = await req("POST", "/automation/runs", body);
  expect(r.statusCode, r.body).toBe(200);
  return automationRunSchema.parse(r.json());
}
async function resume(id: string) {
  const r = await req("POST", `/automation/runs/${id}/resume`, {});
  expect(r.statusCode, r.body).toBe(200);
  return automationRunSchema.parse(r.json());
}
async function prepared(
  body: Omit<
    ReturnType<typeof newRun> | ReturnType<typeof existingRun>,
    "inputs"
  > & {
    inputs: Record<string, string>;
    alert?: AlertReference;
    alertAction?: "withdraw";
  } = newRun(),
) {
  let r = await start(body);
  r = await resume(r.id);
  expect(r.status).toBe("pending");
  r = await resume(r.id);
  expect(r.status, JSON.stringify(r)).toBe("prepared");
  return r;
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
  const document = createHtmlDocument();
  document.fields = [
    { id: "headline-field", key: "headline", label: "제목", type: "text" },
  ];
  document.values = { headline: "기본" };
  document.steps = [{ id: "intro", label: "시작" }];
  document.html = "<p>기본</p>";
  document.js = "";
  const created = await req("POST", "/catalog/html", {
    id: "html",
    scope: "workspace",
    value: {
      kind: "html",
      title: "검토한 그래픽",
      description: "",
      width: document.layout.grid.width,
      height: document.layout.grid.height,
      html: document.html,
      document,
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const published = await req("POST", "/catalog/html/html/publications", {
    expectedRevision: 1,
    programId: null,
  });
  expect(published.statusCode, published.body).toBe(200);
  recipeValue = {
    title: "반복 설정",
    publication: { id: "html", revision: 1 },
    bindings: [{ input: "headline", fieldId: "headline-field" }],
    htmlStep: "intro",
    outlet: "1TV",
    layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
  };
  const saved = await req("POST", "/automation/recipes", {
    id: "recipe",
    expectedRevision: 0,
    value: recipeValue,
  });
  expect(saved.statusCode, saved.body).toBe(200);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  writeAutomationWireCoverage("automation");
  await app.close();
  await pool.end();
});

it("reuses a round and immutable publication for a second input, preserving Studio edits and never creating an output session", async () => {
  const first = await prepared();
  const cue = (await req("GET", "/cuesheets/cue")).json();
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: cue.cuesheet.revision,
        title: "사람이 바꾼 제목",
        airDate: null,
        items: cue.items,
      })
    ).statusCode,
  ).toBe(200);
  const second = await prepared(existingRun());
  expect(second.projectId).toBe(first.projectId);
  expect(second.cuesheetId).toBe(first.cuesheetId);
  expect(second.steps[1]?.result).toMatchObject({ placement: "placed" });
  const saved = (await req("GET", "/cuesheets/cue")).json();
  expect(saved.cuesheet.title).toBe("사람이 바꾼 제목");
  expect(
    saved.items
      .filter((i: { kind: string }) => i.kind === "html")
      .map((i: { htmlInputs: object }) => i.htmlInputs),
  ).toEqual([
    { "headline-field": "첫 입력" },
    { "headline-field": "두 번째 입력" },
  ]);
  const project = (await req("GET", "/playout-projects/project")).json()
    .project;
  expect(project.status).toBe("preparing");
  expect(project.sequences[0].blocks).toHaveLength(2);
  const count = await pool.query(
    "SELECT count(*) FROM v2_authoring.playout_preparations WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(count.rows[0].count).toBe("1");
  const outputs = await pool.query(
    "SELECT count(*) FROM v2_authoring.playout_sessions WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(outputs.rows[0].count).toBe("0");
  expect(await resume(second.id)).toEqual(second);
});
it("pins recipe revisions, detects conflicting writes and rejects unknown or invalid input fields before effects", async () => {
  const key = randomUUID(),
    body = {
      id: "recipe",
      expectedRevision: 1,
      value: { ...recipeValue, title: "새 설정" },
    };
  const saved = await req("POST", "/automation/recipes", body, "editor", key);
  expect(saved.statusCode).toBe(200);
  expect(
    (await req("POST", "/automation/recipes", body, "editor", key)).json(),
  ).toEqual(saved.json());
  expect(
    (
      await req(
        "POST",
        "/automation/recipes",
        { ...body, value: recipeValue },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await req("GET", "/automation/recipes/recipe?revision=1")).json().value
      .title,
  ).toBe("반복 설정");
  expect(
    (
      await req("POST", "/automation/runs", {
        ...newRun(),
        inputs: { unknown: "값" },
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await req("POST", "/automation/runs", {
        ...newRun(),
        inputs: { headline: 3 },
      })
    ).statusCode,
  ).toBe(422);
  const run = await start();
  expect(run.recipe.revision).toBe(1);
  expect(
    (
      await req("POST", "/automation/runs", {
        ...newRun(run.id),
        inputs: { headline: "변경" },
      })
    ).statusCode,
  ).toBe(409);
});
it("recovers committed effects after a lost result using the same keys in a fresh service instance", async () => {
  const run = await start();
  const original = CuesheetStore.prototype.create;
  vi.spyOn(CuesheetStore.prototype, "create").mockImplementationOnce(
    async function (this: CuesheetStore, ...args) {
      await original.apply(this, args);
      throw Error("lost connection private-token");
    },
  );
  const failed = await resume(run.id);
  expect(failed.status).toBe("needs_attention");
  expect(failed.error).toBe("outcome_unknown");
  const fresh = new AutomationStore(pool);
  const next = await fresh.resume(scope(), run.id);
  expect(next.steps[0]?.status).toBe("committed");
  expect(next.steps[0]?.operationKey).toBe(run.steps[0]?.operationKey);
  expect((await fresh.resume(scope(), run.id)).status).toBe("prepared");
  const count = await pool.query(
    "SELECT count(*) FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.create'",
    [fixture.workspaceId],
  );
  expect(count.rows[0].count).toBe("1");
});
it("recovers project commit before the run journal acknowledges it", async () => {
  let run = await start();
  run = await resume(run.id);
  const original = PlayoutProjectStore.prototype.create;
  vi.spyOn(PlayoutProjectStore.prototype, "create").mockImplementationOnce(
    async function (this: PlayoutProjectStore, ...args) {
      await original.apply(this, args);
      throw Error("response loss");
    },
  );
  expect((await resume(run.id)).status).toBe("needs_attention");
  expect((await new AutomationStore(pool).resume(scope(), run.id)).status).toBe(
    "prepared",
  );
  expect(
    (await req("GET", "/playout-projects/project")).json().project.revision,
  ).toBe(1);
});
it("serializes a round, rejects concurrent claims, and reclaims expired work after a process stops", async () => {
  const run = await start();
  expect(
    (await req("POST", "/automation/runs", existingRun())).statusCode,
  ).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.automation_runs SET attempt='dead-process',lease_until=now()+interval '90 seconds' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, run.id],
  );
  expect(
    (await req("POST", `/automation/runs/${run.id}/resume`, {})).json().error
      .code,
  ).toBe("automation_busy");
  await pool.query(
    "UPDATE v2_authoring.automation_runs SET lease_until=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, run.id],
  );
  expect((await resume(run.id)).steps[0]?.status).toBe("committed");
  expect((await resume(run.id)).status).toBe("prepared");
});
it("restricts journals to their actor and checks current permissions before every resume", async () => {
  const run = await start();
  expect(
    (await req("GET", `/automation/runs/${run.id}`, undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await req(
        "GET",
        "/automation/recipes/recipe?revision=1",
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (await req("GET", "/automation/runs", undefined, "other-editor")).json()
      .items,
  ).toEqual([]);
  expect(
    (await req("POST", "/automation/runs", newRun(), "viewer")).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    (await req("POST", `/automation/runs/${run.id}/resume`, {})).statusCode,
  ).toBe(403);
  expect((await req("GET", `/automation/runs/${run.id}`)).statusCode).toBe(200);
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(404);
});
it("retains a changed input source for human attention instead of silently substituting manual edits", async () => {
  const run = await start();
  await resume(run.id);
  const cue = (await req("GET", "/cuesheets/cue")).json();
  cue.items.find((i: { id: string }) => i.id === run.itemId).htmlInputs = {
    "headline-field": "수동 정정",
  };
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: cue.cuesheet.revision,
        title: cue.cuesheet.title,
        airDate: null,
        items: cue.items,
      })
    ).statusCode,
  ).toBe(200);
  const result = await resume(run.id);
  expect(result.status).toBe("needs_attention");
  expect(result.error).toBe("revision_conflict");
  expect((await req("GET", "/playout-projects/project")).statusCode).toBe(404);
});
it("paginates persistent recipes and runs after reconnecting", async () => {
  const first = await prepared(newRun("a-run"));
  await prepared(existingRun("b-run"));
  const page = (await req("GET", "/automation/runs?limit=1")).json();
  expect(page.items[0].id).toBe(first.id);
  expect(page.nextCursor).toBe(first.id);
  const next = (
    await req("GET", `/automation/runs?limit=1&after=${page.nextCursor}`)
  ).json();
  expect(next.items[0].id).toBe("b-run");
  expect(next.nextCursor).toBeNull();
});
it("supports SDK MCP discovery, write response loss, reconnect and full two-input preparation", async () => {
  let lose = true;
  const api = new WebCgApi(
    {
      apiOrigin: "https://fixture.test",
      credentialFile: "/unused",
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: false,
    },
    async (input, init) => {
      const url = new URL(String(input));
      const response = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST",
        url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.body ? { payload: JSON.parse(String(init.body)) } : {}),
      });
      if (
        lose &&
        url.pathname.endsWith("/automation/runs") &&
        init?.method === "POST"
      ) {
        lose = false;
        throw Error("lost secret-token");
      }
      return new Response(response.body, { status: response.statusCode });
    },
    async () => ({
      version: 1,
      apiOrigin: "https://fixture.test",
      actorId: "editor",
      accessToken: "fixture-editor",
      expiresAt: Date.now() + 60000,
    }),
  );
  const client = new Client({ name: "automation-integration", version: "1" }),
    server = createWebCgMcp(api);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  try {
    const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
    expect(new Set(toolNames).size).toBe(toolNames.length);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "webcg_start_automation_run",
        "webcg_get_automation_run",
      ]),
    );
    const call = (name: string, args: object) =>
      client.callTool({
        name,
        arguments: { workspaceId: fixture.workspaceId, ...args },
      });
    const body = newRun();
    const lost = await call("webcg_start_automation_run", body);
    expect(lost.isError).toBe(true);
    expect(JSON.stringify(lost)).toContain("automation_outcome_unknown");
    expect(JSON.stringify(lost)).not.toContain("secret-token");
    const run = automationRunSchema.parse(
      mcpData(await call("webcg_get_automation_run", { id: body.id })),
    );
    expect(run.status).toBe("pending");
    for (let i = 0; i < 2; i++)
      expect(
        (await call("webcg_resume_automation_run", { id: body.id })).isError,
      ).toBeUndefined();
    const second = existingRun();
    expect(
      (await call("webcg_start_automation_run", second)).isError,
    ).toBeUndefined();
    for (let i = 0; i < 2; i++)
      expect(
        (await call("webcg_resume_automation_run", { id: second.id })).isError,
      ).toBeUndefined();
    const result = automationRunSchema.parse(
      mcpData(await call("webcg_get_automation_run", { id: second.id })),
    );
    expect(result.status).toBe("prepared");
    expect(result.projectId).toBe(run.projectId);
  } finally {
    await client.close();
    await server.close();
  }
});

it("fences an old claimant inside the business transaction after a new process reclaims its lease", async () => {
  const run = await start();
  let entered!: () => void, release!: () => void;
  const enteredPromise = new Promise<void>((r) => {
    entered = r;
  });
  const released = new Promise<void>((r) => {
    release = r;
  });
  const original = CuesheetStore.prototype.create;
  vi.spyOn(CuesheetStore.prototype, "create").mockImplementationOnce(
    async function (this: CuesheetStore, ...args) {
      entered();
      await released;
      return original.apply(this, args);
    },
  );
  const old = req("POST", `/automation/runs/${run.id}/resume`, {}).then(
    (r) => r,
  );
  await enteredPromise;
  try {
    await pool.query(
      "UPDATE v2_authoring.automation_runs SET lease_until=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, run.id],
    );
    const current = await new AutomationStore(pool).resume(scope(), run.id);
    expect(current.steps[0]?.status).toBe("committed");
  } finally {
    release();
  }
  expect((await old).json().error.code).toBe("automation_fenced");
  expect((await resume(run.id)).status).toBe("prepared");
  const receipts = await pool.query(
    "SELECT count(*) FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.create'",
    [fixture.workspaceId],
  );
  expect(receipts.rows[0].count).toBe("1");
});
it("explicitly replans uncommitted stale preparation while preserving the input and earlier operation key", async () => {
  const run = await start();
  await resume(run.id);
  const original = PlayoutProjectStore.prototype.create;
  vi.spyOn(PlayoutProjectStore.prototype, "create").mockImplementationOnce(
    async function (this: PlayoutProjectStore, ...args) {
      const cue = (await req("GET", "/cuesheets/cue")).json();
      const changed = await req("PUT", "/cuesheets/cue", {
        expectedRevision: cue.cuesheet.revision,
        title: "변경된 회차 제목",
        airDate: null,
        items: cue.items,
      });
      expect(changed.statusCode).toBe(200);
      return original.apply(this, args);
    },
  );
  expect((await resume(run.id)).error).toBe("revision_conflict");
  const replanned = await req("POST", `/automation/runs/${run.id}/resume`, {
    replan: true,
  });
  expect(replanned.statusCode, replanned.body).toBe(200);
  const result = automationRunSchema.parse(replanned.json());
  expect(result.status).toBe("prepared");
  expect(result.inputs).toEqual(run.inputs);
  expect(result.steps[1]?.previousKeys).toEqual([run.steps[1]?.operationKey]);
  expect(result.steps[1]?.operationKey).not.toBe(run.steps[1]?.operationKey);
});
it("does not replan a committed step whose response was lost", async () => {
  const run = await start();
  await resume(run.id);
  const original = PlayoutProjectStore.prototype.create;
  vi.spyOn(PlayoutProjectStore.prototype, "create").mockImplementationOnce(
    async function (this: PlayoutProjectStore, ...args) {
      await original.apply(this, args);
      throw Error("lost");
    },
  );
  expect((await resume(run.id)).error).toBe("outcome_unknown");
  const recovered = await req("POST", `/automation/runs/${run.id}/resume`, {
    replan: true,
  });
  expect(recovered.json().status).toBe("prepared");
  expect(recovered.json().steps[1].previousKeys).toEqual([]);
  expect(recovered.json().steps[1].operationKey).toBe(
    run.steps[1]?.operationKey,
  );
});

it("recovers a second-input project append after commit without duplicating its entry", async () => {
  await prepared();
  const run = await start(existingRun());
  await resume(run.id);
  const original = PlayoutUrgentStore.prototype.add;
  vi.spyOn(PlayoutUrgentStore.prototype, "add").mockImplementationOnce(
    async function (this: PlayoutUrgentStore, ...args) {
      await original.apply(this, args);
      throw Error("lost append result");
    },
  );
  const failed = await resume(run.id);
  expect(failed.error).toBe("outcome_unknown");
  const recovered = await new AutomationStore(pool).resume(scope(), run.id);
  expect(recovered.status).toBe("prepared");
  expect(recovered.steps[1]?.operationKey).toBe(run.steps[1]?.operationKey);
  const project = (await req("GET", "/playout-projects/project")).json()
    .project;
  expect(project.sequences[0].blocks).toHaveLength(2);
  expect(
    project.sequences[0].blocks.filter(
      (block: { id: string }) =>
        block.id === recovered.steps[1]?.result?.entryId,
    ),
  ).toHaveLength(1);
});

async function rehearsalConnection(runId: string, allowed = true) {
  let lose = false;
  const api = new WebCgApi(
    {
      apiOrigin: "https://fixture.test",
      credentialFile: "/unused",
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: false,
      rehearsalProjects: allowed
        ? [{ workspaceId: fixture.workspaceId, projectId: "project" }]
        : [],
    },
    async (input, init) => {
      const url = new URL(String(input));
      const response = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST",
        url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.body ? { payload: JSON.parse(String(init.body)) } : {}),
      });
      if (
        lose &&
        url.pathname.endsWith("/commands") &&
        init?.method === "POST"
      ) {
        lose = false;
        throw Error("lost private-output-token");
      }
      return new Response(response.body, { status: response.statusCode });
    },
    async () => ({
      version: 1,
      apiOrigin: "https://fixture.test",
      actorId: "editor",
      accessToken: "fixture-editor",
      expiresAt: Date.now() + 60000,
    }),
  );
  const client = new Client({ name: "rehearsal-integration", version: "1" }),
    server = createWebCgMcp(api);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  const raw = (name: string, args: object = {}) =>
    client.callTool({
      name,
      arguments: { workspaceId: fixture.workspaceId, runId, ...args },
    });
  return {
    raw,
    lose: () => {
      lose = true;
    },
    call: async (name: string, args: object = {}) => {
      const result = await raw(name, args);
      expect(result.isError, JSON.stringify(result)).toBeUndefined();
      return mcpData(result);
    },
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
async function qualifyRehearsal() {
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
}
it("persists rehearsal references atomically, recovers a lost command response and fences commands after manual transfer", async () => {
  const run = await prepared();
  await qualifyRehearsal();
  const c = await rehearsalConnection(run.id);
  try {
    const context = await c.call("webcg_get_rehearsal_context");
    const project = context.project as {
      revision: number;
      sequences: { id: string; blocks: { id: string; startGu: number }[] }[];
    };
    const open = await c.call("webcg_open_rehearsal", {
      operationKey: randomUUID(),
      request: { expectedRevision: project.revision, profile: "hd" },
    });
    const sessionId = (open.operation as { sessionId: string }).sessionId,
      path = `/playout-projects/project/sessions/${sessionId}`;
    const joined = await c.call("webcg_rehearsal_lease", {
      sessionId,
      operationKey: randomUUID(),
      request: { kind: "join", controllerId: "mcp-controller" },
    });
    const basis = joined.session as {
      lease: { epoch: number };
      progress: number;
      observedHash: string;
    };
    const seq = project.sequences[0];
    if (!seq) throw Error("fixture sequence missing");
    await c.call("webcg_arm_rehearsal_sequence", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        controllerId: "mcp-controller",
        epoch: basis.lease.epoch,
        expectedProgress: basis.progress,
        expectedRevision: project.revision,
        sequenceId: seq.id,
      },
    });
    const prep = await c.call("webcg_prepare_rehearsal_output", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        expectedRevision: project.revision,
        sequenceId: seq.id,
        positionGu: seq.blocks[0]?.startGu,
        profile: "hd",
      },
    });
    const p = prep.preparation as { id: string; digest: string };
    const bootstrap = await req("POST", `${path}/renderer-bootstrap`, {
      controllerId: "mcp-controller",
      epoch: basis.lease.epoch,
    });
    expect(bootstrap.statusCode, bootstrap.body).toBe(200);
    const bootId = randomUUID();
    const redeemed = await app.inject({
      method: "POST",
      url: "/api/v2/playout-renderer/redeem",
      payload: { bootstrapToken: bootstrap.json().bootstrapToken, bootId },
    });
    expect(redeemed.statusCode, redeemed.body).toBe(200);
    const token = redeemed.json().rendererToken;
    const generation = redeemed.json().session.renderer.generation;
    const report = (route: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `/api/v2/playout-renderer/${route}`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
    expect(
      (
        await report("applied", {
          kind: "restore",
          bootId,
          generation,
          sequence: basis.progress,
          snapshotHash: basis.observedHash,
        })
      ).statusCode,
    ).toBe(200);
    const commandKey = randomUUID();
    const commandBody = {
      controllerId: "mcp-controller",
      epoch: basis.lease.epoch,
      expectedProgress: basis.progress,
      expectedObservedHash: basis.observedHash,
      expectedProjectRevision: project.revision,
      expiresAtMs: Date.now() + 20000,
      command: { kind: "position", preparationId: p.id, digest: p.digest },
    };
    c.lose();
    const lost = await c.raw("webcg_execute_rehearsal", {
      sessionId,
      operationKey: commandKey,
      request: commandBody,
    });
    expect(lost.isError).toBe(true);
    expect(JSON.stringify(lost)).toContain("rehearsal_outcome_unknown");
    expect(JSON.stringify(lost)).not.toContain("private-output-token");
    const resultArgs = {
      action: "playout.session.execute",
      operationKey: commandKey,
    };
    const accepted = await c.call("webcg_get_rehearsal_result", resultArgs);
    const command = accepted.command as {
      id: string;
      sequence: number;
      snapshotHash: string;
      status: string;
    };
    expect(command.status).toBe("accepted");
    const replay = await c.call("webcg_execute_rehearsal", {
      sessionId,
      operationKey: commandKey,
      request: commandBody,
    });
    expect((replay.command as { id: string }).id).toBe(command.id);
    const receipt = {
      bootId,
      generation,
      commandId: command.id,
      sequence: command.sequence,
      snapshotHash: command.snapshotHash,
    };
    expect((await report("ready", receipt)).statusCode).toBe(200);
    expect(
      (await report("applied", { kind: "command", ...receipt })).statusCode,
    ).toBe(200);
    expect(
      (await c.call("webcg_get_rehearsal_result", resultArgs)).command,
    ).toMatchObject({ status: "applied", id: command.id });
    const history = await c.call("webcg_list_rehearsal_commands", {
      sessionId,
    });
    expect(history.commands).toHaveLength(1);
    expect(
      (
        await req(
          "POST",
          `${path}/lease`,
          { kind: "join", controllerId: "manual-controller" },
          "other-editor",
        )
      ).statusCode,
    ).toBe(200);
    await c.call("webcg_rehearsal_lease", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        kind: "transfer",
        controllerId: "mcp-controller",
        expectedEpoch: basis.lease.epoch,
        targetControllerId: "manual-controller",
      },
    });
    const fenced = await c.raw("webcg_execute_rehearsal", {
      sessionId,
      operationKey: randomUUID(),
      request: { ...commandBody, command: { kind: "cut" } },
    });
    expect(fenced.isError).toBe(true);
    expect(JSON.stringify(fenced)).toContain("playout_lease_fenced");
    const records = (
      await req(
        "GET",
        `/automation/runs/${run.id}/rehearsal-operations?limit=25`,
      )
    ).json();
    expect(records.items).toHaveLength(6);
    expect(
      records.items.filter(
        (o: { commandId: string }) => o.commandId === command.id,
      ),
    ).toHaveLength(1);
  } finally {
    await c.close();
  }
});
it("requires an operator-configured project and server qualification; API rejects a foreign/unprepared run even without MCP", async () => {
  const run = await prepared();
  const denied = await rehearsalConnection(run.id, false);
  try {
    const r = await denied.raw("webcg_get_rehearsal_context");
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).toContain("rehearsal_project_not_allowed");
  } finally {
    await denied.close();
  }
  const c = await rehearsalConnection(run.id);
  try {
    const r = await c.raw("webcg_open_rehearsal", {
      operationKey: randomUUID(),
      request: { expectedRevision: 1, profile: "hd" },
    });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).toContain("forbidden");
    await qualifyRehearsal();
    expect(
      (
        await req(
          "POST",
          "/playout-projects/project/sessions",
          { expectedRevision: 1, profile: "hd", automationRunId: run.id },
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    const pending = await start({
      ...newRun(),
      target: {
        ...newRun().target,
        roundId: "other-round",
        cuesheetId: "other-cue",
        projectId: "other-project",
      },
    });
    expect(
      (
        await req("POST", "/playout-projects/project/sessions", {
          expectedRevision: 1,
          profile: "hd",
          automationRunId: pending.id,
        })
      ).statusCode,
    ).toBe(409);
    const unknown = await c.call("webcg_get_rehearsal_result", {
      action: "playout.session.execute",
      operationKey: randomUUID(),
    });
    expect(unknown.status).toBe("unknown");
    expect(
      (
        await req(
          "GET",
          `/automation/runs/${run.id}/rehearsal-operations`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
  } finally {
    await c.close();
  }
});
it("pages equal request keys across different rehearsal actions without skipping a receipt", async () => {
  const run = await prepared();
  await qualifyRehearsal();
  const key = randomUUID();
  const opened = await req(
    "POST",
    "/playout-projects/project/sessions",
    { expectedRevision: 1, profile: "hd", automationRunId: run.id },
    "editor",
    key,
  );
  expect(opened.statusCode).toBe(201);
  const sid = opened.json().session.identity.sessionId;
  expect(
    (
      await req(
        "POST",
        `/playout-projects/project/sessions/${sid}/lease`,
        {
          kind: "join",
          controllerId: "mcp-controller",
          automationRunId: run.id,
        },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(200);
  const path = `/automation/runs/${run.id}/rehearsal-operations`;
  const first = (await req("GET", `${path}?limit=1`)).json();
  expect(first.items).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const second = (
    await req(
      "GET",
      `${path}?limit=1&after=${encodeURIComponent(first.nextCursor)}`,
    )
  ).json();
  expect(second.items).toHaveLength(1);
  expect(second.items[0].action).not.toBe(first.items[0].action);
  expect(second.nextCursor).toBeNull();
});

const alertMessage = (
  version = 1,
  kind: "initial" | "correction" | "cancel" = "initial",
) => ({
  source: "fixture-provider",
  eventId: "alert-event",
  messageId: `alert-${version}`,
  version,
  kind,
  referencesVersion: kind === "initial" ? null : version - 1,
  issuedAt: new Date(Date.now() - 2000).toISOString(),
  effectiveAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  mode: "test",
  regions: ["서울"],
  title: "첫 사건",
  inputs: { headline: "첫 입력" },
  raw: `원문 ${version}`,
});
const alertRef = {
  source: "fixture-provider",
  eventId: "alert-event",
  version: 1,
};
async function saveAlert(
  body: Omit<ReturnType<typeof alertMessage>, "inputs"> & {
    inputs: Record<string, string>;
  } = alertMessage(),
) {
  const r = await req("POST", "/automation/alerts", body);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
it("pins exact immutable alert inputs and rejects altered values or inactive snapshots", async () => {
  await saveAlert();
  const body = { ...newRun(), alert: alertRef };
  for (const altered of [
    { ...body, inputs: { headline: "바뀐 입력" } },
    { ...body, title: "바뀐 제목" },
  ])
    expect((await req("POST", "/automation/runs", altered)).statusCode).toBe(
      409,
    );
  const run = await start(body);
  expect(run.alert).toEqual(alertRef);
  const replay = await start(body);
  expect(replay.id).toBe(run.id);
  await saveAlert(alertMessage(2, "cancel"));
  const r = await req("POST", "/automation/runs", {
    ...newRun(),
    alert: alertRef,
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().error.code).toBe("automation_alert_inactive");
});
it("a cancel before the first preparation effect supersedes the run and releases the round", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  await saveAlert(alertMessage(2, "cancel"));
  const result = await resume(first.id);
  expect(result).toMatchObject({
    status: "superseded",
    error: "automation_alert_inactive",
  });
  expect(result.steps.every((s) => s.status === "pending")).toBe(true);
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(404);
  const round = await pool.query(
    "SELECT active_run_id FROM v2_authoring.automation_rounds WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(round.rows[0].active_run_id).toBeNull();
});
it("a correction between steps preserves committed work and fences further effects", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  await resume(first.id);
  const before = (await req("GET", "/cuesheets/cue")).json();
  await saveAlert({
    ...alertMessage(2, "correction"),
    inputs: { headline: "정정 입력" },
  });
  const result = await resume(first.id);
  expect(result.status).toBe("superseded");
  expect(result.steps[0]?.status).toBe("committed");
  expect(result.steps[1]?.status).toBe("pending");
  expect((await req("GET", "/cuesheets/cue")).json()).toEqual(before);
  expect((await req("GET", "/playout-projects/project")).statusCode).toBe(404);
});
it("an event cancelled after planning is checked again inside the actual business write", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  const original = CuesheetStore.prototype.create;
  const spy = vi
    .spyOn(CuesheetStore.prototype, "create")
    .mockImplementationOnce(async function (this: CuesheetStore, ...args) {
      await saveAlert(alertMessage(2, "cancel"));
      return original.apply(this, args);
    });
  const failed = await resume(first.id);
  expect(failed).toMatchObject({
    status: "needs_attention",
    error: "automation_alert_inactive",
  });
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(404);
  expect((await resume(first.id)).status).toBe("superseded");
});
it("event expiry after creation prevents the next effect without removing saved data", async () => {
  const message = alertMessage();
  await saveAlert(message);
  const run = await start({ ...newRun(), alert: alertRef });
  await resume(run.id);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(message.expiresAt) + 1);
  const result = await resume(run.id);
  expect(result.status).toBe("superseded");
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(200);
  expect((await req("GET", "/playout-projects/project")).statusCode).toBe(404);
});
it("duplicate event runs are rejected and a correction reuses the mapped item", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const duplicate = await req("POST", "/automation/runs", {
    ...existingRun(),
    title: "첫 사건",
    inputs: { headline: "첫 입력" },
    alert: alertRef,
  });
  expect(duplicate.statusCode).toBe(409);
  expect(duplicate.json().error.code).toBe("already_exists");
  await saveAlert(alertMessage(2, "correction"));
  const correction = await req("POST", "/automation/runs", {
    ...existingRun(),
    title: "첫 사건",
    inputs: { headline: "첫 입력" },
    alert: { ...alertRef, version: 2 },
  });
  expect(correction.statusCode, correction.body).toBe(200);
  await resume(correction.json().id);
  expect((await resume(correction.json().id)).status).toBe("prepared");
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(2);
});
it("cancelled event runs cannot prepare or execute new content but can release control and CUT", async () => {
  await saveAlert();
  const run = await prepared({ ...newRun(), alert: alertRef });
  await qualifyRehearsal();
  const c = await rehearsalConnection(run.id);
  try {
    const project = (await c.call("webcg_get_rehearsal_context")).project as {
      revision: number;
      sequences: { id: string }[];
    };
    const opened = await c.call("webcg_open_rehearsal", {
      operationKey: randomUUID(),
      request: { expectedRevision: project.revision, profile: "hd" },
    });
    const sessionId = (opened.operation as { sessionId: string }).sessionId;
    const joined = await c.call("webcg_rehearsal_lease", {
      sessionId,
      operationKey: randomUUID(),
      request: { kind: "join", controllerId: "event-controller" },
    });
    const basis = joined.session as {
      lease: { epoch: number };
      progress: number;
      observedHash: string;
    };
    await saveAlert(alertMessage(2, "cancel"));
    const preparation = await c.raw("webcg_prepare_rehearsal_output", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        expectedRevision: project.revision,
        sequenceId: project.sequences[0]?.id,
        positionGu: 0,
        profile: "hd",
      },
    });
    expect(preparation.isError).toBe(true);
    expect(JSON.stringify(preparation)).toContain("automation_alert_inactive");
    const request = {
      controllerId: "event-controller",
      epoch: basis.lease.epoch,
      expectedProgress: basis.progress,
      expectedObservedHash: basis.observedHash,
      expiresAtMs: Date.now() + 20000,
    };
    const blocked = await c.raw("webcg_execute_rehearsal", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        ...request,
        command: {
          kind: "position",
          preparationId: randomUUID(),
          digest: "0".repeat(64),
        },
      },
    });
    expect(blocked.isError).toBe(true);
    expect(JSON.stringify(blocked)).toContain("automation_alert_inactive");
    expect((await resume(run.id)).status).toBe("superseded");
    await c.call("webcg_execute_rehearsal", {
      sessionId,
      operationKey: randomUUID(),
      request: { ...request, command: { kind: "cut" } },
    });
    await c.call("webcg_rehearsal_lease", {
      sessionId,
      operationKey: randomUUID(),
      request: {
        kind: "release",
        controllerId: "event-controller",
        expectedEpoch: basis.lease.epoch,
      },
    });
    const history = await c.call("webcg_list_rehearsal_commands", {
      sessionId,
    });
    expect(history.commands).toHaveLength(1);
  } finally {
    await c.close();
  }
});
it("records a committed effect but supersedes the run when cancellation arrives before step bookkeeping", async () => {
  await saveAlert();
  const run = await start({ ...newRun(), alert: alertRef });
  const original = CuesheetStore.prototype.create;
  vi.spyOn(CuesheetStore.prototype, "create").mockImplementationOnce(
    async function (this: CuesheetStore, ...args) {
      const result = await original.apply(this, args);
      await saveAlert(alertMessage(2, "cancel"));
      return result;
    },
  );
  const result = await resume(run.id);
  expect(result.status).toBe("superseded");
  expect(result.steps[0]).toMatchObject({
    status: "committed",
    result: { id: "cue" },
  });
  expect(result.steps[1]?.status).toBe("pending");
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(200);
  expect((await resume(run.id)).status).toBe("superseded");
  expect((await req("GET", "/playout-projects/project")).statusCode).toBe(404);
});

async function nextEvent(
  version: number,
  kind: "correction" | "cancel" = "correction",
  inputs: Record<string, string> = { headline: `정정 ${version}` },
) {
  const message = { ...alertMessage(version, kind), inputs };
  await saveAlert(message);
  return {
    ...existingRun(),
    title: message.title,
    inputs: message.inputs,
    alert: { ...alertRef, version },
    ...(kind === "cancel" ? { alertAction: "withdraw" as const } : {}),
  };
}
async function currentProject() {
  return (await req("GET", "/playout-projects/project")).json().project;
}
async function editProject(edit: object) {
  const project = await currentProject();
  const r = await req("POST", "/playout-projects/project/commands", {
    expectedRevision: project.revision,
    edit,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().project;
}
it("corrects just the related event while retaining item/block IDs, layout, other events and immutable publication", async () => {
  await saveAlert();
  const first = await prepared({ ...newRun(), alert: alertRef });
  const other = await prepared(existingRun());
  const before = await currentProject();
  const publication = await req("GET", "/html-publications/html/revisions/1");
  expect(publication.statusCode, publication.body).toBe(200);
  const pub = publication.body;
  const body = await nextEvent(2);
  const corrected = await prepared(body);
  expect(corrected.itemId).toBe(first.itemId);
  expect(corrected.previousRunId).toBe(first.id);
  const after = await currentProject();
  const oldBlock = before.sequences[0].blocks.find(
    (b: { sourceItemId: string }) => b.sourceItemId === first.itemId,
  );
  const block = after.sequences[0].blocks.find(
    (b: { sourceItemId: string }) => b.sourceItemId === first.itemId,
  );
  expect(block).toMatchObject({
    id: oldBlock.id,
    startGu: oldBlock.startGu,
    widthGu: oldBlock.widthGu,
    trackId: oldBlock.trackId,
    transitions: oldBlock.transitions,
  });
  expect(block.usage.htmlInputs).toEqual({ "headline-field": "정정 2" });
  expect(
    after.sequences[0].blocks.find(
      (b: { sourceItemId: string }) => b.sourceItemId === other.itemId,
    ),
  ).toEqual(
    before.sequences[0].blocks.find(
      (b: { sourceItemId: string }) => b.sourceItemId === other.itemId,
    ),
  );
  const cue = (await req("GET", "/cuesheets/cue")).json();
  expect(cue.items).toHaveLength(3);
  expect(cue.items[0]).toMatchObject({ kind: "section", title: "기본 섹션" });
  expect(cue.items[1].id).toBe(first.itemId);
  expect((await req("GET", "/html-publications/html/revisions/1")).body).toBe(
    pub,
  );
});
it("withdraws all copies of the related event and keeps unrelated blocks", async () => {
  await saveAlert();
  const first = await prepared({ ...newRun(), alert: alertRef });
  const other = await prepared(existingRun());
  const before = await currentProject();
  const seq = before.sequences[0];
  await editProject({
    kind: "sequence.duplicate",
    sequenceId: seq.id,
    title: "복제 시퀀스",
  });
  expect(
    (await currentProject()).sequences
      .flatMap((s: { blocks: { sourceItemId: string }[] }) => s.blocks)
      .filter((b: { sourceItemId: string }) => b.sourceItemId === first.itemId),
  ).toHaveLength(2);
  const withdrawal = await start(await nextEvent(2, "cancel", {}));
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
  expect(
    (await req("GET", "/cuesheets/cue"))
      .json()
      .items.filter((i: { kind: string }) => i.kind !== "section")
      .map((i: { id: string }) => i.id),
  ).toEqual([other.itemId]);
  const project = await currentProject();
  expect(
    project.sequences[0].blocks.map(
      (b: { sourceItemId: string }) => b.sourceItemId,
    ),
  ).toEqual([other.itemId]);
  expect(project.sequences[0].blocks[0]).toEqual(before.sequences[0].blocks[1]);
  expect(
    project.sequences[1].blocks.map(
      (b: { sourceItemId: string }) => b.sourceItemId,
    ),
  ).toEqual([other.itemId]);
});
it("uses the same event version for expiry withdrawal without changing its immutable snapshot", async () => {
  const message = alertMessage();
  await saveAlert(message);
  const first = await prepared({ ...newRun(), alert: alertRef });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(message.expiresAt) + 1);
  const withdrawal = await start({
    ...existingRun(),
    title: message.title,
    inputs: message.inputs,
    alert: alertRef,
    alertAction: "withdraw",
  });
  expect(withdrawal.itemId).toBe(first.itemId);
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
  const rows = await pool.query(
    "SELECT document FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(rows.rows).toHaveLength(1);
  expect(rows.rows[0].document.message).toEqual(message);
});
it("withdraws a cancelled run before any business effect and later reuses the reserved empty round", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  const cancel = await nextEvent(2, "cancel", {});
  expect((await resume(first.id)).status).toBe("superseded");
  const withdrawal = await start(cancel);
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
  expect((await req("GET", "/cuesheets/cue")).statusCode).toBe(404);
  const another = await prepared(existingRun());
  expect(another.projectId).toBe("project");
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(2);
});
it("inherits a partially committed first run and creates its project using the corrected item", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  await resume(first.id);
  const corrected = await nextEvent(2);
  expect((await resume(first.id)).status).toBe("superseded");
  const result = await prepared(corrected);
  expect(result.itemId).toBe(first.itemId);
  expect(result.steps.map((s) => s.action)).toEqual([
    "cuesheet.event.apply",
    "playout.create",
  ]);
  expect(
    (await currentProject()).sequences[0].blocks[0].usage.htmlInputs,
  ).toEqual({ "headline-field": "정정 2" });
});
it("inherits a committed project even when the previous step reply was lost", async () => {
  await saveAlert();
  const first = await start({ ...newRun(), alert: alertRef });
  await resume(first.id);
  const original = PlayoutProjectStore.prototype.create;
  vi.spyOn(PlayoutProjectStore.prototype, "create").mockImplementationOnce(
    async function (this: PlayoutProjectStore, ...args) {
      await original.apply(this, args);
      throw Error("lost");
    },
  );
  expect((await resume(first.id)).status).toBe("needs_attention");
  const next = await nextEvent(2);
  await resume(first.id);
  const result = await prepared(next);
  expect(result.steps[1]?.action).toBe("playout.event.apply");
  expect((await currentProject()).sequences[0].blocks).toHaveLength(1);
});
it("recovers a correction committed before response loss without applying it twice", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const run = await start(await nextEvent(2));
  await resume(run.id);
  const original = AutomationEventProjectStore.prototype.apply;
  vi.spyOn(
    AutomationEventProjectStore.prototype,
    "apply",
  ).mockImplementationOnce(async function (
    this: AutomationEventProjectStore,
    ...args
  ) {
    await original.apply(this, args);
    throw Error("lost");
  });
  expect((await resume(run.id)).status).toBe("needs_attention");
  const before = await currentProject();
  expect((await resume(run.id)).status).toBe("prepared");
  expect(await currentProject()).toEqual(before);
});
it("does not overwrite manual project values while applying an event correction", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const before = await currentProject(),
    seq = before.sequences[0];
  await editProject({
    kind: "block.html",
    sequenceId: seq.id,
    blockId: seq.blocks[0].id,
    htmlStep: "intro",
    htmlInputs: { "headline-field": "manual" },
  });
  const run = await start(await nextEvent(2));
  await resume(run.id);
  expect(await resume(run.id)).toMatchObject({
    status: "needs_attention",
    error: "revision_conflict",
  });
  expect(
    (await currentProject()).sequences[0].blocks[0].usage.htmlInputs,
  ).toEqual({ "headline-field": "manual" });
});
it("rejects manual cue changes before starting a correction and preserves manual project deletion", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const cue = (await req("GET", "/cuesheets/cue")).json();
  const manual = await req("PUT", "/cuesheets/cue", {
    expectedRevision: cue.cuesheet.revision,
    title: cue.cuesheet.title,
    airDate: null,
    items: cue.items.map((i: object) => ({ ...i, title: "manual cue" })),
  });
  expect(manual.statusCode, manual.body).toBe(200);
  const body = await nextEvent(2);
  expect((await req("POST", "/automation/runs", body)).statusCode).toBe(409);
  const current = (await req("GET", "/cuesheets/cue")).json();
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: current.cuesheet.revision,
        title: current.cuesheet.title,
        airDate: null,
        items: cue.items,
      })
    ).statusCode,
  ).toBe(200);
  const project = await currentProject();
  await editProject({
    kind: "blocks.delete",
    sequenceId: project.sequences[0].id,
    blockIds: [project.sequences[0].blocks[0].id],
  });
  expect((await req("POST", "/automation/runs", body)).statusCode).toBe(409);
  expect((await currentProject()).sequences[0].blocks).toHaveLength(0);
});
it("replans only an uncommitted project correction and keeps manual metadata", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const run = await start(await nextEvent(2));
  await resume(run.id);
  const original = AutomationEventProjectStore.prototype.apply;
  vi.spyOn(
    AutomationEventProjectStore.prototype,
    "apply",
  ).mockImplementationOnce(async function (
    this: AutomationEventProjectStore,
    ...args
  ) {
    const project = await currentProject();
    await editProject({
      kind: "sequence.rename",
      sequenceId: project.sequences[0].id,
      title: "manual sequence",
    });
    return original.apply(this, args);
  });
  expect(await resume(run.id)).toMatchObject({
    status: "needs_attention",
    error: "playout_source_review_stale",
  });
  const r = await req("POST", `/automation/runs/${run.id}/resume`, {
    replan: true,
  });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().status).toBe("prepared");
  expect(r.json().steps[1].previousKeys).toHaveLength(1);
  const project = await currentProject();
  expect(project.sequences[0].title).toBe("manual sequence");
  expect(project.sequences[0].blocks[0].usage.htmlInputs).toEqual({
    "headline-field": "정정 2",
  });
});
it("allows a later valid correction after expiry withdrawal using the same item identity", async () => {
  const message = alertMessage();
  await saveAlert(message);
  const first = await prepared({ ...newRun(), alert: alertRef });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(message.expiresAt) + 1);
  const withdrawal = await start({
    ...existingRun(),
    title: message.title,
    inputs: message.inputs,
    alert: alertRef,
    alertAction: "withdraw",
  });
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
  const next = await nextEvent(2);
  const result = await prepared(next);
  expect(result.itemId).toBe(first.itemId);
  expect((await currentProject()).sequences[0].blocks).toHaveLength(1);
  expect(
    (await req("GET", "/cuesheets/cue"))
      .json()
      .items.find((i: { id: string }) => i.id === first.itemId).revision,
  ).toBeGreaterThan(1);
});
it("rejects withdrawal of an active event and fences a correction superseded during application", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  expect(
    (
      await req("POST", "/automation/runs", {
        ...existingRun(),
        title: "첫 사건",
        inputs: { headline: "첫 입력" },
        alert: alertRef,
        alertAction: "withdraw",
      })
    ).statusCode,
  ).toBe(409);
  const run = await start(await nextEvent(2));
  await resume(run.id);
  const original = AutomationEventProjectStore.prototype.apply;
  vi.spyOn(
    AutomationEventProjectStore.prototype,
    "apply",
  ).mockImplementationOnce(async function (
    this: AutomationEventProjectStore,
    ...args
  ) {
    await saveAlert(alertMessage(3, "cancel"));
    return original.apply(this, args);
  });
  expect(await resume(run.id)).toMatchObject({
    status: "needs_attention",
    error: "automation_alert_inactive",
  });
  expect(
    (await currentProject()).sequences[0].blocks[0].usage.htmlInputs,
  ).toEqual({ "headline-field": "첫 입력" });
  expect((await resume(run.id)).status).toBe("superseded");
  const withdrawal = await start({
    ...existingRun(),
    title: "첫 사건",
    inputs: { headline: "첫 입력" },
    alert: { ...alertRef, version: 3 },
    alertAction: "withdraw",
  });
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
});
it("treats a manual rollback to an older event value as a conflict rather than an automatic baseline", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const old = (await req("GET", "/cuesheets/cue")).json().items;
  await prepared(await nextEvent(2));
  const cue = (await req("GET", "/cuesheets/cue")).json();
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: cue.cuesheet.revision,
        title: cue.cuesheet.title,
        airDate: null,
        items: old,
      })
    ).statusCode,
  ).toBe(200);
  const body = await nextEvent(3);
  const rejected = await req("POST", "/automation/runs", body);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json().error.code).toBe("revision_conflict");
  expect(
    (await req("GET", "/cuesheets/cue"))
      .json()
      .items.find((i: { kind: string }) => i.kind === "html").htmlInputs,
  ).toEqual({ "headline-field": "첫 입력" });
});

it("corrects and withdraws a persisted waiting event without placing it on the timeline", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const project = await currentProject(),
    seq = project.sequences[0];
  const {
    trackId,
    startGu,
    widthGu,
    parentBlockId,
    transitions,
    stepBoundariesGu,
    layoutSectionId,
    ...entry
  } = seq.blocks[0];
  const waiting = playoutWaitingEntrySchema.parse({
    ...entry,
    sourceSeed: capturePlayoutProjectSourceSeed(
      {
        workspaceId: fixture.workspaceId,
        cuesheetId: "cue",
        revision: project.source.revision,
        items: project.source.items,
      },
      entry.sourceItemId,
    ),
    requested: { afterBlockId: null, parentBlockId: null, trackId, startGu },
    reason: "no-space",
  });
  seq.blocks = [];
  seq.waiting = [waiting];
  seq.revision++;
  project.revision++;
  const stored = storedPlayoutProjectSchema.parse(project);
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4 WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, "project", JSON.stringify(stored), stored.revision],
  );
  await prepared(await nextEvent(2));
  const corrected = await currentProject();
  expect(corrected.sequences[0].blocks).toHaveLength(0);
  expect(corrected.sequences[0].waiting[0]).toMatchObject({
    id: waiting.id,
    requested: waiting.requested,
    reason: "no-space",
    usage: { htmlInputs: { "headline-field": "정정 2" } },
  });
  const withdrawal = await start(await nextEvent(3, "cancel"));
  await resume(withdrawal.id);
  expect((await resume(withdrawal.id)).status).toBe("withdrawn");
  expect((await currentProject()).sequences[0].waiting).toHaveLength(0);
});
it("withdraws only the cancelled block's time-plan entries and retains the other event's timing", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  await prepared(existingRun());
  const p = await currentProject(),
    s = p.sequences[0];
  const keep = {
    id: "keep",
    blockId: s.blocks[1].id,
    action: "take",
    delayMs: 2000,
  };
  await editProject({
    kind: "sequence.time-plan",
    sequenceId: s.id,
    events: [
      { id: "remove", blockId: s.blocks[0].id, action: "take", delayMs: 1000 },
      keep,
    ],
  });
  const run = await start(await nextEvent(2, "cancel"));
  await resume(run.id);
  expect((await resume(run.id)).status).toBe("withdrawn");
  expect((await currentProject()).sequences[0].timePlan).toEqual([keep]);
});
it("never copies an intervening manual cue edit as the frozen event correction", async () => {
  await saveAlert();
  await prepared({ ...newRun(), alert: alertRef });
  const run = await start(await nextEvent(2));
  await resume(run.id);
  const cue = (await req("GET", "/cuesheets/cue")).json();
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: cue.cuesheet.revision,
        title: cue.cuesheet.title,
        airDate: null,
        items: cue.items.map((i: { kind: string }) =>
          i.kind === "html"
            ? {
                ...i,
                htmlInputs: { "headline-field": "manual after step" },
              }
            : i,
        ),
      })
    ).statusCode,
  ).toBe(200);
  expect(await resume(run.id)).toMatchObject({
    status: "needs_attention",
    error: "revision_conflict",
  });
  expect(
    (await currentProject()).sequences[0].blocks[0].usage.htmlInputs,
  ).toEqual({ "headline-field": "첫 입력" });
  expect(
    (
      await req("POST", `/automation/runs/${run.id}/resume`, { replan: true })
    ).json().status,
  ).toBe("needs_attention");
});

// Direct API calls intentionally carry no automationRunId and use another actor.
async function eventOutputFixture(expiresAt?: string) {
  await saveAlert({ ...alertMessage(), ...(expiresAt ? { expiresAt } : {}) });
  const run = await prepared({ ...newRun(), alert: alertRef });
  await qualifyRehearsal();
  const project = (await req("GET", "/playout-projects/project")).json()
    .project;
  const sequence = project.sequences[0];
  const prepare = () =>
    req(
      "POST",
      "/playout-projects/project/output-preparations",
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        positionGu: sequence.blocks[0].startGu,
        profile: "hd",
      },
      "other-editor",
    );
  return { run, project, sequence, prepare };
}

async function eventOutputSession(expiresAt?: string, actor = "other-editor") {
  const fixture = await eventOutputFixture(expiresAt);
  return openEventSession(fixture, actor);
}
async function openEventSession(
  fixture: Awaited<ReturnType<typeof eventOutputFixture>>,
  actor: string,
) {
  const prepared = await fixture.prepare();
  expect(prepared.statusCode, prepared.body).toBe(201);
  const preparation = prepared.json().preparation;
  const c = await rehearsalConnection(fixture.run.id);
  const opened = await c.call("webcg_open_rehearsal", {
    operationKey: randomUUID(),
    request: { expectedRevision: fixture.project.revision, profile: "hd" },
  });
  const sessionId = (opened.operation as { sessionId: string }).sessionId;
  await c.close();
  const path = `/playout-projects/project/sessions/${sessionId}`;
  const joined = await req(
    "POST",
    `${path}/lease`,
    { kind: "join", controllerId: "direct-controller" },
    actor,
  );
  expect(joined.statusCode, joined.body).toBe(200);
  const basis = joined.json().session;
  basis.observedHash = basis.observed.hash;
  const controller = {
    controllerId: "direct-controller",
    epoch: basis.lease.epoch,
  };
  const arm = await req(
    "POST",
    `${path}/arm`,
    {
      ...controller,
      expectedProgress: basis.progress,
      expectedRevision: fixture.project.revision,
      sequenceId: fixture.sequence.id,
    },
    actor,
  );
  expect(arm.statusCode, arm.body).toBe(200);
  const bootstrap = await req(
    "POST",
    `${path}/renderer-bootstrap`,
    controller,
    actor,
  );
  expect(bootstrap.statusCode, bootstrap.body).toBe(200);
  const bootId = randomUUID();
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/redeem",
    payload: { bootstrapToken: bootstrap.json().bootstrapToken, bootId },
  });
  expect(redeemed.statusCode, redeemed.body).toBe(200);
  const token = redeemed.json().rendererToken;
  const generation = redeemed.json().session.renderer.generation;
  const report = (route: string, payload: object = {}) =>
    app.inject({
      method: route === "sync" ? "GET" : "POST",
      url: `/api/v2/playout-renderer/${route}`,
      headers: { authorization: `Bearer ${token}` },
      ...(route === "sync"
        ? {}
        : { payload: { bootId, generation, ...payload } }),
    });
  const restored = await report("applied", {
    kind: "restore",
    sequence: basis.progress,
    snapshotHash: basis.observedHash,
  });
  expect(restored.statusCode, restored.body).toBe(200);
  const execute = (
    command: object = {
      kind: "position",
      preparationId: preparation.id,
      digest: preparation.digest,
    },
  ) =>
    req(
      "POST",
      `${path}/commands`,
      {
        ...controller,
        expectedProgress: basis.progress,
        expectedObservedHash: basis.observedHash,
        expiresAtMs: Date.now() + 20000,
        command,
      },
      actor,
    );
  const receipt = async () => {
    const accepted = await execute();
    expect(accepted.statusCode, accepted.body).toBe(202);
    const commandId = accepted.json().command.id;
    const got = await req(
      "GET",
      `${path}/commands/${commandId}`,
      undefined,
      actor,
    );
    expect(got.statusCode, got.body).toBe(200);
    const command = got.json().command;
    return {
      command,
      report: {
        commandId: command.id,
        sequence: command.sequence,
        snapshotHash: command.snapshotHash,
      },
    };
  };
  return {
    ...fixture,
    preparation,
    path,
    execute,
    receipt,
    report,
    controller,
    sessionId,
  };
}

it("pins source event ownership across actors and rejects direct preparations after cancellation", async () => {
  const f = await eventOutputFixture();
  const p = await f.prepare();
  expect(p.statusCode, p.body).toBe(201);
  expect(p.json().preparation.candidate.layers[0].alert).toMatchObject({
    actorId: "editor",
    runId: f.run.id,
    version: 1,
  });
  await saveAlert(alertMessage(2, "cancel"));
  const denied = await f.prepare();
  expect(denied.statusCode, denied.body).toBe(409);
  expect(denied.json().error.code).toBe("automation_alert_inactive");
});

it("rejects a previously prepared event through another actor's direct command", async () => {
  const f = await eventOutputSession();
  await saveAlert(alertMessage(2, "cancel"));
  const denied = await f.execute();
  expect(denied.statusCode, denied.body).toBe(409);
  expect(denied.json().error.code).toBe("automation_alert_inactive");
  expect((await f.execute({ kind: "cut" })).statusCode).toBe(202);
});

it.each(["cancel", "correction"] as const)(
  "fences renderer ready when %s arrives after command acceptance",
  async (kind) => {
    const f = await eventOutputSession();
    const receipt = await f.receipt();
    expect(receipt.command.snapshot.layers[0].alert.version).toBe(1);
    await saveAlert(alertMessage(2, kind));
    const denied = await f.report("ready", receipt.report);
    expect(denied.statusCode, denied.body).toBe(409);
    expect(denied.json().error.code).toBe("playout_command_expired");
    const sync = await f.report("sync");
    expect(sync.statusCode, sync.body).toBe(200);
    const stored = (
      await req("GET", `${f.path}/commands/${receipt.command.id}`)
    ).json().command;
    expect(stored).toMatchObject({ status: "unconfirmed", readyAtMs: null });
  },
);

it("bounds renderer permission by event expiry and rejects a late ready", async () => {
  const f = await eventOutputSession(
    new Date(Date.now() + 10000).toISOString(),
  );
  const receipt = await f.receipt();
  const expiry = Date.parse(f.preparation.candidate.layers[0].alert.expiresAt);
  const ready = await f.report("ready", receipt.report);
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json().validUntilMs).toBeLessThanOrEqual(expiry);
  vi.spyOn(Date, "now").mockReturnValue(expiry + 1);
  const denied = await f.report("ready", receipt.report);
  expect(denied.statusCode, denied.body).toBe(409);
});

it("preserves an already-permitted frame's late ACK after cancellation without granting another ready", async () => {
  const f = await eventOutputSession();
  const receipt = await f.receipt();
  expect((await f.report("ready", receipt.report)).statusCode).toBe(200);
  await saveAlert(alertMessage(2, "cancel"));
  expect((await f.report("ready", receipt.report)).statusCode).toBe(409);
  const ack = await f.report("applied", { kind: "command", ...receipt.report });
  expect(ack.statusCode, ack.body).toBe(200);
  const stored = (
    await req("GET", `${f.path}/commands/${receipt.command.id}`)
  ).json().command;
  expect(stored.status).toBe("applied");
});

it("rejects mapped content before correction is applied while allowing an unrelated block", async () => {
  const f = await eventOutputFixture();
  const other = await prepared(existingRun());
  await saveAlert(alertMessage(2, "correction"));
  const project = await currentProject();
  const seq = project.sequences[0];
  const prepare = (itemId: string) =>
    req(
      "POST",
      "/playout-projects/project/output-preparations",
      {
        expectedRevision: project.revision,
        sequenceId: seq.id,
        blockId: seq.blocks.find(
          (b: { sourceItemId: string }) => b.sourceItemId === itemId,
        ).id,
        profile: "hd",
      },
      "other-editor",
    );
  expect((await prepare(f.run.itemId)).statusCode).toBe(409);
  const independent = await prepare(other.itemId);
  expect(independent.statusCode, independent.body).toBe(201);
  expect(
    independent.json().preparation.candidate.layers[0].alert,
  ).toBeUndefined();
});

it("checks event ownership in another linked project rather than just the automation project", async () => {
  const f = await eventOutputFixture();
  const cue = (await req("GET", "/cuesheets/cue")).json();
  const created = await req(
    "POST",
    "/playout-projects",
    {
      id: "linked-project",
      title: "연결 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision },
      layout: {},
    },
    "other-editor",
  );
  expect(created.statusCode, created.body).toBe(201);
  const project = created.json().project;
  const seq = project.sequences[0];
  const prepare = () =>
    req(
      "POST",
      "/playout-projects/linked-project/output-preparations",
      {
        expectedRevision: project.revision,
        sequenceId: seq.id,
        blockId: seq.blocks[0].id,
        profile: "hd",
      },
      "other-editor",
    );
  const active = await prepare();
  expect(active.statusCode, active.body).toBe(201);
  expect(active.json().preparation.candidate.layers[0].alert.runId).toBe(
    f.run.id,
  );
  await saveAlert(alertMessage(2, "cancel"));
  expect((await prepare()).statusCode).toBe(409);
});

it("rejects the old pending pin even after an identical-text correction finishes preparing", async () => {
  const f = await eventOutputSession();
  const receipt = await f.receipt();
  await saveAlert(alertMessage(2, "correction"));
  const next = await prepared({
    ...newRun(),
    alert: { ...alertRef, version: 2 },
    target: { kind: "existing-round", roundId: f.run.roundId },
  });
  expect(next.status).toBe("prepared");
  const ready = await f.report("ready", receipt.report);
  expect(ready.statusCode, ready.body).toBe(409);
  const project = await currentProject();
  const fresh = await req(
    "POST",
    "/playout-projects/project/output-preparations",
    {
      expectedRevision: project.revision,
      sequenceId: project.sequences[0].id,
      positionGu: project.sequences[0].blocks[0].startGu,
      profile: "hd",
    },
    "other-editor",
  );
  expect(fresh.statusCode, fresh.body).toBe(201);
  expect(fresh.json().preparation.candidate.layers[0].alert).toMatchObject({
    runId: next.id,
    version: 2,
  });
});

it("updates the active event in place after its source correction is prepared", async () => {
  const f = await eventOutputSession();
  const original = await f.receipt();
  expect((await f.report("ready", original.report)).statusCode).toBe(200);
  expect(
    (await f.report("applied", { kind: "command", ...original.report }))
      .statusCode,
  ).toBe(200);
  await prepared(await nextEvent(2));
  const project = await currentProject();
  const prep = await req(
    "POST",
    "/playout-projects/project/output-preparations",
    {
      expectedRevision: project.revision,
      sequenceId: project.sequences[0].id,
      blockId: project.sequences[0].blocks[0].id,
      profile: "hd",
    },
    "other-editor",
  );
  expect(prep.statusCode, prep.body).toBe(201);
  const p = prep.json().preparation;
  const state = (await req("GET", f.path, undefined, "other-editor")).json()
    .session;
  const result = await req(
    "POST",
    `${f.path}/commands`,
    {
      controllerId: "direct-controller",
      epoch: state.lease.epoch,
      expectedProgress: state.progress,
      expectedObservedHash: state.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command: {
        kind: "update",
        targetBlockId: project.sequences[0].blocks[0].id,
        preparationId: p.id,
        digest: p.digest,
      },
    },
    "other-editor",
  );
  expect(result.statusCode, result.body).toBe(202);
  const command = result.json().command;
  expect(command.snapshot.layers[0].alert.version).toBe(2);
  const report = {
    commandId: command.id,
    sequence: command.sequence,
    snapshotHash: command.snapshotHash,
  };
  expect((await f.report("ready", report)).statusCode).toBe(200);
  expect(
    (await f.report("applied", { kind: "command", ...report })).statusCode,
  ).toBe(200);
});

async function approvalFixture() {
  const f = await eventOutputSession(undefined, "editor");
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='other-editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  const session = (await req("GET", f.path)).json().session;
  const body = {
    id: randomUUID(),
    actorId: "editor",
    runId: f.run.id,
    projectId: "project",
    sessionId: session.identity.sessionId,
    request: {
      controllerId: "direct-controller",
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command: {
        kind: "position",
        preparationId: f.preparation.id,
        digest: f.preparation.digest,
      },
    },
  };
  const issue = (
    value: object = body,
    actor = "other-editor",
    key = randomUUID(),
  ) => req("POST", "/automation/approvals", value, actor, key);
  const get = () => req("GET", `/automation/approvals/${body.id}`);
  const revoke = () =>
    req("POST", `/automation/approvals/${body.id}/revoke`, {}, "other-editor");
  const worker = new AutomationApprovalWorker(pool);
  const command = async () => {
    const view = (await get()).json();
    const result = await req("GET", `${f.path}/commands/${view.commandId}`);
    expect(result.statusCode, result.body).toBe(200);
    return result.json().command;
  };
  return { ...f, body, issue, get, revoke, worker, command };
}
it("requires a separate current owner to approve and preserves the same issued plan on retry", async () => {
  const f = await approvalFixture();
  expect((await f.issue(f.body, "editor")).statusCode).toBe(403);
  expect(
    (await f.issue({ ...f.body, actorId: "other-editor" })).statusCode,
  ).toBe(403);
  const key = randomUUID();
  const issued = await f.issue(f.body, "other-editor", key);
  expect(issued.statusCode, issued.body).toBe(200);
  expect(issued.json()).toMatchObject({
    status: "queued",
    commandId: null,
    grant: {
      actorId: "editor",
      issuerActorId: "other-editor",
      runInputHash: f.run.inputHash,
    },
  });
  expect((await f.issue(f.body, "other-editor", key)).json()).toEqual(
    issued.json(),
  );
  expect(
    (
      await f.issue({
        ...f.body,
        request: { ...f.body.request, expectedProgress: 1 },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await req(
        "GET",
        `/automation/approvals/${f.body.id}`,
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect((await f.worker.tick(fixture.workspaceId))?.status).toBe("accepted");
  expect(await f.worker.tick(fixture.workspaceId)).toBeNull();
  expect((await f.command()).snapshot.layers[0].alert.version).toBe(1);
});
it("rejects direct HTTP use of a worker-reserved operation key", async () => {
  const f = await approvalFixture();
  const view = (await f.issue()).json();
  const bypass = await req(
    "POST",
    `${f.path}/commands`,
    { ...f.body.request, automationRunId: f.run.id },
    "editor",
    view.grant.operationKey,
  );
  expect(bypass.statusCode, bypass.body).toBe(403);
  expect((await f.get()).json().status).toBe("queued");
});
it("consumes one approval atomically when two workers compete", async () => {
  const f = await approvalFixture();
  expect((await f.issue()).statusCode).toBe(200);
  const results = await Promise.all([
    f.worker.tick(fixture.workspaceId),
    new AutomationApprovalWorker(pool).tick(fixture.workspaceId),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect((await f.get()).json()).toMatchObject({
    status: "accepted",
    attempts: 1,
  });
  const rows = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(rows.rows[0].n).toBe(1);
});
it("fences an expired worker attempt and resumes with the original operation key", async () => {
  const f = await approvalFixture();
  await f.issue();
  const first = await f.worker.claim(fixture.workspaceId);
  expect(first).not.toBeNull();
  await pool.query(
    "UPDATE v2_authoring.automation_approvals SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  const second = await f.worker.claim(fixture.workspaceId);
  if (!first || !second) throw Error("missing claim");
  expect(second.grant.operationKey).toBe(first.grant.operationKey);
  expect((await f.worker.execute(first)).status).toBe("working");
  expect((await f.worker.execute(second)).status).toBe("accepted");
});
it("does not erase a committed command when its acceptance response is lost", async () => {
  const f = await approvalFixture();
  await f.issue();
  const execute = PlayoutSessionStore.prototype.execute;
  vi.spyOn(PlayoutSessionStore.prototype, "execute").mockImplementationOnce(
    async function (this: PlayoutSessionStore, ...args) {
      await execute.apply(this, args);
      throw Error("response lost after commit");
    },
  );
  await expect(f.worker.tick(fixture.workspaceId)).rejects.toThrow(
    "automation_approval_outcome_unknown",
  );
  expect((await f.get()).json()).toMatchObject({
    status: "accepted",
    attempts: 1,
  });
  expect((await f.command()).status).toBe("accepted");
  expect(await f.worker.tick(fixture.workspaceId)).toBeNull();
});
it("rejects a mutated plan instead of refreshing the approved state", async () => {
  const f = await approvalFixture();
  await f.issue();
  const job = await f.worker.claim(fixture.workspaceId);
  if (!job) throw Error("missing claim");
  job.grant.request.expectedProgress++;
  expect(await f.worker.execute(job)).toMatchObject({
    status: "rejected",
    commandId: null,
    error: "automation_approval_mismatch",
  });
});
it("revocation after claim prevents a late worker from creating a command", async () => {
  const f = await approvalFixture();
  await f.issue();
  const job = await f.worker.claim(fixture.workspaceId);
  if (!job) throw Error("missing claim");
  expect((await f.revoke()).statusCode).toBe(200);
  expect(await f.worker.execute(job)).toMatchObject({
    status: "rejected",
    commandId: null,
    error: "automation_approval_inactive",
  });
});
it.each(["revoke", "issuer-revoked", "event-cancelled"] as const)(
  "blocks renderer ready for an accepted approval after %s",
  async (change) => {
    const f = await approvalFixture();
    await f.issue();
    await f.worker.tick(fixture.workspaceId);
    const command = await f.command();
    if (change === "revoke") await f.revoke();
    else if (change === "issuer-revoked")
      await pool.query(
        "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='other-editor'",
        [fixture.workspaceId],
      );
    else await saveAlert(alertMessage(2, "cancel"));
    const ready = await f.report("ready", {
      commandId: command.id,
      sequence: command.sequence,
      snapshotHash: command.snapshotHash,
    });
    expect(ready.statusCode, ready.body).toBe(409);
    expect((await f.command()).readyAtMs).toBeNull();
  },
);
it("preserves an already-authorized frame's ACK after approval revocation", async () => {
  const f = await approvalFixture();
  await f.issue();
  await f.worker.tick(fixture.workspaceId);
  const command = await f.command();
  const report = {
    commandId: command.id,
    sequence: command.sequence,
    snapshotHash: command.snapshotHash,
  };
  expect((await f.report("ready", report)).statusCode).toBe(200);
  await f.revoke();
  expect((await f.report("ready", report)).statusCode).toBe(409);
  expect(
    (await f.report("applied", { kind: "command", ...report })).statusCode,
  ).toBe(200);
  expect((await f.command()).status).toBe("applied");
});

it("serializes concurrent issuance with different keys and exposes the issuer receipt", async () => {
  const f = await approvalFixture();
  const key = randomUUID();
  const results = await Promise.all([
    f.issue(f.body, "other-editor", key),
    f.issue(),
  ]);
  for (const response of results)
    expect(response.statusCode, response.body).toBe(200);
  expect(results[0].json()).toEqual(results[1].json());
  const path = `/automation/approvals/operations/issue/${key}`;
  expect(
    (await req("GET", path, undefined, "other-editor")).json(),
  ).toMatchObject({
    status: "committed",
    result: results[0].json(),
  });
  expect((await req("GET", path)).json()).toEqual({ status: "unknown" });
});
it("paginates approval records only for the subject or current owner", async () => {
  const f = await approvalFixture();
  for (const id of ["approval-a", "approval-b"])
    expect((await f.issue({ ...f.body, id })).statusCode).toBe(200);
  for (const actor of ["editor", "other-editor"]) {
    const first = (
      await req("GET", "/automation/approvals?limit=1", undefined, actor)
    ).json();
    expect(
      first.items.map((v: { grant: { id: string } }) => v.grant.id),
    ).toEqual(["approval-a"]);
    expect(first.nextCursor).toBe("approval-a");
    const last = (
      await req(
        "GET",
        `/automation/approvals?limit=1&after=${first.nextCursor}`,
        undefined,
        actor,
      )
    ).json();
    expect(
      last.items.map((v: { grant: { id: string } }) => v.grant.id),
    ).toEqual(["approval-b"]);
    expect(last.nextCursor).toBeNull();
  }
  expect(
    (await req("GET", "/automation/approvals", undefined, "viewer")).json(),
  ).toEqual({ items: [], nextCursor: null });
});
it.each([false, true])(
  "rejects an expired approval before command creation (claimed=%s)",
  async (claimed) => {
    const f = await approvalFixture();
    f.body.request.expiresAtMs = Date.now() + 300;
    expect((await f.issue()).statusCode).toBe(200);
    const job = claimed ? await f.worker.claim(fixture.workspaceId) : null;
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (job) await f.worker.execute(job);
    else expect(await f.worker.tick(fixture.workspaceId)).toBeNull();
    expect((await f.get()).json()).toMatchObject({
      status: "rejected",
      commandId: null,
      error: "automation_approval_inactive",
    });
  },
);
it("does not reacquire control after a manual lease transfer", async () => {
  const f = await approvalFixture();
  await f.issue();
  const job = await f.worker.claim(fixture.workspaceId);
  if (!job) throw Error("missing claim");
  expect(
    (
      await req(
        "POST",
        `${f.path}/lease`,
        { kind: "join", controllerId: "manual-controller" },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await req("POST", `${f.path}/lease`, {
        kind: "transfer",
        controllerId: "direct-controller",
        expectedEpoch: f.body.request.epoch,
        targetControllerId: "manual-controller",
      })
    ).statusCode,
  ).toBe(200);
  expect(await f.worker.execute(job)).toMatchObject({
    status: "rejected",
    commandId: null,
    error: "playout_lease_fenced",
  });
  expect(
    (await req("GET", f.path)).json().session.lease.holder.controllerId,
  ).toBe("manual-controller");
});

async function grantFixture(overrides: Record<string, unknown> = {}) {
  await prepared();
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='other-editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  const body = {
    id: randomUUID(),
    actorId: "editor",
    purpose: "preparation",
    recipe: { id: "recipe", revision: 1 },
    roundId: "round",
    source: "fixture-provider",
    mode: "test",
    regions: ["서울"],
    inputRules: [{ input: "headline", type: "text", maxLength: 80 }],
    startsAt: new Date(Date.now() - 1000).toISOString(),
    endsAt: new Date(Date.now() + 600000).toISOString(),
    maxPreparations: 10,
    minIntervalMs: 0,
    ...overrides,
  };
  const issue = (
    value: object = body,
    actor = "other-editor",
    key = randomUUID(),
  ) => req("POST", "/automation/grants", value, actor, key);
  const revoke = () =>
    req("POST", `/automation/grants/${body.id}/revoke`, {}, "other-editor");
  const worker = new AutomationJobWorker(pool);
  const jobs = async () =>
    (await req("GET", "/automation/jobs?limit=50")).json().items as {
      id: string;
      runId: string;
      status: string;
      error: string | null;
      purpose: string;
      request: { alert: { version: number } };
    }[];
  const tick = () => worker.tick(fixture.workspaceId);
  return { body, issue, revoke, worker, jobs, tick };
}
it("issues a separate-owner immutable preparation policy with scoped reads and receipts", async () => {
  const f = await grantFixture();
  expect((await f.issue(f.body, "editor")).statusCode).toBe(403);
  const key = randomUUID(),
    r = await f.issue(f.body, "other-editor", key);
  expect(r.statusCode, r.body).toBe(200);
  expect((await f.issue(f.body, "other-editor", key)).json()).toEqual(r.json());
  expect((await f.issue({ ...f.body, id: randomUUID() })).statusCode).toBe(409);
  expect((await f.issue({ ...f.body, regions: ["부산"] })).statusCode).toBe(
    409,
  );
  expect(
    (
      await req(
        "GET",
        `/automation/grants/operations/issue/${key}`,
        undefined,
        "other-editor",
      )
    ).json(),
  ).toMatchObject({ status: "committed", result: r.json() });
  expect(
    (await req("GET", "/automation/grants", undefined, "viewer")).json().items,
  ).toEqual([]);
  expect(
    (await req("GET", `/automation/grants/${f.body.id}`, undefined, "viewer"))
      .statusCode,
  ).toBe(403);
  expect((await f.revoke()).statusCode).toBe(200);
  expect((await f.issue({ ...f.body, id: randomUUID() })).statusCode).toBe(200);
});
it("schedules at effectiveAt and finishes both existing business steps without MCP resume", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert({
    ...alertMessage(),
    effectiveAt: new Date(Date.now() + 600).toISOString(),
  });
  expect(await f.tick()).toBeNull();
  const queued = (await f.jobs())[0];
  expect(queued?.status).toBe("queued");
  await new Promise((r) => setTimeout(r, 650));
  expect(await f.tick()).toMatchObject({ id: queued?.id, status: "queued" });
  expect(await f.tick()).toMatchObject({ id: queued?.id, status: "prepared" });
  const run = (await req("GET", `/automation/runs/${queued?.runId}`)).json();
  expect(run.status).toBe("prepared");
  expect(
    run.steps.every((s: { status: string }) => s.status === "committed"),
  ).toBe(true);
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(3);
  expect(await f.tick()).toBeNull();
});
it.each([
  { source: "another-provider" },
  { mode: "actual" },
  { regions: ["부산"] },
  { regions: [] },
  { regions: ["서울", "부산"] },
  { inputs: { headline: "x".repeat(81) } },
  { inputs: { headline: "허용", extra: "hidden" } },
])("does not prepare events outside policy: %j", async (change) => {
  const f = await grantFixture();
  await f.issue();
  const saved = await req("POST", "/automation/alerts", {
    ...alertMessage(),
    ...change,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(await f.tick()).toBeNull();
  const jobs = await f.jobs();
  if (change.source) expect(jobs).toEqual([]);
  else
    expect(jobs).toMatchObject([
      { status: "ignored", error: "automation_grant_scope" },
    ]);
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(2);
});
it("applies corrections to the same item and withdraws only that event on cancellation", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  await f.tick();
  await f.tick();
  const before = (await req("GET", "/cuesheets/cue")).json().items;
  await saveAlert({
    ...alertMessage(2, "correction"),
    inputs: { headline: "정정 문구" },
  });
  await f.tick();
  await f.tick();
  const corrected = (await req("GET", "/cuesheets/cue")).json().items;
  expect(corrected.map((i: { id: string }) => i.id)).toEqual(
    before.map((i: { id: string }) => i.id),
  );
  expect(JSON.stringify(corrected)).toContain("정정 문구");
  await saveAlert({
    ...alertMessage(3, "cancel"),
    regions: [],
    inputs: { headline: "취소" },
  });
  await f.tick();
  await f.tick();
  expect((await req("GET", "/cuesheets/cue")).json().items).toEqual([
    before[0],
    before[1],
  ]);
  expect(
    (await f.jobs()).filter((j) => j.purpose === "withdraw"),
  ).toMatchObject([{ status: "withdrawn" }]);
});
it("withdraws a prepared event when real time expires without a new provider message", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert({
    ...alertMessage(),
    expiresAt: new Date(Date.now() + 1200).toISOString(),
  });
  await f.tick();
  await f.tick();
  await new Promise((r) => setTimeout(r, 1250));
  await f.tick();
  await f.tick();
  expect((await f.jobs()).find((j) => j.purpose === "withdraw")?.status).toBe(
    "withdrawn",
  );
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(2);
});
it("blocks public resume of a policy job and stops partial preparation after revocation", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  await f.tick();
  const job = (await f.jobs())[0];
  if (!job) throw Error("job missing");
  expect(
    (await req("POST", `/automation/runs/${job.runId}/resume`, {})).statusCode,
  ).toBe(403);
  await f.revoke();
  expect(await f.tick()).toMatchObject({
    status: "superseded",
    error: "automation_grant_inactive",
  });
  const run = (await req("GET", `/automation/runs/${job.runId}`)).json();
  expect(run.status).toBe("superseded");
  expect(run.steps[0].status).toBe("committed");
  expect(run.steps[1].status).toBe("pending");
  const round = await pool.query(
    "SELECT active_run_id FROM v2_authoring.automation_rounds WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(round.rows[0].active_run_id).toBeNull();
});
it("checks policy again inside a business commit after the worker claimed it", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  const original = CuesheetStore.prototype.append;
  vi.spyOn(CuesheetStore.prototype, "append").mockImplementationOnce(
    async function (this: CuesheetStore, ...args) {
      await f.revoke();
      return original.apply(this, args);
    },
  );
  expect(await f.tick()).toMatchObject({
    status: "superseded",
    error: "automation_grant_inactive",
  });
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(2);
});
it("recovers a committed step response loss using the same run and operation keys", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  const original = CuesheetStore.prototype.append;
  vi.spyOn(CuesheetStore.prototype, "append").mockImplementationOnce(
    async function (this: CuesheetStore, ...args) {
      await original.apply(this, args);
      throw Error("lost committed response");
    },
  );
  const first = await f.tick();
  expect(first?.status).toBe("queued");
  await new Promise((r) => setTimeout(r, 1050));
  const replay = await f.tick();
  expect(replay?.runId).toBe(first?.runId);
  expect(await f.tick()).toMatchObject({
    runId: first?.runId,
    status: "prepared",
  });
  expect((await req("GET", "/cuesheets/cue")).json().items).toHaveLength(3);
});
it("deduplicates scheduling and fences a replaced job attempt", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  await Promise.all([
    f.worker.schedule(fixture.workspaceId),
    new AutomationJobWorker(pool).schedule(fixture.workspaceId),
  ]);
  expect(await f.jobs()).toHaveLength(1);
  const first = await f.worker.claim(fixture.workspaceId);
  if (!first) throw Error("missing claim");
  expect(await f.worker.claim(fixture.workspaceId)).toBeNull();
  await pool.query(
    "UPDATE v2_authoring.automation_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  const second = await f.worker.claim(fixture.workspaceId);
  if (!second) throw Error("missing takeover");
  expect(await f.worker.execute(first)).toMatchObject({ status: "working" });
  expect(await f.worker.execute(second)).toMatchObject({ status: "queued" });
  expect(await f.tick()).toMatchObject({ status: "prepared" });
});
it("enforces preparation budget while allowing cancellation cleanup", async () => {
  const f = await grantFixture({ maxPreparations: 1 });
  await f.issue();
  await saveAlert();
  await f.tick();
  await f.tick();
  await saveAlert({
    ...alertMessage(),
    eventId: "second-event",
    messageId: "second-event-1",
  });
  await f.tick();
  expect(
    (await f.jobs()).find((j) => j.error === "automation_grant_limit")?.status,
  ).toBe("ignored");
  await saveAlert(alertMessage(2, "cancel"));
  await f.tick();
  await f.tick();
  expect((await f.jobs()).find((j) => j.purpose === "withdraw")?.status).toBe(
    "withdrawn",
  );
});

it("atomically enforces start frequency across concurrent workers", async () => {
  const f = await grantFixture({ minIntervalMs: 60000 });
  await f.issue();
  await saveAlert();
  await saveAlert({
    ...alertMessage(),
    eventId: "second-frequency",
    messageId: "frequency-2",
  });
  await f.worker.schedule(fixture.workspaceId);
  const jobs = await Promise.all([
    f.worker.claim(fixture.workspaceId),
    f.worker.claim(fixture.workspaceId),
  ]);
  if (!jobs[0] || !jobs[1]) throw Error("missing claims");
  const results = await Promise.all(
    jobs.map((job) => f.worker.execute(job as NonNullable<typeof job>)),
  );
  expect(results.filter((r) => r.error === "automation_busy")).toHaveLength(1);
  const rows = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND id LIKE 'job-%'",
    [fixture.workspaceId],
  );
  expect(rows.rows[0].n).toBe(1);
  expect(await f.tick()).toMatchObject({ status: "prepared" });
});
it("does not start a valid event before the grant's scheduled start", async () => {
  const f = await grantFixture({
    startsAt: new Date(Date.now() + 1300).toISOString(),
  });
  await f.issue();
  await saveAlert();
  expect(await f.tick()).toBeNull();
  expect((await f.jobs())[0]?.status).toBe("queued");
  await new Promise((r) => setTimeout(r, 1350));
  expect(await f.tick()).toMatchObject({ status: "queued" });
  expect(await f.tick()).toMatchObject({ status: "prepared" });
});
it("expires a grant between business steps and preserves the first receipt", async () => {
  const f = await grantFixture({
    endsAt: new Date(Date.now() + 1200).toISOString(),
  });
  await f.issue();
  await saveAlert();
  const first = await f.tick();
  expect(first?.status).toBe("queued");
  await new Promise((r) => setTimeout(r, 1250));
  expect(await f.tick()).toMatchObject({
    status: "superseded",
    error: "automation_grant_inactive",
  });
  const run = (await req("GET", `/automation/runs/${first?.runId}`)).json();
  expect(run.steps.map((s: { status: string }) => s.status)).toEqual([
    "committed",
    "pending",
  ]);
});
it("leaves a manual revision conflict for explicit retry and releases it when revoked", async () => {
  const f = await grantFixture();
  await f.issue();
  await saveAlert();
  await f.tick();
  vi.spyOn(PlayoutUrgentStore.prototype, "add").mockImplementationOnce(
    async () => {
      throw new (await import("../../../apps/api/src/errors")).ApiError(
        409,
        "revision_conflict",
      );
    },
  );
  const failed = await f.tick();
  expect(failed).toMatchObject({
    status: "needs_attention",
    error: "revision_conflict",
  });
  expect(await f.tick()).toBeNull();
  const retry = await req("POST", `/automation/jobs/${failed?.id}/retry`, {
    replan: true,
  });
  expect(retry.statusCode, retry.body).toBe(200);
  expect(await f.tick()).toMatchObject({ status: "prepared" });
  await saveAlert({
    ...alertMessage(2, "correction"),
    inputs: { headline: "정정" },
  });
  await f.tick();
  vi.spyOn(
    AutomationEventProjectStore.prototype,
    "apply",
  ).mockImplementationOnce(async () => {
    throw new (await import("../../../apps/api/src/errors")).ApiError(
      409,
      "revision_conflict",
    );
  });
  expect(await f.tick()).toMatchObject({ status: "needs_attention" });
  await f.revoke();
  expect(await f.tick()).toMatchObject({ status: "superseded" });
  const round = await pool.query(
    "SELECT active_run_id FROM v2_authoring.automation_rounds WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(round.rows[0].active_run_id).toBeNull();
});

it("does not continue a granted round after its program identity changes", async () => {
  const f = await grantFixture();
  const issued = await f.issue();
  expect(issued.json().grant.programId).toBeNull();
  await saveAlert();
  await f.tick();
  await pool.query(
    "UPDATE v2_authoring.cuesheets SET document=jsonb_set(document,'{programId}','\"changed-program\"'::jsonb) WHERE workspace_id=$1 AND id='cue'",
    [fixture.workspaceId],
  );
  expect(await f.tick()).toMatchObject({
    status: "superseded",
    error: "automation_grant_scope",
  });
});

function required<T>(value: T): NonNullable<T> {
  if (value === undefined || value === null)
    throw Error("required fixture result missing");
  return value;
}
async function outputGrantFixture(overrides: Record<string, unknown> = {}) {
  const parent = await grantFixture();
  expect((await parent.issue()).statusCode).toBe(200);
  await saveAlert();
  await parent.tick();
  expect(await parent.tick()).toMatchObject({ status: "prepared" });
  const job = (await parent.jobs())[0];
  const run = automationRunSchema.parse(
    (await req("GET", `/automation/runs/${job?.runId}`)).json(),
  );
  await qualifyRehearsal();
  const project = playoutProjectSchema.parse(await currentProject()),
    sequence = required(project.sequences[0]);
  const block = sequence.blocks.find((b) => b.sourceItemId === run.itemId);
  expect(block).toBeDefined();
  const f = await openEventSession(
    {
      run,
      project,
      sequence,
      prepare: () =>
        req("POST", "/playout-projects/project/output-preparations", {
          expectedRevision: project.revision,
          sequenceId: sequence.id,
          blockId: block?.id,
          profile: "hd",
        }),
    },
    "editor",
  );
  const body = {
    id: randomUUID(),
    preparationGrantId: parent.body.id,
    sessionId: f.sessionId,
    ...f.controller,
    slotId: "lower-third",
    regions: [{ x: 0, y: 0.5, width: 1, height: 0.5 }],
    priority: 20,
    startsAt: parent.body.startsAt,
    endsAt: parent.body.endsAt,
    cleanupUntil: new Date(
      Date.parse(parent.body.endsAt) + 30000,
    ).toISOString(),
    maxDisplayMs: 300000,
    minIntervalMs: 0,
    maxExecutions: 10,
    actions: ["take", "update", "out"],
    steps: ["intro"],
    ...overrides,
  };
  const issue = (
    input: object = body,
    actor = "other-editor",
    key = randomUUID(),
  ) => req("POST", "/automation/output-grants", input, actor, key);
  const issued = await issue();
  expect(issued.statusCode, issued.body).toBe(200);
  const worker = new AutomationOutputWorker(pool);
  const tick = () => worker.tick(fixture.workspaceId);
  const revoke = () =>
    req(
      "POST",
      `/automation/output-grants/${body.id}/revoke`,
      {},
      "other-editor",
    );
  const command = async (id: string | null) => {
    const res = await req("GET", `${f.path}/commands/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().command;
  };
  const apply = async (id: string | null) => {
    const c = await command(id),
      report = {
        commandId: c.id,
        sequence: c.sequence,
        snapshotHash: c.snapshotHash,
      };
    const ready = await f.report("ready", report);
    expect(ready.statusCode, ready.body).toBe(200);
    const applied = await f.report("applied", { kind: "command", ...report });
    expect(applied.statusCode, applied.body).toBe(200);
    return { command: c, report, session: applied.json().session };
  };
  const occupancy = async () =>
    (
      await pool.query(
        "SELECT * FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rows;
  return {
    ...f,
    parent,
    block: required(block),
    body,
    issue,
    worker,
    tick,
    revoke,
    command,
    apply,
    occupancy,
  };
}
it("output policy pins a managed TAKE, correction UPDATE and targeted cancel OUT", async () => {
  const f = await outputGrantFixture();
  const initial = await f.tick();
  expect(initial).toMatchObject({ status: "accepted", purpose: "display" });
  const first = await f.apply(required(initial).commandId);
  expect(first.command.action.kind).toBe("take");
  expect(first.command.snapshot.layers[0].automation).toEqual({
    grantId: f.body.id,
    runId: f.run.id,
    slotId: f.body.slotId,
    regions: f.body.regions,
  });
  const start = (await f.occupancy())[0].started_at_ms;
  await saveAlert(alertMessage(2, "correction"));
  await f.parent.tick();
  await f.parent.tick();
  const update = await f.tick();
  expect(update).toMatchObject({ status: "accepted" });
  const updated = await f.apply(required(update).commandId);
  expect(updated.command.action.kind).toBe("update");
  expect(updated.command.snapshot.layers[0].blockId).toBe(f.block.id);
  expect((await f.occupancy())[0]).toMatchObject({
    status: "active",
    started_at_ms: start,
    run_id: required(update).runId,
  });
  await saveAlert(alertMessage(3, "cancel"));
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  const ended = await f.apply(required(out).commandId);
  expect(ended.command.action).toMatchObject({
    kind: "out",
    blockId: f.block.id,
  });
  expect(ended.session.observed.snapshot.layers).toEqual([]);
  expect((await f.occupancy())[0].status).toBe("ended");
});
it("output policy requires an independent owner and exposes durable scoped receipts", async () => {
  const f = await outputGrantFixture(),
    key = randomUUID();
  expect(
    (await f.issue({ ...f.body, id: randomUUID() }, "editor")).statusCode,
  ).toBe(403);
  const issued = await f.issue(f.body, "other-editor", key);
  expect((await f.issue(f.body, "other-editor", key)).json()).toEqual(
    issued.json(),
  );
  expect(
    (
      await req(
        "GET",
        `/automation/output-grants/operations/issue/${key}`,
        undefined,
        "other-editor",
      )
    ).json(),
  ).toMatchObject({ status: "committed", result: issued.json() });
  expect(
    (
      await req(
        "GET",
        `/automation/output-grants/${f.body.id}`,
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await req("GET", "/automation/output-jobs", undefined, "viewer")).json()
      .items,
  ).toEqual([]);
  expect(
    (
      await f.issue({
        ...f.body,
        regions: [{ x: 0.9, y: 0, width: 0.2, height: 1 }],
      })
    ).statusCode,
  ).toBe(400);
});
it("output policy revoke blocks new ready but retains an already authorized late ACK and cleanup", async () => {
  const f = await outputGrantFixture();
  const job = await f.tick();
  const c = await f.command(required(job).commandId),
    report = {
      commandId: c.id,
      sequence: c.sequence,
      snapshotHash: c.snapshotHash,
    };
  expect((await f.report("ready", report)).statusCode).toBe(200);
  await f.revoke();
  expect((await f.report("ready", report)).statusCode).toBe(409);
  expect(
    (await f.report("applied", { kind: "command", ...report })).statusCode,
  ).toBe(200);
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  expect(
    (await f.apply(required(out).commandId)).session.observed.snapshot.layers,
  ).toEqual([]);
});
it("output policy failed correction preserves prior observed ownership for cleanup", async () => {
  const f = await outputGrantFixture();
  await f.apply(required(await f.tick()).commandId);
  const before = (await f.occupancy())[0];
  await saveAlert(alertMessage(2, "correction"));
  await f.parent.tick();
  await f.parent.tick();
  const update = await f.tick();
  expect(update).toMatchObject({ status: "accepted" });
  await f.revoke();
  expect((await f.report("sync")).statusCode).toBe(200);
  const priorSession = (await req("GET", f.path)).json().session;
  expect(
    (
      await f.report("applied", {
        kind: "restore",
        sequence: priorSession.progress,
        snapshotHash: priorSession.observed.hash,
      })
    ).statusCode,
  ).toBe(200);
  const out = await f.tick();
  expect(out).toMatchObject({
    status: "accepted",
    purpose: "cleanup",
    runId: f.run.id,
  });
  expect((await f.occupancy())[0]).toMatchObject({
    run_id: before.run_id,
    started_at_ms: before.started_at_ms,
    status: "active",
  });
  await f.apply(required(out).commandId);
});
it("output policy renews only its existing controller and permanently stops after manual transfer", async () => {
  const f = await outputGrantFixture();
  await pool.query(
    "UPDATE v2_authoring.playout_sessions SET document=jsonb_set(document,'{lease,expiresAtMs}',to_jsonb((extract(epoch from clock_timestamp())*1000)::bigint+4000)) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, f.sessionId],
  );
  await f.worker.maintain(fixture.workspaceId);
  const renewed = (await req("GET", f.path)).json().session;
  expect(renewed.lease.expiresAtMs - Date.now()).toBeGreaterThan(7000);
  expect(renewed.lease.epoch).toBe(f.controller.epoch);
  await req("POST", `${f.path}/lease`, {
    kind: "join",
    controllerId: "manual",
  });
  expect(
    (
      await req("POST", `${f.path}/lease`, {
        kind: "transfer",
        controllerId: f.controller.controllerId,
        expectedEpoch: f.controller.epoch,
        targetControllerId: "manual",
      })
    ).statusCode,
  ).toBe(200);
  const stopped = await f.tick();
  expect(stopped).toMatchObject({ status: "stopped", commandId: null });
  expect(
    (await req("GET", f.path)).json().session.lease.holder.controllerId,
  ).toBe("manual");
  expect(
    (await req("GET", `/automation/output-grants/${f.body.id}`)).json()
      .stoppedAt,
  ).not.toBeNull();
});
it("output policy concurrent workers accept at most one command", async () => {
  const f = await outputGrantFixture();
  const results = await Promise.all([
    f.tick(),
    new AutomationOutputWorker(pool).tick(fixture.workspaceId),
  ]);
  expect(results.filter((r) => r?.status === "accepted")).toHaveLength(1);
  expect(
    (await req("GET", "/automation/output-jobs")).json().items,
  ).toHaveLength(1);
});
it("output policy cannot be invoked through public worker key prefixes", async () => {
  const f = await outputGrantFixture();
  const result = await req(
    "POST",
    `${f.path}/lease`,
    {
      kind: "renew",
      controllerId: f.controller.controllerId,
      expectedEpoch: f.controller.epoch,
    },
    "editor",
    `output-control-${randomUUID()}`,
  );
  expect(result.statusCode).toBe(403);
  const job = await f.tick();
  expect(
    (
      await req(
        "POST",
        `${f.path}/commands`,
        required(required(job).request),
        "editor",
        `output-job-${randomUUID()}`,
      )
    ).statusCode,
  ).toBe(403);
});
it.each([10, 20, 40])(
  "output policy enforces priority %i even for the same block in disjoint regions",
  async (priority) => {
    const f = await outputGrantFixture();
    await f.apply(required(await f.tick()).commandId);
    const id = randomUUID();
    expect(
      (
        await f.issue({
          ...f.body,
          id,
          slotId: "other",
          regions: [{ x: 0, y: 0, width: 1, height: 0.5 }],
          priority,
        })
      ).statusCode,
    ).toBe(200);
    const job = await f.tick();
    expect(job).toMatchObject(
      priority > 20
        ? { grantId: id, status: "accepted" }
        : {
            grantId: id,
            status: "blocked",
            error: "automation_output_occupied",
            commandId: null,
          },
    );
    if (priority > 20) {
      const applied = await f.apply(required(job).commandId);
      expect(applied.session.observed.snapshot.layers).toHaveLength(1);
      expect(
        applied.session.observed.snapshot.layers[0].automation.grantId,
      ).toBe(id);
    }
  },
);
it("output policy max display time drains without a new event or MCP call", async () => {
  const f = await outputGrantFixture({ maxDisplayMs: 1000 });
  await f.apply(required(await f.tick()).commandId);
  await new Promise((r) => setTimeout(r, 1100));
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  await f.apply(required(out).commandId);
  expect(await f.tick()).toBeNull();
});
it("output policy limits accepted displays but still authorizes cleanup", async () => {
  const f = await outputGrantFixture({ maxExecutions: 1 });
  await f.apply(required(await f.tick()).commandId);
  await saveAlert(alertMessage(2, "correction"));
  await f.parent.tick();
  await f.parent.tick();
  expect(await f.tick()).toMatchObject({
    status: "needs_attention",
    commandId: null,
    error: "automation_output_limit",
  });
  await f.revoke();
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  await f.apply(required(out).commandId);
});
it("output policy recovers a lost execute response with one command and forbids committed replan", async () => {
  const f = await outputGrantFixture();
  const original = PlayoutSessionStore.prototype.execute;
  const spy = vi
    .spyOn(PlayoutSessionStore.prototype, "execute")
    .mockImplementationOnce(async function (
      this: PlayoutSessionStore,
      ...args
    ) {
      await original.apply(this, args);
      throw Error("fixture response lost after commit");
    });
  const job = await f.tick();
  spy.mockRestore();
  expect(job).toMatchObject({ status: "accepted" });
  expect(
    (await req("GET", `/automation/output-jobs/${required(job).id}`)).json(),
  ).toEqual(job);
  expect(
    (
      await req("POST", `/automation/output-jobs/${required(job).id}/retry`, {
        replan: true,
      })
    ).statusCode,
  ).toBe(409);
  await f.apply(required(job).commandId);
  expect(await f.tick()).toBeNull();
  expect(
    (await req("GET", "/automation/output-jobs")).json().items,
  ).toHaveLength(1);
});
it("output policy explicit replan recovers an uncommitted stale command without changing the grant", async () => {
  const f = await outputGrantFixture();
  await f.worker.maintain(fixture.workspaceId);
  const claim = await f.worker.claim(fixture.workspaceId);
  expect(claim).not.toBeNull();
  const original = PlayoutSessionStore.prototype.execute;
  const spy = vi
    .spyOn(PlayoutSessionStore.prototype, "execute")
    .mockImplementationOnce(async () => {
      throw Error("fixture interrupted before commit");
    });
  const blocked = await f.worker.execute(required(claim));
  spy.mockRestore();
  expect(blocked).toMatchObject({ status: "blocked", commandId: null });
  const retry = await req(
    "POST",
    `/automation/output-jobs/${blocked.id}/retry`,
    { replan: true },
  );
  expect(retry.statusCode, retry.body).toBe(200);
  expect(retry.json()).toMatchObject({
    status: "queued",
    request: null,
    requestHash: null,
  });
  expect(PlayoutSessionStore.prototype.execute).toBe(original);
  const job = await f.tick();
  expect(job).toMatchObject({ status: "accepted", id: blocked.id });
  await f.apply(required(job).commandId);
});
it("output policy respects manual CUT and never reacquires the session", async () => {
  const f = await outputGrantFixture();
  await f.apply(required(await f.tick()).commandId);
  const session = (await req("GET", f.path)).json().session;
  const cut = await req("POST", `${f.path}/commands`, {
    ...f.controller,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 20000,
    command: { kind: "cut" },
  });
  expect(cut.statusCode, cut.body).toBe(202);
  await f.apply(cut.json().command.id);
  await saveAlert(alertMessage(2, "correction"));
  await f.parent.tick();
  await f.parent.tick();
  expect(await f.tick()).toBeNull();
  expect(
    (await req("GET", `/automation/output-grants/${f.body.id}`)).json(),
  ).toMatchObject({ error: "manual_output_command" });
  expect((await f.occupancy())[0].status).toBe("ended");
});
it("output policy parent revocation allows only already-owned cleanup", async () => {
  const f = await outputGrantFixture();
  await f.apply(required(await f.tick()).commandId);
  await f.parent.revoke();
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  await f.apply(required(out).commandId);
  expect(await f.tick()).toBeNull();
});
it("output policy frequency blocks correction while cleanup remains available", async () => {
  const f = await outputGrantFixture({ minIntervalMs: 60000 });
  await f.apply(required(await f.tick()).commandId);
  await saveAlert(alertMessage(2, "correction"));
  await f.parent.tick();
  await f.parent.tick();
  expect(await f.tick()).toMatchObject({
    status: "blocked",
    error: "automation_output_frequency",
    commandId: null,
  });
  await f.revoke();
  const out = await f.tick();
  expect(out).toMatchObject({ status: "accepted", purpose: "cleanup" });
  await f.apply(required(out).commandId);
});
it("output policy expired controller is never automatically reacquired", async () => {
  const f = await outputGrantFixture();
  await pool.query(
    "UPDATE v2_authoring.playout_sessions SET document=jsonb_set(document,'{lease,expiresAtMs}',to_jsonb((extract(epoch from clock_timestamp())*1000)::bigint-1)) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, f.sessionId],
  );
  expect(await f.tick()).toBeNull();
  const session = (await req("GET", f.path)).json().session;
  expect(session.lease.epoch).toBe(f.controller.epoch);
  expect(session.lease.expiresAtMs).toBeLessThan(Date.now());
  expect(
    (await req("GET", `/automation/output-grants/${f.body.id}`)).json(),
  ).toMatchObject({ error: "controller_handoff_or_expiry" });
});
it("output policy fences an old attempt after another worker claims the job", async () => {
  const f = await outputGrantFixture();
  await f.worker.maintain(fixture.workspaceId);
  const old = required(await f.worker.claim(fixture.workspaceId));
  await pool.query(
    "UPDATE v2_authoring.automation_output_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, old.job.id],
  );
  const next = required(await f.worker.claim(fixture.workspaceId));
  expect(next.attempt).not.toBe(old.attempt);
  expect(await f.worker.execute(old)).toMatchObject({
    status: "working",
    commandId: null,
  });
  const result = await f.worker.execute(next);
  expect(result.status).toBe("accepted");
  await f.apply(result.commandId);
});
it("output policy cleanup ends at its declared absolute deadline", async () => {
  const f = await outputGrantFixture();
  await f.revoke();
  const id = randomUUID(),
    endsAt = new Date(Date.now() + 1400).toISOString();
  const issued = await f.issue({ ...f.body, id, endsAt, cleanupUntil: endsAt });
  expect(issued.statusCode, issued.body).toBe(200);
  const job = required(await f.tick());
  expect(job).toMatchObject({ status: "accepted", grantId: id });
  await f.apply(job.commandId);
  await new Promise((r) => setTimeout(r, 1500));
  expect(await f.tick()).toBeNull();
  const status = (await req("GET", `/automation/output-grants/${id}`)).json();
  expect(status.error).toBe("automation_output_inactive");
  expect(status.occupancy).toMatchObject([{ status: "active" }]);
  const session = (await req("GET", f.path)).json().session;
  // Deadline is not silently extended to clear pixels. An operator must act.
  expect(session.observed.snapshot.layers).toHaveLength(1);
});
it("output policy preserves an unrelated disjoint layer through targeted OUT", async () => {
  const f = await outputGrantFixture();
  const first = await f.apply(required(await f.tick()).commandId);
  const retained = first.session.observed.snapshot.layers[0];
  await saveAlert({
    ...alertMessage(),
    eventId: "second-output-event",
    messageId: "second-output-message",
  });
  await f.parent.tick();
  expect(await f.parent.tick()).toMatchObject({ status: "prepared" });
  const id = randomUUID();
  expect(
    (
      await f.issue({
        ...f.body,
        id,
        slotId: "top",
        regions: [{ x: 0, y: 0, width: 1, height: 0.5 }],
      })
    ).statusCode,
  ).toBe(200);
  let accepted: Awaited<ReturnType<typeof f.tick>> = null;
  for (let i = 0; i < 6; i++) {
    const job = await f.tick();
    if (job?.status === "accepted") {
      accepted = job;
      break;
    }
  }
  expect(accepted).toMatchObject({ grantId: id, status: "accepted" });
  const both = await f.apply(required(accepted).commandId);
  expect(both.session.observed.snapshot.layers).toHaveLength(2);
  expect(
    both.session.observed.snapshot.layers.find(
      (l: { blockId: string }) => l.blockId === f.block.id,
    ),
  ).toEqual(retained);
  expect(
    (
      await req(
        "POST",
        `/automation/output-grants/${id}/revoke`,
        {},
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  const cleanup = await f.tick();
  expect(cleanup).toMatchObject({
    grantId: id,
    status: "accepted",
    purpose: "cleanup",
  });
  const after = await f.apply(required(cleanup).commandId);
  expect(after.session.observed.snapshot.layers).toEqual([retained]);
});
it("recovers a recipe save receipt after later revisions without returning another actor's receipt", async () => {
  const key = randomUUID(),
    body = {
      id: "recipe",
      expectedRevision: 1,
      value: { ...recipeValue, title: "second" },
    };
  const saved = await req("POST", "/automation/recipes", body, "editor", key);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(
    (await req("GET", `/automation/recipes/operations/${randomUUID()}`)).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await req("POST", "/automation/recipes", {
        ...body,
        expectedRevision: 2,
        value: { ...recipeValue, title: "third" },
      })
    ).statusCode,
  ).toBe(200);
  const receipt = await req("GET", `/automation/recipes/operations/${key}`);
  expect(receipt.statusCode, receipt.body).toBe(200);
  expect(receipt.json()).toEqual({
    status: "committed",
    action: "automation.recipe.save",
    key,
    result: saved.json(),
  });
  expect(
    (await req("POST", "/automation/recipes", body, "editor", key)).json(),
  ).toEqual(saved.json());
  expect(
    (
      await req(
        "GET",
        `/automation/recipes/operations/${key}`,
        undefined,
        "other-editor",
      )
    ).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await req(
        "GET",
        `/automation/recipes/operations/${key}`,
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
});
it("rejects a preparation interval longer than 24 hours even when its start is in the past", async () => {
  const f = await grantFixture({
    startsAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
  });
  const result = await f.issue();
  expect(result.statusCode, result.body).toBe(409);
  expect(result.json()).toEqual({
    error: { code: "automation_grant_inactive" },
  });
  expect((await req("GET", "/automation/grants")).json().items).toEqual([]);
});
it("serves typed grant/output job lists and unknown operation receipts", async () => {
  const f = await outputGrantFixture();
  for (const path of [
    "approvals",
    "grants",
    "output-grants",
    "jobs",
    "output-jobs",
  ]) {
    const response = await req(
      "GET",
      `/automation/${path}?limit=1`,
      undefined,
      "other-editor",
    );
    expect(response.statusCode, response.body).toBe(200);
    if (["approvals", "grants", "output-grants"].includes(path))
      expect(
        (
          await req(
            "GET",
            `/automation/${path}/operations/issue/${randomUUID()}`,
            undefined,
            "other-editor",
          )
        ).json(),
      ).toEqual({ status: "unknown" });
  }
  expect((await req("GET", "/automation/recipes?limit=1")).statusCode).toBe(
    200,
  );
  expect(
    (await req("GET", `/automation/grants/${f.parent.body.id}`)).statusCode,
  ).toBe(200);
  const preparedJob = required((await f.parent.jobs())[0]);
  expect(
    (await req("GET", `/automation/jobs/${preparedJob.id}`)).statusCode,
  ).toBe(200);
  const operations = await req(
    "GET",
    `/automation/runs/${f.run.id}/rehearsal-operations`,
  );
  const operation = operations.json().items[0];
  expect(operation).toBeDefined();
  const receipt = await req(
    "GET",
    `/automation/runs/${f.run.id}/rehearsal-operations/${operation.action}/${operation.key}`,
  );
  expect(receipt.statusCode, receipt.body).toBe(200);
  expect(receipt.json()).toEqual({ status: "committed", operation });
  const job = required(await f.tick());
  await f.apply(job.commandId);
  expect(
    (await req("GET", `/automation/output-jobs/${job.id}`)).statusCode,
  ).toBe(200);
});
