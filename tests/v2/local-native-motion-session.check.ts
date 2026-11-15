/** Actual local Auth/API native motion session candidate inspection; fresh disposable workspace only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect } from "@playwright/test";
import type {
  Capability,
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/s1-motion-session-input/product";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const origin = "http://127.0.0.1:5278",
  endpoint = "http://127.0.0.1:4186",
  auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const signing = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${signing}.${createHmac("sha256", secrets.jwt).update(signing).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8);
const workspace = `motion-session-input-${run}`;
type Account = { id: string; email: string; password: string; token: string };
async function account(role: string): Promise<Account> {
  const email = `graphic-${run}-${role}@webcg.local`,
    password = randomBytes(20).toString("base64url");
  const created = await fetch(`${auth}/admin/users`, {
    method: "POST",
    headers: {
      apikey: anon,
      authorization: `Bearer ${admin}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  assert.equal(created.status, 200, "create isolated graphic account");
  const id = ((await created.json()) as { id: string }).id;
  const login = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200, "actual local Auth password grant");
  return {
    id,
    email,
    password,
    token: ((await login.json()) as { access_token: string }).access_token,
  };
}
const owner = await account("owner"),
  reader = await account("reader"),
  peer = await account("peer");
const capabilities: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "asset.upload",
  "asset.use",
  "font.register",
  "cuesheet.edit",
  "playout.edit",
  "playout.rehearse",
];
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);

async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4186, "127.0.0.1", () =>
      probe.close((e) => (e ? reject(e) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/api-process.log`, { flags: "a" });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: `${process.cwd()}/apps/api`,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4186",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timeout);
      }
    } else await closed;
    log.end();
    await finished(log);
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null)
        throw Error("API process exited; see local process log");
      try {
        if ((await fetch(`${endpoint}/api/v2/session`)).status === 401)
          return { close };
      } catch {
        /* Starting the disposable local API child. */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error("Local API readiness timeout");
  } catch (error) {
    await close();
    throw error;
  }
}

let server: Awaited<ReturnType<typeof startApi>> | undefined,
  browser: Browser | undefined;
const checks: string[] = [],
  errors: string[] = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  workspaceId = workspace,
  actor = owner,
): Promise<T> {
  const response = await fetch(
    `${endpoint}/api/v2/workspaces/${workspaceId}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${actor.token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  assert(response.ok, `${method} fixture API ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const url = (
  path: string,
  workspaceId = workspace,
  query: Record<string, string> = {},
) =>
  `${origin}${path}?${new URLSearchParams({ workspace: workspaceId, ...query })}`;

try {
  await migrate(pool);
  await bootstrapWorkspace(
    pool,
    {
      workspaceId: workspace,
      actorId: owner.id,
      jobRole: "designer",
      capabilities,
    },
    [
      {
        workspaceId: workspace,
        actorId: reader.id,
        jobRole: "reporter",
        capabilities: ["draft.read", "asset.use"],
      },
      {
        workspaceId: workspace,
        actorId: peer.id,
        jobRole: "designer",
        capabilities: ["draft.read", "asset.use", "playout.edit"],
      },
    ],
  );
  server = await startApi();
  const { draft, publication } = nativeMotionStepFixture(workspace);
  await api("/drafts", "POST", { draft, access: { scope: "workspace" } });
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,1,$3,1,$4,$5::jsonb)`,
    [
      workspace,
      draft.graphicId,
      draft.id,
      owner.id,
      JSON.stringify(publication),
    ],
  );
  const cueId = "motion-cue";
  const first = newUsage(cueId, workspace, publication, "first", "첫 모션"),
    second = newUsage(cueId, workspace, publication, "second", "둘째 모션");
  await api("/cuesheets", "POST", {
    id: cueId,
    title: "프로젝트 모션 원천",
    airDate: null,
  });
  const cue = await api<CuesheetRecord>(`/cuesheets/${cueId}`, "PUT", {
    expectedRevision: 1,
    title: "프로젝트 모션 원천",
    airDate: null,
    items: [
      newSection(cueId, workspace, "section", "모션 꼭지"),
      first,
      second,
    ],
  });
  const { project: original } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "motion-project",
      title: "프로젝트 모션 단계",
      outlet: "1TV",
      cuesheet: { id: cueId, expectedRevision: cue.cuesheet.revision },
      layout: {},
    },
  );
  const path = "/playout-projects/motion-project";
  const sequence = original.sequences[0];
  const block = sequence?.blocks[0];
  assert(sequence && block);
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  // tsx preserves local function names with this helper inside page.evaluate.
  await context.addInitScript("globalThis.__name = value => value");
  await context.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url("/playout/motion-project/"));
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page
    .getByRole("button", { name: "타임라인 첫 모션", exact: true })
    .click();
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "리허설 연결과 조작권" });
  await dialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  const sessions = await api<{ sessions: PlayoutExecutionSession[] }>(
    `${path}/sessions`,
  );
  const session = sessions.sessions[0];
  assert(session);
  const sessionPath = `${path}/sessions/${session.identity.sessionId}`;
  const readSession = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  const before = await readSession();
  const response = page.waitForResponse(
    (response) =>
      response.url().endsWith("/output-preparations") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  const preparedResponse = await response;
  assert.equal(preparedResponse.status(), 201);
  const preparation = (await preparedResponse.json())
    .preparation as PlayoutOutputPreparation;
  const input = preparation.candidate.layers[0]?.input;
  assert(input && "kind" in input && input.kind === "native-motion");
  assert.equal(input.step, "intro");
  await expect(page.locator(".playout-prepared-target")).toContainText(
    "첫 모션",
  );
  assert.deepEqual((await readSession()).observed, before.observed);
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>(path)).project,
    original,
  );
  check(
    "Authenticated existing candidate preparation stores exact motion material without changing observed output or source",
  );
  await expect(
    page.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeDisabled();
  await expect(page.locator(".playout-next-action")).toContainText(
    "모션 후보는 저장됐지만 세션 실행 연결이 아직 완료되지 않았습니다.",
  );
  check(
    "Existing TAKE control explicitly keeps motion execution gated after a successful candidate save",
  );

  const moduleRoot = `${process.cwd()}/apps/renderer/src`;
  const rejected = await page.evaluate(
    async ({ moduleRoot, preparation }) => {
      const contractsUrl = `/@fs/${moduleRoot}/../../../packages/contracts/src/index.ts`;
      const contracts = (await import(
        contractsUrl
      )) as typeof import("@webcg/contracts");
      const bufferUrl = `/@fs/${moduleRoot}/StaticOutputBuffer.ts`;
      const sessionUrl = `/@fs/${moduleRoot}/SessionOutputBuffer.ts`;
      const compositeUrl = `/@fs/${moduleRoot}/SessionCompositeOutput.ts`;
      const { StaticOutputBuffer } = (await import(
        bufferUrl
      )) as typeof import("../../apps/renderer/src/StaticOutputBuffer");
      const { SessionOutputBuffer } = (await import(
        sessionUrl
      )) as typeof import("../../apps/renderer/src/SessionOutputBuffer");
      const { SessionCompositeOutput } = (await import(
        compositeUrl
      )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
      let fetched = 0;
      const settings = {
        profile: "hd" as const,
        fetchAsset: async () => {
          fetched++;
          throw Error("transport must not be used");
        },
      };
      const node = () => {
        const canvas = document.createElement("canvas");
        document.body.append(canvas);
        return canvas;
      };
      const candidateCanvas = node(),
        sessionCanvas = node(),
        compositeCanvas = node();
      const candidate = new StaticOutputBuffer(candidateCanvas, settings);
      const session = new SessionOutputBuffer(sessionCanvas, settings);
      const composite = new SessionCompositeOutput(compositeCanvas, settings);
      try {
        const candidateResult = await candidate.prepare(preparation);
        const snapshot = contracts.takePlayoutOutputSnapshot(
          contracts.createPlayoutOutputSnapshot({
            workspaceId: preparation.candidate.workspaceId,
            projectId: preparation.candidate.project.id,
            profile: "hd",
          }),
          preparation,
        );
        const bytes = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(
            contracts.playoutOutputSnapshotKey(snapshot),
          ),
        );
        const hash = Array.from(new Uint8Array(bytes), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("");
        const sessionResult = await session.prepare(snapshot, hash);
        const compositeResult = await composite.prepare(snapshot, hash);
        return { candidateResult, sessionResult, compositeResult, fetched };
      } finally {
        candidate.dispose();
        session.dispose();
        composite.dispose();
        candidateCanvas.remove();
        sessionCanvas.remove();
        compositeCanvas.remove();
      }
    },
    { moduleRoot, preparation },
  );
  assert.equal(rejected.candidateResult.status, "failed");
  assert.equal(rejected.sessionResult.status, "failed");
  assert.equal(rejected.compositeResult.status, "ready");
  assert.equal(rejected.fetched, 0);
  check(
    "Real browser static buffers reject motion; native composite preparation stays private before an authorized commit",
  );

  const select = page.getByLabel("프로젝트 모션 시작 단계", { exact: true });
  if (!(await select.isVisible()))
    await page
      .getByRole("button", { name: "선택 그래픽", exact: true })
      .click();
  await select.selectOption("detail");
  await page
    .getByRole("button", { name: "프로젝트에 시작 단계 적용", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "프로젝트에 시작 단계 적용",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(page.locator(".playout-prepared-target")).toContainText(
    "다시 준비 필요",
  );
  const nextResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/output-preparations") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  const next = (await (await nextResponse).json())
    .preparation as PlayoutOutputPreparation;
  const nextInput = next.candidate.layers[0]?.input;
  assert(
    nextInput && "kind" in nextInput && nextInput.kind === "native-motion",
  );
  assert.equal(nextInput.step, "detail");
  assert.notEqual(next.digest, preparation.digest);
  const reopened = await api<{ preparation: PlayoutOutputPreparation }>(
    `${path}/output-preparations/${preparation.id}`,
  );
  assert.deepEqual(reopened.preparation, preparation);
  assert.deepEqual((await readSession()).observed, before.observed);
  check(
    "Project-only start edits require a fresh candidate while the previous fixed candidate and observed output stay unchanged",
  );
  await page.screenshot({
    path: `${out}/motion-session-candidate.png`,
    fullPage: true,
  });
  const commands = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal(commands.rows[0]?.count, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(await api<CuesheetRecord>(`/cuesheets/${cueId}`), cue);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        checks,
        pageErrors: errors,
        syntheticPublication: true,
        executionCommands: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    `Passed ${checks.length} actual motion session candidate scenarios.`,
  );
} catch (error) {
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages()) {
      await page
        .screenshot({ path: `${out}/failure.png`, fullPage: true })
        .catch(() => {});
      await writeFile(
        `${out}/failure.txt`,
        await page
          .locator("body")
          .innerText()
          .catch(() => "unavailable"),
      );
    }
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await pool.end();
}
