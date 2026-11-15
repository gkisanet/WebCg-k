/** Approved urgent graphic and waiting-list acceptance using new disposable local fixtures. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page, type Response } from "@playwright/test";
import {
  type Capability,
  findElement,
  type GraphicPublication,
  type GraphicUsage,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import sharp from "sharp";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_V2_URGENT_OUTPUT_DIR ?? ".local/v2/playout-urgent/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const studio = "http://127.0.0.1:5278";
const rendererPort = Number(process.env.WEBCG_V2_URGENT_RENDERER_PORT ?? 5277);
assert(
  Number.isInteger(rendererPort) &&
    rendererPort >= 1024 &&
    rendererPort <= 65535,
);
const rendererOrigin = `http://127.0.0.1:${rendererPort}`;
const reuseRenderer = process.env.WEBCG_V2_URGENT_REUSE_RENDERER === "1";
const endpoint = "http://127.0.0.1:4186";
const auth = "http://127.0.0.1:56441/auth/v1";
const run = randomUUID().slice(0, 8);
const workspace = `urgent-team-${run}`;
const title = "긴급 추가 웹 검증";
type Account = { id: string; email: string; password: string; token: string };
const accounts: Record<string, Account> = {};
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
};
const anon = jwt("anon");
const grants: Record<string, Capability[]> = {
  A: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "asset.use",
    "font.register",
    "asset.upload",
    "playout.edit",
    "playout.rehearse",
  ],
  B: ["draft.read", "asset.use"],
  C: ["draft.read", "asset.use"],
};
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const processes: Array<{ close: () => Promise<void> }> = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: string[] = [];
const errors: string[] = [];
const transport: Array<{
  method: string;
  path: string;
  status?: number;
  code?: string;
}> = [];
const measurements: Array<{ label: string; frames: unknown }> = [];
function required<T>(value: T | undefined): T {
  assert(value !== undefined);
  return value;
}
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
const clean = (message: string) => {
  let value = message
    .replace(/([?#]bootstrap=)[^\s]+/g, "$1[redacted]")
    .replace(/(Bearer )[A-Za-z0-9._-]+/g, "$1[redacted]");
  for (const account of Object.values(accounts))
    for (const secret of [account.token, account.password])
      value = value.replaceAll(secret, "[redacted]");
  return value;
};
async function ownProcess(
  port: number,
  name: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  ready: () => Promise<boolean>,
) {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/${name}-process.log`, {
    flags: "a",
    mode: 0o600,
  });
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    }
    await closed;
    log.end();
    await finished(log);
  };
  processes.push({ close });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`${name} exited; see process log`);
    try {
      if (await ready()) return;
    } catch {
      /* Starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${name} readiness timeout`);
}
async function request(
  path: string,
  method = "GET",
  body?: unknown,
  actor = "A",
  key: string = randomUUID(),
) {
  return fetch(`${endpoint}/api/v2/workspaces/${workspace}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accounts[actor]?.token}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  });
}
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  actor = "A",
  key?: string,
): Promise<T> {
  const response = await request(path, method, body, actor, key);
  assert(
    response.ok,
    clean(
      `${method} ${path}: ${response.status} ${response.ok ? "" : await response.text()}`,
    ),
  );
  return response.json() as Promise<T>;
}
const url = (id: string) =>
  `${studio}/playout/${encodeURIComponent(id)}/?workspace=${workspace}`;
/** An idle reused Vite server can queue a full-reload until its next socket
 * connects (Vite's bufferedMessage path). Consume that development-only event
 * in an empty context before issuing a one-use renderer bootstrap. Record the
 * actual socket observations separately; the source path alone is a candidate
 * explanation, not proof that a previous failed run received that message. */
async function warmReusedRenderer() {
  assert(browser);
  const context = await browser.newContext();
  const frames = {
    connected: false,
    fullReload: false,
    stable: false,
    documentCount: 0,
    blockedApiRequests: 0,
    events: [] as Array<{
      connected: boolean;
      fullReload: boolean;
      path?: string;
    }>,
  };
  measurements.push({ label: "renderer-reuse-warm-up", frames });
  let documentGeneration = 0;
  let connectedGeneration = -1;
  let connectedSocket: unknown = null;
  let lastActivityAt = Date.now();
  let pageErrorCount = 0;
  try {
    // No operator credentials, previous storage, bootstrap, or API side effects.
    await context.route("**/api/v2/**", async (route) => {
      frames.blockedApiRequests++;
      await route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    page.on("pageerror", () => pageErrorCount++);
    page.on("request", (request) => {
      if (
        request.isNavigationRequest() &&
        new URL(request.url()).origin === rendererOrigin
      ) {
        documentGeneration++;
        frames.documentCount++;
        connectedGeneration = -1;
        connectedSocket = null;
        lastActivityAt = Date.now();
      }
    });
    page.on("websocket", (socket) => {
      const socketUrl = new URL(socket.url());
      socketUrl.protocol = socketUrl.protocol === "wss:" ? "https:" : "http:";
      if (socketUrl.origin !== rendererOrigin) return;
      const generation = documentGeneration;
      socket.on("framereceived", ({ payload }) => {
        let value: unknown;
        try {
          value = JSON.parse(String(payload));
        } catch {
          return;
        }
        if (typeof value !== "object" || value === null) return;
        const message = value as { type?: unknown; path?: unknown };
        if (message.type !== "connected" && message.type !== "full-reload")
          return;
        const connected = message.type === "connected";
        const fullReload = message.type === "full-reload";
        const path =
          typeof message.path === "string"
            ? message.path.split(/[?#]/, 1)[0]?.slice(0, 500)
            : undefined;
        frames.events.push({
          connected,
          fullReload,
          ...(fullReload && path ? { path } : {}),
        });
        frames.connected ||= connected;
        frames.fullReload ||= fullReload;
        lastActivityAt = Date.now();
        if (connected && generation === documentGeneration) {
          connectedGeneration = generation;
          connectedSocket = socket;
        }
      });
      socket.on("close", () => {
        if (connectedSocket !== socket) return;
        connectedGeneration = -1;
        connectedSocket = null;
        lastActivityAt = Date.now();
      });
    });
    await page.goto(`${rendererOrigin}/?mode=rehearsal`, {
      waitUntil: "commit",
      timeout: 15_000,
    });
    await expect
      .poll(
        async () => {
          if (
            connectedGeneration !== documentGeneration ||
            Date.now() - lastActivityAt < 1_000
          )
            return false;
          return page
            .evaluate(
              () =>
                document
                  .querySelector("#scene")
                  ?.getAttribute("data-connection") === "unconfirmed",
            )
            .catch(() => false);
        },
        { timeout: 15_000, intervals: [100, 250, 500] },
      )
      .toBe(true);
    assert.equal(pageErrorCount, 0, "renderer warm-up module error");
    assert.equal(frames.blockedApiRequests, 0, "renderer warm-up API request");
    frames.stable = true;
  } finally {
    await context.close();
  }
}
async function actor(role: string) {
  assert(browser);
  const account = accounts[role];
  assert(account);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  await context.route("**/api/v2/**", async (route) => {
    const original = new URL(route.request().url());
    // Native popups share this fixture context and must use the same owned API
    // as the controller, even when the review renderer has a different proxy.
    try {
      const response = await route.fetch({
        url: `${endpoint}${original.pathname}${original.search}`,
      });
      transport.push({
        method: route.request().method(),
        path: original.pathname,
        status: response.status(),
        ...(!response.ok()
          ? {
              code:
                (await response.json().catch(() => null))?.error?.code ??
                "request_failed",
            }
          : {}),
      });
      return await route.fulfill({ response });
    } catch {
      transport.push({
        method: route.request().method(),
        path: original.pathname,
        code: "fixture_forward_failed",
      });
      await route.abort("failed").catch(() => {});
    }
  });
  context.on("request", (request) => {
    if (!request.isNavigationRequest()) return;
    const url = new URL(request.url());
    if (url.origin === rendererOrigin)
      measurements.push({
        label: "renderer-document-request",
        frames: {
          pathname: url.pathname,
          mode: url.searchParams.get("mode"),
          hasBootstrap: new URLSearchParams(url.hash.slice(1)).has("bootstrap"),
        },
      });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(clean(error.message)));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`${studio}/login/`);
  await page.getByLabel("이메일", { exact: true }).fill(account.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  return page;
}
async function connection(page: Page) {
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  return page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
}
async function pixels(page: Page, name?: string) {
  const result = await page.locator("#scene").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("Native output canvas missing");
    const context = node.getContext("2d");
    if (!context) throw new Error("Native output context missing");
    const image = context.getImageData(0, 0, node.width, node.height).data;
    let nontransparent = 0;
    for (let index = 3; index < image.length; index += 4)
      if (image[index]) nontransparent++;
    const scale = node.width / 1920;
    return {
      width: node.width,
      height: node.height,
      nontransparent,
      corner: Array.from(context.getImageData(0, 0, 1, 1).data),
      band: Array.from(
        context.getImageData(110 * scale, 700 * scale, 1, 1).data,
      ),
      digest: node.dataset.digest,
      png: node.toDataURL("image/png").split(",")[1],
    };
  });
  assert(result.png);
  const bytes = Buffer.from(result.png, "base64");
  if (name) await writeFile(`${out}/${name}.png`, bytes);
  return {
    ...result,
    png: undefined,
    hash: createHash("sha256").update(bytes).digest("hex"),
  };
}
async function assertFrames(page: Page, label: string) {
  const frames = page.locator(".playout-monitor-frame");
  await expect(frames).toHaveCount(2);
  const measure = () =>
    frames.evaluateAll((nodes) =>
      nodes.map((node) => {
        const frame = node.getBoundingClientRect();
        const viewport = node.parentElement?.getBoundingClientRect();
        return {
          width: frame.width,
          height: frame.height,
          valid:
            !!viewport &&
            frame.width > 0 &&
            frame.height > 0 &&
            Math.abs(frame.width - (frame.height * 16) / 9) < 1 &&
            frame.left >= viewport.left - 1 &&
            frame.right <= viewport.right + 1 &&
            frame.top >= viewport.top - 1 &&
            frame.bottom <= viewport.bottom + 1,
        };
      }),
    );
  await expect
    .poll(async () => (await measure()).map((frame) => frame.valid))
    .toEqual([true, true]);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  measurements.push({ label, frames: await measure() });
}
async function received(response: Promise<Response>, status: number) {
  const value = await response;
  const body = await value.json();
  assert.equal(
    value.status(),
    status,
    `HTTP ${value.status()} ${body?.error?.code ?? "unexpected_status"}`,
  );
  return body;
}

try {
  await migrate(pool);
  for (const role of Object.keys(grants)) {
    const email = `execution-${run}-${role.toLowerCase()}@webcg.local`;
    const password = randomBytes(20).toString("base64url");
    const created = await fetch(`${auth}/admin/users`, {
      method: "POST",
      headers: {
        apikey: anon,
        authorization: `Bearer ${jwt("service_role")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.equal(created.status, 200);
    const id = ((await created.json()) as { id: string }).id;
    const login = await fetch(`${auth}/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anon, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    accounts[role] = {
      id,
      email,
      password,
      token: ((await login.json()) as { access_token: string }).access_token,
    };
  }
  const members = Object.entries(grants).map(([role, capabilities]) => ({
    workspaceId: workspace,
    actorId: accounts[role]?.id,
    capabilities,
    jobRole: role === "B" ? "designer" : "other",
  }));
  await bootstrapWorkspace(pool, members[0], members.slice(1));
  // Only the brand-new fixture's owner is assigned; bootstrap does not assign ownership.
  const owner = await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1 AND owner_actor_id IS NULL RETURNING id",
    [workspace, accounts.A?.id],
  );
  assert.equal(owner.rowCount, 1);
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify({ workspace, accounts }, null, 2),
    { mode: 0o600 },
  );
  await ownProcess(
    4186,
    "api",
    ["--import", "tsx", "src/server.ts"],
    `${process.cwd()}/apps/api`,
    {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4186",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
    async () =>
      (
        await fetch(`${endpoint}/api/v2/session`, {
          signal: AbortSignal.timeout(1000),
        })
      ).status === 401,
  );
  assert((await fetch(studio)).ok);
  if (!reuseRenderer)
    await ownProcess(
      rendererPort,
      "renderer",
      [
        fileURLToPath(
          new URL("../../node_modules/vite/bin/vite.js", import.meta.url),
        ),
        "--host",
        "127.0.0.1",
        "--port",
        String(rendererPort),
        "--strictPort",
      ],
      `${process.cwd()}/apps/renderer`,
      { ...process.env, WEBCG_V2_API_PROXY: endpoint },
      async () =>
        (
          await fetch(`${rendererOrigin}/`, {
            signal: AbortSignal.timeout(1000),
          })
        ).ok,
    );
  assert((await fetch(rendererOrigin)).ok);
  browser = await chromium.launch({ headless: true });
  if (reuseRenderer) await warmReusedRenderer();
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
  const orange = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: "#e79938" },
  })
    .png()
    .toBuffer();
  const blue = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: "#3267cf" },
  })
    .png()
    .toBuffer();
  async function upload(bytes: Buffer, name: string) {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}/assets/images?scope=workspace&name=${name}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accounts.A?.token}`,
          "content-type": "image/png",
          "idempotency-key": randomUUID(),
        },
        body: new Uint8Array(bytes),
      },
    );
    assert.equal(response.status, 201);
    const asset = (await response.json()) as StoredAsset;
    assert(asset.kind === "image");
    return asset;
  }
  const defaultPhoto = await upload(orange, "default-orange.png");
  const alternatePhoto = await upload(blue, "urgent-blue.png");
  const draft = authoringFixture().draft;
  draft.workspaceId = workspace;
  draft.metadata = { ...draft.metadata, programIds: [] };
  const text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  text.font = { id: font.id, revision: font.revision };
  const photo = findElement(draft.scene.elements, "photo");
  assert(photo?.type === "image");
  photo.source = {
    type: "asset",
    asset: { id: defaultPhoto.id, revision: defaultPhoto.revision },
  };
  photo.x = 100;
  photo.y = 100;
  photo.width = 640;
  photo.height = 360;
  photo.crop = { x: 0, y: 0, width: 1, height: 1 };
  photo.fit = "cover";
  draft.scene.elements = [text, photo];
  draft.scene.fonts = [font.descriptor as (typeof draft.scene.fonts)[number]];
  draft.scene.assets = [defaultPhoto.descriptor];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  draft.scene.fields.push({
    id: "photo-field",
    label: "현장",
    type: "image",
    required: true,
  });
  required(draft.scene.fields[0]).label = "방송 문구";
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
  draft.form.push({ fieldId: "photo-field", help: "", semanticId: null });
  draft.exposedProperties = [];
  await api("/drafts", "POST", { draft });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  await api("/cuesheets", "POST", { id: "cue", title, airDate: "2026-10-04" });
  const first = newUsage("cue", workspace, publication, "first", "첫 그래픽");
  const next = newUsage("cue", workspace, publication, "next", "다음 그래픽");
  first.data.values["title-field"] = "처음 문구";
  first.data.values["photo-field"] = {
    type: "asset",
    asset: { id: defaultPhoto.id, revision: defaultPhoto.revision },
  };
  next.data.values["title-field"] = "다음 문구";
  next.data.values["photo-field"] = structuredClone(
    first.data.values["photo-field"],
  );
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title,
    airDate: "2026-10-04",
    items: [first, next],
  });
  let project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "project",
      title,
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  const sequenceId = required(project.sequences[0]).id;
  const firstBlockId = required(
    project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "first",
    ),
  ).id;
  assert.equal(project.sequences[0]?.blocks[0]?.id, firstBlockId);
  const capturedSource = structuredClone(project.source);
  const originalBlocks = structuredClone(required(project.sequences[0]).blocks);
  const a = await actor("A");
  await a.goto(url("project"));
  const dialog = await connection(a);
  await dialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const popup = a.context().waitForEvent("page");
  await dialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await popup;
  output.setDefaultTimeout(20000);
  output.on("pageerror", (e) => errors.push(clean(e.message)));
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 20_000 },
  );
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  const sessionPath = `/playout-projects/project/sessions/${(await api<{ sessions: PlayoutExecutionSession[] }>("/playout-projects/project/sessions")).sessions[0]?.identity.sessionId}`;
  const readSession = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  const readProject = async () =>
    (await api<{ project: PlayoutProject }>("/playout-projects/project"))
      .project;
  async function takeFirst() {
    await a
      .getByRole("button", { name: "타임라인 첫 그래픽", exact: true })
      .click();
    const prepared = a.waitForResponse(
      (r) =>
        r.url().endsWith("/output-preparations") &&
        r.request().method() === "POST",
    );
    await a
      .getByRole("button", { name: "송출 후보 준비", exact: true })
      .click();
    await received(prepared, 201);
    await expect(
      a.getByRole("button", { name: "TAKE", exact: true }),
    ).toBeEnabled();
    const sent = a.waitForResponse(
      (r) =>
        /\/sessions\/[^/]+\/commands$/.test(new URL(r.url()).pathname) &&
        r.request().method() === "POST",
    );
    await a.getByRole("button", { name: "TAKE", exact: true }).click();
    const command = (
      (await received(sent, 202)) as { command: PlayoutExecutionCommand }
    ).command;
    await expect
      .poll(async () => (await readSession()).observed.hash, {
        timeout: 15_000,
      })
      .toBe(command.snapshotHash);
    await expect(output.locator("#scene")).toHaveAttribute(
      "data-digest",
      command.snapshotHash,
    );
    return command;
  }
  await takeFirst();
  const before = await pixels(output, "source-before");
  assert(before.nontransparent > 0);
  const beforeSession = await readSession();

  const library = () =>
    a.getByRole("dialog", { name: "긴급 그래픽 추가", exact: true });
  async function openUrgent() {
    await a
      .getByRole("button", { name: "그래픽 긴급 추가", exact: true })
      .click();
    await library()
      .getByRole("button", {
        name: `${publication.metadata.title} 긴급 추가 미리보기`,
        exact: true,
      })
      .click();
  }
  await openUrgent();
  await expect(
    library().getByRole("button", { name: "대기 목록에 추가", exact: true }),
  ).toBeEnabled();
  await expect(library()).toContainText("게시본 예시 · 실제 입력 전");
  const added = a.waitForResponse(
    (r) => r.url().endsWith("/urgent-add") && r.request().method() === "POST",
  );
  await library()
    .getByRole("button", { name: "대기 목록에 추가", exact: true })
    .click();
  project = (await received(added, 200)).project;
  await expect(library()).toHaveCount(0);
  assert.equal(project.sequences[0]?.id, sequenceId);
  const waiting = required(project.sequences[0]?.waiting?.[0]);
  assert.deepEqual(project.sequences[0]?.blocks, originalBlocks);
  assert.deepEqual(project.source, capturedSource);
  assert.deepEqual(nativePlayoutUsage(waiting.usage).data.values, {});
  assert.equal(waiting.sourceOrigin?.kind, "publication");
  assert.equal(waiting.sourceItemId, null);
  assert.equal((await pixels(output)).hash, before.hash);
  const inspector = a.locator(".playout-inspector").filter({
    has: a.getByRole("heading", {
      name: publication.metadata.title,
      exact: true,
    }),
  });
  await expect(inspector).toContainText("대기 중");
  await a
    .getByRole("button", { name: "방송 순서", exact: true })
    .first()
    .click();
  await expect(a.locator(".playout-waiting")).toContainText(
    publication.metadata.title,
  );
  await a
    .getByRole("button", { name: "선택 그래픽", exact: true })
    .first()
    .click();
  check(
    "An occupied gap creates a direct-publication waiting entry with empty actual inputs, preserving every original block, initial cue snapshot and native PGM",
  );

  await inspector
    .getByLabel("프로젝트 문구 방송 문구", { exact: true })
    .fill("긴급 현장 문구");
  const textSaved = a.waitForResponse(
    (r) =>
      r.url().endsWith("/playout-projects/project/commands") &&
      r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "프로젝트에 문구 적용", exact: true })
    .click();
  await received(textSaved, 200);
  const photoField = inspector.getByRole("region", {
    name: "방송 사진 현장",
    exact: true,
  });
  await photoField.getByRole("button", { name: /현장 사진/ }).click();
  const picker = a.getByRole("dialog", {
    name: "현장 방송 사진 선택",
    exact: true,
  });
  await picker.getByRole("button", { name: /urgent-blue.png/ }).click();
  await expect(
    picker.getByRole("img", { name: "선택한 방송 사진", exact: true }),
  ).toBeVisible();
  await picker.getByRole("button", { name: "사진 적용", exact: true }).click();
  await expect(
    inspector.getByRole("button", {
      name: "프로젝트에 사진 적용",
      exact: true,
    }),
  ).toBeEnabled();
  assert.equal((await pixels(output)).hash, before.hash);
  const imageSaved = a.waitForResponse(
    (r) =>
      r.url().endsWith("/playout-projects/project/commands") &&
      r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "프로젝트에 사진 적용", exact: true })
    .click();
  await received(imageSaved, 200);
  project = await readProject();
  const editedWaiting = required(project.sequences[0]?.waiting?.[0]);
  assert.equal(
    nativePlayoutUsage(editedWaiting.usage).data.values["title-field"],
    "긴급 현장 문구",
  );
  assert.deepEqual(
    nativePlayoutUsage(editedWaiting.usage).data.values["photo-field"],
    {
      type: "asset",
      asset: { id: alternatePhoto.id, revision: alternatePhoto.revision },
    },
  );
  assert.deepEqual((await readSession()).desired, beforeSession.desired);
  assert.equal((await pixels(output)).hash, before.hash);
  check(
    "The approved inspector reuses actual text and photo tools; explicit project input saves preserve the current output and public photo authority",
  );

  await inspector.getByLabel("대기 시작 위치", { exact: true }).fill("6");
  await inspector
    .getByRole("button", { name: "대기 배치 확인", exact: true })
    .click();
  await expect(
    inspector.getByRole("button", { name: "대기 그래픽 배치", exact: true }),
  ).toBeEnabled();
  const placedResponse = a.waitForResponse(
    (r) =>
      r.url().endsWith("/waiting-place") && r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "대기 그래픽 배치", exact: true })
    .click();
  project = (await received(placedResponse, 200)).project;
  assert.equal(project.sequences[0]?.waiting?.length, 0);
  const placed = required(
    project.sequences[0]?.blocks.find((block) => block.id === waiting.id),
  );
  assert.equal(placed.startGu, 6);
  assert.equal(placed.widthGu, 2);
  assert.deepEqual(
    project.sequences[0]?.blocks.filter((block) => block.id !== waiting.id),
    originalBlocks,
  );
  assert.equal((await pixels(output)).hash, before.hash);
  await expect(inspector).toContainText("게시본에서 직접 추가");
  assert.equal(
    await inspector
      .getByRole("link", { name: "원본 큐시트 저장본 열기" })
      .count(),
    0,
  );
  check(
    "A reviewed integer-GU placement consumes the stored waiting material without ripple or cue misattribution, and still leaves native PGM unchanged",
  );

  await photoField.getByRole("button", { name: /현장 사진/ }).click();
  await picker.getByRole("button", { name: /default-orange.png/ }).click();
  await picker.getByRole("button", { name: "사진 적용", exact: true }).click();
  project = await readProject();
  await api("/playout-projects/project/commands", "POST", {
    expectedRevision: project.revision,
    edit: {
      kind: "block.input",
      sequenceId,
      blockId: waiting.id,
      fieldId: "photo-field",
    },
  });
  await a.getByRole("button", { name: "최신본 확인", exact: true }).click();
  await expect(
    inspector.getByRole("button", {
      name: "저장된 사진이 변경됨 · 다시 선택 필요",
      exact: true,
    }),
  ).toBeDisabled();
  assert.equal((await pixels(output)).hash, before.hash);
  await inspector
    .getByRole("button", { name: "사진 초안 버리기", exact: true })
    .click();
  await photoField.getByRole("button", { name: /현장 사진/ }).click();
  await picker.getByRole("button", { name: /urgent-blue.png/ }).click();
  await picker.getByRole("button", { name: "사진 적용", exact: true }).click();
  const reselectedPhoto = a.waitForResponse(
    (r) =>
      r.url().endsWith("/playout-projects/project/commands") &&
      r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "프로젝트에 사진 적용", exact: true })
    .click();
  await received(reselectedPhoto, 200);
  check(
    "A concurrent change of the same saved photo blocks an old photo draft from overwriting it; discarding and reselecting uses the refreshed value without changing native PGM",
  );

  await photoField
    .getByRole("button", { name: "사진 선택 해제", exact: true })
    .click();
  const cleared = a.waitForResponse(
    (r) =>
      r.url().endsWith("/playout-projects/project/commands") &&
      r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "프로젝트에 사진 적용", exact: true })
    .click();
  await received(cleared, 200);
  const blockedPreparation = a.waitForResponse(
    (r) =>
      r.url().endsWith("/output-preparations") &&
      r.request().method() === "POST",
  );
  await a.getByRole("button", { name: "송출 후보 준비", exact: true }).click();
  await received(blockedPreparation, 422);
  await expect(
    a.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeDisabled();
  assert.equal((await pixels(output)).hash, before.hash);
  await photoField.getByRole("button", { name: /현장 사진/ }).click();
  await picker.getByRole("button", { name: /urgent-blue.png/ }).click();
  await picker.getByRole("button", { name: "사진 적용", exact: true }).click();
  const restoredPhoto = a.waitForResponse(
    (r) =>
      r.url().endsWith("/playout-projects/project/commands") &&
      r.request().method() === "POST",
  );
  await inspector
    .getByRole("button", { name: "프로젝트에 사진 적용", exact: true })
    .click();
  await received(restoredPhoto, 200);
  check(
    "Explicit photo clearing saves the intended empty field, blocks preparation and TAKE for a required photo, and can be repaired in the same inspector without changing live output",
  );

  const prepared = a.waitForResponse(
    (r) =>
      r.url().endsWith("/output-preparations") &&
      r.request().method() === "POST",
  );
  await a.getByRole("button", { name: "송출 후보 준비", exact: true }).click();
  await received(prepared, 201);
  await expect(
    a.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled();
  const taken = a.waitForResponse(
    (r) =>
      /\/sessions\/[^/]+\/commands$/.test(new URL(r.url()).pathname) &&
      r.request().method() === "POST",
  );
  await a.getByRole("button", { name: "TAKE", exact: true }).click();
  const live = (await received(taken, 202)).command as PlayoutExecutionCommand;
  await expect
    .poll(async () => (await readSession()).observed.hash)
    .toBe(live.snapshotHash);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    live.snapshotHash,
  );
  assert.notEqual(
    (await pixels(output, "urgent-after-explicit-take")).hash,
    before.hash,
  );
  const status = await api<{
    sessions: Array<{
      observed: { layers: Array<{ blockId: string; sourceItemId: string }> };
    }>;
  }>("/cuesheets/cue/playout-status");
  // Direct publication sourceItemId remains null in the output contract; the cue projection may omit the layer entirely.
  assert.equal(
    (await readSession()).observed.snapshot.layers.find(
      (layer) => layer.block.id === waiting.id,
    )?.block.sourceItemId,
    null,
  );
  assert(
    status.sessions.every((session) =>
      session.observed.layers.every((layer) => layer.blockId !== waiting.id),
    ),
  );
  check(
    "Only explicit preparation and TAKE show the saved urgent text and photo in the separate native renderer, with direct-publication output provenance",
  );

  const cueBefore = await api<{
    cuesheet: { revision: number; title: string; airDate: string };
    items: GraphicUsage[];
  }>("/cuesheets/cue");
  const reporter = newUsage(
    "cue",
    workspace,
    publication,
    "reporter-urgent",
    "기자가 추가한 항목",
  );
  reporter.data.values["title-field"] = "기자가 저장한 긴급 문구";
  reporter.data.values["photo-field"] = {
    type: "asset",
    asset: { id: defaultPhoto.id, revision: defaultPhoto.revision },
  };
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: cueBefore.cuesheet.revision,
    title,
    airDate: "2026-10-04",
    items: [...cueBefore.items, reporter],
  });
  const nativeBeforeCueAdd = await pixels(output);
  await a
    .getByRole("button", { name: /큐시트 (변경 있음|고정본|확인 필요)/ })
    .click();
  const additions = a.getByRole("region", {
    name: "추가가 필요한 큐시트 항목",
    exact: true,
  });
  await expect(additions).toContainText("기자가 추가한 항목");
  await additions
    .getByRole("button", {
      name: "기자가 추가한 항목 추가 위치 확인",
      exact: true,
    })
    .click();
  await expect(
    additions.getByRole("button", {
      name: "기자가 추가한 항목 프로젝트에 추가",
      exact: true,
    }),
  ).toBeEnabled();
  const cueAdded = a.waitForResponse(
    (r) => r.url().endsWith("/urgent-add") && r.request().method() === "POST",
  );
  await additions
    .getByRole("button", {
      name: "기자가 추가한 항목 프로젝트에 추가",
      exact: true,
    })
    .click();
  project = (await received(cueAdded, 200)).project;
  const imported = required(
    project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === reporter.id,
    ),
  );
  assert.equal(imported.sourceOrigin?.kind, "cue");
  assert.equal(
    imported.sourceSeed?.version.cuesheetRevision,
    cueBefore.cuesheet.revision + 1,
  );
  assert.deepEqual(project.source, capturedSource);
  assert.equal(
    nativePlayoutUsage(imported.usage).data.values["title-field"],
    "기자가 저장한 긴급 문구",
  );
  assert.equal((await pixels(output)).hash, nativeBeforeCueAdd.hash);
  check(
    "A newly saved reporter cue item is reviewed and individually added from the existing changes panel with an immutable import seed, without resetting the project snapshot or current output",
  );

  const cueForWaiting = await api<{
    cuesheet: { revision: number };
    items: GraphicUsage[];
  }>("/cuesheets/cue");
  const cueWaiting = newUsage(
    "cue",
    workspace,
    publication,
    "reporter-waiting",
    "대기 중인 기자 항목",
  );
  cueWaiting.parentId = first.id;
  cueWaiting.data.values["title-field"] = "대기 자료 처음 문구";
  cueWaiting.data.values["photo-field"] = {
    type: "asset",
    asset: { id: defaultPhoto.id, revision: defaultPhoto.revision },
  };
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: cueForWaiting.cuesheet.revision,
    title,
    airDate: "2026-10-04",
    items: [...cueForWaiting.items, cueWaiting],
  });
  await a
    .getByRole("button", { name: /큐시트 (변경 있음|고정본|확인 필요)/ })
    .click();
  await additions
    .getByRole("button", {
      name: "대기 중인 기자 항목 추가 위치 확인",
      exact: true,
    })
    .click();
  await expect(
    additions.getByRole("button", {
      name: "대기 중인 기자 항목 대기 목록에 추가",
      exact: true,
    }),
  ).toBeEnabled();
  const cueWaitAdded = a.waitForResponse(
    (r) => r.url().endsWith("/urgent-add") && r.request().method() === "POST",
  );
  await additions
    .getByRole("button", {
      name: "대기 중인 기자 항목 대기 목록에 추가",
      exact: true,
    })
    .click();
  project = (await received(cueWaitAdded, 200)).project;
  const storedCueWaiting = required(
    project.sequences[0]?.waiting?.find(
      (entry) => entry.sourceItemId === cueWaiting.id,
    ),
  );
  const waitingSeed = structuredClone(storedCueWaiting.sourceSeed);
  const newerCue = await api<{
    cuesheet: { revision: number };
    items: GraphicUsage[];
  }>("/cuesheets/cue");
  required(
    newerCue.items.find((item) => item.id === cueWaiting.id),
  ).data.values["title-field"] = "기자가 대기 중에 고친 문구";
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: newerCue.cuesheet.revision,
    title,
    airDate: "2026-10-04",
    items: newerCue.items,
  });
  await a
    .getByRole("button", { name: /큐시트 (변경 있음|고정본|확인 필요)/ })
    .click();
  const sourcePanel = a.locator(".source-review-panel");
  const waitingReview = sourcePanel.locator(".source-review-block").filter({
    has: a.locator("summary > strong", { hasText: cueWaiting.title }),
  });
  await expect(waitingReview).toContainText("배치 대기");
  await waitingReview.locator("summary").first().click();
  await sourcePanel
    .getByRole("checkbox", {
      name: `${cueWaiting.title} · 방송 문구 변경 선택`,
      exact: true,
    })
    .check();
  const waitingSourceApplied = a.waitForResponse(
    (r) => r.url().endsWith("/source-apply") && r.request().method() === "POST",
  );
  await sourcePanel
    .getByRole("button", { name: "선택 변경을 프로젝트에 반영", exact: true })
    .click();
  project = (await received(waitingSourceApplied, 200)).project;
  const updatedCueWaiting = required(
    project.sequences[0]?.waiting?.find(
      (entry) => entry.id === storedCueWaiting.id,
    ),
  );
  assert.equal(
    nativePlayoutUsage(updatedCueWaiting.usage).data.values["title-field"],
    "기자가 대기 중에 고친 문구",
  );
  assert.deepEqual(updatedCueWaiting.sourceSeed, waitingSeed);
  assert.equal("startGu" in updatedCueWaiting, false);
  assert.equal((await pixels(output)).hash, nativeBeforeCueAdd.hash);
  await a
    .getByRole("button", { name: "선택 그래픽", exact: true })
    .first()
    .click();
  check(
    "Reporter edits to an unplaced cue graphic remain visible in the existing comparison panel and can be selectively applied to waiting material without replacing its import seed, assigning GU, or touching PGM",
  );

  let dropped = false;
  const writeKeys: string[] = [];
  const dropPattern = "**/playout-projects/project/urgent-add";
  await a.route(dropPattern, async (route) => {
    writeKeys.push(route.request().headers()["idempotency-key"] ?? "");
    if (!dropped) {
      dropped = true;
      await route.fetch({
        url: `${endpoint}${new URL(route.request().url()).pathname}`,
      });
      await route.abort("failed");
    } else await route.continue();
  });
  await openUrgent();
  await expect(
    library().getByRole("button", { name: "프로젝트에 추가", exact: true }),
  ).toBeEnabled();
  await library()
    .getByRole("button", { name: "프로젝트에 추가", exact: true })
    .click();
  await expect(
    library().getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  const nativeBeforeRecover = await pixels(output);
  await library()
    .getByRole("button", { name: "저장 결과 확인", exact: true })
    .click();
  await expect(library()).toHaveCount(0);
  await a.unroute(dropPattern);
  assert.equal(writeKeys.length, 1);
  project = await readProject();
  assert.equal(project.sequences[0]?.blocks.length, originalBlocks.length + 3);
  assert.equal((await pixels(output)).hash, nativeBeforeRecover.hash);
  check(
    "A committed urgent-add with lost response recovers the stored receipt without duplicating blocks or changing native output",
  );

  for (const width of [1280, 390]) {
    await a.setViewportSize({ width, height: 1000 });
    await assertFrames(a, `urgent-${width}`);
    await a.screenshot({ path: `${out}/urgent-${width}.png`, fullPage: true });
  }
  const reader = await actor("B");
  await reader.goto(url("project"));
  await expect(
    reader.getByRole("button", { name: "그래픽 긴급 추가", exact: true }),
  ).toBeDisabled();
  check(
    "The approved dense workspace preserves 16:9 PVW/PGM at 1280/390 pixels and read-only users cannot add graphics",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { passed: checks.length, checks, errors, measurements, transport },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} actual-browser urgent scenarios.`);
} catch (e) {
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages()) {
      const diagnostics = await page
        .locator("#scene")
        .evaluateAll((nodes) =>
          nodes.map((node) => ({
            reason: (node as HTMLElement).dataset.testPreparationReason,
            diagnostics: (node as HTMLElement).dataset.testDiagnostics,
          })),
        )
        .catch(() => []);
      if (diagnostics.length)
        console.log("Native diagnostics", {
          diagnostics,
          navigation: await page.evaluate(() =>
            performance.getEntriesByType("navigation").map((entry) => ({
              type: (entry as PerformanceNavigationTiming).type,
              duration: entry.duration,
            })),
          ),
        });
    }
  for (const [i, context] of (browser?.contexts() ?? []).entries())
    for (const [j, page] of context.pages().entries())
      await page
        .screenshot({ path: `${out}/failure-${i}-${j}.png`, fullPage: true })
        .catch(() => {});
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        errors,
        measurements,
        transport,
        failure: clean(String(e)),
      },
      null,
      2,
    ),
  );
  throw new Error(clean(String(e)));
} finally {
  for (const context of browser?.contexts() ?? [])
    await context.unrouteAll({ behavior: "ignoreErrors" });
  await browser?.close();
  for (const process of processes.reverse()) await process.close();
  await pool.end();
}
