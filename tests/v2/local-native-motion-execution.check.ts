/** Actual local Auth/API native motion session execution acceptance; fresh disposable workspace only. */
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
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import {
  compileStaticEditor,
  prepareGraphicPublicationPreview,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/s1-motion-execution/product";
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
const workspace = `motion-execution-${run}`;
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
  const { draft } = nativeMotionStepFixture(workspace);
  assert(draft.editorSource?.document.motion);
  const introTrack = draft.editorSource.document.motion.steps[0]?.tracks[0];
  const detailTrack = draft.editorSource.document.motion.steps[2]?.tracks[0];
  assert(introTrack && detailTrack);
  introTrack.durationMs = 5000;
  detailTrack.durationMs = 1000;
  draft.editorSource.document.motion.out.durationMs = 1500;
  draft.scene = compileStaticEditor(draft.editorSource, draft.scene);
  const publication = prepareGraphicPublicationPreview(draft, 1, 1);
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
  // Keep fixture documents stable while other local work changes watched files.
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  // tsx preserves local function names with this helper inside page.evaluate.
  await context.addInitScript("globalThis.__name = value => value");
  await context.route("**/api/v2/**", (route) =>
    route.continue({
      url:
        endpoint +
        new URL(route.request().url()).pathname +
        new URL(route.request().url()).search,
    }),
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
  const readCommand = async (id: string) =>
    (
      await api<{ command: PlayoutExecutionCommand }>(
        `${sessionPath}/commands/${id}`,
      )
    ).command;
  const execute = async (command: object) => {
    const current = await readSession();
    assert(current.lease.holder);
    return api<{
      session: PlayoutExecutionSession;
      command: PlayoutExecutionCommand;
    }>(`${sessionPath}/commands`, "POST", {
      controllerId: current.lease.holder.controllerId,
      epoch: current.lease.epoch,
      expectedProgress: current.progress,
      expectedObservedHash: current.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command,
    });
  };
  const applied = async (id: string) => {
    await expect
      .poll(async () => (await readCommand(id)).status)
      .toBe("applied");
    return readSession();
  };
  const prepare = async () => {
    const current = (await api<{ project: PlayoutProject }>(path)).project;
    return (
      await api<{ preparation: PlayoutOutputPreparation }>(
        `${path}/output-preparations`,
        "POST",
        {
          expectedRevision: current.revision,
          sequenceId: sequence.id,
          blockId: block.id,
          profile: "hd",
        },
      )
    ).preparation;
  };
  const before = await readSession();
  assert(before.lease.holder);
  const bootstrap = await api<{ bootstrapToken: string }>(
    `${sessionPath}/renderer-bootstrap`,
    "POST",
    {
      controllerId: before.lease.holder.controllerId,
      epoch: before.lease.epoch,
    },
  );
  const output = await context.newPage();
  output.on("pageerror", (error) => errors.push(error.message));
  await output.goto(
    `http://127.0.0.1:4179/?mode=rehearsal#bootstrap=${bootstrap.bootstrapToken}`,
  );
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  assert.equal((await readSession()).renderer?.nativeMotion, true);
  assert.equal(new URL(output.url()).hash, "");
  check(
    "Real renderer redeems one-use bootstrap, advertises motion and restores transparent HD output",
  );

  const preparedResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith("/output-preparations") &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  const preparation = (await (await preparedResponse).json())
    .preparation as PlayoutOutputPreparation;
  assert.equal(preparation.candidate.targetBlockId, block.id);
  await expect(
    page.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled();
  const takeResponse = page.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "TAKE", exact: true }).click();
  const takeReply = await takeResponse;
  assert.equal(takeReply.status(), 202);
  const taken = (await takeReply.json()) as {
    command: PlayoutExecutionCommand;
    session: PlayoutExecutionSession;
  };
  assert.deepEqual(taken.session.observed.snapshot.layers, []);
  const firstApplied = await applied(taken.command.id);
  assert.equal(firstApplied.observed.motion?.[0]?.step, "intro");
  assert.equal(firstApplied.observed.motion?.[0]?.playing, true);
  assert((firstApplied.observed.motion?.[0]?.timeMs ?? 6000) < 5000);
  await expect(
    page.getByRole("button", { name: "첫 모션 NEXT", exact: true }),
  ).toBeDisabled();
  check(
    "Existing TAKE applies the first painted motion frame before ACK; playing NEXT stays disabled",
  );

  const pixels = async () =>
    output.evaluate((blockId) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        `[data-output-layer="${blockId}"] canvas`,
      );
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) throw Error("motion output canvas missing");
      const bytes = ctx.getImageData(0, 100, canvas.width, 1).data;
      let first = -1,
        last = -1,
        alpha = 0;
      for (let x = 0; x < canvas.width; x++)
        if (bytes[x * 4 + 3]) {
          if (first < 0) first = x;
          last = x;
          alpha = Math.max(alpha, bytes[x * 4 + 3] ?? 0);
        }
      return { width: canvas.width, height: canvas.height, first, last, alpha };
    }, block.id);
  const early = await pixels();
  assert.equal(early.width, 1920);
  assert.equal(early.height, 1080);
  assert.equal(early.alpha, 255);
  await expect
    .poll(async () => (await pixels()).first)
    .toBeGreaterThan(early.first + 5);
  const previous = (await readSession()).observed.motion?.[0];
  assert(previous?.playing);
  const editStart = async (motionStep: string) => {
    const current = (await api<{ project: PlayoutProject }>(path)).project;
    return (
      await api<{ project: PlayoutProject }>(`${path}/commands`, "POST", {
        expectedRevision: current.revision,
        edit: {
          kind: "block.motion-step",
          sequenceId: sequence.id,
          blockId: block.id,
          motionStep,
        },
      })
    ).project;
  };
  await editStart("detail");
  let fresh = await prepare();
  const update = await execute({
    kind: "update",
    targetBlockId: block.id,
    preparationId: fresh.id,
    digest: fresh.digest,
  });
  const afterUpdate = await applied(update.command.id);
  assert.equal(afterUpdate.observed.motion?.[0]?.step, "intro");
  assert((afterUpdate.observed.motion?.[0]?.timeMs ?? -1) >= previous.timeMs);
  assert((await pixels()).first >= early.first);
  check(
    "Actual HD pixels move without additional commands; UPDATE preserves the running step and time",
  );

  // This observed view uses server-confirmed positions, never a private preview clock.
  await expect(
    page.getByLabel("PGM 모션 관측 프레임", { exact: true }),
  ).toBeVisible();
  const monitor = await page
    .getByLabel("PGM 모션 관측 프레임", { exact: true })
    .evaluate((canvas) => {
      const c = canvas as HTMLCanvasElement;
      const bytes = c
        .getContext("2d")
        ?.getImageData(0, 0, c.width, c.height).data;
      return {
        width: c.width,
        height: c.height,
        painted: bytes?.some((n, i) => i % 4 === 3 && n > 0) ?? false,
      };
    });
  assert(monitor.painted);
  check(
    "Existing PGM monitor reconstructs the last server-confirmed native motion pose",
  );

  await page.screenshot({
    path: `${out}/motion-session-playing.png`,
    fullPage: true,
  });
  await output.screenshot({ path: `${out}/motion-output-playing.png` });
  const expectedProject = await editStart("intro");
  fresh = await prepare();
  const outCommand = await execute({ kind: "out", blockId: block.id });
  await expect.poll(async () => (await pixels()).alpha).toBeLessThan(250);
  assert.notEqual((await readCommand(outCommand.command.id)).status, "applied");
  assert(
    (await readSession()).observed.snapshot.layers.some(
      (l) => l.blockId === block.id,
    ),
  );
  const ended = await applied(outCommand.command.id);
  assert.deepEqual(ended.observed.snapshot.layers, []);
  assert.equal(ended.observed.motion, undefined);
  await expect(output.locator(`[data-output-layer="${block.id}"]`)).toHaveCount(
    0,
  );
  check(
    "Mid-step OUT animates from the current visible pose; removal ACK waits for exit completion",
  );

  const repeat = await execute({
    kind: "take",
    preparationId: fresh.id,
    digest: fresh.digest,
  });
  await applied(repeat.command.id);
  const interrupted = await execute({ kind: "out", blockId: block.id });
  await expect.poll(async () => (await pixels()).alpha).toBeLessThan(250);
  const cut = await execute({ kind: "cut" });
  await applied(cut.command.id);
  await expect(output.locator("[data-output-layer]")).toHaveCount(0);
  await expect
    .poll(async () => (await readCommand(interrupted.command.id)).status)
    .toBe("unconfirmed");
  await new Promise((resolve) => setTimeout(resolve, 1800));
  assert.deepEqual((await readSession()).observed.snapshot.layers, []);
  assert.equal((await readSession()).observed.sequence, cut.command.sequence);
  await expect(output.locator("[data-output-layer]")).toHaveCount(0);
  check(
    "CUT during OUT cancels motion RAF and fences late OUT completion from pixels and server ACK",
  );

  const again = await execute({
    kind: "take",
    preparationId: fresh.id,
    digest: fresh.digest,
  });
  await applied(again.command.id);
  await expect
    .poll(async () => (await readSession()).observed.motion?.[0]?.playing, {
      timeout: 10000,
    })
    .toBe(false);
  assert.equal((await readSession()).observed.motion?.[0]?.timeMs, 5000);
  const hold = await execute({
    kind: "next",
    blockId: block.id,
    expectedStep: "intro",
  });
  await applied(hold.command.id);
  assert.deepEqual(
    (await readSession()).observed.motion?.map(({ step, timeMs, playing }) => ({
      step,
      timeMs,
      playing,
    })),
    [{ step: "hold", timeMs: 0, playing: false }],
  );
  assert.equal((await pixels()).first, 500);
  const detail = await execute({
    kind: "next",
    blockId: block.id,
    expectedStep: "hold",
  });
  await applied(detail.command.id);
  await expect
    .poll(async () => (await readSession()).observed.motion?.[0]?.playing)
    .toBe(false);
  assert.equal((await pixels()).first, 900);
  const last = await execute({
    kind: "next",
    blockId: block.id,
    expectedStep: "detail",
  });
  await applied(last.command.id);
  assert.deepEqual((await readSession()).observed.snapshot.layers, []);
  check(
    "NEXT advances exactly one finished step, holds zero-duration pose and exits after the last step",
  );

  assert.deepEqual(await api<CuesheetRecord>(`/cuesheets/${cueId}`), cue);
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>(path)).project,
    expectedProject,
  );
  assert.deepEqual(errors, []);
  await page.screenshot({
    path: `${out}/motion-session-execution.png`,
    fullPage: true,
  });
  const count = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [workspace],
  );
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        checks,
        pageErrors: errors,
        syntheticPublication: true,
        executionCommands: count.rows[0]?.count,
        outputProfile: "hd",
        initialPixels: early,
        monitor,
      },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} actual motion execution scenarios.`);
} catch (error) {
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages()) {
      await page
        .screenshot({
          path: `${out}/failure-${context.pages().indexOf(page)}.png`,
          fullPage: true,
        })
        .catch(() => {});
      await writeFile(
        `${out}/failure-${context.pages().indexOf(page)}.txt`,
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
