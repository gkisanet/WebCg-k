/** Disposable local Auth/API fixture. Product MCP never imports DB/admin code. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  automationRunSchema,
  htmlDocumentSchema,
  playoutProjectSchema,
} from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { chromiumHtmlValidator } from "../../apps/api/src/html-validation-renderer";
import { parseConfig } from "../../apps/mcp/src/config";
import { readCredential, saveCredential } from "../../apps/mcp/src/credentials";
import { login } from "../../apps/mcp/src/login";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { newUsage } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { emptyAuthoringDraft } from "./fixtures/authoring";
import { inspectMcpDraft } from "./fixtures/mcp-draft-browser";
import { startMcpRehearsal } from "./fixtures/mcp-rehearsal";
import { mcpData } from "./fixtures/mcp-result";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const run = randomUUID().slice(0, 8);
const out = resolve(`.local/v2/mcp-acceptance-${run}`);
await mkdir(out, { recursive: true, mode: 0o700 });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (role: string) => {
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
};
const authOrigin = "http://127.0.0.1:56441",
  anon = jwt("anon"),
  admin = jwt("service_role");
const email = `mcp-${run}@webcg.local`,
  password = randomBytes(24).toString("base64url");
const created = await fetch(`${authOrigin}/auth/v1/admin/users`, {
  method: "POST",
  headers: {
    apikey: anon,
    authorization: `Bearer ${admin}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ email, password, email_confirm: true }),
});
assert.equal(created.status, 200, "disposable local Auth account");
const actorId = ((await created.json()) as { id: string }).id;
const workspaceId = `mcp-${run}`;
const fixtureDb = process.env.WEBCG_V2_TEST_DATABASE_URL
  ? fixtureDatabaseUrl()
  : null;
const databaseUrl =
  fixtureDb ??
  `postgresql://v2_api:${encodeURIComponent(secrets.apiDb)}@127.0.0.1:56442/webcg_v2_dev`;
const pool = createPool(databaseUrl);
const validationUi = await createServer({
  root: resolve("apps/studio"),
  configFile: resolve("apps/studio/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
});
await validationUi.listen();
assert.ok(validationUi.resolvedUrls?.local[0]);
const app = createApi({
  htmlValidator: chromiumHtmlValidator(
    `${validationUi.resolvedUrls.local[0]}html-validation.html`,
  ),
  pool,
  authenticate: supabaseAuthentication(authOrigin, anon, fetch, true),
});
let outputWorkerProcess: ReturnType<typeof spawn> | undefined;
let resultWorkerProcess: ReturnType<typeof spawn> | undefined;
let resultWorkerExit: Promise<number | null> | undefined;
let outputWorkerLog = "";
let client: Client | undefined;
let rehearsal: Awaited<ReturnType<typeof startMcpRehearsal>> | undefined;
let lostCommandResponse: string | undefined;
let lostRunResponse: string | undefined;
app.addHook("onSend", async (request, reply, payload) => {
  if (
    lostCommandResponse &&
    request.headers["idempotency-key"] === lostCommandResponse &&
    request.url.endsWith("/commands")
  ) {
    lostCommandResponse = undefined;
    reply.raw.destroy();
  }
  if (
    lostRunResponse &&
    request.url.endsWith(`/automation/runs/${lostRunResponse}/resume`)
  ) {
    lostRunResponse = undefined;
    reply.raw.destroy();
  }
  return payload;
});
const checks: string[] = [];
const outputWorkerMode = process.argv.includes("--output-worker");
const preparationWorkerMode =
  process.argv.includes("--preparation-worker") || outputWorkerMode;
const approvalWorkerMode = process.argv.includes("--approval-worker");
const eventRecovery = process.argv.includes("--event-recovery");
const eventOutput = process.argv.includes("--event-output") || eventRecovery;
const eventUpdates = process.argv.includes("--event-updates") || eventOutput;
const alertMode = process.argv.includes("--alerts") || eventUpdates;
const rehearsalMode =
  process.argv.includes("--rehearsal") ||
  eventOutput ||
  approvalWorkerMode ||
  outputWorkerMode;
const automationMode =
  process.argv.includes("--automation") ||
  rehearsalMode ||
  eventUpdates ||
  preparationWorkerMode;
const validationMode = process.argv.includes("--validate");
const validationRequestId = `validation-${run}`;
const credentialFile = resolve(out, "credential.json");
try {
  await migrate(pool);
  await bootstrapWorkspace(pool, {
    workspaceId,
    actorId,
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "asset.use",
      ...(rehearsalMode ? (["playout.rehearse"] as const) : []),
      ...(automationMode || alertMode
        ? (["cuesheet.edit", "playout.edit"] as const)
        : []),
    ],
  });
  const apiOrigin = await app.listen({ host: "127.0.0.1", port: 0 });
  const config = parseConfig({
    apiOrigin,
    credentialFile,
    workspaceIds: [workspaceId],
    allowLocalHttp: true,
  });
  await login(config, { authOrigin, publicKey: anon, email, password });
  checks.push("real Auth login + API identity + 0600 credential");
  const credential = await readCredential(config);
  const get = async (path: string) => {
    const response = await fetch(
      `${apiOrigin}/api/v2/workspaces/${workspaceId}${path}`,
      { headers: { authorization: `Bearer ${credential.accessToken}` } },
    );
    assert.ok(response.ok, `fixture GET ${path}: ${response.status}`);
    return response.json();
  };
  const post = async (
    path: string,
    body: unknown,
    key: string = randomUUID(),
  ) => {
    const response = await fetch(
      `${apiOrigin}/api/v2/workspaces/${workspaceId}${path}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      const errText = await response.text();
      assert.ok(
        response.ok,
        `fixture POST ${path}: ${response.status} - ${errText}`,
      );
    }
    return response.json();
  };
  const gridId = `grid-${run}`,
    htmlId = `html-${run}`;
  await post("/catalog/grid", {
    id: gridId,
    scope: "workspace",
    value: {
      kind: "grid",
      title: "MCP 인수 그리드",
      description: "임시 검증 데이터",
      width: 1920,
      height: 1080,
      columns: 2,
      rows: 1,
      safePercent: 5,
    },
  });
  const document = createHtmlDocument();
  document.html = '<p data-field="headline"></p>';
  document.js = "";
  if (automationMode)
    document.css =
      "p { margin: 0; padding: 48px; font: 80px sans-serif; color: white; background: #123456; }";
  document.fields = [
    { id: "title-field", key: "headline", label: "제목", type: "text" },
  ];
  document.values = { headline: "MCP 인수 문구" };
  if (rehearsalMode)
    document.steps = [
      { id: "intro", label: "Intro" },
      { id: "details", label: "Details" },
    ];
  await post("/catalog/html", {
    id: htmlId,
    scope: "workspace",
    value: {
      kind: "html",
      title: "MCP 인수 HTML",
      description: "임시 검증 데이터",
      width: document.layout.grid.width,
      height: document.layout.grid.height,
      html: document.html,
      document,
    },
  });
  await post(`/catalog/html/${htmlId}/publications`, {
    expectedRevision: 1,
    programId: null,
  });
  const draft = emptyAuthoringDraft(workspaceId, "MCP 인수 네이티브");
  const nativeCreateKey = randomUUID();
  await post("/drafts", { draft }, nativeCreateKey);
  await post(`/drafts/${draft.id}/publish`, { expectedRevision: 1 });
  const env = {
    WEBCG_MCP_API_ORIGIN: apiOrigin,
    WEBCG_MCP_CREDENTIAL_FILE: credentialFile,
    WEBCG_MCP_WORKSPACE_IDS: workspaceId,
    WEBCG_MCP_ALLOW_LOCAL_HTTP: "1",
    ...(rehearsalMode
      ? {
          WEBCG_MCP_REHEARSAL_PROJECTS: JSON.stringify([
            { workspaceId, projectId: `project-${run}` },
          ]),
        }
      : {}),
  };
  let stderr = "";
  const connect = async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/stdio.ts"],
      cwd: resolve("apps/mcp"),
      env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const connected = new Client(
      { name: "webcg-local-acceptance", version: "1" },
      { versionNegotiation: { mode: "auto" } },
    );
    await connected.connect(transport);
    client = connected;
    return connected;
  };
  client = await connect();
  assert.equal((await client.listTools()).tools.length, 29);
  const results: Record<string, unknown> = {};
  const call = async (name: string, args: Record<string, unknown>) => {
    assert.ok(client);
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, `${name}: ${JSON.stringify(result)}`);
    results[name + (args.kind ? `:${args.kind}` : "")] =
      result.structuredContent;
    return result;
  };
  await call("webcg_get_context", {});
  if (alertMode) {
    const base = {
      source: "local-fixture",
      eventId: `event-${run}`,
      mode: "test",
      regions: ["test-area"],
      title: "Fixture event",
      inputs: { headline: "Fixture input" },
      issuedAt: new Date(Date.now() - 2000).toISOString(),
      effectiveAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    };
    const cancellation = {
      ...base,
      messageId: `cancel-${run}`,
      version: 3,
      kind: "cancel",
      referencesVersion: 2,
      raw: "fixture cancellation",
    };
    const first = mcpData(
      await call("webcg_ingest_alert", { workspaceId, message: cancellation }),
    );
    assert.equal(first.state, "cancelled");
    const original = {
      ...base,
      messageId: `original-${run}`,
      version: 1,
      kind: "initial",
      referencesVersion: null,
      raw: "fixture original",
    };
    const late = mcpData(
      await call("webcg_ingest_alert", { workspaceId, message: original }),
    );
    assert.equal(late.state, "cancelled");
    const replay = mcpData(
      await call("webcg_ingest_alert", { workspaceId, message: original }),
    );
    assert.deepEqual(replay.snapshot, late.snapshot);
    const current = mcpData(
      await call("webcg_get_alert", {
        workspaceId,
        source: base.source,
        eventId: base.eventId,
      }),
    );
    assert.equal(current.latestVersion, 3);
    const history = mcpData(
      await call("webcg_list_alert_history", {
        workspaceId,
        source: base.source,
        eventId: base.eventId,
      }),
    );
    assert.equal((history.items as unknown[]).length, 2);
    await writeFile(
      resolve(out, "alerts.json"),
      JSON.stringify({ first, late, current, history }, null, 2),
    );
    checks.push(
      "real stdio immutable event ingestion, exact replay, cancellation-before-original and history",
    );
  }

  const grids = await call("webcg_list_grids", { workspaceId });
  assert.ok(JSON.stringify(grids).includes(gridId));
  await call("webcg_get_grid_context", {
    workspaceId,
    gridId,
    expectedRevision: 1,
    selectedIds: ["row-1-column-1"],
  });
  for (const [kind, id] of [
    ["native", draft.graphicId],
    ["html", htmlId],
  ]) {
    const listed = await call("webcg_list_graphics", { workspaceId, kind });
    assert.ok(JSON.stringify(listed).includes(id ?? "missing"));
    await call("webcg_get_graphic_contract", {
      workspaceId,
      kind,
      id,
      revision: 1,
    });
  }
  checks.push(
    "real stdio SDK auto negotiation + five tools + both publication kinds",
  );
  assert.equal(stderr, "");
  const combined = JSON.stringify(results);
  for (const secret of [
    credential.accessToken,
    password,
    anon,
    admin,
    secrets.jwt,
    secrets.apiDb,
  ])
    assert.ok(!combined.includes(secret));
  await writeFile(
    resolve(out, "sdk-results.json"),
    JSON.stringify(results, null, 2),
  );
  const recipeId = `recipe-${run}`,
    roundId = `round-${run}`,
    cueId = `cue-${run}`,
    projectId = `project-${run}`;
  const runIds = [`first-${run}`, `second-${run}`];
  const recipeBody = {
    workspaceId,
    id: recipeId,
    expectedRevision: 0,
    operationKey: randomUUID(),
    value: {
      title: "MCP 반복 설정",
      publication: { id: htmlId, revision: 1 },
      htmlStep: document.steps[0]?.id,
      bindings: [{ input: "headline", fieldId: "title-field" }],
      outlet: "1TV",
      layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
    },
  };
  const runBodies = runIds.map((id, index) => ({
    workspaceId,
    id,
    recipe: { id: recipeId, revision: 1 },
    title: index === 0 ? "MCP 첫 사건" : "MCP 두 번째 사건",
    inputs: {
      headline:
        rehearsalMode || eventUpdates
          ? index === 0
            ? "MCP first input"
            : "MCP second input"
          : index === 0
            ? "첫 번째 입력"
            : "두 번째 입력",
    },
    target:
      index === 0
        ? {
            kind: "new-round",
            roundId,
            cuesheetId: cueId,
            projectId,
            title: "MCP 반복 회차",
            airDate: null,
            programId: null,
          }
        : { kind: "existing-round", roundId },
  }));
  const eventBase = {
    source: "local-events",
    eventId: `event-update-${run}`,
    mode: "test",
    regions: ["test-area"],
    issuedAt: new Date(Date.now() - 2000).toISOString(),
    effectiveAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  if (eventUpdates) {
    const first = runBodies[0];
    assert.ok(first);
    const ref = {
      source: eventBase.source,
      eventId: eventBase.eventId,
      version: 1,
    };
    await call("webcg_ingest_alert", {
      workspaceId,
      message: {
        ...eventBase,
        version: 1,
        messageId: `event-first-${run}`,
        kind: "initial",
        referencesVersion: null,
        title: first.title,
        inputs: first.inputs,
        raw: "fixture initial",
      },
    });
    Object.assign(first, { alert: ref });
  }
  if (
    automationMode &&
    (!process.argv.includes("--codex") || rehearsalMode || eventUpdates)
  ) {
    await call("webcg_save_automation_recipe", recipeBody);
    await call("webcg_get_automation_recipe", {
      workspaceId,
      id: recipeId,
      revision: 1,
    });
    await call("webcg_list_automation_recipes", { workspaceId });
    for (const body of runBodies) {
      await call("webcg_start_automation_run", body);
      for (let n = 0; n < 2; n++)
        await call("webcg_resume_automation_run", { workspaceId, id: body.id });
      assert.equal(
        mcpData(
          await call("webcg_get_automation_run", { workspaceId, id: body.id }),
        ).status,
        "prepared",
      );
    }
    await call("webcg_list_automation_runs", { workspaceId });
  }
  const draftMode = process.argv.includes("--drafts");
  const aiDraftId = `ai-${run}`;
  const draftCreateKey = randomUUID(),
    draftUpdateKey = randomUUID();
  const studioDraftId = aiDraftId;
  if (draftMode && !process.argv.includes("--codex")) {
    const context = await call("webcg_get_grid_context", {
      workspaceId,
      gridId,
      expectedRevision: 1,
    });
    const layout = htmlDocumentSchema.shape.layout.parse(
      mcpData(context).layout,
    );
    const document = htmlDocumentSchema.parse({
      revision: randomUUID(),
      layout,
      html: '<h1 data-field="headline"></h1>',
      css: "h1 { color: white; background: #123456; padding: 24px; }",
      js: "",
      fields: [{ id: "title", key: "headline", label: "제목", type: "text" }],
      values: { headline: "MCP AI 초안" },
      steps: [{ id: "intro", label: "소개" }],
    });
    const body = {
      workspaceId,
      id: aiDraftId,
      action: "create",
      operationKey: draftCreateKey,
      scope: "private",
      sourceGridRevision: 1,
      title: "MCP 생성 초안",
      description: "인수 검증",
      programId: null,
      document,
    };
    await call("webcg_save_html_draft", body);
    await call("webcg_get_operation", {
      workspaceId,
      action: "catalog.create",
      operationKey: draftCreateKey,
    });
    await call("webcg_get_html_draft", { workspaceId, id: aiDraftId });
    await call("webcg_save_html_draft", {
      ...body,
      action: "update",
      scope: undefined,
      expectedRevision: 1,
      operationKey: draftUpdateKey,
      document: {
        ...document,
        revision: randomUUID(),
        values: { headline: "MCP AI 수정" },
      },
    });
    checks.push("SDK creates, reads, recovers and updates HTML draft");
    const resultFile = resolve(out, "downloaded-operation.json");
    const downloaded = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/operation-download-cli.ts",
        "--workspace",
        workspaceId,
        "--action",
        "catalog.create",
        "--key",
        draftCreateKey,
        "--output",
        resultFile,
      ],
      {
        cwd: resolve("apps/mcp"),
        env: { ...process.env, ...env },
        timeout: 30000,
        maxBuffer: 16384,
      },
    );
    assert.equal(JSON.parse(downloaded.stdout).status, "committed");
    const recoveredFile = JSON.parse(await readFile(resultFile, "utf8"));
    assert.equal(recoveredFile.action, "catalog.create");
    assert.equal(recoveredFile.key, draftCreateKey);
    assert.equal(recoveredFile.result.id, aiDraftId);
    assert.equal(recoveredFile.result.revision, 1);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE workspace_id=$1 AND actor_id=$2 AND action='catalog.create' AND key=$3 AND length(context_key)=64",
          [workspaceId, actorId, draftCreateKey],
        )
      ).rows[0].count,
      1,
    );
    checks.push(
      "real Auth operation-download CLI recovers the original historical result to a verified file",
    );
  }
  if (rehearsalMode) {
    assert.ok(runIds[1]);
    rehearsal = await startMcpRehearsal({
      apiOrigin,
      workspaceId,
      runId: runIds[1],
      out,
      call: async (name, args) => mcpData(await call(name, args)),
      raw: async (name, args) => {
        assert.ok(client);
        return (await client.callTool({ name, arguments: args })) as {
          isError?: boolean;
          [key: string]: unknown;
        };
      },
      post,
      get,
      loseCommandResponse: (key) => {
        lostCommandResponse = key;
      },
    });
  }
  if (process.argv.includes("--codex")) {
    const mcp = {
      command: process.execPath,
      args: ["--import", "tsx", "src/stdio.ts"],
      cwd: resolve("apps/mcp"),
      env,
      enabled_tools: [
        ...(rehearsal?.tools ?? []),
        ...(automationMode
          ? [
              "webcg_save_automation_recipe",
              "webcg_get_automation_recipe",
              "webcg_list_automation_recipes",
              "webcg_start_automation_run",
              "webcg_get_automation_run",
              "webcg_list_automation_runs",
              "webcg_resume_automation_run",
            ]
          : []),
        "webcg_get_context",
        "webcg_list_grids",
        "webcg_get_grid_context",
        "webcg_list_graphics",
        "webcg_get_graphic_contract",
        ...(draftMode
          ? [
              "webcg_get_html_draft",
              "webcg_save_html_draft",
              "webcg_get_operation",
              ...(validationMode
                ? ["webcg_validate_html_draft", "webcg_get_html_validation"]
                : []),
            ]
          : []),
      ],
    };
    const quote = (value: string) => JSON.stringify(value);
    const toml = `{ command = ${quote(mcp.command)}, args = [${mcp.args.map(quote).join(",")}], cwd = ${quote(mcp.cwd)}, env = { ${Object.entries(
      env,
    )
      .map(([key, value]) => `${key} = ${quote(value)}`)
      .join(
        ",",
      )} }, enabled_tools = [${mcp.enabled_tools.map(quote).join(",")}], startup_timeout_sec = 30, default_tools_approval_mode = "approve" }`;
    let prompt =
      "이것은 새 WebCG MCP 서버의 인수 검사입니다. 파일이나 셸을 사용하지 말고 webcg MCP 도구만 사용하세요. 내 작업공간과 그리드 목록을 확인한 뒤 첫 그리드 좌표를 조회하세요. native와 html 게시 그래픽을 각각 나열하고 각 첫 게시본의 입력 계약도 조회하세요. 실제 조회한 작업공간 ID, 그리드 ID와 revision, 두 게시본의 ID와 revision, HTML 제목 기본값을 한국어로 보고하세요. 쓰기나 다른 도구 호출은 하지 마세요.";
    if (draftMode)
      prompt =
        prompt.replace("쓰기나 다른 도구 호출은 하지 마세요.", "") +
        ` 추가로 이 임시 작업공간에 HTML 초안을 실제 생성하고 수정하는 검사를 승인합니다. 별도 승인을 묻지 마세요. get_grid_context가 반환한 layout 전체를 그대로 사용하세요. create: id=${aiDraftId}, operationKey=${draftCreateKey}, scope=private, sourceGridRevision=1, title=MCP 생성 초안, description=인수 검증, programId=null. document는 revision=mcp-ai-initial, html=<h1 data-field="headline"></h1>, css=h1 { color: white; background: #123456; padding: 24px; }, js=빈 문자열, fields=[{id:"title",key:"headline",label:"제목",type:"text"}], values={headline:"MCP AI 초안"}, steps=[{id:"intro",label:"소개"}]로 만드세요. 생성 후 get_operation(catalog.create, 같은 키)과 get_html_draft로 확인하세요. 다음에는 같은 id를 update하며 expectedRevision=1, operationKey=${draftUpdateKey}, scope는 생략, document.revision=mcp-ai-revised와 values.headline=MCP AI 수정만 바꾸고 나머지는 보존하세요. 최종 get_html_draft에서 revision=2와 수정 문구를 확인하세요. 다른 ID 생성이나 게시/송출은 금지합니다.`;
    if (validationMode)
      prompt += ` 마지막으로 같은 초안 id=${aiDraftId}, expectedRevision=2, programId=null, requestId=${validationRequestId}로 webcg_validate_html_draft를 호출하세요. webcg_get_html_validation에서 같은 requestId 결과가 pending이면 다시 조회하고 passed 여부를 보고하세요. 게시 도구는 없습니다.`;
    if (automationMode)
      prompt += ` 이어서 재사용 자동화 7개 도구도 모두 사용하세요. 다음 본문 그대로 설정을 저장하고 get/list로 확인하세요: ${JSON.stringify(recipeBody)}. 이어서 각 실행을 순서대로 start하고 resume 두 번으로 prepared까지 진행하세요: ${JSON.stringify(runBodies)}. 각 run을 get으로 확인하고 마지막에 list도 호출하세요. 두 번째 실행은 첫 번째 실행이 prepared가 된 후 시작해야 합니다. 두 입력이 같은 큐시트/프로젝트 ID인지 보고하세요. 출력은 하지 않습니다.`;
    if (rehearsal) prompt += rehearsal.prompt;
    const output = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolvePromise, reject) => {
      const child = spawn(
        "codex",
        [
          "exec",
          "--ignore-user-config",
          "--ignore-rules",
          "--ephemeral",
          "--sandbox",
          "read-only",
          "--json",
          "-C",
          out,
          "--skip-git-repo-check",
          "-c",
          `mcp_servers.webcg=${toml}`,
          prompt,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "",
        errors = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), 180000);
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        errors += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ code, stdout, stderr: errors });
      });
    });
    let log = output.stdout + output.stderr;
    for (const secret of [
      credential.accessToken,
      password,
      anon,
      admin,
      secrets.jwt,
      secrets.apiDb,
    ])
      log = log.replaceAll(secret, "[redacted]");
    await writeFile(resolve(out, "codex.jsonl"), log);
    assert.equal(
      output.code,
      0,
      "actual Codex acceptance; see sanitized codex.jsonl",
    );
    const completed = output.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter(
        (event) =>
          event.type === "item.completed" &&
          event.item?.type === "mcp_tool_call",
      )
      .map((event) => event.item);
    for (const name of mcp.enabled_tools) {
      const calls = completed.filter(
        (item) => item.server === "webcg" && item.tool === name,
      );
      assert.ok(calls.length > 0, `Codex called ${name}`);
      for (const call of calls) {
        assert.equal(call.status, "completed");
        assert.equal(call.error, null);
        assert.ok(
          !call.result?.isError && !call.result?.is_error,
          `Codex tool ${name} succeeded`,
        );
      }
    }
    for (const id of [workspaceId, gridId, htmlId, draft.graphicId])
      assert.ok(output.stdout.includes(id), "Codex used actual fixture IDs");
    checks.push(
      "Codex CLI natural-language tool calls with matching fixture IDs",
    );
  }
  if (draftMode) {
    const current = await call("webcg_get_html_draft", {
      workspaceId,
      id: studioDraftId,
    });
    const result = mcpData(current);
    assert.equal(result.revision, 2);
    assert.equal(
      htmlDocumentSchema.parse(result.document).values.headline,
      "MCP AI 수정",
    );
    if (validationMode) {
      await call("webcg_validate_html_draft", {
        workspaceId,
        id: studioDraftId,
        expectedRevision: 2,
        programId: null,
        requestId: validationRequestId,
      });
      let result: Record<string, unknown> | undefined;
      for (let i = 0; i < 120; i++) {
        result = mcpData(
          await call("webcg_get_html_validation", {
            workspaceId,
            requestId: validationRequestId,
          }),
        );
        if (result.status !== "pending") break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.equal(result?.status, "passed");
      await writeFile(
        resolve(out, "mcp-validation.json"),
        JSON.stringify(result, null, 2),
      );
      checks.push("MCP validation start + durable result passed");
    }
    await inspectMcpDraft({
      apiOrigin,
      authOrigin,
      publicKey: anon,
      email,
      password,
      workspaceId,
      id: studioDraftId,
      headline: "MCP AI 수정",
      publish: validationMode,
      out,
    });
    const updated = await call("webcg_get_html_draft", {
      workspaceId,
      id: studioDraftId,
    });
    assert.equal(mcpData(updated).revision, 3);
    if (validationMode) {
      const old = mcpData(
        await call("webcg_get_html_validation", {
          workspaceId,
          requestId: validationRequestId,
        }),
      );
      assert.equal(old.status, "stale");
      checks.push(
        "Studio human publication uses revision 3 validation; old MCP result is stale",
      );
    }
    checks.push(
      "Studio library/editor/preview/reload + Studio save visible through MCP revision 3",
    );
  }
  if (automationMode) {
    const runs = [];
    for (const id of runIds) {
      const result = automationRunSchema.parse(
        mcpData(await call("webcg_get_automation_run", { workspaceId, id })),
      );
      assert.equal(result.status, "prepared");
      assert.equal(result.cuesheetId, cueId);
      assert.equal(result.projectId, projectId);
      runs.push(result);
    }
    const sessions = await pool.query(
      "SELECT count(*) FROM v2_authoring.playout_sessions WHERE workspace_id=$1",
      [workspaceId],
    );
    assert.equal(sessions.rows[0].count, rehearsalMode ? "1" : "0");
    await writeFile(
      resolve(out, "automation.json"),
      JSON.stringify(
        {
          recipeId,
          roundId,
          runs,
          outputSessions: Number(sessions.rows[0].count),
        },
        null,
        2,
      ),
    );
    await inspectMcpDraft({
      apiOrigin,
      authOrigin,
      publicKey: anon,
      email,
      password,
      workspaceId,
      id: htmlId,
      headline: "",
      out,
      automation: {
        cuesheetId: cueId,
        projectId,
        headline: rehearsalMode || eventUpdates ? "MCP first input" : undefined,
      },
    });
    checks.push(
      rehearsalMode
        ? "MCP persistent recipe + two runs reuse cuesheet/project; one explicitly opened rehearsal session"
        : "MCP persistent recipe + two runs reuse cuesheet/project, Studio reopens both inputs, output sessions remain zero",
    );
    const exportProject = (await get(`/playout-projects/${projectId}`)).project;
    const exportPublication = await get(`/publications/${draft.graphicId}`);
    for (const target of [
      {
        kind: "playout-project",
        id: projectId,
        revision: exportProject.revision,
      },
      {
        kind: "native-publication",
        id: draft.graphicId,
        revision: exportPublication.definition.revision,
      },
    ]) {
      const output = resolve(out, `downloaded-${target.kind}.json`);
      const downloaded = await promisify(execFile)(
        "corepack",
        [
          "pnpm",
          "run",
          "download:v2:document",
          "--workspace",
          workspaceId,
          "--kind",
          target.kind,
          "--id",
          target.id,
          "--revision",
          String(target.revision),
          "--output",
          output,
        ],
        {
          cwd: resolve("."),
          env: { ...process.env, ...env },
          timeout: 30000,
          maxBuffer: 16384,
        },
      );
      const manifest = JSON.parse(
        downloaded.stdout.trim().split("\n").at(-1) ?? "",
      );
      assert.equal(manifest.status, "downloaded");
      const bytes = await readFile(output);
      const exported = JSON.parse(bytes.toString("utf8"));
      assert.equal(bytes.length, manifest.byteLength);
      assert.equal(exported.workspaceId, workspaceId);
      assert.equal(
        target.kind === "playout-project"
          ? exported.id
          : exported.definition.id,
        target.id,
      );
      assert.equal(
        target.kind === "playout-project"
          ? exported.revision
          : exported.definition.revision,
        target.revision,
      );
    }
    checks.push(
      "real Auth document CLI exports revision-pinned project and native publication files",
    );
    const cueStep = runs[0]?.steps.find(
      (step) => step.action === "cuesheet.create",
    );
    assert.ok(cueStep);
    const cueResultFile = resolve(out, "downloaded-cuesheet-operation.json");
    const cueDownload = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/operation-download-cli.ts",
        "--workspace",
        workspaceId,
        "--action",
        "cuesheet.create",
        "--key",
        cueStep.operationKey,
        "--output",
        cueResultFile,
      ],
      {
        cwd: resolve("apps/mcp"),
        env: { ...process.env, ...env },
        timeout: 30000,
        maxBuffer: 16384,
      },
    );
    assert.equal(JSON.parse(cueDownload.stdout).status, "committed");
    const cueReceipt = JSON.parse(await readFile(cueResultFile, "utf8"));
    assert.equal(cueReceipt.result.cuesheet.id, cueId);
    assert.ok(cueStep.result);
    assert.equal(cueReceipt.result.cuesheet.revision, cueStep.result.revision);
    const currentCue = await get(`/cuesheets/${cueId}`);
    assert.ok(
      currentCue.cuesheet.revision > cueReceipt.result.cuesheet.revision,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
          [workspaceId, actorId, cueStep.operationKey],
        )
      ).rows[0].count,
      1,
    );
    checks.push(
      "real Auth CLI uses verified cuesheet cache and preserves the original revision after later edits",
    );
    const projectStep = runs[0]?.steps.find(
      (step) => step.action === "playout.create",
    );
    assert.ok(projectStep?.result);
    const projectResultFile = resolve(out, "downloaded-project-operation.json");
    const projectDownload = await promisify(execFile)(
      "corepack",
      [
        "pnpm",
        "run",
        "download:v2:operation",
        "--workspace",
        workspaceId,
        "--action",
        "playout.create",
        "--key",
        projectStep.operationKey,
        "--output",
        projectResultFile,
      ],
      {
        cwd: resolve("."),
        env: { ...process.env, ...env },
        timeout: 30000,
        maxBuffer: 16384,
      },
    );
    assert.equal(
      JSON.parse(projectDownload.stdout.trim().split("\n").at(-1) ?? "").status,
      "committed",
    );
    const projectReceipt = JSON.parse(
      await readFile(projectResultFile, "utf8"),
    );
    assert.equal(projectReceipt.result.project.id, projectId);
    assert.equal(
      projectReceipt.result.project.revision,
      projectStep.result.revision,
    );
    assert.deepEqual(
      projectReceipt,
      await get(`/operations/playout.create/${projectStep.operationKey}`),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE workspace_id=$1 AND actor_id=$2 AND action='playout.create' AND key=$3",
          [workspaceId, actorId, projectStep.operationKey],
        )
      ).rows[0].count,
      1,
    );
    checks.push(
      "real Auth project operation CLI matches the original receipt and uses the verified shared cache",
    );
    const libraryProgramId = `library-program-${run}`;
    await post("/programs", { id: libraryProgramId, title: "파일 복구 인수" });
    const designKey = randomUUID(),
      bundleKey = randomUUID();
    await post(
      `/programs/${libraryProgramId}/designs`,
      { id: `design-${run}`, title: "복구 디자인" },
      designKey,
    );
    await post(
      "/bundles",
      {
        id: `bundle-${run}`,
        title: "복구 묶음",
        programId: null,
        designRef: null,
        slotKeys: {},
        items: [
          newUsage(
            cueId,
            workspaceId,
            exportPublication,
            `bundle-item-${run}`,
            "기본",
          ),
        ],
      },
      bundleKey,
    );
    for (const [action, key] of [
      ["program.design.create", designKey],
      ["bundle.publish", bundleKey],
      ["draft.create", nativeCreateKey],
    ]) {
      assert.ok(action && key);
      const output = resolve(out, `downloaded-${action}.json`);
      const downloaded = await promisify(execFile)(
        "corepack",
        [
          "pnpm",
          "run",
          "download:v2:operation",
          "--workspace",
          workspaceId,
          "--action",
          action,
          "--key",
          key,
          "--output",
          output,
        ],
        {
          cwd: resolve("."),
          env: { ...process.env, ...env },
          timeout: 30000,
          maxBuffer: 16384,
        },
      );
      assert.equal(
        JSON.parse(downloaded.stdout.trim().split("\n").at(-1) ?? "").status,
        "committed",
      );
      assert.deepEqual(
        JSON.parse(await readFile(output, "utf8")),
        await get(`/operations/${action}/${key}`),
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
            [workspaceId, actorId, action, key],
          )
        ).rows[0].count,
        1,
      );
    }
    checks.push(
      "real Auth design edit and bundle publish receipts export exact files through the shared verified cache",
    );
    checks.push(
      "real Auth native root CLI and HTML receipt download use source-versioned verified files",
    );
    const indexedCueKey = randomUUID(),
      indexedCueId = `indexed-cue-${run}`;
    await post(
      "/cuesheets",
      { id: indexedCueId, title: "과거 큰 머리말 회수", airDate: null },
      indexedCueKey,
    );
    // Isolated valid legacy fixture: current writes do not accept this large head directly.
    const excluded = Array.from(
      { length: 5000 },
      (_, i) => `${i}-${"a".repeat(120)}`,
    );
    await pool.query(
      "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,designExcludedItemIds}',$4::jsonb) WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
      [workspaceId, actorId, indexedCueKey, JSON.stringify(excluded)],
    );
    const indexedFile = resolve(out, "downloaded-indexed-cuesheet.json");
    const indexedDownload = await promisify(execFile)(
      "corepack",
      [
        "pnpm",
        "run",
        "download:v2:operation",
        "--workspace",
        workspaceId,
        "--action",
        "cuesheet.create",
        "--key",
        indexedCueKey,
        "--output",
        indexedFile,
      ],
      {
        cwd: resolve("."),
        env: { ...process.env, ...env },
        timeout: 30000,
        maxBuffer: 16384,
      },
    );
    assert.equal(
      JSON.parse(indexedDownload.stdout.trim().split("\n").at(-1) ?? "").status,
      "committed",
    );
    assert.deepEqual(
      JSON.parse(await readFile(indexedFile, "utf8")),
      await get(`/operations/cuesheet.create/${indexedCueKey}`),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.operation_result_indexes WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
          [workspaceId, actorId, indexedCueKey],
        )
      ).rows[0].count,
      1,
    );
    checks.push(
      "real Auth root CLI recovers a valid legacy cuesheet header using the bounded part index",
    );
    await pool.query(
      "DELETE FROM v2_authoring.operation_result_indexes WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
      [workspaceId, actorId, indexedCueKey],
    );
    resultWorkerProcess = spawn(
      process.execPath,
      ["--import", "tsx", "src/operation-result-worker.ts"],
      {
        cwd: resolve("apps/api"),
        env: { ...process.env, WEBCG_V2_DATABASE_URL: databaseUrl },
        stdio: "ignore",
      },
    );
    resultWorkerExit = new Promise((resolve, reject) => {
      resultWorkerProcess?.once("error", reject);
      resultWorkerProcess?.once("exit", resolve);
    });
    const preparedFile = resolve(out, "downloaded-prepared-cuesheet.json"),
      preparationId = randomUUID();
    const preparedDownload = await promisify(execFile)(
      "corepack",
      [
        "pnpm",
        "run",
        "download:v2:operation",
        "--workspace",
        workspaceId,
        "--action",
        "cuesheet.create",
        "--key",
        indexedCueKey,
        "--output",
        preparedFile,
        "--prepare",
        "--preparation-id",
        preparationId,
      ],
      {
        cwd: resolve("."),
        env: { ...process.env, ...env },
        timeout: 60000,
        maxBuffer: 16384,
      },
    );
    assert.equal(
      JSON.parse(preparedDownload.stdout.trim().split("\n").at(-1) ?? "")
        .status,
      "committed",
    );
    assert.deepEqual(
      JSON.parse(await readFile(preparedFile, "utf8")),
      JSON.parse(await readFile(indexedFile, "utf8")),
    );
    const preparedState = await get(
      `/operations/cuesheet.create/${indexedCueKey}/result/preparations/${preparationId}`,
    );
    assert.equal(preparedState.status, "ready");
    assert.equal(preparedState.attempts, 1);
    // A real >8MiB head must use bounded segments through the async worker.
    await pool.query(
      "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,designExcludedItemIds}',(SELECT jsonb_agg(n::text||repeat('x',120) ORDER BY n) FROM generate_series(1,70000) n)) WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
      [workspaceId, actorId, indexedCueKey],
    );
    assert.equal(
      (
        await get(
          `/operations/cuesheet.create/${indexedCueKey}/result/preparations/${preparationId}`,
        )
      ).status,
      "stale",
    );
    await pool.query(
      "UPDATE v2_authoring.operations SET result=jsonb_set(jsonb_set(result,'{cuesheet,designSourceRefs}',(SELECT jsonb_object_agg('map-'||n::text,'null'::jsonb) FROM generate_series(1,128) n)),'{cuesheet,fieldVersions}',(SELECT jsonb_object_agg('map-'||n::text,'{\"baseline\":1,\"context\":1,\"data\":{},\"overrides\":{}}'::jsonb) FROM generate_series(1,128) n)) WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
      [workspaceId, actorId, indexedCueKey],
    );
    const segmentedFile = resolve(out, "downloaded-segmented-cuesheet.json");
    const segmentedDownload = await promisify(execFile)(
      "corepack",
      [
        "pnpm",
        "run",
        "download:v2:operation",
        "--workspace",
        workspaceId,
        "--action",
        "cuesheet.create",
        "--key",
        indexedCueKey,
        "--output",
        segmentedFile,
        "--prepare",
      ],
      {
        cwd: resolve("."),
        env: { ...process.env, ...env },
        timeout: 120000,
        maxBuffer: 16384,
      },
    );
    assert.equal(
      JSON.parse(segmentedDownload.stdout.trim().split("\n").at(-1) ?? "")
        .status,
      "committed",
    );
    assert.deepEqual(
      JSON.parse(await readFile(segmentedFile, "utf8")),
      await get(`/operations/cuesheet.create/${indexedCueKey}`),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT format FROM v2_authoring.operation_result_indexes WHERE workspace_id=$1 AND actor_id=$2 AND action='cuesheet.create' AND key=$3",
          [workspaceId, actorId, indexedCueKey],
        )
      ).rows[0]?.format,
      "segments-v1",
    );
    checks.push(
      "real Auth root CLI prepares and downloads a segmented >8MiB cuesheet head with a separate worker",
    );
    resultWorkerProcess.kill("SIGTERM");
    assert.equal(await resultWorkerExit, 0);
    resultWorkerProcess = undefined;
    resultWorkerExit = undefined;
    checks.push(
      "real Auth root CLI asynchronously prepares a legacy cuesheet through a separate worker and polls a verified file",
    );
  }
  if ((rehearsal && approvalWorkerMode) || preparationWorkerMode) {
    const ownerEmail = `mcp-owner-${run}@webcg.local`;
    const ownerResponse = await fetch(`${authOrigin}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: anon,
        authorization: `Bearer ${admin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: ownerEmail,
        password,
        email_confirm: true,
      }),
    });
    assert.equal(ownerResponse.status, 200);
    const ownerId = ((await ownerResponse.json()) as { id: string }).id;
    await pool.query(
      "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities) VALUES($1,$2,ARRAY['draft.read'])",
      [workspaceId, ownerId],
    );
    await pool.query(
      "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1",
      [workspaceId, ownerId],
    );
    const signedIn = await fetch(
      `${authOrigin}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: { apikey: anon, "content-type": "application/json" },
        body: JSON.stringify({ email: ownerEmail, password }),
      },
    );
    assert.equal(signedIn.status, 200);
    const ownerToken = ((await signedIn.json()) as { access_token: string })
      .access_token;
    const ownerPost = async (path: string, body: unknown) => {
      const response = await fetch(
        `${apiOrigin}/api/v2/workspaces/${workspaceId}${path}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${ownerToken}`,
            "content-type": "application/json",
            "idempotency-key": randomUUID(),
          },
          body: JSON.stringify(body),
        },
      );
      assert.ok(response.ok, `fixture owner POST ${path}: ${response.status}`);
      return response.json();
    };
    const runWorker = () =>
      new Promise<string>((resolveWorker, reject) => {
        const child = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            "src/automation-worker.ts",
            "--once",
            ...(preparationWorkerMode ? ["--preparation"] : []),
          ],
          {
            cwd: resolve("apps/api"),
            env: {
              ...process.env,
              WEBCG_V2_DATABASE_URL: databaseUrl,
              WEBCG_V2_APPROVAL_WORKSPACE: workspaceId,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        child.stdout.on("data", (v) => {
          output += String(v);
        });
        child.stderr.on("data", () => {});
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0
            ? resolveWorker(output.trim())
            : reject(Error("approval worker process failed")),
        );
      });
    if (preparationWorkerMode) {
      const grantId = randomUUID();
      const outputGrantId = randomUUID(),
        grantStart = new Date(Date.now() - 1000).toISOString(),
        grantEnd = new Date(Date.now() + 300000).toISOString();
      await ownerPost("/automation/grants", {
        id: grantId,
        actorId,
        purpose: "preparation",
        recipe: { id: recipeId, revision: 1 },
        roundId,
        source: "worker-fixture",
        mode: "test",
        regions: ["서울"],
        inputRules: [{ input: "headline", type: "text", maxLength: 80 }],
        startsAt: grantStart,
        endsAt: grantEnd,
        maxPreparations: 5,
        minIntervalMs: 0,
      });
      const message = (
        version: number,
        kind: "initial" | "correction" | "cancel",
      ) => ({
        source: "worker-fixture",
        eventId: "worker-event",
        messageId: `worker-${version}`,
        version,
        kind,
        referencesVersion: version === 1 ? null : version - 1,
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        effectiveAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 120000).toISOString(),
        mode: "test",
        regions: ["서울"],
        title: "Worker event",
        inputs: {
          headline:
            version === 1
              ? "Independent worker input"
              : "Corrected worker input",
        },
        raw: `fixture-${version}`,
      });
      if (outputWorkerMode) {
        assert.ok(rehearsal);
        await ownerPost("/automation/output-grants", {
          id: outputGrantId,
          preparationGrantId: grantId,
          ...rehearsal.outputController,
          slotId: "worker-left",
          regions: [{ x: 0, y: 0, width: 0.5, height: 1 }],
          priority: 20,
          startsAt: grantStart,
          endsAt: grantEnd,
          cleanupUntil: new Date(Date.parse(grantEnd) + 30000).toISOString(),
          maxDisplayMs: 120000,
          minIntervalMs: 0,
          maxExecutions: 5,
          actions: ["take", "update", "out"],
          steps: ["intro"],
        });
        await rehearsal.stopOperatorHeartbeat();
        outputWorkerProcess = spawn(
          process.execPath,
          ["--import", "tsx", "src/automation-worker.ts", "--output"],
          {
            cwd: resolve("apps/api"),
            env: {
              ...process.env,
              WEBCG_V2_DATABASE_URL: databaseUrl,
              WEBCG_V2_AUTOMATION_WORKSPACE: workspaceId,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        outputWorkerProcess.stdout?.on("data", (v) => {
          outputWorkerLog += String(v);
        });
        outputWorkerProcess.stderr?.on("data", () => {});
      }
      assert.ok(client);
      await client.close();
      client = undefined;
      const evidence: unknown[] = [];
      for (const [version, kind] of [
        [1, "initial"],
        [2, "correction"],
        [3, "cancel"],
      ] as const) {
        await post("/automation/alerts", message(version, kind));
        // Each fresh process resumes one persisted business step.
        const processes = [await runWorker(), await runWorker()];
        const jobs = (await get("/automation/jobs?limit=50")) as {
          items: {
            runId: string;
            status: string;
            request: { alert: { version: number } };
          }[];
        };
        const job = jobs.items.find((j) => j.request.alert.version === version);
        assert.equal(job?.status, kind === "cancel" ? "withdrawn" : "prepared");
        evidence.push({ version, processes, job, mcpDisconnected: true });
        assert.ok(job);
        if (outputWorkerMode) {
          assert.ok(rehearsal);
          const proof = await rehearsal.checkWorkerOutput(
            outputGrantId,
            kind === "cancel"
              ? (
                  [...evidence]
                    .reverse()
                    .find(
                      (e) => !!e && typeof e === "object" && "outputRunId" in e,
                    ) as { outputRunId: string }
                ).outputRunId
              : job.runId,
            kind === "cancel" ? "cleanup" : "display",
            kind,
          );
          evidence.push({ outputRunId: job.runId, ...proof });
          if (version === 1) {
            // Longer than the 15s operator lease, with only the independent worker renewing.
            await new Promise((r) => setTimeout(r, 17000));
            const state = (await get(
              `/playout-projects/${projectId}/sessions/${rehearsal.outputController.sessionId}`,
            )) as {
              session: { lease: { expiresAtMs: number; epoch: number } };
            };
            assert.ok(state.session.lease.expiresAtMs > Date.now());
            assert.equal(
              state.session.lease.epoch,
              rehearsal.outputController.epoch,
            );
            evidence.push({
              autonomousRenewalAfterMs: 17000,
              lease: state.session.lease,
              mcpDisconnected: true,
            });
          }
        }
        const preparedRun = automationRunSchema.parse(
          await get(`/automation/runs/${job.runId}`),
        );
        const preparedProject = playoutProjectSchema.parse(
          (
            (await get(`/playout-projects/${projectId}`)) as {
              project: unknown;
            }
          ).project,
        );
        const positionGu = preparedProject.sequences[0]?.blocks.find(
          (b) => b.sourceItemId === preparedRun.itemId,
        )?.startGu;
        if (kind !== "cancel") assert.notEqual(positionGu, undefined);

        const folder = resolve(out, `worker-${kind}`);
        await mkdir(folder, { recursive: true });
        await inspectMcpDraft({
          apiOrigin,
          authOrigin,
          publicKey: anon,
          email,
          password,
          workspaceId,
          id: htmlId,
          headline: "",
          out: folder,
          automation: {
            cuesheetId: cueId,
            projectId,
            titles:
              kind === "cancel"
                ? ["MCP 첫 사건", "MCP 두 번째 사건"]
                : ["MCP 첫 사건", "MCP 두 번째 사건", "Worker event"],
            ...(kind === "cancel"
              ? {
                  removedTitles: ["Worker event"],
                  headline: outputWorkerMode
                    ? "MCP first input"
                    : "첫 번째 입력",
                  selectedTitle: "MCP 첫 사건",
                  positionGu: preparedProject.sequences[0]?.blocks[0]?.startGu,
                }
              : {
                  selectedTitle: "Worker event",
                  headline:
                    version === 1
                      ? "Independent worker input"
                      : "Corrected worker input",
                  positionGu,
                }),
          },
        });
      }
      await ownerPost(`/automation/grants/${grantId}/revoke`, {});
      const sessions = await pool.query(
        "SELECT count(*)::int AS n FROM v2_authoring.playout_sessions WHERE workspace_id=$1",
        [workspaceId],
      );
      assert.equal(sessions.rows[0].n, outputWorkerMode ? 1 : 0);
      if (outputWorkerMode) {
        await ownerPost(
          `/automation/output-grants/${outputGrantId}/revoke`,
          {},
        );
        outputWorkerProcess?.kill("SIGTERM");
        await rehearsal?.close();
        rehearsal = undefined;
        await writeFile(
          resolve(out, "output-worker.json"),
          JSON.stringify(
            {
              grantId,
              outputGrantId,
              evidence,
              workerLog: outputWorkerLog,
              mcpDisconnected: true,
              operatorHeartbeat: false,
            },
            null,
            2,
          ),
        );
      }
      await writeFile(
        resolve(out, "preparation-worker.json"),
        JSON.stringify(
          { grantId, evidence, outputSessions: sessions.rows[0].n },
          null,
          2,
        ),
      );
      checks.push(
        outputWorkerMode
          ? "separate owner output grant; disconnected MCP and no operator heartbeat; worker TAKE/UPDATE/OUT and scoped transparent pixels"
          : "separate owner grant; disconnected MCP; fresh workers prepare/correct/withdraw; Studio reopens results; no output session",
      );
      client = await connect();
    } else if (rehearsal) {
      const approvalEvidence: unknown[] = [];
      for (const gated of [false, true]) {
        const id = randomUUID();
        const plan = await rehearsal.approvalPlan(gated);
        await ownerPost("/automation/approvals", { ...plan, id, actorId });
        assert.ok(client);
        await client.close();
        client = undefined;
        const worker = await runWorker();
        if (gated) {
          await rehearsal.waitApprovalReady();
          await ownerPost(`/automation/approvals/${id}/revoke`, {});
        }
        const command = await rehearsal.checkApproval(id, gated);
        approvalEvidence.push({
          id,
          gated,
          worker,
          command,
          mcpDisconnected: true,
        });
        client = await connect();
      }
      await writeFile(
        resolve(out, "approval-worker.json"),
        JSON.stringify(
          {
            approvals: approvalEvidence,
            checks: [
              "separate authenticated owner approves exact request",
              "independent worker executes while MCP is disconnected",
              "revocation fences renderer ready",
              "explicit CUT clears output",
            ],
          },
          null,
          2,
        ),
      );
      await rehearsal.close();
      rehearsal = undefined;
      checks.push(
        "separate owner approval and independent worker while MCP disconnected; revoked ready rejected",
      );
    }
  }
  if (rehearsal && !eventOutput) {
    await rehearsal.check();
    checks.push(
      "MCP rehearsal: independent renderer applied, lost response/ACK recovered, manual handoff fences old work",
    );
    await rehearsal.close();
    rehearsal = undefined;
  }
  if (eventUpdates) {
    const before = automationRunSchema.parse(
      mcpData(
        await call("webcg_get_automation_run", { workspaceId, id: runIds[0] }),
      ),
    );
    if (eventOutput) await rehearsal?.showEvent("initial", "MCP first input");
    const evidence: unknown[] = [];
    const versions: [number, "correction" | "cancel"][] = eventRecovery
      ? [
          [2, "correction"],
          [3, "correction"],
          [4, "correction"],
          [5, "cancel"],
        ]
      : [
          [2, "correction"],
          [3, "cancel"],
        ];
    for (const [version, kind] of versions) {
      const expiring = eventRecovery && version === 3;
      const restoring = eventRecovery && version === 4;
      const inputs = {
        headline: expiring
          ? "MCP expiring input"
          : restoring
            ? "MCP recovered input"
            : "MCP corrected input",
      };
      const message = {
        ...eventBase,
        version,
        messageId: `event-${kind}-${version}-${run}`,
        kind,
        referencesVersion: version - 1,
        title: "MCP 첫 사건",
        inputs,
        raw: `fixture ${kind}`,
        ...(expiring
          ? { expiresAt: new Date(Date.now() + 20000).toISOString() }
          : {}),
      };
      if (eventOutput && !expiring && !restoring) await rehearsal?.stageEvent();
      await call("webcg_ingest_alert", { workspaceId, message });
      if (eventOutput && !expiring && !restoring)
        await rehearsal?.fenceEvent(kind);
      const id = `event-${kind}-${version}-${run}`;
      await call("webcg_start_automation_run", {
        workspaceId,
        id,
        recipe: { id: recipeId, revision: 1 },
        title: message.title,
        inputs,
        alert: {
          source: eventBase.source,
          eventId: eventBase.eventId,
          version,
        },
        ...(kind === "cancel" ? { alertAction: "withdraw" } : {}),
        target: { kind: "existing-round", roundId },
      });
      let restoredCueOperationKey: string | undefined;
      if (restoring) {
        lostRunResponse = id;
        assert.ok(client);
        const lost = await client.callTool({
          name: "webcg_resume_automation_run",
          arguments: { workspaceId, id },
        });
        assert.equal(lost.isError, true);
        assert.ok(JSON.stringify(lost).includes("automation_outcome_unknown"));
        await client.close();
        client = await connect();
        const recovered = automationRunSchema.parse(
          mcpData(await call("webcg_get_automation_run", { workspaceId, id })),
        );
        assert.equal(recovered.steps[0]?.status, "committed");
        assert.equal(recovered.steps[1]?.status, "pending");
        restoredCueOperationKey = recovered.steps[0]?.operationKey;
        evidence.push({
          recovery: "stdio reconnect after committed cue response loss",
          run: recovered,
        });
      } else await call("webcg_resume_automation_run", { workspaceId, id });
      const result = automationRunSchema.parse(
        mcpData(await call("webcg_resume_automation_run", { workspaceId, id })),
      );
      assert.equal(result.status, kind === "cancel" ? "withdrawn" : "prepared");
      assert.equal(result.itemId, before.itemId);
      if (restoring) {
        assert.equal(result.steps[0]?.operationKey, restoredCueOperationKey);
        const replay = automationRunSchema.parse(
          mcpData(
            await call("webcg_resume_automation_run", { workspaceId, id }),
          ),
        );
        assert.deepEqual(replay, result);
      }
      evidence.push(result);
      if (eventOutput && kind === "correction")
        await rehearsal?.showEvent(
          eventRecovery ? `corrected-${version}` : "corrected",
          inputs.headline,
          expiring,
          eventRecovery,
        );
      if (expiring) {
        const expiry = Date.parse(message.expiresAt);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, expiry - Date.now() - 3000)),
        );
        await rehearsal?.stageEvent();
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, expiry - Date.now() + 100)),
        );
        const expired = mcpData(
          await call("webcg_get_alert", {
            workspaceId,
            source: message.source,
            eventId: message.eventId,
            version,
          }),
        );
        assert.equal(expired.state, "expired");
        await rehearsal?.fenceEvent("expiry", expiry);
        const withdrawalId = `expiry-withdraw-${run}`;
        await call("webcg_start_automation_run", {
          workspaceId,
          id: withdrawalId,
          recipe: { id: recipeId, revision: 1 },
          title: message.title,
          inputs,
          alert: { source: message.source, eventId: message.eventId, version },
          alertAction: "withdraw",
          target: { kind: "existing-round", roundId },
        });
        await call("webcg_resume_automation_run", {
          workspaceId,
          id: withdrawalId,
        });
        const withdrawal = automationRunSchema.parse(
          mcpData(
            await call("webcg_resume_automation_run", {
              workspaceId,
              id: withdrawalId,
            }),
          ),
        );
        assert.equal(withdrawal.status, "withdrawn");
        assert.equal(withdrawal.itemId, before.itemId);
        evidence.push({ expired, withdrawal });
        continue;
      }
      let restoredPosition: number | undefined;
      if (restoring) {
        const context = mcpData(
          await call("webcg_get_rehearsal_context", {
            workspaceId,
            runId: runIds[1],
          }),
        );
        const project = playoutProjectSchema.parse(context.project);
        assert.equal(project.sequences[0]?.blocks.length, 2);
        restoredPosition = project.sequences[0]?.blocks.find(
          (b) => b.sourceItemId === before.itemId,
        )?.startGu;
        assert.notEqual(restoredPosition, undefined);
      }
      const folder = resolve(
        out,
        eventRecovery ? `event-${kind}-${version}` : `event-${kind}`,
      );
      await mkdir(folder, { recursive: true });
      await inspectMcpDraft({
        apiOrigin,
        authOrigin,
        publicKey: anon,
        email,
        password,
        workspaceId,
        id: htmlId,
        headline: "",
        out: folder,
        automation: {
          cuesheetId: cueId,
          projectId,
          ...(restoring
            ? { selectedTitle: message.title, positionGu: restoredPosition }
            : {}),
          headline: kind === "cancel" ? "MCP second input" : inputs.headline,
          ...(kind === "cancel"
            ? { titles: ["MCP 두 번째 사건"], removedTitles: ["MCP 첫 사건"] }
            : {}),
        },
      });
    }
    if (eventOutput) {
      await rehearsal?.finishEvents();
      checks.push(
        "MCP event output: independent renderer shows correction, rejects late ready after correction/cancel, applies explicit CUT and preserves unrelated output",
      );
      await rehearsal?.close();
      rehearsal = undefined;
    }
    await writeFile(
      resolve(out, "event-updates.json"),
      JSON.stringify(
        {
          runs: evidence,
          checks: [
            "same item and project after correction",
            "Studio renders corrected input",
            "withdrawal removes only related item/block",
            "Studio reload preserves surviving second event",
          ],
        },
        null,
        2,
      ),
    );
    checks.push(
      "MCP event correction/withdrawal reuse mapped item; Studio renders changes and preserves unrelated event",
    );
  }
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [workspaceId, actorId],
  );
  const revoked = await client.callTool({
    name: "webcg_get_grid_context",
    arguments: { workspaceId, gridId },
  });
  assert.equal(revoked.isError, true);
  assert.ok(JSON.stringify(revoked).includes("forbidden"));
  checks.push("membership revocation effective without restart");
  await saveCredential(credentialFile, { ...credential, expiresAt: 1 });
  const expired = await client.callTool({
    name: "webcg_get_context",
    arguments: {},
  });
  assert.equal(expired.isError, true);
  assert.ok(JSON.stringify(expired).includes("login_required"));
  checks.push("expired credential requires login");
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify(
      { checks, workspaceId, gridId, htmlId, nativeId: draft.graphicId },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ evidence: out, checks }, null, 2));
} catch (error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of [password, anon, admin, secrets.jwt, secrets.apiDb])
    message = message.replaceAll(secret, "[redacted]");
  await writeFile(
    resolve(out, "failure.json"),
    JSON.stringify({ message, checks }, null, 2),
  );
  console.error(
    `MCP acceptance failed; sanitized evidence: ${out}/failure.json`,
  );
  process.exitCode = 1;
} finally {
  resultWorkerProcess?.kill("SIGTERM");
  await resultWorkerExit;
  outputWorkerProcess?.kill("SIGTERM");
  await rehearsal?.close();
  await client?.close();
  await app.close();
  await pool.end();
  await validationUi.close();
  await unlink(credentialFile).catch(() => undefined);
}
