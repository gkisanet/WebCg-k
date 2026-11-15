/** Actual local renderer bootstrap recovery, using a fresh independent Auth/API workspace. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer as createPortProbe } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  type BrowserContext,
  chromium,
  expect,
  type Page,
} from "@playwright/test";
import {
  compileStaticEditor,
  type FontAsset,
  type GraphicPublication,
  type ImageAsset,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
} from "@webcg/contracts";
import { createServer, type ViteDevServer } from "vite";
import type { StoredAsset } from "../../apps/api/src/assets";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { emptyStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { newUsage } from "../../apps/studio/src/services/usage";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_BOOTSTRAP_OUT ?? ".local/v2/renderer-bootstrap-recovery";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const password = randomBytes(20).toString("base64url"),
  run = randomUUID().slice(0, 8);
const workspace = `bootstrap-recovery-${run}`,
  email = `bootstrap-${run}@webcg.local`;
const confidential = [password];
const clean = (value: unknown) => {
  let message = String(value).replace(
    /([#?&]bootstrap=)[^\s&]+/g,
    "$1[redacted]",
  );
  for (const secret of confidential)
    message = message.replaceAll(secret, "[redacted]");
  return message;
};
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwtBody = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwtBody}.${createHmac("sha256", secrets.jwt).update(jwtBody).digest("base64url")}`;
const adminBody = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const admin = `${adminBody}.${createHmac("sha256", secrets.jwt).update(adminBody).digest("base64url")}`;
const created = await fetch("http://127.0.0.1:56441/auth/v1/admin/users", {
  method: "POST",
  headers: {
    apikey: anon,
    authorization: `Bearer ${admin}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ email, password, email_confirm: true }),
});
assert.equal(created.status, 200);
const actorId = ((await created.json()) as { id: string }).id;
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
    }),
    signal: AbortSignal.timeout(10000),
  },
);
assert.equal(login.status, 200, "Disposable local account login failed");
const token = ((await login.json()) as { access_token: string }).access_token;
assert(token);
confidential.push(token);
const endpoint = "http://127.0.0.1:4187";
const base = `/api/v2/workspaces/${workspace}/playout-projects/project`;
const controllerId = randomUUID();
let sessionPath = "";
let epoch = 0;
let leaseBusy = false;
let leaseTimer: ReturnType<typeof setInterval> | undefined;
let leaseFailure = "";
let closeApi: (() => Promise<void>) | undefined;
let server: ViteDevServer | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const contexts = new Set<BrowserContext>();
const errors: string[] = [];
const checks: string[] = [];
const scenarios: Array<{
  label: string;
  documents: number;
  fullReload: boolean;
  transport: Array<{ method: string; path: string; status?: number }>;
  navigation: Array<{ type: string; bootstrap: boolean }>;
  trace: Array<{ event: string; atMs: number; bootstrap?: boolean }>;
}> = [];
const cleanup = {
  contexts: false,
  browser: false,
  server: false,
  heartbeat: false,
  api: false,
};
async function startApi() {
  const probe = createPortProbe();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4187, "127.0.0.1", () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/api-process.log`, { mode: 0o600 });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: path.join(process.cwd(), "apps/api"),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4187",
      WEBCG_V2_ASSET_ROOT: path.join(process.cwd(), ".local/v2/assets"),
      WEBCG_V2_FONT_CATALOG: path.join(
        process.cwd(),
        ".local/v2/registered-fonts.json",
      ),
    },
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  closeApi = async () => {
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
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("Owned bootstrap API exited; see process log");
    try {
      if (
        (
          await fetch(`${endpoint}/api/v2/session`, {
            signal: AbortSignal.timeout(1000),
          })
        ).status === 401
      )
        return;
    } catch {
      /* Starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Owned bootstrap API readiness timeout");
}
async function api<T>(
  relative: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(endpoint + relative, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
  const value = await response.json();
  assert(
    response.ok,
    `${method} ${relative}: HTTP ${response.status} ${value?.error?.code ?? "request_failed"}`,
  );
  return value as T;
}
async function readSession() {
  return (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
}
const record = (name: string) => {
  checks.push(name);
  console.log(name);
};
async function nativePixels(page: Page, label?: string) {
  const frame = await page.locator("#scene").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("native_canvas_missing");
    const ctx = node.getContext("2d");
    if (!ctx) throw new Error("native_context_missing");
    const pixels = ctx.getImageData(0, 0, node.width, node.height).data;
    let nontransparent = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) nontransparent++;
    return {
      width: node.width,
      height: node.height,
      nontransparent,
      png: node.toDataURL("image/png").split(",")[1],
    };
  });
  assert(frame.png);
  const png = Buffer.from(frame.png, "base64");
  if (label) await writeFile(`${out}/${label}.png`, png);
  return {
    width: frame.width,
    height: frame.height,
    nontransparent: frame.nontransparent,
    hash: createHash("sha256").update(png).digest("hex"),
  };
}
let origin = "";
async function context(
  label: string,
  moduleDelayMs = 400,
  holdRedeem?: { received: () => void; release: Promise<void> },
) {
  assert(browser);
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "reduce",
  });
  contexts.add(ctx);
  const result = {
    label,
    documents: 0,
    fullReload: false,
    transport: [] as Array<{ method: string; path: string; status?: number }>,
    navigation: [] as Array<{ type: string; bootstrap: boolean }>,
    trace: [] as Array<{ event: string; atMs: number; bootstrap?: boolean }>,
  };
  scenarios.push(result);
  await ctx.route("**/api/v2/**", async (route) => {
    const requestUrl = new URL(route.request().url());
    const entry = {
      method: route.request().method(),
      path: requestUrl.pathname,
      status: undefined as number | undefined,
    };
    result.transport.push(entry);
    result.trace.push({
      event: requestUrl.pathname.endsWith("/redeem")
        ? "redeem-request"
        : "api-request",
      atMs: Date.now(),
    });
    try {
      const response = await route.fetch({
        url: endpoint + requestUrl.pathname + requestUrl.search,
      });
      entry.status = response.status();
      if (
        requestUrl.pathname.endsWith("/redeem") ||
        requestUrl.pathname.endsWith("/reboot")
      ) {
        const value = await response.json().catch(() => null);
        if (typeof value?.rendererToken === "string")
          confidential.push(value.rendererToken);
      }
      if (
        holdRedeem &&
        requestUrl.pathname.endsWith("/redeem") &&
        response.status() === 200
      ) {
        holdRedeem.received();
        await holdRedeem.release;
      }
      await route.fulfill({ response });
    } catch {
      await route.abort("failed").catch(() => {});
    }
  });
  await ctx.route("**/src/SessionRenderer.ts*", async (route) => {
    result.trace.push({ event: "heavy-module-held", atMs: Date.now() });
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, moduleDelayMs));
    await route.fulfill({ response }).catch(() => {});
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(clean(e.message)));
  page.on("request", (request) => {
    if (
      request.isNavigationRequest() &&
      new URL(request.url()).origin === origin
    )
      result.documents++;
  });
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      try {
        if (JSON.parse(String(payload))?.type === "full-reload") {
          result.fullReload = true;
          result.trace.push({
            event: "websocket-full-reload",
            atMs: Date.now(),
          });
        }
      } catch {
        /* Non-JSON frame. */
      }
    }),
  );
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Page.enable");
  cdp.on("Page.frameNavigated", ({ frame, type }) => {
    if (frame.parentId) return;
    const url = new URL(frame.url + (frame.urlFragment ?? ""));
    result.navigation.push({
      type: type ?? "navigation",
      bootstrap: new URLSearchParams(url.hash.slice(1)).has("bootstrap"),
    });
    result.trace.push({
      event: "document-navigation",
      atMs: Date.now(),
      bootstrap: new URLSearchParams(url.hash.slice(1)).has("bootstrap"),
    });
  });
  cdp.on("Page.navigatedWithinDocument", ({ url, navigationType }) => {
    if (navigationType === "historyApi")
      result.trace.push({
        event: "fragment-cleared",
        atMs: Date.now(),
        bootstrap: new URLSearchParams(new URL(url).hash.slice(1)).has(
          "bootstrap",
        ),
      });
  });
  return { ctx, page, result };
}
async function closeContext(ctx: BrowserContext) {
  await ctx.unrouteAll({ behavior: "ignoreErrors" });
  await ctx.close();
  contexts.delete(ctx);
}
async function freshBootstrap() {
  const result = await api<{ bootstrapToken: string }>(
    `${sessionPath}/renderer-bootstrap`,
    "POST",
    { controllerId, epoch },
  );
  confidential.push(result.bootstrapToken);
  return result.bootstrapToken;
}
async function committed(page: Page, hash: string) {
  await expect(page.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 20000 },
  );
  await expect(page.locator("#scene")).toHaveAttribute("data-digest", hash, {
    timeout: 20000,
  });
  await expect
    .poll(async () => (await readSession()).renderer?.restored, {
      timeout: 10000,
    })
    .toBe(true);
  assert.equal(leaseFailure, "", "Fixture main lease heartbeat failed");
}
async function seed() {
  await migrate(pool);
  await bootstrapWorkspace(pool, {
    workspaceId: workspace,
    actorId,
    jobRole: "designer",
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "asset.upload",
      "asset.use",
      "font.register",
      "cuesheet.edit",
      "playout.edit",
      "playout.rehearse",
    ],
  });
  const root = `/api/v2/workspaces/${workspace}`;
  const catalog = await api<{ items: Array<{ key: string }> }>(
    `${root}/registered-fonts`,
  );
  const registeredKey = catalog.items[0]?.key;
  assert(registeredKey);
  const font = await api<StoredAsset>(`${root}/assets/fonts`, "POST", {
    registeredKey,
  });
  const image = await fetch(
    `${endpoint}${root}/assets/images?name=bootstrap-photo.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      body: await readFile("tests/v2/fixtures/assets/guide-photo-640.png"),
    },
  );
  assert.equal(image.status, 201);
  const photo = (await image.json()) as StoredAsset;
  const draft = emptyStaticEditorDraft(workspace, "독립 출력 연결 복구 검증");
  const source = draft.editorSource;
  assert(source);
  source.fonts = [
    {
      family: "suit",
      weight: 400,
      font: { id: font.id, revision: font.revision },
    },
  ];
  source.document.background = "#00000000";
  source.document.elements = [
    {
      ...newGraphicElement("rect"),
      id: "band",
      name: "자막판",
      x: 100,
      y: 600,
      width: 1400,
      height: 250,
      opacity: 60,
    },
    {
      ...newGraphicElement("text"),
      id: "text",
      name: "실제 폰트 문구",
      x: 140,
      y: 700,
      text: "출력 연결 복구",
      bold: false,
      fontFamily: "suit",
      fontWeight: 400,
    },
    {
      ...newGraphicElement("image"),
      id: "photo",
      name: "실제 사진",
      x: 1200,
      y: 200,
      width: 320,
      height: 160,
      source: (photo.descriptor as ImageAsset).url,
    },
  ];
  draft.scene.fonts = [font.descriptor as FontAsset];
  draft.scene.assets = [photo.descriptor as ImageAsset];
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.elementMetadata = source.document.elements.map((n) => ({
    nodeId: n.id,
    label: n.name,
    locked: false,
  }));
  await api(`${root}/drafts`, "POST", {
    draft,
    access: { scope: "workspace" },
  });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `${root}/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  await api(`${root}/cuesheets`, "POST", {
    id: "cue",
    title: "독립 복구 원천",
    airDate: null,
  });
  const cue = await api<{ cuesheet: { revision: number } }>(
    `${root}/cuesheets/cue`,
    "PUT",
    {
      expectedRevision: 1,
      title: "독립 복구 원천",
      airDate: null,
      items: [newUsage("cue", workspace, publication, "item", "복구 자막")],
    },
  );
  const project = (
    await api<{ project: PlayoutProject }>(`${root}/playout-projects`, "POST", {
      id: "project",
      title: "독립 복구 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision },
      layout: {},
    })
  ).project;
  const session = (
    await api<{ session: PlayoutExecutionSession }>(
      `${base}/sessions`,
      "POST",
      { expectedRevision: project.revision, profile: "hd" },
    )
  ).session;
  const sequence = project.sequences[0],
    block = sequence?.blocks[0];
  assert(sequence && block);
  return { session, project, sequence, block };
}
try {
  await startApi();
  const seeded = await seed();
  const sessions = (
    await api<{ sessions: PlayoutExecutionSession[] }>(`${base}/sessions`)
  ).sessions;
  const initial = sessions.find(
    (session) =>
      session.identity.sessionId === seeded.session.identity.sessionId,
  );
  assert(
    initial &&
      initial.identity.kind === "rehearsal" &&
      initial.identity.profile === "hd",
  );
  assert(
    initial.observed.snapshot.layers.length === 0 &&
      initial.pendingCommandId === null,
  );
  sessionPath = `${base}/sessions/${initial.identity.sessionId}`;
  await api(`${sessionPath}/lease`, "POST", { kind: "join", controllerId });
  const joined = await readSession();
  if (joined.lease.holder?.controllerId !== controllerId)
    await api(`${sessionPath}/lease`, "POST", {
      kind: "takeover",
      controllerId,
      expectedEpoch: joined.lease.epoch,
    });
  epoch = (await readSession()).lease.epoch;
  leaseTimer = setInterval(() => {
    if (leaseBusy) return;
    leaseBusy = true;
    void api(`${sessionPath}/lease`, "POST", {
      kind: "renew",
      controllerId,
      expectedEpoch: epoch,
    })
      .catch((e) => {
        leaseFailure = clean(e);
      })
      .finally(() => {
        leaseBusy = false;
      });
  }, 3000);
  let before = await readSession();
  const cache = await mkdtemp(path.join(tmpdir(), "webcg-bootstrap-recovery-"));
  server = await createServer({
    configFile: false,
    root: path.join(process.cwd(), "apps/renderer"),
    cacheDir: path.join(cache, "cache"),
    publicDir: false,
    logLevel: "silent",
    resolve: { tsconfigPaths: true },
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: true,
      watch: null,
      fs: { allow: [process.cwd()] },
    },
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const warmup = await context("compile-only-no-credentials", 0);
  await warmup.page.goto(`${origin}/?mode=rehearsal`);
  await expect(warmup.page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "unconfirmed",
  );
  await closeContext(warmup.ctx);
  await expect.poll(() => server?.ws.clients.size).toBe(0);

  const baseline = await context("baseline-cold-actual-output");
  await baseline.page.goto(
    `${origin}/?mode=rehearsal#${new URLSearchParams({ bootstrap: await freshBootstrap() })}`,
  );
  await committed(baseline.page, before.observed.hash);
  const preparation = (
    await api<{ preparation: PlayoutOutputPreparation }>(
      `${base}/output-preparations`,
      "POST",
      {
        expectedRevision: seeded.project.revision,
        sequenceId: seeded.sequence.id,
        blockId: seeded.block.id,
        profile: "hd",
      },
    )
  ).preparation;
  const taken = await api<{ command: { id: string; snapshotHash: string } }>(
    `${sessionPath}/commands`,
    "POST",
    {
      controllerId,
      epoch,
      expectedProgress: before.progress,
      expectedObservedHash: before.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command: {
        kind: "take",
        preparationId: preparation.id,
        digest: preparation.digest,
      },
    },
  );
  await committed(baseline.page, taken.command.snapshotHash);
  await expect
    .poll(
      async () =>
        (
          await api<{ command: { status: string } }>(
            `${sessionPath}/commands/${taken.command.id}`,
          )
        ).command.status,
    )
    .toBe("applied");
  before = await readSession();
  const expectedPixels = await nativePixels(baseline.page, "baseline-hd");
  assert.equal(expectedPixels.width, 1920);
  assert.equal(expectedPixels.height, 1080);
  assert(expectedPixels.nontransparent > 0);
  assert.equal(
    baseline.result.transport.filter((r) => r.path.endsWith("/redeem")).length,
    1,
  );
  const credential = await baseline.page.evaluate(() =>
    sessionStorage.getItem("webcg:renderer:rehearsal"),
  );
  assert(credential);
  confidential.push(
    (JSON.parse(credential) as { rendererToken: string }).rendererToken,
  );
  await closeContext(baseline.ctx);
  record(
    "Independent native HD fixture applies an actual font/photo TAKE before bootstrap-only recovery scenarios",
  );

  let releaseResponse: (() => void) | undefined;
  let receivedResponse: (() => void) | undefined;
  const received = new Promise<void>((resolve) => {
    receivedResponse = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  const departed = await context("departed-document-consumed-redeem", 0, {
    received: () => receivedResponse?.(),
    release,
  });
  const consumedLink = await freshBootstrap();
  await departed.page.goto(
    `${origin}/?mode=rehearsal#${new URLSearchParams({ bootstrap: consumedLink })}`,
    { waitUntil: "commit" },
  );
  await Promise.race([
    received,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Actual redeem response was not held")),
        10000,
      ),
    ),
  ]);
  await departed.page.goto("about:blank");
  releaseResponse?.();
  await departed.page.goto(`${origin}/?mode=rehearsal`);
  await expect(departed.page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "unconfirmed",
  );
  assert.equal(
    await departed.page.evaluate(() =>
      sessionStorage.getItem("webcg:renderer:rehearsal"),
    ),
    null,
  );
  assert.equal(
    departed.result.transport.filter((r) => r.path.endsWith("/reboot")).length,
    0,
  );
  assert.equal((await readSession()).renderer?.restored, false);
  // Returning to a new document exercises startup; changing only a hash does not.
  await departed.page.goto("about:blank");
  await departed.page.goto(
    `${origin}/?mode=rehearsal#${new URLSearchParams({ bootstrap: consumedLink })}`,
  );
  await expect
    .poll(
      () =>
        departed.result.transport
          .filter((r) => r.path.endsWith("/redeem"))
          .at(-1)?.status,
    )
    .toBe(401);
  await expect(departed.page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "unconfirmed",
  );
  await closeContext(departed.ctx);
  record(
    "A document leaving before the actual consumed redeem response stores no late credential; that one-use link stays rejected and requires a fresh main link",
  );

  await expect.poll(() => server?.ws.clients.size).toBe(0);
  server.ws.send({
    type: "full-reload",
    path: "/virtual/bootstrap-recovery-check.ts",
  });
  const queued = await context("queued-full-reload-actual-output");
  const generation = (await readSession()).renderer?.generation ?? 0;
  await queued.page.goto(
    `${origin}/?mode=rehearsal#${new URLSearchParams({ bootstrap: await freshBootstrap() })}`,
    { waitUntil: "commit" },
  );
  await expect.poll(() => queued.result.documents).toBe(2);
  await committed(queued.page, before.observed.hash);
  assert(queued.result.fullReload);
  const cleared = queued.result.trace.findIndex(
    (e) => e.event === "fragment-cleared" && e.bootstrap === false,
  );
  const held = queued.result.trace.findIndex(
    (e) => e.event === "heavy-module-held",
  );
  const reloaded = queued.result.trace.findIndex(
    (e) => e.event === "websocket-full-reload",
  );
  assert(
    cleared >= 0 && held > cleared && reloaded > held,
    "Recovery must exercise the fragment removal → held import → queued reload gap",
  );
  assert.equal(
    queued.result.transport.filter((r) => r.path.endsWith("/redeem")).length,
    1,
  );
  assert.equal(
    queued.result.transport.filter((r) => r.path.endsWith("/reboot")).length,
    0,
  );
  assert.deepEqual(
    await nativePixels(queued.page, "queued-reload-hd"),
    expectedPixels,
  );
  assert.equal((await readSession()).renderer?.generation, generation + 1);
  await queued.page.reload();
  await committed(queued.page, before.observed.hash);
  assert.equal(
    queued.result.transport.filter((r) => r.path.endsWith("/reboot")).length,
    1,
  );
  assert.deepEqual(await nativePixels(queued.page), expectedPixels);
  assert.equal((await readSession()).renderer?.generation, generation + 2);
  await closeContext(queued.ctx);
  record(
    "Queued development reload retains only the unconsumed startup link and performs one actual redeem; established credential reload uses one reboot and preserves native pixels",
  );

  await expect.poll(() => server?.ws.clients.size).toBe(0);
  const next = await context("consumed-queue-next-cold-output");
  await next.page.goto(
    `${origin}/?mode=rehearsal#${new URLSearchParams({ bootstrap: await freshBootstrap() })}`,
  );
  await committed(next.page, before.observed.hash);
  assert.equal(next.result.documents, 1);
  assert.equal(
    next.result.transport.filter((r) => r.path.endsWith("/redeem")).length,
    1,
  );
  assert.deepEqual(await nativePixels(next.page), expectedPixels);
  const currentCredential = await next.page.evaluate(() =>
    sessionStorage.getItem("webcg:renderer:rehearsal"),
  );
  assert(currentCredential);
  confidential.push(
    (JSON.parse(currentCredential) as { rendererToken: string }).rendererToken,
  );
  await closeContext(next.ctx);
  record(
    "After the queued reload is consumed the next cold link restores the same observed HD output normally",
  );

  const denied = await context("new-invalid-link-never-reboots-old-project");
  await denied.ctx.addInitScript((stored) => {
    if (!sessionStorage.getItem("bootstrap-test:seeded")) {
      sessionStorage.setItem("webcg:renderer:rehearsal", stored);
      sessionStorage.setItem("bootstrap-test:seeded", "1");
    }
  }, currentCredential);
  await denied.page.goto(
    `${origin}/?mode=rehearsal#bootstrap=${"n".repeat(43)}`,
  );
  await expect
    .poll(
      () =>
        denied.result.transport.find((r) => r.path.endsWith("/redeem"))?.status,
    )
    .toBe(401);
  await expect(denied.page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "unconfirmed",
  );
  await denied.page.reload();
  await expect(denied.page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "unconfirmed",
  );
  assert.equal(
    denied.result.transport.filter((r) => r.path.endsWith("/reboot")).length,
    0,
  );
  assert.equal(
    await denied.page.evaluate(() =>
      sessionStorage.getItem("webcg:renderer:rehearsal"),
    ),
    null,
  );
  await closeContext(denied.ctx);
  record(
    "A rejected new link clears the old credential and never falls back to another project after reload",
  );

  const after = await readSession();
  assert.equal(after.sequence, before.sequence);
  assert.deepEqual(after.desired, before.desired);
  assert.equal(after.observed.hash, before.observed.hash);
  assert.equal(after.pendingCommandId, before.pendingCommandId);
  assert.equal(after.progress, before.progress);
  assert.equal(after.lease.epoch, epoch);
  assert.equal(leaseFailure, "");
  assert.deepEqual(errors, []);
  record(
    "Bootstrap recovery preserves server command sequence, desired/observed output, progress and the current main epoch",
  );
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        errors,
        scenarios,
        native: expectedPixels,
        fakeSuccessResponses: false,
        sharedRendererUsed: false,
        productionApiChanged: false,
        workspace,
        fixtureTakeCommands: 1,
        recoveryOutputCommandsIssued: 0,
      },
      null,
      2,
    ),
  );
} catch (e) {
  for (const [i, ctx] of [...contexts].entries())
    for (const [j, page] of ctx.pages().entries())
      await page
        .screenshot({ path: `${out}/failure-${i}-${j}.png`, fullPage: true })
        .catch(() => {});
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { passed: checks.length, checks, errors, scenarios, failure: clean(e) },
      null,
      2,
    ),
  );
  throw new Error(clean(e));
} finally {
  if (leaseTimer) clearInterval(leaseTimer);
  while (leaseBusy) await new Promise((resolve) => setTimeout(resolve, 20));
  cleanup.heartbeat = true;
  if (sessionPath && epoch)
    await api(`${sessionPath}/lease`, "POST", {
      kind: "release",
      controllerId,
      expectedEpoch: epoch,
    }).catch(() => {});
  for (const ctx of contexts) await closeContext(ctx);
  cleanup.contexts = true;
  await browser?.close();
  cleanup.browser = true;
  await server?.close();
  cleanup.server = true;
  await closeApi?.();
  cleanup.api = true;
  await pool.end();
  await writeFile(`${out}/cleanup.json`, JSON.stringify(cleanup, null, 2));
}
console.log(
  `Passed ${checks.length} actual-browser renderer bootstrap scenarios.`,
);
