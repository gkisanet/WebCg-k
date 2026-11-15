/** Actual Auth/API publications, cue drafts and mixed PVW against independent renderer planes. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Locator } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  type Capability,
  compileStaticEditor,
  createPlayoutOutputSnapshot,
  type FontAsset,
  type GraphicPublication,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  htmlPluginSchema,
  type ImageAsset,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  parsePlayoutOutputPreparation,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import sharp from "sharp";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type {
  CuesheetRecord,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = process.env.WEBCG_MIXED_PREVIEW_OUT ?? ".local/v2/s2-mixed-preview";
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
const workspace = `mixed-preview-${run}`;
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
  reader = await account("reader");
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
    ],
  );
  server = await startApi();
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
  const blue = await upload("mixed-blue.png", "#0000ff"),
    green = await upload("mixed-green.png", "#00ff00");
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
  const cueId = "mixed-cue";
  const parent = newUsage(cueId, workspace, native, "parent", "부모 배경");
  const child = newUsage(cueId, workspace, motion, "motion", "모션 자식");
  child.parentId = "html";
  child.motionStep = "hold";
  const htmlUsage: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: workspace,
    cuesheetId: cueId,
    id: "html",
    revision: 1,
    title: "HTML 부모",
    parentId: parent.id,
    ref: { id: html.id, revision: html.revision },
    htmlInputs: {},
    htmlStep: "intro",
  };
  const other = newUsage(cueId, workspace, native, "other", "빠른 선택 배경");
  const cue = await api<CuesheetRecord>("/cuesheets", "POST", {
    id: cueId,
    title: "혼합 미리보기 인수",
    airDate: null,
    items: [
      newSection(cueId, workspace, "section", "혼합 꼭지"),
      parent,
      htmlUsage,
      child,
      other,
    ],
  });
  const project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "mixed-project",
      title: "혼합 PVW 인수",
      outlet: "1TV",
      cuesheet: { id: cueId, expectedRevision: cue.cuesheet.revision },
      layout: {},
    })
  ).project;
  const sequence = project.sequences[0],
    block = sequence?.blocks.find((b) => b.sourceItemId === "motion");
  assert(sequence && block);
  const output = (
    await api<{ preparation: PlayoutOutputPreparation }>(
      "/playout-projects/mixed-project/output-preparations",
      "POST",
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: block.id,
        profile: "hd",
      },
    )
  ).preparation;
  const snapshot = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: workspace,
      projectId: project.id,
      profile: "hd",
    }),
    output,
  );
  assert.equal(snapshot.layers.length, 3);
  check(
    "Actual API publishes native/motion/HTML with registered fonts and uploaded photos, then freezes the same three pinned layers",
  );
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.addInitScript("globalThis.__name = value => value");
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
  page.setDefaultTimeout(25000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(
    url(`/cuesheets/${cueId}/`, workspace, { selection: "motion" }),
  );
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const screen = page.locator(".cue-graphic-preview-screen > .playout-preview");
  await expect(screen).toHaveAttribute("data-status", "ready");
  await page
    .getByRole("button", { name: "부모와 합성 미리보기", exact: true })
    .click();
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(screen.locator("[data-preview-layer]")).toHaveCount(3);
  assert.deepEqual(
    await screen
      .locator("[data-preview-layer]")
      .evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLElement).dataset.previewLayer),
      ),
    ["parent", "html", "motion"],
  );
  const frame = screen.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame).not.toHaveAttribute("allow", /clipboard|camera/);
  check(
    "Cue detail mixes ancestors in parent-first order and preserves opaque-origin HTML isolation",
  );
  const comparisons: Array<{ name: string; pixels: number; maxDelta: number }> =
    [];
  async function compare(
    target: Locator,
    name: string,
    expectedSnapshot = snapshot,
  ) {
    await expect(target).toHaveAttribute("data-status", "ready");
    const box = await target.boundingBox();
    assert(box);
    const width = Math.floor(box.width),
      height = Math.floor(box.height);
    // Independent renderer uses the broadcast frame; the surrounding cue panel can be wider/taller.
    const result = await page.evaluate(
      async ({ root, snapshot, token, width, height, digest }) => {
        const path = `/@fs${root}apps/renderer/src/SessionCompositeOutput.ts`;
        const { SessionCompositeOutput } = (await import(
          path
        )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
        const fetchPath = "/src/services/workspace-assets.ts";
        const { workspaceAssetFetcher } = (await import(
          fetchPath
        )) as typeof import("../../apps/studio/src/services/workspace-assets");
        const container = document.createElement("div");
        container.id = "mixed-reference";
        Object.assign(container.style, {
          position: "fixed",
          left: "0",
          top: "0",
          width: `${width}px`,
          height: `${height}px`,
          background: "#121719",
          overflow: "hidden",
          zIndex: "10000",
        });
        const scale = Math.min(width / 1920, height / 1080),
          stage = document.createElement("div");
        Object.assign(stage.style, {
          position: "absolute",
          left: `${(width - 1920 * scale) / 2}px`,
          top: `${(height - 1080 * scale) / 2}px`,
          width: `${1920 * scale}px`,
          height: `${1080 * scale}px`,
        });
        const canvas = document.createElement("canvas");
        canvas.style.display = "none";
        stage.append(canvas);
        container.append(stage);
        document.body.append(container);
        const engine = new SessionCompositeOutput(canvas, {
          profile: "hd",
          fetchAsset: workspaceAssetFetcher({
            apiOrigin: location.origin,
            workspaceId: snapshot.workspaceId,
            accessToken: async () => token,
          }),
        });
        const prepared = await engine.prepare(snapshot, digest);
        if (prepared.status !== "ready")
          throw Error(`independent prepare ${JSON.stringify(prepared)}`);
        const applied = await engine.commit(digest);
        if (applied.status !== "committed")
          throw Error(`independent commit ${JSON.stringify(applied)}`);
        Object.assign(window, { mixedReference: engine });
        return { scale, width, height };
      },
      {
        root: `${process.cwd()}/`,
        snapshot: expectedSnapshot,
        token: owner.token,
        digest: createHash("sha256")
          .update(playoutOutputSnapshotKey(expectedSnapshot))
          .digest("hex"),
        width,
        height,
      },
    );
    const reference = await page
      .locator("#mixed-reference")
      .screenshot({ path: `${out}/${name}-output.png` });
    await page.evaluate(() => {
      document
        .querySelector<HTMLElement>("#mixed-reference")
        ?.style.setProperty("visibility", "hidden");
    });
    const actual = await target.screenshot({
      path: `${out}/${name}-preview.png`,
    });
    const a = PNG.sync.read(actual),
      b = PNG.sync.read(reference);
    let maxDelta = 0;
    // Solid interiors cover ordered alpha blending, target clipping, transparent regions, uploaded photo and letterboxing.
    const points = [
      [20, 20],
      [920, 400],
      [1000, 200],
      [1200, 200],
      [1700, 400],
      [1700, 700],
      [220, 750],
      [1040, 380],
    ];
    for (const [x, y] of points) {
      assert(x !== undefined && y !== undefined);
      const px = Math.round(
          (width - 1920 * result.scale) / 2 + x * result.scale,
        ),
        py = Math.round((height - 1080 * result.scale) / 2 + y * result.scale);
      const ai = (py * a.width + px) * 4,
        bi = (py * b.width + px) * 4;
      for (let c = 0; c < 4; c++)
        maxDelta = Math.max(
          maxDelta,
          Math.abs((a.data[ai + c] ?? -999) - (b.data[bi + c] ?? 999)),
        );
    }
    assert(maxDelta <= 2, `${name}: independent color delta ${maxDelta}`);
    comparisons.push({ name, pixels: points.length, maxDelta });
    await page.evaluate(() => {
      (
        window as unknown as { mixedReference: { dispose: () => void } }
      ).mixedReference.dispose();
      document.querySelector("#mixed-reference")?.remove();
    });
  }
  await compare(screen, "cue-detail");
  await page
    .getByRole("button", { name: "미리보기 확대", exact: true })
    .click();
  const expanded = page.locator(
    ".cue-graphic-preview-expanded-screen > .playout-preview",
  );
  await expect(expanded).toHaveAttribute("data-status", "ready");
  await compare(expanded, "cue-expanded");
  await page.getByRole("dialog").press("Escape");
  check(
    "Cue detail and expanded mixed previews match independent renderer alpha/order/clipping/photo interiors with ≤2 channel delta",
  );
  const text = page.getByLabel("방송 문구 방송 문구", { exact: true });
  await text.fill("선택 직전 미저장 원본");
  await page.locator('[data-cue-select="html"]').click();
  const htmlText = page.getByLabel("HTML 문구", { exact: true });
  await htmlText.fill("미저장 HTML 부모");
  await page.getByLabel("시작 단계", { exact: true }).selectOption("detail");
  await page.locator('[data-cue-select="motion"]').click();
  await expect(text).toHaveValue("선택 직전 미저장 원본");
  await expect(screen).toHaveAttribute("data-status", "ready");
  assert.deepEqual(
    (await api<CuesheetRecord>(`/cuesheets/${cueId}`)).items,
    cue.items,
  );
  check(
    "Changing selection preserves unsaved native and HTML ancestor inputs/start step without writing the cue",
  );
  // Native preparation has finished while delayed HTML remains hidden. Its initial shape must stay at time zero.
  await page
    .getByLabel("모션 시작 단계", { exact: true })
    .selectOption("intro");
  await expect(screen).toHaveAttribute("data-status", "waiting");
  const nativeCanvas = screen.locator('[data-preview-layer="motion"] canvas');
  await expect
    .poll(() => nativeCanvas.evaluate((c) => (c as HTMLCanvasElement).width))
    .toBeGreaterThan(0);
  const pixel = () =>
    nativeCanvas.evaluate((c) => {
      const canvas = c as HTMLCanvasElement,
        scale = Math.min(canvas.width / 1920, canvas.height / 1080),
        x = (canvas.width - 1920 * scale) / 2 + 760 * scale,
        y = (canvas.height - 1080 * scale) / 2 + 180 * scale;
      return (
        canvas
          .getContext("2d")
          ?.getImageData(Math.round(x), Math.round(y), 1, 1).data[3] ?? 0
      );
    });
  await expect.poll(pixel).toBeGreaterThan(120);
  await page.waitForTimeout(350);
  assert((await pixel()) > 120, "motion must not advance behind pending HTML");
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect.poll(pixel).toBe(0);
  check(
    "Private motion waits at authored time zero until delayed HTML/registered font/photo preparation and show complete",
  );
  await page.locator('[data-cue-select="html"]').click();
  await expect(htmlText).toHaveValue("미저장 HTML 부모");
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(screen.locator("[data-preview-layer]")).toHaveCount(2);
  await expect(screen.frameLocator("iframe").locator("h1")).toHaveText(
    "미저장 HTML 부모",
  );
  const cuePreview = page.locator(".cue-graphic-preview");
  await cuePreview
    .getByLabel("미리보기 단계", { exact: true })
    .selectOption("intro");
  await expect(
    cuePreview.getByLabel("미리보기 단계", { exact: true }),
  ).toHaveValue("intro");
  await expect(page.getByLabel("시작 단계", { exact: true })).toHaveValue(
    "detail",
  );
  await cuePreview.getByRole("button", { name: "퇴장", exact: true }).click();
  await expect(screen.locator("iframe")).toBeHidden();
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(
    screen.locator('[data-preview-layer="parent"] canvas'),
  ).toBeVisible();
  await cuePreview.getByRole("button", { name: "재생", exact: true }).click();
  await expect(screen.locator("iframe")).toBeVisible();
  await cuePreview
    .getByRole("button", { name: "처음부터", exact: true })
    .click();
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(
    cuePreview.getByLabel("미리보기 단계", { exact: true }),
  ).toHaveValue("detail");
  check(
    "Existing HTML play/step/out/restart controls remain personal in mixed detail; OUT preserves the parent and never edits the saved start step",
  );
  await page.screenshot({
    path: `${out}/html-cue-workbench.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "HTML 미리보기 확대", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "처음부터", exact: true })
    .click();
  await expect(expanded).toHaveAttribute("data-status", "ready");
  await expect(expanded.locator("[data-preview-layer]")).toHaveCount(2);
  await page.getByRole("dialog").press("Escape");
  check(
    "HTML-selected detail has the existing source/section/start-step controls plus parent composition and expansion",
  );
  await page.locator('[data-cue-select="motion"]').click();
  await expect(screen).toHaveAttribute("data-status", "waiting");
  await page.locator('[data-cue-select="other"]').click();
  await expect(screen).toHaveAttribute("data-status", "ready");
  await page.waitForTimeout(1300);
  await expect(screen.locator("iframe")).toHaveCount(0);
  await page.locator('[data-cue-select="html"]').click();
  await expect(htmlText).toHaveValue("미저장 HTML 부모");
  check(
    "Fast selection destroys old HTML realms and rejects late lifecycle replies without losing the draft",
  );
  // Block a real uploaded HTML asset, then retry exactly the same pinned input.
  await page
    .getByRole("button", { name: "단독 미리보기", exact: true })
    .click();
  const imagePath = `**/assets/${blue.id}/revisions/${blue.revision}/content`;
  await context.route(imagePath, (route) =>
    route.fulfill({ status: 503, body: "fixture asset failure" }),
  );
  await htmlText.fill("사진 실패 입력 보존");
  await expect(screen.getByRole("alert")).toBeVisible();
  await expect(screen).toHaveAttribute("data-status", "waiting");
  await expect(htmlText).toHaveValue("사진 실패 입력 보존");
  await context.unroute(imagePath);
  await cuePreview
    .getByRole("button", { name: "처음부터", exact: true })
    .click();
  await expect(screen).toHaveAttribute("data-status", "ready");
  check(
    "HTML photo failure hides the incomplete composition; explicit retry repairs the same pin/input and preserves typed values",
  );
  const fontPath = `**/assets/${font.id}/revisions/${font.revision}/content`;
  await context.route(fontPath, (route) =>
    route.fulfill({ status: 503, body: "fixture font failure" }),
  );
  await htmlText.fill("폰트 실패 입력 보존");
  await expect(screen.getByRole("alert")).toBeVisible();
  await expect(htmlText).toHaveValue("폰트 실패 입력 보존");
  await context.unroute(fontPath);
  await screen.getByRole("button", { name: "다시 확인", exact: true }).click();
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(screen.frameLocator("iframe").locator("h1")).toHaveText(
    "폰트 실패 입력 보존",
  );
  check(
    "Registered HTML font failure keeps typed values and repairs only after explicit preparation retry",
  );
  await page.getByRole("button", { name: "사진 선택", exact: true }).click();
  const htmlPhotoDialog = page.getByRole("dialog", {
    name: "이미지 선택",
    exact: true,
  });
  await htmlPhotoDialog
    .locator(".image-library-picker")
    .getByRole("button", { name: /mixed-green.png/ })
    .click();
  await htmlPhotoDialog
    .getByRole("button", { name: "이미지 적용", exact: true })
    .click();
  await expect(htmlPhotoDialog).toHaveCount(0);
  await page.locator('[data-cue-select="motion"]').click();
  await page
    .getByRole("button", { name: "부모와 합성 미리보기", exact: true })
    .click();
  await page.getByLabel("모션 시작 단계", { exact: true }).selectOption("hold");
  await page
    .getByRole("button", { name: "방송 사진 사진 선택", exact: true })
    .click();
  const photoDialog = page.getByRole("dialog", {
    name: "방송 사진 방송 사진 선택",
    exact: true,
  });
  await photoDialog.getByRole("button", { name: /mixed-green.png/ }).click();
  await photoDialog
    .getByRole("button", { name: "사진 적용", exact: true })
    .click();
  await expect(photoDialog).toHaveCount(0);
  await expect(screen).toHaveAttribute("data-status", "ready");
  await expect(screen.frameLocator("iframe").locator("h1")).toHaveText(
    "폰트 실패 입력 보존",
  );
  const editedProject = structuredClone(project);
  const editedSequence = editedProject.sequences[0];
  assert(editedSequence);
  for (const entry of editedSequence.blocks) {
    if (entry.sourceItemId === "html" && "kind" in entry.usage) {
      entry.usage.htmlInputs = {
        caption: "폰트 실패 입력 보존",
        image: htmlImage(green),
      };
      entry.usage.htmlStep = "detail";
    }
    if (entry.sourceItemId === "motion" && !("kind" in entry.usage)) {
      entry.usage.data.values = {
        headline: "선택 직전 미저장 원본",
        photo: {
          type: "asset",
          asset: { id: green.id, revision: green.revision },
        },
      };
      entry.usage.motionStep = "hold";
    }
  }
  const editedCandidate = buildPlayoutOutputCandidate(
    editedProject,
    {
      expectedRevision: project.revision,
      sequenceId: sequence.id,
      blockId: block.id,
      profile: "hd",
    },
    {
      publications: [native, motion],
      htmlPublications: [html],
      dataAssets: {
        schemaVersion: 1,
        workspaceId: workspace,
        assets: [green.descriptor as ImageAsset],
        assetFamilies: [],
      },
    },
  );
  assert(green.sha256);
  const editedAssets = [
    ...output.assets,
    {
      kind: "image" as const,
      id: green.id,
      revision: green.revision,
      descriptor: green.descriptor,
      sha256: green.sha256,
      byteLength: green.byteLength,
    },
  ];
  const editedPreparation = parsePlayoutOutputPreparation({
    ...output,
    candidate: editedCandidate,
    assets: editedAssets,
    digest: createHash("sha256")
      .update(
        playoutOutputPreparationPayload({
          candidate: editedCandidate,
          assets: editedAssets,
        }),
      )
      .digest("hex"),
  });
  const editedSnapshot = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: workspace,
      projectId: project.id,
      profile: "hd",
    }),
    editedPreparation,
  );
  await compare(screen, "cue-unsaved-photos-steps", editedSnapshot);
  assert.deepEqual(
    (await api<CuesheetRecord>(`/cuesheets/${cueId}`)).items,
    cue.items,
  );
  assert(
    resourceRequests.some((path) =>
      path.includes(`/html-publications/${html.id}/revisions/1`),
    ),
  );
  check(
    "Real native/HTML photo pickers and unsaved text/later start steps match independent frozen inputs while newer HTML r2 is never substituted",
  );
  const beforeProject = await api<{ project: PlayoutProject }>(
    "/playout-projects/mixed-project",
  );
  await page.goto(url("/playout/mixed-project/"));
  const row = page.locator(`[data-playout-block="${block.id}"]`);
  // Selecting a timeline/broadcast block is a personal PVW operation.
  const selectable = page.locator(`[data-block-id="${block.id}"]`);
  if (await selectable.count()) await selectable.first().click();
  else if (await row.count()) await row.first().click();
  else await page.getByText("모션 자식", { exact: true }).first().click();
  const pvw = page.getByRole("img", {
    name: "프로젝트 PVW 합성 미리보기",
    exact: true,
  });
  await expect(pvw).toHaveAttribute("data-status", "ready");
  await expect(pvw.locator("[data-preview-layer]")).toHaveCount(3);
  await compare(pvw, "project-pvw");
  await page
    .getByRole("button", { name: "PVW 모니터 확대", exact: true })
    .click();
  const widePvw = page
    .getByRole("dialog")
    .getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true });
  await expect(widePvw).toHaveAttribute("data-status", "ready");
  await compare(widePvw, "project-pvw-expanded");
  await page.getByRole("dialog").press("Escape");
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>("/playout-projects/mixed-project"))
      .project,
    beforeProject.project,
  );
  assert.equal(
    resourceRequests.some((path) =>
      /\/commands(?:\/|$)|\/sessions.*\/lease$/.test(path),
    ),
    false,
  );
  check(
    "Project PVW and expansion match the same independent frozen output without issuing execution commands or changing project/cue inputs",
  );
  // Read-only account gets the same personal rendering and no editable draft controls.
  const readContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await readContext.routeWebSocket(/.*/, (socket) => socket.close());
  await readContext.route("**/api/v2/**", (route) =>
    route.continue({
      url:
        endpoint +
        new URL(route.request().url()).pathname +
        new URL(route.request().url()).search,
    }),
  );
  const readPage = await readContext.newPage();
  readPage.on("pageerror", (e) => errors.push(e.message));
  await readPage.goto(
    url(`/cuesheets/${cueId}/`, workspace, { selection: "motion" }),
  );
  await readPage.getByLabel("이메일", { exact: true }).fill(reader.email);
  await readPage.getByLabel("비밀번호", { exact: true }).fill(reader.password);
  await readPage.getByRole("button", { name: "로그인", exact: true }).click();
  await readPage
    .getByRole("button", { name: "부모와 합성 미리보기", exact: true })
    .click();
  await expect(
    readPage.locator(".cue-graphic-preview-screen > .playout-preview"),
  ).toHaveAttribute("data-status", "ready");
  await expect(
    readPage.getByLabel("방송 문구 방송 문구", { exact: true }),
  ).toBeDisabled();
  check(
    "Read-only users can inspect mixed cue composition while broadcast inputs remain disabled",
  );
  // Exercise the default (observed HTML layer) lifecycle as well as the mixed host's deferred show.
  const faultDoc = createHtmlDocument();
  faultDoc.layout.grid.root = {
    kind: "layout",
    cells: [
      {
        kind: "area",
        id: "all",
        name: "전체",
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      },
    ],
  };
  faultDoc.layout.selectedIds = ["all"];
  faultDoc.html = "<p>실행 오류 검사</p>";
  faultDoc.js =
    'export default () => ({ show: async () => { window.dispatchEvent(new ErrorEvent("error", { message: "controlled lifecycle fault" })); await new Promise(r => setTimeout(r, 300)); } })';
  await page.route("**/__mixed-layer-check__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<main id="layer-check" style="position:relative;width:384px;height:216px"></main>',
    }),
  );
  await page.goto(`${origin}/__mixed-layer-check__`);
  const faults = await page.evaluate(async (document) => {
    const layerPath = "/src/features/playout/HtmlPreviewLayer.tsx";
    const source = await (await fetch(layerPath)).text();
    const reactPath = source.match(/from "([^"]*\/react\.js[^"]*)"/)?.[1];
    if (!reactPath) throw Error("Vite React module identity missing");
    const rootPath = reactPath.replace("/react.js", "/react-dom_client.js");
    const { createElement } = (await import(reactPath)).default as {
      createElement: (component: unknown, props: unknown) => unknown;
    };
    const { createRoot } = (await import(rootPath)).default as {
      createRoot: (host: HTMLElement) => {
        render: (node: unknown) => void;
        unmount: () => void;
      };
    };
    const { HtmlRuntimeLayer } = (await import(
      layerPath
    )) as typeof import("../../apps/studio/src/features/playout/HtmlPreviewLayer");
    const host = globalThis.document.getElementById("layer-check");
    if (!host) throw Error("layer check host");
    const root = createRoot(host),
      states: Array<{ ready: boolean; error?: string }> = [];
    try {
      root.render(
        createElement(HtmlRuntimeLayer, {
          input: { document, data: {}, step: "intro" },
          label: "Observed HTML lifecycle",
          onReady: (ready: boolean, error?: string) =>
            states.push({ ready, error }),
        }),
      );
      const until = performance.now() + 10000;
      while (
        !states.some((s) => s.error?.includes("controlled lifecycle fault"))
      ) {
        if (performance.now() > until) throw Error("HTML fault timeout");
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 600));
      if (states.some((s) => s.ready))
        throw Error("late show receipt erased lifecycle fault");
      return states;
    } finally {
      root.unmount();
    }
  }, faultDoc);
  assert(faults.some((s) => s.error === "controlled lifecycle fault"));
  check(
    "A late successful HTML show receipt cannot erase an earlier lifecycle fault in the shared observed layer",
  );
  assert.equal(errors.length, 0, "no browser page errors");
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        workspace,
        cueId,
        projectId: project.id,
        checks,
        comparisons,
        pageErrors: errors,
        sourcePins: {
          native: native.definition.id,
          motion: motion.definition.id,
          html: { id: html.id, revision: html.revision },
          font: { id: font.id, sha256: font.sha256 },
          photos: [blue, green].map((a) => ({ id: a.id, sha256: a.sha256 })),
        },
        snapshotHash: createHash("sha256")
          .update(JSON.stringify(snapshot))
          .digest("hex"),
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks: checks.length,
      comparisons,
      pageErrors: errors.length,
      evidence: `${out}/result.json`,
    }),
  );
} catch (error) {
  const failedPage = browser?.contexts()[0]?.pages()[0];
  if (failedPage) {
    await failedPage
      .screenshot({ path: `${out}/failure.png`, fullPage: true })
      .catch(() => {});
    const status = await failedPage
      .locator(".cue-graphic-preview-screen")
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          text: node.textContent,
          canvases: [...node.querySelectorAll("canvas")].map((c) => ({
            width: c.width,
            height: c.height,
          })),
          layers: [...node.querySelectorAll("[data-preview-layer]")].map((l) =>
            l.getAttribute("data-preview-layer"),
          ),
        })),
      )
      .catch(() => []);
    await writeFile(`${out}/failure-dom.json`, JSON.stringify(status, null, 2));
  }
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      {
        checks,
        pageErrors: errors,
        failure: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await pool.end();
}
