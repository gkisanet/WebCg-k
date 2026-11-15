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
import { textSave } from "../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/s1-motion-step/product";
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
const workspace = `motion-step-${run}`;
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
  const { draft, publication } = nativeMotionStepFixture(workspace);
  await api("/drafts", "POST", { draft, access: { scope: "workspace" } });
  // Synthetic immutable candidate only inside this new disposable workspace.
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
  const cueId = "motion-cue",
    path = `/cuesheets/${cueId}`;
  const item = newUsage(
    cueId,
    workspace,
    publication,
    "motion-item",
    "모션 항목",
  );
  await api("/cuesheets", "POST", {
    id: cueId,
    title: "모션 단계 큐시트",
    airDate: null,
  });
  await api(path, "PUT", {
    expectedRevision: 1,
    title: "모션 단계 큐시트",
    airDate: null,
    items: [newSection(cueId, workspace, "section", "모션 꼭지"), item],
  });
  const read = () => api<CuesheetRecord>(path);
  const cueItem = (record: CuesheetRecord) => {
    const value = record.items.find((i) => i.id === item.id);
    assert(value && !("kind" in value));
    return value;
  };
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
  const cueUrl = url(`${path}/`, workspace, { selection: item.id });
  await page.goto(cueUrl);
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const select = page.getByLabel("모션 시작 단계", { exact: true });
  const save = page.getByRole("button", { name: "항목 저장", exact: true });
  await expect(select).toHaveValue("");
  const canvas = page.getByRole("img", {
    name: "큐시트 그래픽 미리보기",
    exact: true,
  });
  await expect(canvas).toBeVisible();
  await select.selectOption("detail");
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const c = element as HTMLCanvasElement,
          ctx = c.getContext("2d"),
          scale = c.width / 1920;
        return [
          ...(ctx?.getImageData(
            Math.round(1000 * scale),
            Math.round(150 * scale),
            1,
            1,
          ).data ?? []),
        ].join(",");
      }),
    )
    .toBe("255,0,0,255");
  check(
    "Changing the unsaved native start immediately prepares and renders the selected step",
  );
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("webcg-cuesheet-drafts-v1", 1);
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        try {
          return await new Promise<boolean>((resolve, reject) => {
            const r = db
              .transaction("drafts", "readonly")
              .objectStore("drafts")
              .getAll();
            r.onsuccess = () =>
              resolve(
                JSON.stringify(r.result).includes('"motionStep":"detail"'),
              );
            r.onerror = () => reject(r.error);
          });
        } finally {
          db.close();
        }
      }),
    )
    .toBe(true);
  await page.reload();
  await expect(select).toHaveValue("detail");
  assert.equal(cueItem(await read()).motionStep, undefined);
  await save.click();
  await expect
    .poll(async () => cueItem(await read()).motionStep)
    .toBe("detail");
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(select).toHaveValue("detail");
  await expect(select).toBeEnabled();
  check(
    "Unsaved start survives reload; explicit save and reopen preserve the exact pinned step",
  );

  await select.selectOption("hold");
  const base = await read();
  await api(
    `${path}/items`,
    "PUT",
    textSave({
      base,
      item: cueItem(base),
      values: { headline: "다른 편집자의 문구" },
    }),
  );
  await save.click();
  await expect
    .poll(async () => cueItem(await read()))
    .toMatchObject({
      motionStep: "hold",
      data: { values: { headline: "다른 편집자의 문구" } },
    });
  await expect(save).toBeDisabled();
  check(
    "A concurrent text save merges with native start selection without losing either editor's work",
  );

  await select.selectOption("detail");
  const other = await read();
  await api(
    `${path}/items`,
    "PUT",
    textSave({
      base: other,
      item: cueItem(other),
      values: {},
      motionStep: "intro",
    }),
  );
  await save.click();
  await page.getByRole("button", { name: "최신본 비교", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "입력 변경 비교" }),
  ).toContainText("서버: 등장");
  await page.getByLabel("모션 시작 단계 변경 선택", { exact: true }).check();
  await page
    .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
    .click();
  await expect
    .poll(async () => cueItem(await read()).motionStep)
    .toBe("detail");
  await expect(save).toBeDisabled();
  check(
    "Same-step concurrent writes show base/server/mine and apply only the explicitly selected start",
  );

  await page.getByRole("button", { name: "그래픽 복제", exact: true }).click();
  await page.getByLabel("복제할 이름", { exact: true }).fill("모션 복제 항목");
  await page.getByRole("button", { name: "복제하기", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "그래픽 복제", exact: true }),
  ).toHaveCount(0);
  await expect.poll(async () => (await read()).items.length).toBe(3);
  assert(
    (await read()).items
      .filter((i) => !("kind" in i))
      .every((i) => !("kind" in i) && i.motionStep === "detail"),
  );
  check(
    "Product branch duplication preserves the native start with independent item identities",
  );
  await page
    .getByRole("button", { name: "큐시트 더보기", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "내보내기…", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "전체 큐시트", exact: true }).click();
  const jsonPath = `${out}/roundtrip.json`;
  await (await download).saveAs(jsonPath);
  const exported = JSON.parse(await readFile(jsonPath, "utf8")) as {
    items: Array<{ motionStep?: string; kind?: string }>;
  };
  assert(
    exported.items
      .filter((i) => !i.kind)
      .every((i) => i.motionStep === "detail"),
  );
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "큐시트 더보기", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "가져오기…", exact: true }).click();
  await page
    .getByLabel("큐시트 가져올 파일", { exact: true })
    .setInputFiles(jsonPath);
  await page
    .getByRole("button", { name: "가져올 내용 검토", exact: true })
    .click();
  await page
    .getByRole("button", { name: "새 섹션으로 추가", exact: true })
    .click();
  await expect.poll(async () => (await read()).items.length).toBe(6);
  assert(
    (await read()).items
      .filter((i) => !("kind" in i))
      .every((i) => !("kind" in i) && i.motionStep === "detail"),
  );
  check(
    "JSON export/import validates the motion publication and preserves each start selection",
  );

  const beforeProject = await read();
  const { project } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "motion-project",
      title: "모션 프로젝트",
      outlet: "1TV",
      cuesheet: {
        id: cueId,
        expectedRevision: beforeProject.cuesheet.revision,
      },
      layout: {},
    },
  );
  assert(
    project.sequences[0]?.blocks.every(
      (b) => !("kind" in b.usage) && b.usage.motionStep === "detail",
    ),
  );
  await page.goto(cueUrl);
  await expect(select).toBeEnabled();
  await select.selectOption("");
  await save.click();
  await expect
    .poll(async () => Object.hasOwn(cueItem(await read()), "motionStep"))
    .toBe(false);
  await expect(save).toBeDisabled();
  const pinned = await api<{ project: PlayoutProject }>(
    "/playout-projects/motion-project",
  );
  assert.deepEqual(pinned.project, project);
  check(
    "Restoring cue default removes the override while existing project pins remain unchanged",
  );
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await expect(select).toBeVisible();
    await expect(save).toBeVisible();
    await expect
      .poll(() =>
        canvas.evaluate((element) => {
          const c = element as HTMLCanvasElement,
            ctx = c.getContext("2d"),
            scale = c.width / 1920;
          return [
            ...(ctx?.getImageData(
              Math.round(600 * scale),
              Math.round(150 * scale),
              1,
              1,
            ).data ?? []),
          ].join(",");
        }),
      )
      .toBe("255,0,0,255");
    await expect
      .poll(async () => {
        const b = await save.boundingBox();
        return !!b && b.y >= 0 && b.y + b.height <= size.height;
      })
      .toBe(true);
  }
  await page.screenshot({ path: `${out}/motion-start.png`, fullPage: true });
  check("Native start and save controls remain visible at three desktop sizes");
  await page.goto(url("/playout/motion-project/"));
  await page
    .getByRole("button", { name: "타임라인 모션 항목", exact: true })
    .first()
    .click();
  const projectCanvas = page.getByRole("img", {
    name: "프로젝트 PVW 그래픽 레이어",
    exact: true,
  });
  await expect(projectCanvas).toBeVisible();
  await expect
    .poll(() =>
      projectCanvas.evaluate((element) => {
        const c = element as HTMLCanvasElement,
          ctx = c.getContext("2d"),
          scale = c.width / 1920;
        return [
          ...(ctx?.getImageData(
            Math.round(1000 * scale),
            Math.round(150 * scale),
            1,
            1,
          ).data ?? []),
        ].join(",");
      }),
    )
    .toBe("255,0,0,255");
  check(
    "Actual project PVW renders the pinned later step after the source cue resets to first",
  );
  await page
    .getByRole("button", { name: /큐시트 (변경|고정본|확인 필요)/ })
    .click();
  const panel = page.locator(".source-review-panel");
  await panel
    .locator(".source-review-block")
    .filter({ has: page.locator("summary > strong", { hasText: "모션 항목" }) })
    .locator("summary")
    .first()
    .click();
  await expect(
    panel.getByRole("checkbox", {
      name: "모션 항목 · 모션 시작 단계 변경 선택",
      exact: true,
    }),
  ).toBeVisible();
  check(
    "The existing source review panel exposes the changed native start for explicit comparison",
  );

  const readContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await readContext.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const readPage = await readContext.newPage();
  readPage.on("pageerror", (error) => errors.push(error.message));
  await readPage.goto(cueUrl);
  await readPage.getByLabel("이메일", { exact: true }).fill(reader.email);
  await readPage.getByLabel("비밀번호", { exact: true }).fill(reader.password);
  await readPage.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    readPage.getByLabel("모션 시작 단계", { exact: true }),
  ).toBeDisabled();
  await expect(
    readPage.getByRole("button", { name: "항목 저장", exact: true }),
  ).toHaveCount(0);
  check(
    "An actual read-only account can inspect the selected start but cannot change or save it",
  );
  const commands = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal(commands.rows[0]?.count, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        checks,
        pageErrors: errors,
        responses,
        syntheticPublication: true,
        noOutputCommands: true,
      },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} actual native start scenarios.`);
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
