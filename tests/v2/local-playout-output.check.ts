/** Real local Auth, frozen API candidates and native canvas output; new fixtures only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import {
  compileStaticEditor,
  formatEditorTextRange,
  type GraphicDraft,
  type GraphicPublication,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import sharp from "sharp";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  StaticOutputBuffer,
  StaticOutputPreparationResult,
} from "../../apps/renderer/src/StaticOutputBuffer";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";
import { rect } from "./fixtures/compositing";
import { group } from "./fixtures/nested";
import { staticEditorFixture } from "./fixtures/static-editor";
import { nativePlayoutInput } from "./helpers/native-playout";

declare global {
  interface Window {
    __nativeOutputCheck: {
      engine: StaticOutputBuffer;
      canvas: HTMLCanvasElement;
      mode: "normal" | "corrupt" | "unauthorized" | "delay";
      requested: string[];
      blocked: number;
      release: (() => void) | null;
      gate: Promise<void> | null;
      pending: Record<string, Promise<StaticOutputPreparationResult>>;
    };
  }
}

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-output/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const endpoint = "http://127.0.0.1:4184";
const origin = "http://127.0.0.1:5179";
const auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
};
const anon = jwt("anon");
const run = randomUUID().slice(0, 8);
const workspace = `output-team-${run}`;
const email = `output-${run}@webcg.local`;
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
const actorId = ((await created.json()) as { id: string }).id;
const login = await fetch(`${auth}/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: anon, "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
assert.equal(login.status, 200);
const token = ((await login.json()) as { access_token: string }).access_token;
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
await migrate(pool);
await bootstrapWorkspace(pool, {
  workspaceId: workspace,
  actorId,
  capabilities: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "asset.use",
    "asset.upload",
    "font.register",
    "playout.edit",
  ],
});

async function ownProcess(
  port: number,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  ready: () => Promise<boolean>,
  name: string,
) {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/${name}-process.log`, { flags: "a" });
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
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
    }
    await closed;
    log.end();
    await finished(log);
  };
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`${name} exited; see process log`);
      try {
        if (await ready()) return { close };
      } catch {
        /* Starting. */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`${name} readiness timeout`);
  } catch (error) {
    await close();
    throw error;
  }
}
const startApi = () =>
  ownProcess(
    4184,
    ["--import", "tsx", "src/server.ts"],
    `${process.cwd()}/apps/api`,
    {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4184",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
    async () =>
      (
        await fetch(`${endpoint}/api/v2/session`, {
          signal: AbortSignal.timeout(1000),
        })
      ).status === 401,
    "api",
  );
let server = await startApi();
let renderer: Awaited<ReturnType<typeof ownProcess>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: string[] = [];
const errors: string[] = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  key: string = randomUUID(),
): Promise<T> {
  const response = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  assert(
    response.ok,
    `${method} ${path}: ${response.status} ${!response.ok ? await response.text() : ""}`,
  );
  return response.json() as Promise<T>;
}
async function publish(draft: GraphicDraft) {
  await api("/drafts", "POST", { draft });
  return (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
}
async function install(page: Page, profile: "hd" | "uhd") {
  await page.goto(`${origin}/output-check.html`);
  await page.evaluate(
    async ({ profile, token }) => {
      const modulePath = "/src/StaticOutputBuffer.ts";
      const { StaticOutputBuffer } = await import(
        /* @vite-ignore */ modulePath
      );
      const canvas = document.querySelector("canvas");
      if (!(canvas instanceof HTMLCanvasElement))
        throw new Error("canvas missing");
      const harness: Window["__nativeOutputCheck"] = {
        canvas,
        engine: null as unknown as StaticOutputBuffer,
        mode: "normal",
        requested: [],
        blocked: 0,
        gate: null,
        release: null,
        pending: {},
      };
      window.__nativeOutputCheck = harness;
      harness.engine = new StaticOutputBuffer(canvas, {
        profile,
        fetchAsset: async (url: string, init: { signal: AbortSignal }) => {
          const mode = harness.mode;
          harness.requested.push(url);
          if (mode === "delay") {
            harness.blocked++;
            await harness.gate;
          }
          const response = await fetch(url, {
            ...init,
            headers:
              mode === "unauthorized"
                ? {}
                : { authorization: `Bearer ${token}` },
          });
          if (mode !== "corrupt" || !response.ok) return response;
          const bytes = new Uint8Array(await response.arrayBuffer());
          bytes[0] = (bytes[0] ?? 0) ^ 255;
          return new Response(bytes, { headers: response.headers });
        },
      });
    },
    { profile, token },
  );
}
const prepare = (page: Page, preparation: unknown) =>
  page.evaluate(
    (value) => window.__nativeOutputCheck.engine.prepare(value),
    preparation,
  );
const commit = (page: Page, digest: string) =>
  page.evaluate(
    (value) => window.__nativeOutputCheck.engine.commit(value),
    digest,
  );
async function pixels(page: Page, file?: string) {
  const data = await page.evaluate(() => {
    const canvas = window.__nativeOutputCheck.canvas;
    return {
      png: canvas.toDataURL("image/png").split(",")[1],
      width: canvas.width,
      height: canvas.height,
      corner: Array.from(
        canvas.getContext("2d")?.getImageData(0, 0, 1, 1).data ?? [],
      ),
    };
  });
  assert(data.png);
  const bytes = Buffer.from(data.png, "base64");
  if (file) await writeFile(`${out}/${file}.png`, bytes);
  return {
    width: data.width,
    height: data.height,
    corner: data.corner,
    hash: createHash("sha256").update(bytes).digest("hex"),
  };
}
async function delay(
  page: Page,
  preparation: PlayoutOutputPreparation,
  key: string,
) {
  await page.evaluate(
    ({ preparation, key }) => {
      const harness = window.__nativeOutputCheck;
      harness.mode = "delay";
      harness.blocked = 0;
      harness.gate = new Promise<void>((resolve) => {
        harness.release = resolve;
      });
      harness.pending[key] = harness.engine.prepare(preparation);
    },
    { preparation, key },
  );
  await page.waitForFunction(() => window.__nativeOutputCheck.blocked > 0);
}
async function release(page: Page, key: string) {
  return page.evaluate(async (key) => {
    const harness = window.__nativeOutputCheck;
    harness.mode = "normal";
    harness.release?.();
    return harness.pending[key];
  }, key);
}
try {
  renderer = await ownProcess(
    5179,
    [
      fileURLToPath(
        new URL("../../node_modules/vite/bin/vite.js", import.meta.url),
      ),
      "--host",
      "127.0.0.1",
      "--port",
      "5179",
      "--strictPort",
    ],
    `${process.cwd()}/apps/renderer`,
    process.env,
    async () =>
      (await fetch(`${origin}/`, { signal: AbortSignal.timeout(1000) })).ok,
    "renderer",
  );
  const catalog = await api<{ items: Array<{ key: string; weight: number }> }>(
    "/registered-fonts",
  );
  const fonts = [];
  for (const weight of [400, 700]) {
    const key = catalog.items.find(
      (item) => item.key.includes("suit") && item.weight === weight,
    )?.key;
    assert(key);
    const asset = await api<StoredAsset>("/assets/fonts", "POST", {
      registeredKey: key,
    });
    assert.equal(asset.kind, "font");
    assert(asset.kind === "font");
    fonts.push(asset);
  }
  const photoBytes = await sharp({
    create: {
      width: 3840,
      height: 2160,
      channels: 4,
      background: "#da9318",
    },
  })
    .png()
    .toBuffer();
  const upload = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/assets/images?name=output-fixture.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      body: photoBytes,
    },
  );
  assert.equal(upload.status, 201, upload.ok ? "" : await upload.text());
  const photo = (await upload.json()) as StoredAsset;
  assert(photo.kind === "image");
  const { draft, source } = staticEditorFixture();
  draft.workspaceId = workspace;
  draft.id = "output-person-draft";
  draft.graphicId = "output-person";
  draft.metadata.programIds = [];
  source.document.background = "#00000000";
  source.fonts = fonts.map((asset) => {
    assert(asset.descriptor.weight === 400 || asset.descriptor.weight === 700);
    return {
      family: "suit",
      weight: asset.descriptor.weight,
      font: { id: asset.id, revision: asset.revision },
    };
  });
  for (const node of source.document.elements) {
    if (node.type === "image") node.source = photo.descriptor.url;
    // The mockup's full-frame background rectangle otherwise covers transparency
    // and the hold layer, even with a transparent Scene background.
    if (node.id === "backdrop") {
      node.x = 20;
      node.y = 20;
      node.width = 1880;
      node.height = 1040;
      node.opacity = 65;
    }
  }
  const name = source.document.elements.find((node) => node.id === "name");
  assert(name?.type === "text");
  name.textFormatting = formatEditorTextRange(name.text, null, 0, 1, {
    font: { family: "suit", weight: 400 },
    color: "#ff0000",
    underline: true,
    highlight: "#ffe58a",
  });
  draft.scene = compileStaticEditor(source, {
    ...draft.scene,
    fonts: fonts.map((asset) => asset.descriptor),
    assets: [photo.descriptor],
    assetFamilies: [],
  });
  const person = await publish(draft);
  const holdDraft = authoringFixture().draft;
  holdDraft.workspaceId = workspace;
  holdDraft.id = "output-hold-draft";
  holdDraft.graphicId = "output-hold";
  holdDraft.metadata.programIds = [];
  holdDraft.scene.background = "#00000000";
  holdDraft.scene.width = 960;
  holdDraft.scene.height = 540;
  holdDraft.scene.elements = [rect("hold-band", 25, 250, 900, 150, "#176a56")];
  holdDraft.scene.fonts = [];
  holdDraft.scene.assets = [];
  holdDraft.scene.assetFamilies = [];
  holdDraft.scene.fields = [];
  holdDraft.form = [];
  holdDraft.exposedProperties = [];
  holdDraft.elementMetadata = [];
  const hold = await publish(holdDraft);
  await api("/cuesheets", "POST", {
    id: "cue",
    title: "출력 검사",
    airDate: "2026-10-03",
  });
  const parent = newUsage("cue", workspace, hold, "hold", "유지 배경");
  const child = newUsage("cue", workspace, person, "person", "현장 기자");
  child.parentId = parent.id;
  child.data.values = {
    headline: name.text,
    job: "현장 기자",
    image: { type: "asset", asset: { id: photo.id, revision: photo.revision } },
  };
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title: "출력 검사",
    airDate: "2026-10-03",
    items: [newSection("cue", workspace, "section", "현장"), parent, child],
  });
  let project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "project",
      title: "정적 출력 검사",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
    })
  ).project;
  const sequenceId = project.sequences[0]?.id;
  const blockId = project.sequences[0]?.blocks.find(
    (block) => block.sourceItemId === "person",
  )?.id;
  assert(sequenceId && blockId);
  const path = "/playout-projects/project/output-preparations";
  const freeze = async (profile: "hd" | "uhd" = "hd", key?: string) =>
    (
      await api<{ preparation: PlayoutOutputPreparation }>(
        path,
        "POST",
        {
          expectedRevision: project.revision,
          sequenceId,
          blockId,
          profile,
        },
        key,
      )
    ).preparation;
  const key = randomUUID();
  const original = await freeze("hd", key);
  assert.deepEqual(await freeze("hd", key), original);
  assert.deepEqual(
    (
      await api<{ preparation: PlayoutOutputPreparation }>(
        `${path}/${original.id}`,
      )
    ).preparation,
    original,
  );
  assert.equal(original.status, "candidate");
  assert.equal(original.candidate.layers.length, 2);
  assert.equal(original.candidate.layers[1]?.block.widthGu, 2);
  assert.equal(original.assets.length, 3);
  assert(
    original.assets.every((asset) => !Object.hasOwn(asset, "ownerActorId")),
  );
  check(
    "Actual Auth/API freezes two layers, 2 GU and exact asset digests; receipt retry is one candidate",
  );
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 640, height: 480 },
    deviceScaleFactor: 2,
  });
  // tsx keeps function names through this helper in serialized evaluate bodies.
  await context.addInitScript("globalThis.__name = (value) => value;");
  await context.route(`${origin}/output-check.html`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><canvas style="width:100%;height:auto"></canvas></body></html>',
    }),
  );
  await context.route("**/api/v2/**", async (route) => {
    const incoming = new URL(route.request().url());
    if (
      incoming.origin !== origin ||
      !incoming.pathname.startsWith(`/api/v2/workspaces/${workspace}/`)
    )
      return route.abort();
    const authorization = route.request().headers().authorization;
    const response = await fetch(
      `${endpoint}${incoming.pathname}${incoming.search}`,
      {
        headers: authorization === `Bearer ${token}` ? { authorization } : {},
      },
    );
    await route.fulfill({
      status: response.status,
      contentType:
        response.headers.get("content-type") ?? "application/octet-stream",
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await install(page, "hd");
  const blank = await pixels(page);
  assert.equal(blank.width, 1920);
  assert.equal(blank.height, 1080);
  const ready = await prepare(page, original);
  assert.equal(
    ready.status,
    "ready",
    ready.status === "failed"
      ? `${ready.reason}; ${JSON.stringify(ready.diagnostics)}`
      : ready.status,
  );
  assert(ready.status === "ready");
  assert.equal(ready.receipt.layers.length, 2);
  assert.equal(ready.receipt.assets.length, 3);
  assert(ready.receipt.layers.some((layer) => layer.images.length > 0));
  assert.deepEqual(await pixels(page), blank);
  assert.equal((await commit(page, original.digest)).status, "committed");
  const first = await pixels(page, "hd-composition");
  assert.notEqual(first.hash, blank.hash);
  assert.equal(first.corner[3], 0);
  assert.equal(
    (await commit(page, original.digest)).status,
    "alreadyCommitted",
  );
  assert.deepEqual(await pixels(page), first);
  check(
    "Real fonts, rich text and photo prepare privately; explicit commit applies transparent native HD once",
  );
  const edit = async (value: string) => {
    project = (
      await api<{ project: PlayoutProject }>(
        "/playout-projects/project/commands",
        "POST",
        {
          expectedRevision: project.revision,
          edit: {
            kind: "block.text",
            sequenceId,
            blockId,
            fieldId: "job",
            value,
          },
        },
      )
    ).project;
    return freeze();
  };
  const changed = await edit("수정된 현장 기자");
  assert.notEqual(changed.digest, original.digest);
  assert.deepEqual(
    (
      await api<{ preparation: PlayoutOutputPreparation }>(
        `${path}/${original.id}`,
      )
    ).preparation,
    original,
  );
  assert.equal((await prepare(page, changed)).status, "ready");
  assert.deepEqual(await pixels(page), first);
  assert.equal((await commit(page, changed.digest)).status, "committed");
  const second = await pixels(page, "hd-updated");
  assert.notEqual(second.hash, first.hash);
  check(
    "Project editing leaves frozen candidates intact and current pixels change only on explicit commit",
  );
  const badDigest = structuredClone(original);
  badDigest.digest = "0".repeat(64);
  const callsBefore = await page.evaluate(
    () => window.__nativeOutputCheck.requested.length,
  );
  assert.equal((await prepare(page, badDigest)).status, "failed");
  assert.equal(
    await page.evaluate(() => window.__nativeOutputCheck.requested.length),
    callsBefore,
  );
  const unknown = structuredClone(original);
  unknown.assets = [];
  assert.equal((await prepare(page, unknown)).status, "failed");
  assert.equal(
    await page.evaluate(() => window.__nativeOutputCheck.requested.length),
    callsBefore,
  );
  assert.deepEqual(await pixels(page), second);
  check(
    "Invalid candidate digest or incomplete manifest fails before any network request without changing PGM",
  );
  for (const mode of ["corrupt", "unauthorized"] as const) {
    await page.evaluate((mode) => {
      window.__nativeOutputCheck.mode = mode;
    }, mode);
    const result = await prepare(page, original);
    assert.equal(result.status, "failed");
    assert.deepEqual(await pixels(page), second);
    assert.equal((await commit(page, original.digest)).status, "blocked");
  }
  await page.evaluate(() => {
    window.__nativeOutputCheck.mode = "normal";
  });
  check(
    "Corrupt bytes and real transport authorization failures block candidates and preserve current output",
  );
  const next = await edit("별도 후보");
  await delay(page, next, "late");
  assert.deepEqual(await pixels(page), second);
  const newer = prepare(page, original);
  assert.equal((await release(page, "late"))?.status, "superseded");
  assert.equal((await newer).status, "ready");
  assert.equal((await commit(page, next.digest)).status, "blocked");
  assert.deepEqual(await pixels(page), second);
  assert.equal((await commit(page, original.digest)).status, "committed");
  assert.deepEqual(await pixels(page), first);
  check(
    "A late preparation is superseded; stale commit cannot replace current output",
  );
  await delay(page, changed, "cut");
  await page.evaluate(() => window.__nativeOutputCheck.engine.cut());
  const cut = await pixels(page);
  assert.equal(cut.hash, blank.hash);
  assert.equal((await release(page, "cut"))?.status, "superseded");
  assert.equal((await commit(page, changed.digest)).status, "blocked");
  assert.deepEqual(await pixels(page), cut);
  assert.equal((await prepare(page, original)).status, "ready");
  assert.equal((await commit(page, original.digest)).status, "committed");
  check(
    "CUT invalidates in-flight and prepared candidates; delayed responses cannot relight output",
  );
  assert.equal((await prepare(page, changed)).status, "ready");
  await page.evaluate(() => window.__nativeOutputCheck.engine.cut());
  assert.equal((await commit(page, changed.digest)).status, "blocked");
  assert.deepEqual(await pixels(page), blank);
  assert.equal((await prepare(page, original)).status, "ready");
  assert.equal((await commit(page, original.digest)).status, "committed");
  const resetState = await page.evaluate(() => {
    const harness = window.__nativeOutputCheck;
    const existingWidth = harness.canvas.width;
    harness.canvas.width = existingWidth;
    return harness.engine.getState();
  });
  assert.equal(resetState.output.status, "invalid");
  assert.equal((await commit(page, original.digest)).status, "blocked");
  await page.evaluate(() => window.__nativeOutputCheck.engine.cut());
  assert.equal((await prepare(page, original)).status, "ready");
  assert.equal((await commit(page, original.digest)).status, "committed");
  const contextLost = await page.evaluate(() => {
    const harness = window.__nativeOutputCheck;
    harness.canvas.dispatchEvent(new Event("contextlost"));
    return harness.engine.getState();
  });
  assert.equal(contextLost.output.status, "invalid");
  assert.equal((await commit(page, original.digest)).status, "blocked");
  await page.evaluate(() => window.__nativeOutputCheck.engine.cut());
  assert.equal((await prepare(page, original)).status, "ready");
  assert.equal((await commit(page, original.digest)).status, "committed");
  assert.deepEqual(await pixels(page), first);
  check(
    "CUT clears ready candidates, canvas reset/context loss invalidates receipts, and explicit reset/prepare restores output",
  );
  await server.close();
  server = await startApi();
  const restored = (
    await api<{ preparation: PlayoutOutputPreparation }>(
      `${path}/${original.id}`,
    )
  ).preparation;
  assert.deepEqual(restored, original);
  await install(page, "hd");
  assert.equal((await prepare(page, restored)).status, "ready");
  assert.equal((await commit(page, restored.digest)).status, "committed");
  assert.deepEqual(await pixels(page, "hd-restored"), first);
  check(
    "API restart and a fresh renderer reproduce an explicitly restored fixed frame without command replay",
  );
  const uhd = await freeze("uhd");
  assert.equal((await prepare(page, uhd)).status, "failed");
  assert.deepEqual(await pixels(page), first);
  await page.setViewportSize({ width: 390, height: 500 });
  await install(page, "uhd");
  const uhdReady = await prepare(page, uhd);
  assert.equal(
    uhdReady.status,
    "ready",
    uhdReady.status === "failed"
      ? `${uhdReady.reason}; ${JSON.stringify(uhdReady.diagnostics)}`
      : uhdReady.status,
  );
  assert(uhdReady.status === "ready");
  assert.equal((await commit(page, uhd.digest)).status, "committed");
  const native = await pixels(page, "uhd-composition");
  assert.equal(native.width, 3840);
  assert.equal(native.height, 2160);
  assert.equal(native.corner[3], 0);
  assert.equal(uhdReady.receipt.assets.length, 3);
  check(
    "HD/UHD profiles stay native at small viewport and DPR2; profile mismatch preserves existing output",
  );
  const overBudget = structuredClone(uhd);
  const selectedLayer = overBudget.candidate.layers.find(
    (layer) => layer.block.id === blockId,
  );
  assert(selectedLayer);
  const elements = [rect("budget-full-frame", 0, 0, 1920, 1080, "#ff0000")];
  let nested = group("budget-root", elements, { opacity: 0.5 });
  for (let depth = 0; depth < 5; depth++)
    nested = group(`budget-${depth}`, [nested], { opacity: 0.5 });
  nativePlayoutInput(selectedLayer.input).document.elements = [nested];
  overBudget.digest = createHash("sha256")
    .update(playoutOutputPreparationPayload(overBudget))
    .digest("hex");
  const budgetFailure = await prepare(page, overBudget);
  assert.equal(budgetFailure.status, "failed");
  assert(budgetFailure.status === "failed");
  assert(
    budgetFailure.diagnostics.some(
      (diagnostic) => diagnostic.code === "render_budget_exceeded",
    ),
  );
  assert.deepEqual(await pixels(page), native);
  check(
    "Native UHD reserves current/staged canvas memory before actual nested-layer allocations; oversized preparation preserves PGM",
  );
  await delay(page, uhd, "dispose");
  await page.evaluate(() => window.__nativeOutputCheck.engine.dispose());
  assert.equal((await release(page, "dispose"))?.status, "disposed");
  assert.equal((await commit(page, uhd.digest)).status, "blocked");
  const disposed = await page.evaluate(() => ({
    state: window.__nativeOutputCheck.engine.getState(),
    width: window.__nativeOutputCheck.canvas.width,
  }));
  assert.equal(disposed.state.output.status, "disposed");
  assert.equal(disposed.width, 0);
  check("Disposal fences pending work and prevents any later commit");
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        completedAt: new Date().toISOString(),
        workspace,
        checks,
        pageErrors: errors,
        limits:
          "Rendering preparation/commit foundation only; no live lease, command session, automatic recovery or device validation",
      },
      null,
      2,
    ),
  );
  console.log(`PASS ${checks.length} conditions; pageerrors=${errors.length}`);
} finally {
  await browser?.close();
  await renderer?.close();
  await server.close();
  await pool.end();
}
