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
import { type Capability, compileStaticEditor } from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { emptyStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import type {
  DraftRecord,
  PublicationPreparation,
} from "../../apps/studio/src/services/api";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_MOTION_PREVIEW_OUT ?? ".local/v2/s1-motion-preview/product";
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
const workspace = `motion-preview-${run}`;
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
  resourceRequests: string[] = [],
  responses: Array<{ path: string; status: number }> = [];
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
    ],
  );
  server = await startApi();
  const draft = emptyStaticEditorDraft(workspace, "모션 게시 준비 검증");
  assert(draft.editorSource);
  draft.editorSource.document.elements = [
    {
      ...newGraphicElement("rect"),
      id: "motion-shape",
      name: "움직이는 도형",
      x: 100,
      y: 100,
      width: 400,
      height: 200,
      color: "#ff0000",
    },
  ];
  draft.editorSource.document.motion = {
    steps: [
      {
        id: "intro",
        name: "등장",
        tracks: [
          {
            id: "move",
            nodeId: "motion-shape",
            kind: "change",
            preset: "fade",
            easing: "linear",
            delayMs: 0,
            durationMs: 600,
            to: { x: 400, y: 0, scale: 1, rotation: 0, opacity: 1 },
          },
        ],
      },
    ],
    out: { preset: "fade", easing: "linear", durationMs: 400 },
  };
  draft.scene = compileStaticEditor(draft.editorSource, draft.scene);
  draft.elementMetadata = [
    { nodeId: "motion-shape", label: "움직이는 도형", locked: false },
  ];
  const created = await api<DraftRecord>("/drafts", "POST", {
    draft,
    access: { scope: "private" },
  });
  const prepared = await api<PublicationPreparation>(
    `/drafts/${draft.id}/publish/prepare`,
    "POST",
    { expectedRevision: created.draft.revision },
  );
  assert(prepared.motionCandidate);
  assert.deepEqual(
    prepared.motionCandidate.definition.editorSource?.document.motion,
    draft.editorSource.document.motion,
  );
  check(
    "Actual authenticated API returns the exact read-only motion candidate",
  );
  const before = await api<DraftRecord>(`/drafts/${draft.id}`);
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.route("**/api/v2/**", (route) => {
    resourceRequests.push(new URL(route.request().url()).pathname);
    return route.continue({
      url: route.request().url().replace(origin, endpoint),
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/v2/"))
      responses.push({ path, status: response.status() });
  });
  await page.goto(url(`/graphics/${draft.id}/edit/`));
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: draft.metadata.title, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "그래픽 게시", exact: true });
  const canvas = dialog.getByRole("img", {
    name: "게시 준비 모션 미리보기",
    exact: true,
  });
  await expect(canvas).toBeVisible();
  await expect(dialog.locator('[data-status="ready"]')).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  check(
    "Existing publication dialog renders a native motion candidate and enables verified motion publication",
  );
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const c = element as HTMLCanvasElement;
        const ctx = c.getContext("2d");
        const scale = c.width / 1920;
        return [
          ...(ctx?.getImageData(
            Math.round(700 * scale),
            Math.round(160 * scale),
            1,
            1,
          ).data ?? []),
        ].join(",");
      }),
    )
    .toBe("255,0,0,255");
  check("Actual candidate playback reaches the authored final position");
  await page.screenshot({
    path: `${out}/publication-preview.png`,
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(
    (await api<DraftRecord>(`/drafts/${draft.id}`)).draft,
    before.draft,
  );
  assert.equal(
    (await api<{ items: unknown[] }>("/publications")).items.length,
    0,
  );
  check(
    "Closing candidate inspection leaves the draft and publication catalog unchanged",
  );
  await page.reload();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await expect(canvas).toBeVisible();
  check("Reload and reopen revalidate the same saved motion candidate");
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await expect(canvas).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await dialog.boundingBox();
        return (
          !!bounds &&
          bounds.x >= 0 &&
          bounds.x + bounds.width <= size.width + 1 &&
          bounds.height <= size.height
        );
      })
      .toBe(true);
  }
  check(
    "Publication preview stays inside the existing dialog at three desktop sizes",
  );
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  const shared = {
    ...draft,
    id: randomUUID(),
    graphicId: randomUUID(),
    metadata: { ...draft.metadata, title: "공유 원본 모션 검사" },
  };
  await api("/drafts", "POST", {
    draft: shared,
    access: { scope: "workspace" },
  });
  await page.goto(url(`/graphics/${shared.id}/edit/`));
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  check(
    "Existing workspace source can also prepare motion without writing a publication",
  );

  const sharedResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/drafts/${shared.id}/publish`) &&
      r.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  const sharedPublished = await sharedResponse;
  assert.equal(sharedPublished.status(), 201);
  assert.deepEqual(
    (await sharedPublished.json()).publication.definition.editorSource.document
      .motion,
    shared.editorSource?.document.motion,
  );
  await expect(dialog).toHaveCount(0);
  check(
    "Existing workspace publication dialog creates the exact immutable motion revision",
  );

  await page.goto(url(`/graphics/${draft.id}/edit/`));
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  let lostKey = "",
    lostBody: unknown;
  const pattern = `**/api/v2/workspaces/${workspace}/drafts/${draft.id}/publish`;
  await page.route(pattern, async (route) => {
    lostKey = route.request().headers()["idempotency-key"] ?? "";
    lostBody = route.request().postDataJSON();
    const response = await route.fetch({
      url: endpoint + new URL(route.request().url()).pathname,
    });
    assert.equal(response.status(), 201);
    await route.abort("failed");
  });
  await dialog
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "결과 확인", exact: true }),
  ).toBeEnabled();
  assert(lostKey);
  assert.equal(
    typeof (lostBody as { disclosure: { candidateDigest: string } }).disclosure
      .candidateDigest,
    "string",
  );
  await dialog.getByRole("button", { name: "결과 확인", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.unroute(pattern);
  const privatePublished = await api<DraftRecord>(`/drafts/${draft.id}`);
  assert.equal(privatePublished.access.scope, "private");
  assert.equal(privatePublished.draft.basePublication?.revision, 1);
  assert.equal(
    (await api<{ items: unknown[] }>("/publications")).items.length,
    2,
  );
  const unreadable = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/drafts/${draft.id}`,
    { headers: { authorization: `Bearer ${reader.token}` } },
  );
  assert.equal(unreadable.status, 404);
  check(
    "Private motion publication keeps its source private and recovers a lost response without creating another revision",
  );

  const oversized = structuredClone(shared);
  oversized.id = randomUUID();
  oversized.graphicId = randomUUID();
  assert(oversized.editorSource);
  const shape = oversized.editorSource.document.elements[0];
  const track = oversized.editorSource.document.motion?.steps[0]?.tracks[0];
  assert(shape && track);
  shape.width = 4000;
  shape.height = 2000;
  track.keyframes = { scale: [{ id: "oversized-peak", at: 0.5, value: 4 }] };
  oversized.scene = compileStaticEditor(
    oversized.editorSource,
    oversized.scene,
  );
  await api("/drafts", "POST", {
    draft: oversized,
    access: { scope: "workspace" },
  });
  await page.goto(url(`/graphics/${oversized.id}/edit/`));
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await expect(dialog.locator(".playout-preview")).toHaveAttribute(
    "data-status",
    "waiting",
  );
  await expect(dialog.getByRole("alert")).toContainText("출력 한도");
  await expect(
    dialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeDisabled();
  assert.equal(
    (await api<{ items: unknown[] }>("/publications")).items.length,
    2,
  );
  check(
    "Whole-motion budget failure disables publication even when the resting shape can render; no extra publication is written",
  );

  assert(
    !resourceRequests.some((path) => /\/(sessions|commands)(\/|$)/.test(path)),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        draftId: draft.id,
        checks,
        pageErrors: errors,
        responses,
        noOutputCommands: true,
      },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} actual motion candidate scenarios.`);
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
