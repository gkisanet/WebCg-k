/** Actual local Auth/API motion recovery and published asset acceptance; fresh disposable workspace only. */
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
  FontAsset,
  GraphicPublication,
  ImageAsset,
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import {
  compileStaticEditor,
  isNativeMotionPlayoutInput,
} from "@webcg/contracts";
import sharp from "sharp";
import type { StoredAsset } from "../../apps/api/src/assets";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const required = <T>(value: T | null | undefined): T => {
  assert(
    value !== undefined && value !== null,
    "required fixture value missing",
  );
  return value;
};
const profile = process.env.WEBCG_MOTION_PROFILE === "uhd" ? "uhd" : "hd";
const out = `.local/v2/s1-motion-recovery/product-${profile}`;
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
const workspace = `motion-recovery-${run}`;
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
const renewals: Array<ReturnType<typeof setInterval>> = [];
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
        capabilities: [
          "draft.read",
          "asset.use",
          "playout.edit",
          "playout.rehearse",
        ],
      },
    ],
  );
  server = await startApi();
  const { draft } = nativeMotionStepFixture(workspace);
  assert(draft.editorSource?.document.motion);
  const introTrack = draft.editorSource.document.motion.steps[0]?.tracks[0];
  const detailTrack = draft.editorSource.document.motion.steps[2]?.tracks[0];
  assert(introTrack && detailTrack);
  introTrack.durationMs = 10000;
  detailTrack.durationMs = 3000;
  draft.editorSource.document.motion.out.durationMs = 1500;
  const catalog = await api<{ items: Array<{ key: string }> }>(
    "/registered-fonts",
  );
  const fontKey =
    catalog.items.find((f) => f.key.includes("suit") && f.key.includes("400"))
      ?.key ?? catalog.items[0]?.key;
  assert(fontKey);
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: fontKey,
  });
  const upload = async (name: string, background: string) => {
    const bytes = await sharp({
      create: { width: 1024, height: 512, channels: 4, background },
    })
      .png()
      .toBuffer();
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}/assets/images?name=${name}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${owner.token}`,
          "idempotency-key": randomUUID(),
          "content-type": "image/png",
        },
        body: bytes,
      },
    );
    assert.equal(response.status, 201);
    return response.json() as Promise<StoredAsset>;
  };
  const blue = await upload("blue.png", "#0000ff"),
    green = await upload("green.png", "#00ff00");
  draft.scene.fonts = [font.descriptor as FontAsset];
  draft.scene.assets = [blue.descriptor as ImageAsset];
  draft.editorSource.fonts = [
    {
      family: "suit",
      weight: 400,
      font: { id: font.id, revision: font.revision },
    },
  ];
  draft.editorSource.document.elements.push(
    {
      ...newGraphicElement("text"),
      id: "headline",
      name: "방송 문구",
      fieldId: "headline",
      x: 100,
      y: 500,
      width: 1000,
      height: 100,
      text: "서버 문구",
      fontFamily: "suit",
      fontWeight: 400,
      bold: false,
    },
    {
      ...newGraphicElement("image"),
      id: "photo",
      name: "방송 사진",
      fieldId: "photo",
      x: 100,
      y: 700,
      width: 128,
      height: 64,
      source: (blue.descriptor as ImageAsset).url,
    },
  );
  required(required(draft.editorSource.document.fields)[0]).default =
    "서버 문구";
  required(draft.editorSource.document.fields).push({
    id: "photo",
    label: "방송 사진",
    type: "image",
    default: { type: "asset", asset: { id: blue.id, revision: blue.revision } },
  });
  required(draft.editorSource.document.motion.steps[0]).tracks.push({
    ...introTrack,
    id: "zoom",
    nodeId: "photo",
    to: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
    keyframes: { scale: [{ id: "peak", at: 0.5, value: 3 }] },
  });
  draft.scene = compileStaticEditor(draft.editorSource, draft.scene);
  draft.form = draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = draft.editorSource.document.elements.map((node) => ({
    nodeId: node.id,
    label: node.name,
    locked: false,
  }));
  await api("/drafts", "POST", { draft, access: { scope: "workspace" } });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  assert.deepEqual(
    publication.definition.editorSource?.document.motion,
    draft.editorSource.document.motion,
  );
  check(
    "Actual publication API pins authored motion, a registered font and uploaded photo without synthetic publication rows",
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
  const createdSession = await api<{ session: PlayoutExecutionSession }>(
    `${path}/sessions`,
    "POST",
    { expectedRevision: original.revision, profile },
  );
  await api(
    `${path}/sessions/${createdSession.session.identity.sessionId}/lease`,
    "POST",
    { kind: "join", controllerId: "main" },
  );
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
  let actor = owner;
  const requests = new Map<string, { body: object; key: string }>();
  const execute = async (command: object, ttl = 20000) => {
    const current = await readSession();
    assert(current.lease.holder);
    const body = {
        controllerId: current.lease.holder.controllerId,
        epoch: current.lease.epoch,
        expectedProgress: current.progress,
        expectedObservedHash: current.observed.hash,
        expiresAtMs: Date.now() + ttl,
        command,
      },
      key = randomUUID();
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${sessionPath}/commands`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${actor.token}`,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify(body),
      },
    );
    assert.equal(response.status, 202, `execute ${JSON.stringify(command)}`);
    const result = (await response.json()) as {
      command: PlayoutExecutionCommand;
      session: PlayoutExecutionSession;
    };
    requests.set(result.command.id, { body, key });
    return result;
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
          profile,
        },
      )
    ).preparation;
  };
  const renew = setInterval(
    () =>
      void (async () => {
        const s = await readSession();
        if (s.lease.holder)
          await api(
            `${sessionPath}/lease`,
            "POST",
            {
              kind: "renew",
              controllerId: s.lease.holder.controllerId,
              expectedEpoch: s.lease.epoch,
            },
            workspace,
            actor,
          );
      })().catch(() => {}),
    2500,
  );
  renewals.push(renew);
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

  const plane = () => output.locator(`[data-block="${block.id}"]`);
  const pixels = async () =>
    plane().evaluate((element) => {
      const canvas = element as HTMLCanvasElement,
        ctx = canvas.getContext("2d");
      if (!ctx) throw Error("canvas context missing");
      const scale = canvas.width / 1920;
      const bytes = ctx.getImageData(
        0,
        Math.round(120 * scale),
        canvas.width,
        1,
      ).data;
      let first = -1;
      for (let x = 0; x < canvas.width; x++)
        if ((bytes[x * 4 + 3] ?? 0) > 0) {
          first = x / scale;
          break;
        }
      const textBytes = ctx.getImageData(
        Math.round(100 * scale),
        Math.round(500 * scale),
        Math.round(1000 * scale),
        Math.round(100 * scale),
      ).data;
      let textHash = 2166136261;
      for (const value of textBytes)
        textHash = Math.imul(textHash ^ value, 16777619) >>> 0;
      return {
        textHash,
        width: canvas.width,
        height: canvas.height,
        first,
        hash: canvas.toDataURL(),
        photo: [
          ...ctx.getImageData(
            Math.round(160 * scale),
            Math.round(732 * scale),
            1,
            1,
          ).data,
        ],
      };
    });
  const take = async () => {
    const p = await prepare();
    return execute({ kind: "take", preparationId: p.id, digest: p.digest });
  };
  const starts = new Map<string, number>();
  output.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/ready")) {
      const id = request.postDataJSON().commandId;
      starts.set(id, (starts.get(id) ?? 0) + 1);
    }
  });
  const forward = (address: string) =>
    endpoint + new URL(address).pathname + new URL(address).search;
  let lostId = "",
    ackAttempts = 0;
  await output.route("**/api/v2/playout-renderer/applied", async (route) => {
    const body = route.request().postDataJSON();
    if (body.kind !== "command") return route.fallback();
    lostId ||= body.commandId;
    if (body.commandId !== lostId) return route.fallback();
    ackAttempts++;
    if (ackAttempts === 1) {
      const response = await route.fetch({
        url: forward(route.request().url()),
      });
      assert.equal(response.status(), 200);
      return route.abort("failed");
    }
    return route.fallback();
  });
  const lost = await take();
  await applied(lost.command.id);
  await expect.poll(() => ackAttempts).toBeGreaterThan(1);
  await plane().evaluate((canvas) =>
    Reflect.set(window, "motionPlane", canvas),
  );
  const live = await pixels();
  assert.equal(live.width, profile === "hd" ? 1920 : 3840);
  assert.deepEqual(live.photo, [0, 0, 255, 255]);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert((await pixels()).first > live.first);
  assert.equal(starts.get(lost.command.id), 1);
  await output.unroute("**/api/v2/playout-renderer/applied");
  const retry = required(requests.get(lost.command.id));
  const repeated = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${sessionPath}/commands`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
        "idempotency-key": retry.key,
      },
      body: JSON.stringify(retry.body),
    },
  );
  assert.equal(repeated.status, 202);
  assert.equal((await repeated.json()).command.id, lost.command.id);
  assert(
    await plane().evaluate(
      (canvas) => Reflect.get(window, "motionPlane") === canvas,
    ),
  );
  assert.equal(starts.get(lost.command.id), 1);
  check(
    "Lost applied response and exact command-key retry preserve the moving canvas and authorize TAKE once",
  );

  const beforeRestart = await readSession();
  await required(server).close();
  server = await startApi();
  await expect
    .poll(async () => (await readSession()).observed.motion?.[0]?.timeMs)
    .toBeGreaterThan(
      required(required(beforeRestart.observed.motion)[0]).timeMs,
    );
  assert.equal((await readSession()).progress, lost.command.sequence);
  assert(
    await plane().evaluate(
      (canvas) => Reflect.get(window, "motionPlane") === canvas,
    ),
  );
  assert.equal(starts.get(lost.command.id), 1);
  check(
    "Actual API process restart resumes observation without replacing the output or re-executing TAKE",
  );

  let rebootSample: { timeMs: number; playing: boolean } | undefined;
  await output.route("**/api/v2/playout-renderer/reboot", async (route) => {
    const response = await route.fetch({ url: forward(route.request().url()) });
    assert.equal(response.status(), 200);
    rebootSample = (await response.json()).session.observed.motion[0];
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.fulfill({ response });
  });
  const generation = required((await readSession()).renderer).generation;
  await output.reload();
  await expect.poll(() => !!rebootSample).toBe(true);
  await expect
    .poll(async () => {
      const state = await readSession();
      return (
        state.renderer?.generation === generation + 1 && state.renderer.restored
      );
    })
    .toBe(true);
  const restored = await readSession();
  assert(rebootSample);
  assert.equal(required(restored.renderer).generation, generation + 1);
  assert.equal(required(required(restored.observed.motion)[0]).step, "intro");
  assert(
    required(required(restored.observed.motion)[0]).timeMs >=
      rebootSample.timeMs,
  );
  assert(
    required(required(restored.observed.motion)[0]).timeMs <
      rebootSample.timeMs + 1200,
    "recovery must not infer motion advancement during the held reboot response",
  );
  assert.equal(restored.progress, lost.command.sequence);
  await output.unroute("**/api/v2/playout-renderer/reboot");
  check(
    "Full renderer reload restores the confirmed step/time/playing; a two-second bootstrap gap does not advance the clock",
  );

  const updateField = async (fieldId: string, value: unknown) => {
    const current = (await api<{ project: PlayoutProject }>(path)).project;
    return api(`${path}/commands`, "POST", {
      expectedRevision: current.revision,
      edit: {
        kind: "block.input",
        sequenceId: sequence.id,
        blockId: block.id,
        fieldId,
        value,
      },
    });
  };
  const beforeUpdate = await readSession();
  const textHash = (await pixels()).textHash;
  await updateField("headline", "사진과 문구 변경 확인");
  await updateField("photo", {
    type: "asset",
    asset: { id: green.id, revision: green.revision },
  });
  const candidate = await prepare();
  const updated = await execute({
    kind: "update",
    targetBlockId: block.id,
    preparationId: candidate.id,
    digest: candidate.digest,
  });
  const updateObserved = await applied(updated.command.id);
  assert.equal(
    required(required(updateObserved.observed.motion)[0]).step,
    "intro",
  );
  assert(
    required(required(updateObserved.observed.motion)[0]).timeMs >=
      required(required(beforeUpdate.observed.motion)[0]).timeMs,
  );
  assert.deepEqual((await pixels()).photo, [0, 255, 0, 255]);
  assert.notEqual((await pixels()).textHash, textHash);
  const textLayer = required(updateObserved.observed.snapshot.layers[0]).input;
  assert(isNativeMotionPlayoutInput(textLayer));
  assert.equal(textLayer.data.values.headline, "사진과 문구 변경 확인");
  await output.screenshot({ path: `${out}/asset-update-${profile}.png` });
  check(
    `Published font/photo bytes render at ${profile}; actual server text/photo UPDATE preserves the step and clock`,
  );

  await expect
    .poll(async () => (await readSession()).observed.motion?.[0]?.playing, {
      timeout: 16000,
    })
    .toBe(false);
  let holdAck = true,
    held: { body: object; token: string } | undefined;
  await output.route("**/api/v2/playout-renderer/applied", async (route) => {
    const body = route.request().postDataJSON();
    if (body.kind === "command" && holdAck) {
      held = { body, token: route.request().headers().authorization ?? "" };
      return route.abort("failed");
    }
    return route.fallback();
  });
  const next = await execute(
    { kind: "next", blockId: block.id, expectedStep: "intro" },
    1500,
  );
  await expect.poll(() => held !== undefined).toBe(true);
  assert.equal((await pixels()).first, 500);
  await expect
    .poll(async () => (await readCommand(next.command.id)).status)
    .toBe("unconfirmed");
  holdAck = false;
  await applied(next.command.id);
  assert.equal(
    required(required((await readSession()).observed.motion)[0]).step,
    "hold",
  );
  assert.equal(starts.get(next.command.id), 1);
  await output.unroute("**/api/v2/playout-renderer/applied");
  check(
    "Lost NEXT ACK becomes unconfirmed; retrying its actual receipt settles one step without repeating NEXT",
  );

  const heldPixels = (await pixels()).hash;
  let readyLost = false;
  await output.route("**/api/v2/playout-renderer/ready", async (route) => {
    if (readyLost) return route.fallback();
    readyLost = true;
    const response = await route.fetch({ url: forward(route.request().url()) });
    assert.equal(response.status(), 200);
    await route.abort("failed");
  });
  const noPermit = await execute({
    kind: "next",
    blockId: block.id,
    expectedStep: "hold",
  });
  await expect
    .poll(async () => (await readCommand(noPermit.command.id)).status)
    .toBe("failed");
  assert.equal((await pixels()).hash, heldPixels);
  assert.equal(
    required(required((await readSession()).observed.motion)[0]).step,
    "hold",
  );
  await output.unroute("**/api/v2/playout-renderer/ready");
  check(
    "Lost ready-permit response preserves the confirmed frame and never starts a speculative NEXT",
  );

  let permitHeld = false,
    releasePermit: (() => void) | undefined;
  const permitGate = new Promise<void>((resolve) => {
    releasePermit = resolve;
  });
  await output.route("**/api/v2/playout-renderer/ready", async (route) => {
    if (permitHeld) return route.fallback();
    const response = await route.fetch({ url: forward(route.request().url()) });
    assert.equal(response.status(), 200);
    permitHeld = true;
    await permitGate;
    try {
      await route.fulfill({ response });
    } catch {
      /* superseded request */
    }
  });
  const delayed = await execute({
    kind: "next",
    blockId: block.id,
    expectedStep: "hold",
  });
  await expect.poll(() => permitHeld).toBe(true);
  assert.equal((await pixels()).hash, heldPixels);
  const priorityCut = await execute({ kind: "cut" });
  await applied(priorityCut.command.id);
  releasePermit?.();
  await new Promise((resolve) => setTimeout(resolve, 600));
  await expect(output.locator("[data-output-layer]")).toHaveCount(0);
  assert.equal(
    (await readSession()).observed.sequence,
    priorityCut.command.sequence,
  );
  assert.equal((await readCommand(delayed.command.id)).status, "unconfirmed");
  await output.unroute("**/api/v2/playout-renderer/ready");
  check(
    "CUT received while a ready permit is delayed cancels the candidate; late permission cannot restart its clock or restore its pixels",
  );

  const moving = await take();
  await applied(moving.command.id);
  const old = await readSession();
  await api(
    `${sessionPath}/lease`,
    "POST",
    { kind: "join", controllerId: "backup" },
    workspace,
    peer,
  );
  await api(`${sessionPath}/lease`, "POST", {
    kind: "transfer",
    controllerId: "main",
    expectedEpoch: old.lease.epoch,
    targetControllerId: "backup",
  });
  actor = peer;
  const fencedCommand = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${sessionPath}/commands`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        controllerId: "main",
        epoch: old.lease.epoch,
        expectedProgress: old.progress,
        expectedObservedHash: old.observed.hash,
        expiresAtMs: Date.now() + 10000,
        command: { kind: "cut" },
      }),
    },
  );
  assert.equal(fencedCommand.status, 409);
  assert.equal((await readSession()).progress, moving.command.sequence);
  const beforeHandover = (await pixels()).first;
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert((await pixels()).first > beforeHandover);
  check(
    "Lease handover retains the current motion; the former holder's epoch cannot CUT or create a new command",
  );

  const late = required(held);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=$3,authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, owner.id, capabilities.filter((c) => c !== "playout.rehearse")],
  );
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-connection",
    "fenced",
  );
  const frozen = (await pixels()).hash;
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((await pixels()).hash, frozen);
  const priorGeneration = required((await readSession()).renderer).generation;
  const current = await readSession();
  const replacement = await api<{ bootstrapToken: string }>(
    `${sessionPath}/renderer-bootstrap`,
    "POST",
    { controllerId: "backup", epoch: current.lease.epoch },
    workspace,
    peer,
  );
  const replacementPage = await context.newPage();
  replacementPage.on("pageerror", (error) => errors.push(error.message));
  await replacementPage.goto(
    `http://127.0.0.1:4179/?mode=rehearsal#bootstrap=${replacement.bootstrapToken}`,
  );
  await expect
    .poll(async () => {
      const state = await readSession();
      return (
        (state.renderer?.generation ?? 0) > priorGeneration &&
        state.renderer?.restored
      );
    })
    .toBe(true);
  assert(required((await readSession()).renderer).generation > priorGeneration);
  assert.equal(
    required(required((await readSession()).observed.motion)[0]).step,
    "intro",
  );
  assert.equal((await pixels()).hash, frozen);
  const oldAck = await fetch(`${endpoint}/api/v2/playout-renderer/applied`, {
    method: "POST",
    headers: { authorization: late.token, "content-type": "application/json" },
    body: JSON.stringify(late.body),
  });
  assert([403, 409].includes(oldAck.status));
  const cut = await execute({ kind: "cut" });
  await applied(cut.command.id);
  await expect(replacementPage.locator("[data-output-layer]")).toHaveCount(0);
  assert.equal((await pixels()).hash, frozen);
  check(
    "Revoked renderer freezes its visible motion; qualified backup restores a new binding and old late reports cannot replace it",
  );

  assert.deepEqual(await api<CuesheetRecord>(`/cuesheets/${cueId}`), cue);
  assert.deepEqual(
    await api<GraphicPublication>(
      `/publications/${draft.graphicId}/revisions/1`,
    ),
    publication,
  );
  assert.deepEqual(errors, []);
  const count = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [workspace],
  );
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        profile,
        checks,
        pageErrors: errors,
        syntheticPublication: false,
        executionCommands: count.rows[0]?.count,
        readyCounts: Object.fromEntries(starts),
        assetTypes: [font.kind, blue.kind, green.kind],
        revokedRendererFrozen: true,
      },
      null,
      2,
    ),
  );
  console.log(
    `Passed ${checks.length} ${profile} recovery and published-asset scenarios.`,
  );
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
  for (const timer of renewals) clearInterval(timer);
  await browser?.close();
  await server?.close();
  await pool.end();
}
