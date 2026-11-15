/** Actual local Auth/API/renderer acceptance for PGM failure reasons and a
 * command left without an output window. Fresh disposable workspace only. */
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
import {
  type Capability,
  compileStaticEditor,
  type GraphicPublication,
  type ImageAsset,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import sharp from "sharp";
import type { StoredAsset } from "../../apps/api/src/assets";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool } from "../../apps/api/src/db";
import { emptyStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-command-failure";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const studio = "http://127.0.0.1:5278",
  port = Number(process.env.WEBCG_V2_COMMAND_FAILURE_API_PORT ?? 4188),
  endpoint = `http://127.0.0.1:${port}`,
  auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const signing = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${signing}.${createHmac("sha256", secrets.jwt).update(signing).digest("base64url")}`;
};
const anon = jwt("anon"),
  run = randomUUID().slice(0, 8),
  workspace = `command-failure-${run}`,
  title = "해상도 부족 헤드라인",
  silentReason = "출력 창이 응답하지 않습니다. 출력 창을 다시 여세요.";
const email = `command-failure-${run}@webcg.local`,
  password = randomBytes(20).toString("base64url");
const capabilities: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "asset.upload",
  "asset.use",
  "cuesheet.edit",
  "playout.edit",
  "playout.rehearse",
];
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const checks: string[] = [],
  errors: string[] = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
let token = "";
let browser: Browser | undefined;
let closeApi: (() => Promise<void>) | undefined;

async function api<T>(path: string, method = "GET", body?: unknown) {
  const response = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () =>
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
      WEBCG_V2_API_PORT: String(port),
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  closeApi = async () => {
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
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("API exited; see process log");
    try {
      if ((await fetch(`${endpoint}/api/v2/session`)).status === 401) return;
    } catch {
      /* Starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("Local API readiness timeout");
}

try {
  const created = await fetch(`${auth}/admin/users`, {
    method: "POST",
    headers: {
      apikey: anon,
      authorization: `Bearer ${jwt("service_role")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  assert.equal(created.status, 200, "create isolated account");
  const actorId = ((await created.json()) as { id: string }).id;
  const login = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  token = ((await login.json()) as { access_token: string }).access_token;
  await bootstrapWorkspace(pool, {
    workspaceId: workspace,
    actorId,
    jobRole: "designer",
    capabilities,
  });
  await startApi();

  // The reported photo: 928×874 cannot fill a 1144×148 cover box without upscaling.
  const photoBytes = await sharp({
    create: { width: 928, height: 874, channels: 4, background: "#2f6f8f" },
  })
    .png()
    .toBuffer();
  const uploaded = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/assets/images?name=headline.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
        "content-type": "image/png",
      },
      body: photoBytes,
    },
  );
  assert.equal(uploaded.status, 201);
  const photo = (await uploaded.json()) as StoredAsset;
  const draft = emptyStaticEditorDraft(workspace, title);
  const source = draft.editorSource;
  assert(source);
  source.document.background = "#00000000";
  source.document.elements = [
    {
      ...newGraphicElement("image"),
      id: "photo",
      name: "헤드라인 사진",
      x: 161,
      y: 806,
      width: 1144,
      height: 148,
      source: (photo.descriptor as ImageAsset).url,
    },
  ];
  draft.scene.assets = [photo.descriptor as ImageAsset];
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.form = draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = [
    { nodeId: "photo", label: "헤드라인 사진", locked: false },
  ];
  await api("/drafts", "POST", { draft, access: { scope: "workspace" } });
  const { publication } = await api<{ publication: GraphicPublication }>(
    `/drafts/${draft.id}/publish`,
    "POST",
    { expectedRevision: 1 },
  );
  await api("/cuesheets", "POST", { id: "cue", title, airDate: null });
  const cue = await api<CuesheetRecord>("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title,
    airDate: null,
    items: [
      newSection("cue", workspace, "section", "헤드라인"),
      newUsage("cue", workspace, publication, "headline", "헤드라인"),
    ],
  });
  let { project } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "failure-project",
      title,
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision },
      layout: {},
    },
  );
  const sequence = project.sequences[0];
  const block = sequence?.blocks[0];
  assert(sequence && block);
  // The reported block faded in and out, which takes the composite output path.
  ({ project } = await api<{ project: PlayoutProject }>(
    "/playout-projects/failure-project/commands",
    "POST",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "block.transitions",
        sequenceId: sequence.id,
        blockId: block.id,
        transitions: {
          in: { kind: "fade", durationMs: 500 },
          out: { kind: "fade", durationMs: 300 },
        },
      },
    },
  ));
  check("Fixture: 928×874 photo in a 1144×148 cover box with fade transitions");

  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  // Keep the documents stable while other local work changes watched files.
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.route("**/api/v2/**", (route) => {
    const original = new URL(route.request().url());
    return route.continue({
      url: `${endpoint}${original.pathname}${original.search}`,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(`studio: ${error.message}`));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(
    `${studio}/playout/failure-project/?workspace=${encodeURIComponent(workspace)}`,
  );
  await page.getByLabel("이메일", { exact: true }).fill(email);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  const connection = page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
  await connection
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    connection.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const { sessions } = await api<{ sessions: PlayoutExecutionSession[] }>(
    "/playout-projects/failure-project/sessions",
  );
  const sessionPath = `/playout-projects/failure-project/sessions/${sessions[0]?.identity.sessionId}`;
  const readSession = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  const readCommand = async (id: string) =>
    (
      await api<{ command: PlayoutExecutionCommand }>(
        `${sessionPath}/commands/${id}`,
      )
    ).command;
  const openOutput = async (trigger: () => Promise<void>) => {
    const popup = page.context().waitForEvent("page");
    await trigger();
    const output = await popup;
    output.on("pageerror", (error) => errors.push(`output: ${error.message}`));
    await expect(output.locator("#scene")).toHaveAttribute(
      "data-output",
      "committed",
    );
    await expect
      .poll(async () => (await readSession()).renderer?.restored)
      .toBe(true);
    return output;
  };
  let output = await openOutput(() =>
    connection
      .getByRole("button", { name: "출력 창 열기", exact: true })
      .click(),
  );
  await connection.getByRole("button", { name: "닫기", exact: true }).click();
  const status = page.locator(".playout-execution-status");
  const nextAction = page.locator(".playout-next-action");
  const take = page.getByRole("button", { name: "TAKE", exact: true });
  const clickTake = async () => {
    const receipt = page.waitForResponse(
      (response) =>
        /\/sessions\/[^/]+\/commands$/.test(new URL(response.url()).pathname) &&
        response.request().method() === "POST",
    );
    await take.click();
    const response = await receipt;
    assert.equal(response.status(), 202);
    return ((await response.json()) as { command: PlayoutExecutionCommand })
      .command;
  };

  await page
    .getByRole("button", { name: `타임라인 헤드라인`, exact: true })
    .click();
  await page
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  await expect(
    page.getByText("TAKE 대상: 헤드라인", { exact: true }),
  ).toBeVisible();
  const failedTake = await clickTake();
  await expect
    .poll(async () => (await readCommand(failedTake.id)).status)
    .toBe("failed");
  const failed = await readCommand(failedTake.id);
  assert.equal(failed.reason, "render_failed");
  assert.equal(failed.detail?.code, "image_resolution_insufficient");
  const failureButton = status.getByRole("button", {
    name: "명령 실패 이유 보기",
    exact: true,
  });
  await expect(failureButton).toHaveText("명령 실패");
  await failureButton.click();
  const failureDialog = page.getByRole("dialog", { name: "명령 실패 이유" });
  await expect(failureDialog).toContainText(
    "사진 해상도가 출력 크기보다 작습니다.",
  );
  await expect(failureDialog).toContainText(
    "필요 1144×1078px · 사진 영역 928×874px",
  );
  await expect(failureDialog).toContainText(
    "더 큰 사진으로 바꾸거나 그래픽에서 사진 칸을 줄이세요.",
  );
  await expect(failureDialog).toContainText("TAKE · 헤드라인");
  await page.screenshot({ path: `${out}/failure-reason.png` });
  check(
    `Failed TAKE stores ${failed.detail?.code} (${failed.detail?.message}) and '명령 실패' opens its reason`,
  );
  await page.keyboard.press("Escape");
  await expect(failureDialog).toBeHidden();

  // The reported incident: the output window disappears right before TAKE.
  await expect(take).toBeEnabled();
  await output.close();
  const stranded = await clickTake();
  await expect(nextAction).toHaveText(silentReason, { timeout: 15000 });
  await expect(status).toContainText("출력 창 응답 없음");
  await expect(
    page.getByRole("button", { name: "송출 후보 준비", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: `${out}/output-silent.png` });
  check(
    "A closed output window turns the pending TAKE's wait into the reopen-output guidance",
  );
  await expect
    .poll(async () => (await readCommand(stranded.id)).status, {
      timeout: 30000,
    })
    .toBe("unconfirmed");
  const lapsed = await readCommand(stranded.id);
  assert.equal(lapsed.reason, "expired_or_fenced");
  assert.equal(lapsed.readyAtMs, null);
  const afterLapse = await readSession();
  assert.equal(afterLapse.pendingCommandId, null);
  assert.equal(afterLapse.reconciliationRequired, true);
  const lapseButton = status.getByRole("button", {
    name: "적용 확인 불가 이유 보기",
    exact: true,
  });
  await expect(lapseButton).toBeVisible();
  await expect(nextAction).toHaveText(silentReason);
  await lapseButton.click();
  const lapseDialog = page.getByRole("dialog", { name: "적용 확인 불가 이유" });
  await expect(lapseDialog).toContainText("화면에는 반영되지 않았습니다.");
  await expect(lapseDialog).toContainText("출력 창을 다시 여세요.");
  await page.screenshot({ path: `${out}/lapsed-command.png` });
  check(
    `The server expired the TAKE ${lapsed.expiresAtMs - lapsed.acceptedAtMs} ms after acceptance without any renderer and unlocked the controls`,
  );
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "출력창 메뉴", exact: true }).click();
  output = await openOutput(() =>
    page.getByRole("menuitem", { name: "출력 창 열기", exact: true }).click(),
  );
  await expect(status).toContainText("투명 출력 확인됨");
  await expect(take).toBeEnabled();
  assert.equal((await readSession()).reconciliationRequired, false);
  await page.screenshot({ path: `${out}/output-reopened.png` });
  check("Reopening the output window restores the confirmed frame and TAKE");
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/validation.json`,
    JSON.stringify({ workspace, checks, errors }, null, 2),
  );
} finally {
  await browser?.close();
  await closeApi?.();
  await pool.end();
}
