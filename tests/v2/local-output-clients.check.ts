/** Actual local Auth/API/Studio/independent renderer; new disposable workspace only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import {
  compileStaticEditor,
  type GraphicPublication,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  isHtmlPlayoutInput,
  type OutputClient,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import { createServer, type ViteDevServer } from "vite";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { staticEditorFixture } from "./fixtures/static-editor";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/output-client-rehearsal";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const endpoint = "http://127.0.0.1:4189",
  studio = "http://127.0.0.1:5191",
  renderOrigin = "http://127.0.0.1:5190";
const auth = "http://127.0.0.1:56441/auth/v1";
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (role: string) => {
  const payload = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: Math.floor(Date.now() / 1000) + 7200 })}`;
  return `${payload}.${createHmac("sha256", secrets.jwt).update(payload).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8);
const workspace = `output-client-${run}`,
  email = `output-${run}@webcg.local`,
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
assert.equal(created.status, 200, "create disposable local output account");
const actor = ((await created.json()) as { id: string }).id;
const logged = await fetch(`${auth}/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: anon, "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
assert.equal(logged.status, 200, "actual local Auth login");
const token = ((await logged.json()) as { access_token: string }).access_token;
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const checks: string[] = [],
  errors: string[] = [],
  network: object[] = [],
  confidential = [password, token, anon, admin, secrets.apiDb, secrets.jwt];
const clean = (value: unknown) => {
  let text = String(value).replace(/([#?&]bootstrap=)[^\s&]+/g, "$1[redacted]");
  for (const secret of confidential)
    text = text.replaceAll(secret, "[redacted]");
  return text;
};
const check = (label: string) => {
  checks.push(label);
  console.log(label);
};
const base = `${endpoint}/api/v2/workspaces/${workspace}`;
async function api<T>(
  path: string,
  body?: object,
  method = body ? "POST" : "GET",
): Promise<T> {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw Error(
      `${method} ${path}: ${response.status} ${value?.error?.code ?? "request_failed"}`,
    );
  }
  return response.json() as Promise<T>;
}
const apiLog = createWriteStream(`${out}/api-process.log`);
let child: ReturnType<typeof spawn> | undefined,
  closed: Promise<unknown> | undefined;
let ui: ViteDevServer | undefined, renderer: ViteDevServer | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await migrate(pool);
  await bootstrapWorkspace(pool, {
    workspaceId: workspace,
    actorId: actor,
    jobRole: "operator",
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "cuesheet.edit",
      "playout.edit",
      "playout.rehearse",
      "asset.use",
      "asset.upload",
      "font.register",
    ],
  });
  await pool.query(
    "UPDATE v2_authoring.workspaces SET name=$2,outlet='1TV',owner_actor_id=$3 WHERE id=$1",
    [workspace, "출력 클라이언트 리허설", actor],
  );
  const catalog = [];
  for (const [key, file, weight] of [
    ["suit-regular-v1", "SUIT-Regular.woff2", 400],
    ["suit-bold-v1", "SUIT-Bold.woff2", 700],
  ] as const) {
    const path = fileURLToPath(
      new URL(`./fixtures/assets/${file}`, import.meta.url),
    );
    catalog.push({
      key,
      name: file,
      weight,
      style: "normal",
      license: "SIL OFL 1.1",
      source: "https://github.com/sun-typeface/SUIT",
      file: path,
      sha256: createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    });
  }
  await writeFile(`${out}/font-catalog.json`, JSON.stringify(catalog));
  child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: `${process.cwd()}/apps/api`,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4189",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/${out}/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/${out}/font-catalog.json`,
      WEBCG_V2_PUBLIC_RENDERER_URL: `${renderOrigin}/`,
    },
  });
  closed = once(child, "close");
  child.stdout?.pipe(apiLog, { end: false });
  child.stderr?.pipe(apiLog, { end: false });
  let ready = false;
  let readyFailure = "";
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw Error("isolated API child failed");
    try {
      await api("/output-clients");
      ready = true;
      break;
    } catch (error) {
      readyFailure =
        clean(error) +
        (error instanceof Error && error.cause instanceof Error
          ? ` cause: ${error.cause.message}`
          : "");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(ready, `new API ready: ${readyFailure}`);
  const env = {
    WEBCG_V2_API_PROXY: endpoint,
    VITE_WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
    VITE_WEBCG_V2_AUTH_PUBLIC_KEY: anon,
    VITE_WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
    VITE_WEBCG_V2_RENDERER_URL: `${renderOrigin}/`,
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  try {
    renderer = await createServer({
      root: `${process.cwd()}/apps/renderer`,
      configFile: `${process.cwd()}/apps/renderer/vite.config.ts`,
      cacheDir: `${process.cwd()}/${out}/vite-renderer`,
      server: { host: "127.0.0.1", port: 5190, strictPort: true },
    });
    await renderer.listen();
    ui = await createServer({
      root: `${process.cwd()}/apps/studio`,
      configFile: `${process.cwd()}/apps/studio/vite.config.ts`,
      cacheDir: `${process.cwd()}/${out}/vite-studio`,
      server: { host: "127.0.0.1", port: 5191, strictPort: true },
      define: Object.fromEntries(
        Object.entries(env)
          .filter(([key]) => key.startsWith("VITE_"))
          .map(([key, value]) => [
            `import.meta.env.${key}`,
            JSON.stringify(value),
          ]),
      ),
    });
    await ui.listen();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const image = await fetch(
    `${base}/assets/images?scope=private&name=OutputPhoto&fileName=output.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
        "content-type": "image/png",
      },
      body: new Uint8Array(
        await readFile(
          new URL("./fixtures/assets/alternate-uhd.png", import.meta.url),
        ),
      ),
    },
  );
  assert.equal(image.status, 201);
  const photo = (await image.json()) as Extract<StoredAsset, { kind: "image" }>;
  const fonts = [];
  for (const registeredKey of ["suit-regular-v1", "suit-bold-v1"])
    fonts.push(
      await api<Extract<StoredAsset, { kind: "font" }>>("/assets/fonts", {
        registeredKey,
      }),
    );
  const { draft, source } = staticEditorFixture();
  for (const node of source.document.elements)
    if (node.type === "image") node.source = photo.descriptor.url;
  source.fonts = fonts.map((font) => ({
    family: "suit",
    weight: font.descriptor.weight,
    font: { id: font.id, revision: font.revision },
  }));
  const next = {
    ...draft,
    workspaceId: workspace,
    id: randomUUID(),
    graphicId: randomUUID(),
    metadata: { ...draft.metadata, programIds: [] },
    editorSource: source,
    scene: compileStaticEditor(source, {
      ...draft.scene,
      assets: [photo.descriptor],
      fonts: fonts.map((font) => font.descriptor),
      assetFamilies: [],
    }),
  };
  await api("/drafts", { draft: next, access: { scope: "private" } });
  const preparation = await api<{ candidateDigest: string }>(
    `/drafts/${next.id}/publish/prepare`,
    { expectedRevision: 1 },
  );
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${next.id}/publish`,
      {
        expectedRevision: 1,
        disclosure: { candidateDigest: preparation.candidateDigest },
      },
    )
  ).publication;
  await api("/cuesheets", {
    id: "cue",
    title: "출력 연동 큐시트",
    airDate: null,
  });
  const usage = newUsage(
    "cue",
    workspace,
    publication,
    "graphic",
    "출력 테스트",
  );
  usage.data.values.headline = "실제 API · 사진 · 등록 폰트";
  const html = createHtmlDocument();
  html.html =
    '<article><h1 data-field="headline"></h1><p id="stage"></p></article>';
  html.css =
    "article{position:absolute;left:80px;top:700px;width:1400px;padding:40px;background:#173b46;color:white;font-size:48px}h1,p{margin:0}";
  html.fields = [
    { id: "headline", key: "headline", label: "제목", type: "text" },
  ];
  html.values = { headline: "HTML 출력" };
  html.steps = [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ];
  html.js = `export default graphic => {
    const apply = ({ step }) => { for (const target of graphic.targets) target.root.querySelector('#stage').textContent = '단계 ' + step; };
    return { prepare: apply, show: apply, goto: apply, update: apply, out: () => {}, dispose: () => {} };
  };`;
  await api("/catalog/html", {
    id: "html-source",
    scope: "private",
    value: {
      kind: "html",
      title: "HTML 출력",
      description: "",
      width: 1920,
      height: 1080,
      html: html.html,
      document: html,
    },
  });
  const htmlPublication = await api<HtmlGraphicPublication>(
    "/catalog/html/html-source/publications",
    { expectedRevision: 1, programId: null },
  );
  const htmlUsage: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: workspace,
    cuesheetId: "cue",
    id: "html-item",
    revision: 1,
    title: "HTML 출력 테스트",
    parentId: null,
    ref: { id: htmlPublication.id, revision: htmlPublication.revision },
    htmlInputs: { headline: "실제 HTML 단계 출력" },
    htmlStep: "intro",
  };
  await api(
    "/cuesheets/cue",
    {
      expectedRevision: 1,
      title: "출력 연동 큐시트",
      airDate: null,
      items: [
        newSection("cue", workspace, "section", "출력 확인"),
        usage,
        htmlUsage,
      ],
    },
    "PUT",
  );
  const project = (
    await api<{ project: PlayoutProject }>("/playout-projects", {
      id: "project",
      title: "첫 출력 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  await api("/playout-projects", {
    id: "second",
    title: "같은 매체의 두 번째 프로젝트",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  context.on("page", (page) =>
    page
      .on("pageerror", (e) => errors.push(clean(e)))
      .on("response", (response) => {
        const url = new URL(response.url());
        if (
          url.pathname.startsWith("/auth/v1") ||
          url.pathname === "/api/v2/session"
        )
          network.push({
            path: url.origin + url.pathname,
            status: response.status(),
          });
      })
      .on("requestfailed", (request) => {
        const url = new URL(request.url());
        network.push({
          path: url.origin + url.pathname,
          failure: clean(request.failure()?.errorText),
        });
      }),
  );
  const control = await context.newPage();
  await control.goto(`${studio}/playout/project/?workspace=${workspace}`);
  await control.getByLabel("이메일", { exact: true }).fill(email);
  await control.getByLabel("비밀번호", { exact: true }).fill(password);
  await control.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    control.getByRole("heading", { name: project.title, exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await control
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  await control
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    control.getByRole("button", { name: "리허설 참여", exact: true }),
  ).toBeVisible();
  await control.keyboard.press("Escape");
  check(
    "actual login → project → rehearsal session through approved controller UI",
  );
  const devices = await context.newPage();
  await devices.goto(`${studio}/settings/devices/?workspace=${workspace}`);
  await devices
    .getByRole("button", { name: "출력 클라이언트 등록", exact: true })
    .click();
  await devices.getByLabel("출력 클라이언트 이름").fill("웹 출력 클라이언트");
  await devices.getByRole("button", { name: "등록", exact: true }).click();
  const key = await devices.getByLabel("출력 클라이언트 접속 키").inputValue();
  confidential.push(key);
  assert.equal(key.length, 43);
  await devices.getByLabel("출력 연결 프로젝트").selectOption("project");
  await devices
    .getByRole("button", { name: "선택 프로젝트 연결", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await api<{ items: OutputClient[] }>("/output-clients")).items.find(
          (item) => item.label === "웹 출력 클라이언트",
        )?.binding?.projectId,
    )
    .toBe("project");
  const registered = await api<{ items: OutputClient[] }>("/output-clients");
  const client = registered.items.find(
    (item) => item.label === "웹 출력 클라이언트",
  );
  assert(client?.binding);
  assert.equal(client.binding.projectId, "project");
  assert.equal(client.binding.outlet, "1TV");
  const sessionPath = `/playout-projects/project/sessions/${client.binding.sessionId}`;
  const readSession = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  const ext = await fetch(
    `${endpoint}/api/v2/output-client/projects?outlet=1TV`,
    { headers: { authorization: `Bearer ${key}` } },
  );
  assert.equal(ext.status, 200);
  assert.equal(((await ext.json()) as { items: unknown[] }).items.length, 2);
  check(
    "client registration UI → exact project binding → external discovery of two distinct projects",
  );
  const popupPromise = context.waitForEvent("page");
  await devices
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await popupPromise;
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-connection",
    "connected",
    { timeout: 30000 },
  );
  await expect
    .poll(async () => (await readSession()).observed.snapshot.layers.length)
    .toBe(0);
  assert(!output.url().includes("bootstrap"));
  assert.deepEqual(
    await output.locator("#scene").evaluate((node: HTMLCanvasElement) => ({
      width: node.width,
      height: node.height,
      alpha: node.getContext("2d")?.getImageData(0, 0, 1, 1).data[3],
    })),
    { width: 1920, height: 1080, alpha: 0 },
  );
  check(
    "registered client opens independent transparent output without TAKE or credential URL retention",
  );
  await control
    .getByRole("button", { name: "타임라인 출력 테스트", exact: true })
    .click();
  await control
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  await expect(
    control.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled({
    timeout: 30000,
  });
  await control.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect
    .poll(async () => (await readSession()).observed.snapshot.layers.length)
    .toBe(1);
  await output.screenshot({ path: `${out}/static-output.png` });
  assert(
    await output.locator("#scene").evaluate((node: HTMLCanvasElement) => {
      const data = node
        .getContext("2d")
        ?.getImageData(0, 0, node.width, node.height).data;
      return !!data?.some((value, i) => i % 4 === 3 && value > 0);
    }),
  );
  check(
    "controller candidate → TAKE → actual independent renderer with registered fonts and photo",
  );
  await output.reload();
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-connection",
    "connected",
    { timeout: 30000 },
  );
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  check(
    "renderer reload restores selected session's current output without replaying TAKE",
  );
  const beforeDisconnect = await readSession();
  const outputPixels = () =>
    output
      .locator("#scene")
      .evaluate((node: HTMLCanvasElement) => node.toDataURL());
  const beforePixels = await outputPixels();
  await output.route("**/api/v2/playout-renderer/sync", (route) =>
    route.abort("failed"),
  );
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-connection",
    "disconnected",
    { timeout: 30000 },
  );
  assert.equal(await outputPixels(), beforePixels);
  await output.unroute("**/api/v2/playout-renderer/sync");
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-connection",
    "connected",
    { timeout: 30000 },
  );
  assert.equal((await readSession()).sequence, beforeDisconnect.sequence);
  check(
    "output disconnect holds its last frame; reconnect restores without duplicate TAKE",
  );
  await devices
    .getByRole("button", { name: "출력 클라이언트 연결 해제", exact: true })
    .click();
  await expect(
    devices.getByRole("alert").filter({ hasText: "현재 출력" }).first(),
  ).toBeVisible();
  check("active output cannot be reassigned through client management");
  await control
    .getByRole("button", { name: "출력 테스트 OUT", exact: true })
    .click();
  await expect
    .poll(async () => (await readSession()).observed.snapshot.layers.length)
    .toBe(0);
  assert.equal(
    await output
      .locator("#scene")
      .evaluate(
        (node: HTMLCanvasElement) =>
          node.getContext("2d")?.getImageData(0, 0, 1, 1).data[3],
      ),
    0,
  );
  await control
    .getByRole("button", { name: "타임라인 HTML 출력 테스트", exact: true })
    .click();
  await control
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  await expect(
    control.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled({
    timeout: 30000,
  });
  await control.getByRole("button", { name: "TAKE", exact: true }).click();
  const htmlOutput = output.frameLocator("#output-composite iframe");
  await expect(
    htmlOutput.getByText("실제 HTML 단계 출력", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect(
    htmlOutput.getByText("단계 intro", { exact: true }),
  ).toBeVisible();
  await control
    .getByRole("button", { name: "HTML 출력 테스트 NEXT", exact: true })
    .click();
  await expect(
    htmlOutput.getByText("단계 detail", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const session = await readSession();
      const layer = session.observed.snapshot.layers.find((item) =>
        isHtmlPlayoutInput(item.input),
      );
      return layer &&
        isHtmlPlayoutInput(layer.input) &&
        !session.pendingCommandId
        ? layer.input.step
        : null;
    })
    .toBe("detail");
  await output.reload();
  await expect(
    output
      .frameLocator("#output-composite iframe")
      .getByText("단계 detail", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await output.screenshot({ path: `${out}/html-detail-output.png` });
  check(
    "published two-step HTML → actual TAKE/NEXT → restore the applied detail step",
  );
  await expect(
    control.getByRole("button", { name: "송출중단", exact: true }),
  ).toBeEnabled();
  await control.getByRole("button", { name: "송출중단", exact: true }).click();
  await expect
    .poll(async () => (await readSession()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(output.locator("#output-composite iframe")).toHaveCount(0);
  await devices
    .getByRole("button", { name: "출력 클라이언트 연결 해제", exact: true })
    .click();
  await expect(
    devices.getByRole("button", { name: "출력 창 열기", exact: true }),
  ).toBeDisabled();
  check(
    "OUT confirms transparent output before explicit unlink; old renderer grant is fenced",
  );
  await expect(
    devices.getByRole("button", { name: "접속 키 다시 발급", exact: true }),
  ).toBeEnabled();
  await devices.keyboard.press("Escape");
  await expect(devices.getByRole("dialog")).toHaveCount(0);
  let intercepted = false;
  await devices.route("**/output-clients", async (route) => {
    if (route.request().method() === "POST" && !intercepted) {
      intercepted = true;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await devices
    .getByRole("button", { name: "출력 클라이언트 등록", exact: true })
    .click();
  await devices.getByLabel("출력 클라이언트 이름").fill("응답 유실 등록");
  await devices.getByRole("button", { name: "등록", exact: true }).click();
  await devices
    .getByRole("dialog")
    .getByRole("button", { name: "결과 확인", exact: true })
    .click();
  await expect(
    devices
      .getByRole("dialog")
      .getByRole("heading", { name: "응답 유실 등록", exact: true }),
  ).toBeVisible();
  await expect(devices.getByLabel("출력 연결 프로젝트")).toHaveValue("");
  assert.equal(
    (await api<{ items: OutputClient[] }>("/output-clients")).items.filter(
      (item) => item.label === "응답 유실 등록",
    ).length,
    1,
  );
  await devices
    .getByRole("button", { name: "접속 키 다시 발급", exact: true })
    .click();
  const lostKey = await devices
    .getByLabel("출력 클라이언트 접속 키")
    .inputValue();
  confidential.push(lostKey);
  assert.equal(lostKey.length, 43);
  check(
    "committed registration response loss → result recovery without duplicate → fresh one-time key",
  );
  await devices.keyboard.press("Escape");
  const hdProgress = (await readSession()).progress;
  await control.goto(`${studio}/playout/second/?workspace=${workspace}`);
  await expect(
    control.getByRole("heading", {
      name: "같은 매체의 두 번째 프로젝트",
      exact: true,
    }),
  ).toBeVisible();
  await control
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  await control.getByLabel("리허설 출력 크기").selectOption("uhd");
  await control
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    control.getByRole("button", { name: "리허설 참여", exact: true }),
  ).toBeVisible();
  await control.keyboard.press("Escape");
  await devices.reload();
  await devices
    .getByRole("button", { name: "응답 유실 등록", exact: true })
    .click();
  await devices.getByLabel("출력 연결 프로젝트").selectOption("second");
  await devices
    .getByRole("button", { name: "선택 프로젝트 연결", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await api<{ items: OutputClient[] }>("/output-clients")).items.find(
          (item) => item.label === "응답 유실 등록",
        )?.binding?.profile,
    )
    .toBe("uhd");
  const uhdPopup = context.waitForEvent("page");
  await devices
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const uhdOutput = await uhdPopup;
  await expect(uhdOutput.locator("#scene")).toHaveAttribute(
    "data-connection",
    "connected",
    { timeout: 30000 },
  );
  assert.deepEqual(
    await uhdOutput.locator("#scene").evaluate((node: HTMLCanvasElement) => ({
      width: node.width,
      height: node.height,
      alpha: node.getContext("2d")?.getImageData(0, 0, 1, 1).data[3],
    })),
    { width: 3840, height: 2160, alpha: 0 },
  );
  await control
    .getByRole("button", { name: "타임라인 출력 테스트", exact: true })
    .click();
  await control
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  await expect(
    control.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled({ timeout: 30000 });
  await control.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect
    .poll(async () => {
      const saved = (
        await api<{ items: OutputClient[] }>("/output-clients")
      ).items.find((item) => item.label === "응답 유실 등록");
      assert(saved?.binding, "UHD client remains explicitly bound");
      return (
        await api<{ session: PlayoutExecutionSession }>(
          `/playout-projects/second/sessions/${saved.binding.sessionId}`,
        )
      ).session.observed.snapshot.layers.length;
    })
    .toBe(1);
  await expect(uhdOutput.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 30000 },
  );
  assert(
    await uhdOutput.locator("#scene").evaluate((node: HTMLCanvasElement) =>
      node
        .getContext("2d")
        ?.getImageData(0, 0, node.width, node.height)
        .data.some((value, i) => i % 4 === 3 && value > 0),
    ),
  );
  await uhdOutput.screenshot({ path: `${out}/uhd-output.png` });
  assert.equal((await readSession()).progress, hdProgress);
  check(
    "same outlet's second project renders native 3840×2160; the first project remains unchanged",
  );
  await control.getByRole("button", { name: "송출중단", exact: true }).click();
  await expect
    .poll(async () => {
      const saved = (
        await api<{ items: OutputClient[] }>("/output-clients")
      ).items.find((item) => item.label === "응답 유실 등록");
      assert(saved?.binding);
      return (
        await api<{ session: PlayoutExecutionSession }>(
          `/playout-projects/second/sessions/${saved.binding.sessionId}`,
        )
      ).session.observed.snapshot.layers.length;
    })
    .toBe(0);
  assert(
    await uhdOutput.locator("#scene").evaluate((node: HTMLCanvasElement) =>
      node
        .getContext("2d")
        ?.getImageData(0, 0, node.width, node.height)
        .data.every((value, i) => i % 4 !== 3 || value === 0),
    ),
    "UHD CUT applies a completely transparent frame",
  );
  await devices.keyboard.press("Escape");
  await devices.setViewportSize({ width: 390, height: 844 });
  await devices.screenshot({ path: `${out}/devices-390.png` });
  assert(
    await devices.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  check("management UI remains usable at 390px");
  assert.equal(errors.length, 0, errors.join("\n"));
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        status: "passed",
        workspace,
        checks,
        pageerrors: errors,
        ports: { api: 4189, studio: 5191, renderer: 5190 },
        casparDeviceExecuted: false,
      },
      null,
      2,
    ),
  );
} catch (error) {
  const execution = await api<{ sessions: PlayoutExecutionSession[] }>(
    "/playout-projects/second/sessions",
  ).catch(() => ({ sessions: [] }));
  const commands = execution.sessions[0]
    ? await api(
        `/playout-projects/second/sessions/${execution.sessions[0].identity.sessionId}/commands`,
      ).catch(() => null)
    : null;
  const pages = await Promise.all(
    (browser?.contexts().flatMap((context) => context.pages()) ?? []).map(
      async (page) => ({
        url: clean(page.url()),
        text: clean(
          await page
            .locator("body")
            .innerText()
            .catch(() => ""),
        ),
      }),
    ),
  );
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      {
        status: "failed",
        checks,
        error: clean(error),
        pageerrors: errors,
        pages,
        network,
        execution,
        commands,
      },
      null,
      2,
    ),
  );
  throw Error(clean(error));
} finally {
  await browser?.close();
  await ui?.close();
  await renderer?.close();
  if (child && closed) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child?.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    } else await closed;
  }
  apiLog.end();
  await finished(apiLog);
  await pool.end();
}
