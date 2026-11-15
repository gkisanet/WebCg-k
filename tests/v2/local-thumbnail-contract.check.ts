/** Actual Auth/API captures and card lifecycle in isolated fixtures. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect } from "@playwright/test";
import {
  type Capability,
  compileStaticEditor,
  type FontAsset,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPluginSchema,
  type ImageAsset,
  type Thumbnail,
  thumbnailSchema,
} from "@webcg/contracts";
import sharp from "sharp";
import { createServer as createViteServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { LocalAssetFiles, sha256 } from "../../apps/api/src/asset-files";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { chromiumHtmlValidator } from "../../apps/api/src/html-validation-renderer";
import { RegisteredFonts } from "../../apps/api/src/registered-fonts";
import { ThumbnailCache } from "../../apps/api/src/thumbnail-cache";
import { chromiumThumbnailRenderer } from "../../apps/api/src/thumbnail-renderer";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = resolve(".local/v2/thumbnail-contract/browser");
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
let endpoint = "http://127.0.0.1:0";
const origin = "http://127.0.0.1:5191",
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
const workspace = `thumbnail-${run}`;
type Account = { id: string; email: string; password: string; token: string };
const accounts: Account[] = [];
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
  accounts.push({ id, email, password, token: "" });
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
let owner: Account, reader: Account;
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
const pool = createPool(fixtureDatabaseUrl());
let studio: Awaited<ReturnType<typeof createViteServer>> | undefined;
async function startApi() {
  const app = createApi({
    pool,
    authenticate: supabaseAuthentication(
      "http://127.0.0.1:56441",
      anon,
      fetch,
      true,
    ),
    assetFiles: new LocalAssetFiles(resolve(out, "assets")),
    registeredFonts: await RegisteredFonts.fromFile(
      resolve(".local/v2/registered-fonts.json"),
    ),
    thumbnailCache: new ThumbnailCache(resolve(out, "cache")),
    thumbnailRenderer: chromiumThumbnailRenderer(
      `${origin}/thumbnail-capture.html`,
    ),
    htmlValidator: chromiumHtmlValidator(`${origin}/html-validation.html`),
  });
  endpoint = await app.listen({
    host: "127.0.0.1",
    port: Number(new URL(endpoint).port),
  });
  return { close: () => app.close() };
}

let server: Awaited<ReturnType<typeof startApi>> | undefined,
  browser: Browser | undefined;
const checks: string[] = [],
  errors: string[] = [],
  resourceRequests: string[] = [];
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
  assert(
    response.ok,
    `${method} fixture API ${path}: ${response.status} ${response.ok ? "" : await response.text()}`,
  );
  return response.json() as Promise<T>;
}
try {
  owner = await account("owner");
  reader = await account("reader");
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
    ],
  );
  server = await startApi();
  process.env.WEBCG_V2_API_PROXY = endpoint;
  process.env.VITE_WEBCG_V2_AUTH_URL = "http://127.0.0.1:56441";
  process.env.VITE_WEBCG_V2_AUTH_PUBLIC_KEY = anon;
  process.env.VITE_WEBCG_V2_ALLOW_LOCAL_AUTH = "1";
  studio = await createViteServer({
    root: resolve("apps/studio"),
    configFile: resolve("apps/studio/vite.config.ts"),
    cacheDir: resolve(out, "vite"),
    server: { host: "127.0.0.1", port: 5191, strictPort: true },
  });
  await studio.listen();
  const catalog = await api<{ items: Array<{ key: string; weight: number }> }>(
    "/registered-fonts",
  );
  const fontKey =
    catalog.items.find((f) => f.key.includes("suit") && f.weight === 400)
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
  const blue = await upload("thumbnail-blue.png", "#0000ff");
  const htmlImage = (asset: StoredAsset) => {
    assert(asset.kind === "image");
    assert(asset.sha256);
    const descriptor = asset.descriptor as ImageAsset;
    return {
      kind: "image-asset" as const,
      asset: { id: asset.id, revision: asset.revision, url: descriptor.url },
      sha256: asset.sha256,
      byteLength: asset.byteLength,
      width: asset.width,
      height: asset.height,
    };
  };
  const { draft } = nativeMotionStepFixture(workspace);
  const source = draft.editorSource;
  assert(source?.document.motion);
  const shape = source.document.elements[0];
  assert(shape);
  shape.x = 700;
  shape.opacity = 50;
  const track = source.document.motion.steps[0]?.tracks[0];
  assert(track);
  track.durationMs = 800;
  source.document.elements.push(
    {
      ...newGraphicElement("text"),
      id: "headline",
      name: "방송 문구",
      fieldId: "headline",
      x: 100,
      y: 870,
      width: 1500,
      height: 100,
      text: "원문",
      fontFamily: "suit",
      fontWeight: 400,
      bold: false,
      fontSize: 60,
    },
    {
      ...newGraphicElement("image"),
      id: "photo",
      name: "방송 사진",
      fieldId: "photo",
      x: 100,
      y: 700,
      width: 256,
      height: 128,
      source: (blue.descriptor as ImageAsset).url,
    },
  );
  source.document.fields?.push({
    id: "photo",
    label: "방송 사진",
    type: "image",
    default: { type: "asset", asset: { id: blue.id, revision: blue.revision } },
  });
  source.fonts = [
    {
      family: "suit",
      weight: 400,
      font: { id: font.id, revision: font.revision },
    },
  ];
  draft.scene.fonts = [font.descriptor as FontAsset];
  draft.scene.assets = [blue.descriptor as ImageAsset];
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.form = draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = source.document.elements.map((node) => ({
    nodeId: node.id,
    label: node.name,
    locked: false,
  }));
  await api("/drafts", "POST", { draft, access: { scope: "workspace" } });
  const motion = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  const parentDraft = nativeMotionStepFixture(workspace).draft;
  assert(parentDraft.editorSource);
  delete parentDraft.editorSource.document.motion;
  parentDraft.editorSource.document.fields = [];
  parentDraft.editorSource.document.elements = [
    {
      ...newGraphicElement("rect"),
      id: "background",
      name: "부모 배경",
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      color: "#0000ff",
    },
  ];
  parentDraft.scene = compileStaticEditor(
    parentDraft.editorSource,
    parentDraft.scene,
  );
  parentDraft.form = [];
  parentDraft.elementMetadata = [
    { nodeId: "background", label: "부모 배경", locked: false },
  ];
  await api("/drafts", "POST", {
    draft: parentDraft,
    access: { scope: "workspace" },
  });
  const native = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${parentDraft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  const doc = createHtmlDocument();
  doc.layout.grid.root = {
    kind: "layout",
    cells: [
      {
        kind: "area",
        id: "left",
        name: "왼쪽",
        x: 0,
        y: 0,
        width: 0.5,
        height: 0.5,
      },
      {
        kind: "area",
        id: "right",
        name: "오른쪽",
        x: 0.5,
        y: 0,
        width: 0.5,
        height: 0.5,
      },
      {
        kind: "area",
        id: "bottom",
        name: "하단",
        x: 0,
        y: 0.5,
        width: 1,
        height: 0.5,
      },
    ],
  };
  doc.layout.selectedIds = ["right"];
  doc.html =
    '<div class="spill"></div><h1 data-field="caption"></h1><img data-field="image" />';
  doc.css =
    ".spill{position:absolute;inset:-100px;background:rgba(255,255,0,.5)}h1{position:absolute;left:20px;top:10px;color:white;font-size:60px;margin:0}img{position:absolute;left:20px;top:350px;width:128px;height:64px}";
  doc.fields = [
    { id: "caption", key: "caption", label: "HTML 문구", type: "text" },
    { id: "image", key: "image", label: "HTML 사진", type: "image" },
  ];
  doc.values = { caption: "HTML 원문", image: htmlImage(blue) };
  doc.css +=
    "@keyframes pulse{0%,100%{opacity:.5}50%{opacity:1}}.spill{animation:pulse 2s linear infinite}";
  const fd = font.descriptor as FontAsset;
  assert(font.sha256);
  doc.fonts = [
    {
      family: `WebCGAsset-${font.sha256}-${fd.weight}-${fd.style}`,
      font: {
        id: font.id,
        revision: font.revision,
        url: fd.url,
        weight: fd.weight,
        style: fd.style,
      },
      sha256: font.sha256,
      byteLength: font.byteLength,
    },
  ];
  doc.defaultFont = `WebCGAsset-${font.sha256}-${fd.weight}-${fd.style}`;
  doc.steps = [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ];
  // A real isolated lifecycle delay makes early private motion observable.
  doc.js = `export default graphic => ({ prepare: async ({ signal }) => { await new Promise(r => setTimeout(r, 900)); if (signal.aborted) return; for (const t of graphic.targets) { t.root.host.dataset.credentials = (() => { try { return String(parent.localStorage.length); } catch { return "isolated"; } })(); } }, show: ({ step }) => { for (const t of graphic.targets) { t.root.querySelector('.spill').style.background = step === 'detail' ? 'rgba(0,255,0,.5)' : 'rgba(255,255,0,.5)'; } } })`;
  await api("/catalog/html", "POST", {
    id: "mixed-html",
    scope: "workspace",
    value: htmlPluginSchema.parse({
      kind: "html",
      title: "혼합 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: doc.html,
      document: doc,
    }),
  });
  const html = await api<HtmlGraphicPublication>(
    "/catalog/html/mixed-html/publications",
    "POST",
    { expectedRevision: 1, programId: null },
  );
  const laterDoc = {
    ...doc,
    revision: `${doc.revision}-later`,
    css: `${doc.css}\n.spill{background:#ff00ff!important}`,
  };
  await api("/catalog/html/mixed-html", "PUT", {
    expectedRevision: 1,
    value: htmlPluginSchema.parse({
      kind: "html",
      title: "혼합 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: doc.html,
      document: laterDoc,
    }),
  });
  const laterHtml = await api<HtmlGraphicPublication>(
    "/catalog/html/mixed-html/publications",
    "POST",
    { expectedRevision: 2, programId: null },
  );
  assert.equal(laterHtml.revision, 2);
  const thumbPath = (kind: "native" | "html", id: string, revision: number) =>
    `/thumbnails/${kind}/${id}/revisions/${revision}`;
  const capture = async (
    kind: "native" | "html",
    id: string,
    revision: number,
  ) =>
    thumbnailSchema.parse(await api<Thumbnail>(thumbPath(kind, id, revision)));
  // Seed exact pixel/media evidence within the shared per-actor budget. Admission contention has its own API acceptance.
  const staticCapture = await capture("native", native.definition.id, 1);
  const motionCapture = await capture("native", motion.definition.id, 1);
  const htmlCapture = await capture("html", html.id, 1);
  const newerCapture = await capture("html", html.id, 2);
  assert.equal(staticCapture.motion, null);
  assert(
    motionCapture.motion,
    "actual moving native source produces a short video",
  );
  assert(
    htmlCapture.motion,
    "actual animated sandboxed HTML produces a short video",
  );
  assert.notEqual(htmlCapture.key, newerCapture.key);
  const media = async (metadata: Thumbnail, type: "poster" | "motion") => {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${thumbPath(metadata.kind, metadata.id, metadata.revision)}/${type}?key=${metadata.key}`,
      { headers: { authorization: `Bearer ${owner.token}` } },
    );
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const expected = metadata[type];
    assert.ok(expected);
    assert.equal(response.headers.get("content-type"), expected.mimeType);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(bytes.length, expected.byteLength);
    assert.equal(sha256(bytes), expected.sha256);
    await writeFile(
      `${out}/${metadata.kind}-${metadata.id}-r${metadata.revision}.${type === "poster" ? "png" : "webm"}`,
      bytes,
    );
    return bytes;
  };
  const staticPixels = await sharp(await media(staticCapture, "poster"))
    .ensureAlpha()
    .raw()
    .toBuffer();
  assert.deepEqual(
    [
      ...staticPixels.subarray(
        (120 * 384 + 100) * 4,
        (120 * 384 + 100) * 4 + 4,
      ),
    ],
    [0, 0, 255, 255],
  );
  const htmlPixels = await sharp(await media(htmlCapture, "poster"))
    .ensureAlpha()
    .raw()
    .toBuffer();
  const pixel = (x: number, y: number) => [
    ...htmlPixels.subarray((y * 384 + x) * 4, (y * 384 + x) * 4 + 4),
  ];
  assert.equal(pixel(20, 20)[3], 0, "unselected HTML region stays transparent");
  assert.equal(
    pixel(250, 180)[3],
    0,
    "spill is clipped outside selected target",
  );
  assert(
    (pixel(350, 80)[3] ?? 0) > 0,
    "selected HTML region contains actual rendered pixels",
  );
  await media(motionCapture, "poster");
  await media(motionCapture, "motion");
  await media(htmlCapture, "motion");
  await media(newerCapture, "poster");
  check(
    "Actual default native/motion/HTML publications produce PNG/WebM, registered font/photo pixels and target clipping; revision 2 has a separate capture",
  );
  const cachedStat = await stat(`${out}/cache/${motionCapture.key}.json`);
  assert.deepEqual(
    await capture("native", motion.definition.id, 1),
    motionCapture,
  );
  assert.equal(
    (await stat(`${out}/cache/${motionCapture.key}.json`)).mtimeMs,
    cachedStat.mtimeMs,
  );
  const wrong = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${thumbPath("html", html.id, 1)}/poster?key=${newerCapture.key}`,
    { headers: { authorization: `Bearer ${owner.token}` } },
  );
  assert.equal(wrong.status, 404);
  const resized = thumbnailSchema.parse(
    await api(
      `${thumbPath("native", native.definition.id, 1)}?width=192&height=108`,
    ),
  );
  assert.notEqual(resized.key, staticCapture.key);
  check(
    "Disk cache reuses unchanged capture bytes without regeneration, separates requested sizes and rejects a different revision's key",
  );
  await server.close();
  server = await startApi();
  assert.deepEqual(
    await capture("native", motion.definition.id, 1),
    motionCapture,
  );
  assert.equal(
    (await stat(`${out}/cache/${motionCapture.key}.json`)).mtimeMs,
    cachedStat.mtimeMs,
  );
  check(
    "Captured media survives API instance restart with the same immutable key",
  );

  await api("/cuesheets", "POST", {
    id: "thumbnail-cue",
    title: "썸네일 인수",
    airDate: null,
    items: [
      {
        schemaVersion: 1,
        kind: "section",
        workspaceId: workspace,
        cuesheetId: "thumbnail-cue",
        id: "section",
        revision: 1,
        title: "인수 꼭지",
        parentId: null,
      },
    ],
  });
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.addInitScript("globalThis.__name = value => value");
  await context.addInitScript(() => {
    const revoked: string[] = [];
    Object.assign(window, { thumbnailRevokedUrls: revoked });
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
      revoke(url);
    };
  });
  await context.route("**/api/v2/**", (route) => {
    resourceRequests.push(new URL(route.request().url()).pathname);
    return route.continue({
      url:
        endpoint +
        new URL(route.request().url()).pathname +
        new URL(route.request().url()).search,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/cuesheets/thumbnail-cue/?workspace=${workspace}`);
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const thumbs = page.locator(".cue-library-thumb");
  await expect(thumbs).toHaveCount(3);
  await expect(thumbs.locator("video")).toHaveCount(2);
  await expect(thumbs.locator("img")).toHaveCount(1);
  await expect(thumbs.locator("canvas,iframe")).toHaveCount(0);
  const moving = page.locator(
    `[data-thumbnail-ref="native:${motion.definition.id}@1"]`,
  );
  const video = moving.locator("video");
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0.1);
  await moving.getByRole("button", { name: /모션 일시정지/ }).click();
  await expect(moving).toHaveAttribute("data-thumbnail-state", "poster");
  await expect(moving.locator("video")).toHaveCount(0);
  await moving.getByRole("button", { name: /모션 재생/ }).click();
  await expect(moving).toHaveAttribute("data-thumbnail-state", "playing");
  await page.screenshot({ path: `${out}/library-playing.png` });
  check(
    "Product library uses captured pixels without per-card Runtime; native and HTML videos autoplay, pause to a poster and resume",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(thumbs.locator("video")).toHaveCount(0);
  await expect(thumbs.locator("img")).toHaveCount(3);
  await page.screenshot({ path: `${out}/library-reduced-motion.png` });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(thumbs.locator("video")).toHaveCount(2);
  check(
    "Changing reduced-motion at runtime replaces videos with posters and releases their decoders",
  );
  const requestsBefore = resourceRequests.filter((path) =>
    /\/thumbnails\/.+\/(poster|motion)$/.test(path),
  ).length;
  const toggleLibrary = async (show: boolean) => {
    await page.getByRole("button", { name: "작업 설정", exact: true }).click();
    const settings = page.getByRole("dialog", {
      name: "작업 설정",
      exact: true,
    });
    await settings
      .getByLabel("그래픽 라이브러리 표시", { exact: true })
      .setChecked(show);
    await settings.getByRole("button", { name: "닫기", exact: true }).click();
  };
  await toggleLibrary(false);
  await expect(thumbs.locator("video")).toHaveCount(0);
  await toggleLibrary(true);
  await expect(thumbs.locator("video")).toHaveCount(2);
  assert.equal(
    resourceRequests.filter((path) =>
      /\/thumbnails\/.+\/(poster|motion)$/.test(path),
    ).length,
    requestsBefore,
  );
  check(
    "Hiding the library releases videos; reentry rechecks server access and reuses existing media without new downloads",
  );
  await moving.evaluate((node) => {
    (node as HTMLElement).style.transform = "translateY(2000px)";
  });
  await expect(moving.locator("video")).toHaveCount(0);
  await moving.evaluate((node) => {
    (node as HTMLElement).style.transform = "";
  });
  await expect(moving.locator("video")).toHaveCount(1);
  check(
    "Viewport exit destroys the video element and reentry reuses the captured media",
  );
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(thumbs.locator("video")).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(thumbs.locator("video")).toHaveCount(2);
  check(
    "Tab visibility suspension stops videos and pending work, then resumes only the visible cards",
  );
  // A controlled decoder event checks poster fallback; a single HTTP fault checks explicit retry.
  await moving.locator("video").dispatchEvent("error");
  await expect(moving).toHaveAttribute("data-thumbnail-state", "error");
  await expect(moving.locator("img")).toHaveCount(1);
  let failedOnce = false;
  const faultPath = `**/thumbnails/native/${motion.definition.id}/revisions/1`;
  await page.route(faultPath, async (route) => {
    if (!failedOnce) {
      failedOnce = true;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "thumbnail_unavailable" } }),
      });
    } else await route.fallback();
  });
  await moving.getByRole("button", { name: /썸네일 다시 확인/ }).click();
  await expect(moving).toHaveAttribute("data-thumbnail-state", "error");
  await moving.getByRole("button", { name: /썸네일 다시 확인/ }).click();
  await expect(moving).toHaveAttribute("data-thumbnail-state", "playing");
  await page.unroute(faultPath);
  assert.equal(
    (await stat(`${out}/cache/${motionCapture.key}.json`)).mtimeMs,
    cachedStat.mtimeMs,
  );
  check(
    "Injected decoder failure retains its poster; a controlled HTTP failure exposes retry, which restores the original cached capture",
  );

  let releaseLate: () => void = () => {},
    startedLate: () => void = () => {};
  const lateStarted = new Promise<void>((resolve) => {
    startedLate = resolve;
  });
  const lateRelease = new Promise<void>((resolve) => {
    releaseLate = resolve;
  });
  let delayed = false;
  const latePath = `**/thumbnails/html/${html.id}/revisions/2`;
  await page.route(latePath, async (route) => {
    if (delayed) {
      await route.fallback();
      return;
    }
    delayed = true;
    startedLate();
    await lateRelease;
    await route
      .fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(newerCapture),
      })
      .catch(() => {});
  });
  await toggleLibrary(false);
  await toggleLibrary(true);
  await lateStarted;
  const thirdDoc = {
    ...laterDoc,
    revision: `${doc.revision}-third`,
    css: `${doc.css}\n.spill{background:#00ff00!important}`,
  };
  await api("/catalog/html/mixed-html", "PUT", {
    expectedRevision: 2,
    value: htmlPluginSchema.parse({
      kind: "html",
      title: "혼합 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: doc.html,
      document: thirdDoc,
    }),
  });
  const thirdHtml = await api<HtmlGraphicPublication>(
    "/catalog/html/mixed-html/publications",
    "POST",
    { expectedRevision: 3, programId: null },
  );
  await page
    .getByRole("button", { name: "게시본 새로고침", exact: true })
    .click();
  const third = page.locator(
    `[data-thumbnail-ref="html:${html.id}@${thirdHtml.revision}"]`,
  );
  await expect(third).toHaveAttribute("data-thumbnail-state", "playing", {
    timeout: 30000,
  });
  const thirdKey = await third.getAttribute("data-thumbnail-key");
  assert.notEqual(thirdKey, newerCapture.key);
  releaseLate();
  await page.unroute(latePath);
  await expect(third).toHaveAttribute(
    "data-thumbnail-key",
    thirdKey ?? "missing",
  );
  await expect(
    page.locator(`[data-thumbnail-key="${newerCapture.key}"]`),
  ).toHaveCount(0);
  check(
    "A deliberately late revision-2 receipt cannot replace the newly published revision-3 card or its capture",
  );

  const oldUrls = await thumbs
    .locator("img,video")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")));
  await page.getByRole("button", { name: "계정 메뉴", exact: true }).click();
  await page.getByRole("menuitem", { name: "로그아웃", exact: true }).click();
  await expect(thumbs).toHaveCount(0);
  await expect
    .poll(async () => {
      const revoked = await page.evaluate(
        () =>
          (window as unknown as { thumbnailRevokedUrls: string[] })
            .thumbnailRevokedUrls,
      );
      return oldUrls.every((url) => url && revoked.includes(url));
    })
    .toBe(true);
  await page.goto(`${origin}/cuesheets/thumbnail-cue/?workspace=${workspace}`);
  await page.getByLabel("이메일", { exact: true }).fill(reader.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(reader.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(thumbs.locator("video")).toHaveCount(2);
  const newUrls = await thumbs
    .locator("img,video")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")));
  assert(newUrls.every((url) => !oldUrls.includes(url)));
  check(
    "Actual logout/login to the reader account revokes the old account's Blob URLs and obtains new authorized media URLs",
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, reader.id],
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${thumbPath("native", motion.definition.id, 1)}/motion?key=${motionCapture.key}`,
    { headers: { authorization: `Bearer ${reader.token}` } },
  );
  assert.equal(
    denied.status,
    403,
    "cached media still enforces current asset.use",
  );
  await expect(thumbs.locator("video")).toHaveCount(0, { timeout: 15000 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { thumbnailRevokedUrls: string[] })
            .thumbnailRevokedUrls.length,
      ),
    )
    .toBeGreaterThan(0);
  check(
    "Actual server permission revocation denies cached media and active-card polling removes video/Blob URLs within 10 seconds",
  );
  assert.equal(errors.length, 0, errors.join("\n"));
  await writeFile(
    `${out}/validation.json`,
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        workspace,
        metadata: [
          staticCapture,
          motionCapture,
          htmlCapture,
          newerCapture,
          resized,
        ],
        pageErrors: errors,
        files: await readdir(`${out}/cache`),
      },
      null,
      2,
    ),
  );
} catch (error) {
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      { checks, error: String(error), pageErrors: errors },
      null,
      2,
    ),
  );
  await browser
    ?.contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: `${out}/failure.png` })
    .catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await studio?.close();
  await pool.end();
  for (const actor of accounts) {
    const response = await fetch(`${auth}/admin/users/${actor.id}`, {
      method: "DELETE",
      headers: { apikey: anon, authorization: `Bearer ${admin}` },
    });
    assert.ok(response.ok, "fixture Auth account cleanup failed");
  }
}
