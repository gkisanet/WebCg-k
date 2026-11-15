/** Actual local Auth/API motion candidate inspection; fresh disposable workspace only. */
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
import type { Capability, PlayoutProject } from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/s1-project-motion-step/product";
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
const workspace = `project-motion-step-${run}`;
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
  const read = async () =>
    (await api<{ project: PlayoutProject }>(path)).project;
  const sequence = original.sequences[0];
  assert(sequence);
  const firstBlock = sequence.blocks[0];
  assert(firstBlock);
  const entry = (project: PlayoutProject, id = firstBlock.id) => {
    const seq = project.sequences[0];
    const found = [...(seq?.blocks ?? []), ...(seq?.waiting ?? [])].find(
      (b) => b.id === id,
    );
    assert(found && !("kind" in found.usage));
    return found;
  };
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  const projectUrl = url("/playout/motion-project/");
  await page.goto(projectUrl);
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const select = page.getByLabel("프로젝트 모션 시작 단계", { exact: true });
  const apply = page.getByRole("button", {
    name: "프로젝트에 시작 단계 적용",
    exact: true,
  });
  await page
    .getByRole("button", { name: "타임라인 첫 모션", exact: true })
    .click();
  if (!(await select.isVisible()))
    await page
      .getByRole("button", { name: "선택 그래픽", exact: true })
      .click();
  await expect(select).toHaveValue("");
  await select.selectOption("hold");
  await page
    .getByRole("button", { name: "미적용 입력 확인", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "미적용 입력", exact: true }),
  ).toContainText("모션 시작 단계");
  await page.keyboard.press("Escape");
  assert.deepEqual(await read(), original);
  await apply.click();
  await expect
    .poll(async () => entry(await read()).usage)
    .toMatchObject({ motionStep: "hold" });
  await expect(apply).toHaveCount(0);
  assert.deepEqual(await api<CuesheetRecord>(`/cuesheets/${cueId}`), cue);
  check(
    "Project-only step save keeps source cue and unrelated inputs unchanged",
  );

  await select.selectOption("detail");
  await page
    .getByRole("button", { name: "타임라인 둘째 모션", exact: true })
    .click();
  await expect(select).toHaveValue("");
  await page
    .getByRole("button", { name: "타임라인 첫 모션", exact: true })
    .click();
  await expect(select).toHaveValue("detail");
  check(
    "Step drafts survive selection changes while the saved project remains pinned",
  );
  const before = await read();
  await api(
    `${path}/commands`,
    "POST",
    {
      expectedRevision: before.revision,
      edit: {
        kind: "block.motion-step",
        sequenceId: sequence.id,
        blockId: firstBlock.id,
        motionStep: "intro",
      },
    },
    workspace,
    peer,
  );
  await apply.click();
  await expect(
    page.getByText(
      "다른 변경이 있습니다. 입력은 유지됩니다. 최신본을 확인한 뒤 다시 적용하세요.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "최신 프로젝트 확인", exact: true })
    .click();
  const reviewed = page.getByLabel("모션 시작 단계 내 입력 선택", {
    exact: true,
  });
  await expect(reviewed).toBeVisible();
  const reviewApply = page.getByRole("button", {
    name: "선택한 시작 단계 적용",
    exact: true,
  });
  await expect(reviewApply).toBeDisabled();
  await reviewed.check();
  await reviewApply.click();
  await expect
    .poll(async () => entry(await read()).usage)
    .toMatchObject({ motionStep: "detail" });
  await expect(reviewApply).toHaveCount(0);
  check(
    "Two authenticated editors conflict safely; latest comparison requires explicit start selection",
  );
  const canvas = page.getByRole("img", {
    name: "프로젝트 PVW 그래픽 레이어",
    exact: true,
  });
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const c = element as HTMLCanvasElement,
          scale = c.width / 1920;
        return [
          ...(c
            .getContext("2d")
            ?.getImageData(
              Math.round(1000 * scale),
              Math.round(150 * scale),
              1,
              1,
            ).data ?? []),
        ].join(",");
      }),
    )
    .toBe("255,0,0,255");
  await page.reload();
  await page
    .getByRole("button", { name: "타임라인 첫 모션", exact: true })
    .click();
  if (!(await select.isVisible()))
    await page
      .getByRole("button", { name: "선택 그래픽", exact: true })
      .click();
  await expect(select).toHaveValue("detail");
  check(
    "Saved later start renders actual project PVW pixels and reopens unchanged",
  );

  const routePattern = "**/playout-projects/motion-project/commands";
  let dropped = false;
  await context.route(routePattern, async (route) => {
    if (!dropped && route.request().method() === "POST") {
      dropped = true;
      const response = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      assert.equal(response.status(), 200);
      await response.dispose();
      await route.abort("failed");
    } else await route.fallback();
  });
  const revision = (await read()).revision;
  await select.selectOption("");
  await apply.click();
  await page
    .getByRole("button", { name: "저장 결과 확인", exact: true })
    .click();
  await expect(apply).toHaveCount(0);
  await expect(select).toHaveValue("");
  assert.equal((await read()).revision, revision + 1);
  assert.equal(Object.hasOwn(entry(await read()).usage, "motionStep"), false);
  await context.unroute(routePattern);
  check(
    "Lost step-save response recovers its receipt without another revision or duplicate write",
  );

  let project = await read();
  const urgentRequest = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    source: {
      kind: "publication",
      definitionRef: first.instance.definitionRef,
    },
    placement: {
      afterBlockId: null,
      parentBlockId: null,
      trackId: "unavailable-track",
    },
    inputs: { title: "긴급 대기 모션", motionStep: "hold" },
  };
  const proposed = await api<
    import("@webcg/contracts").PlayoutUrgentPreviewResponse
  >(`${path}/urgent-preview`, "POST", urgentRequest);
  assert.equal(proposed.proposal.kind, "waiting");
  const added = await api<{ project: PlayoutProject; entryId: string }>(
    `${path}/urgent-add`,
    "POST",
    { ...urgentRequest, reviewToken: proposed.reviewToken },
  );
  project = added.project;
  await page.reload();
  await page.getByRole("button", { name: "방송 순서", exact: true }).click();
  await page.getByRole("button", { name: /긴급 대기 모션/ }).click();
  if (!(await select.isVisible()))
    await page
      .getByRole("button", { name: "선택 그래픽", exact: true })
      .click();
  await expect(select).toHaveValue("hold");
  await select.selectOption("detail");
  await apply.click();
  await expect
    .poll(async () => entry(await read(), added.entryId).usage)
    .toMatchObject({ motionStep: "detail" });
  await expect(apply).toHaveCount(0);
  const latest = await read();
  const placement = { afterBlockId: null, parentBlockId: null, trackId: null };
  const ready = await api<
    import("@webcg/contracts").PlayoutUrgentPreviewResponse
  >(`${path}/urgent-preview`, "POST", {
    expectedRevision: latest.revision,
    sequenceId: sequence.id,
    source: { kind: "waiting", waitingId: added.entryId },
    placement,
  });
  const placed = await api<{ project: PlayoutProject }>(
    `${path}/waiting-place`,
    "POST",
    {
      expectedRevision: latest.revision,
      sequenceId: sequence.id,
      waitingId: added.entryId,
      placement,
      reviewToken: ready.reviewToken,
    },
  );
  assert.deepEqual(
    entry(placed.project, added.entryId).usage,
    entry(latest, added.entryId).usage,
  );
  check(
    "Urgent waiting entry edits its start in the same panel and preserves it when placed",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "타임라인 긴급 대기 모션", exact: true })
    .click();
  if (!(await select.isVisible()))
    await page
      .getByRole("button", { name: "선택 그래픽", exact: true })
      .click();
  await expect(select).toHaveValue("detail");
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await expect(select).toBeVisible();
    const bounds = await select.boundingBox();
    assert(
      bounds && bounds.x >= 0 && bounds.x + bounds.width <= size.width + 1,
    );
  }
  await page.screenshot({
    path: `${out}/project-motion-step.png`,
    fullPage: true,
  });
  check(
    "Placed urgent starts reopen correctly in the existing desktop inspector at three sizes",
  );
  const readonly = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await readonly.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const r = await readonly.newPage();
  r.on("pageerror", (error) => errors.push(error.message));
  await r.goto(projectUrl);
  await r.getByLabel("이메일", { exact: true }).fill(reader.email);
  await r.getByLabel("비밀번호", { exact: true }).fill(reader.password);
  await r.getByRole("button", { name: "로그인", exact: true }).click();
  await r
    .getByRole("button", { name: "타임라인 긴급 대기 모션", exact: true })
    .click();
  if (
    !(await r
      .getByLabel("프로젝트 모션 시작 단계", { exact: true })
      .isVisible())
  )
    await r.getByRole("button", { name: "선택 그래픽", exact: true }).click();
  await expect(
    r.getByLabel("프로젝트 모션 시작 단계", { exact: true }),
  ).toBeDisabled();
  check("Read-only account inspects project start without enabling edits");
  const commands = await pool.query<{ count: number }>(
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
  console.log(`Passed ${checks.length} actual project motion start scenarios.`);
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
