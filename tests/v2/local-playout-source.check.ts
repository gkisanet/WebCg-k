/** Approved source-review panel acceptance using new disposable local fixtures. */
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
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_V2_SOURCE_OUTPUT_DIR ??
  ".local/v2/playout-source-review/browser";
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
const rendererPort = Number(process.env.WEBCG_V2_SOURCE_RENDERER_PORT ?? 5277);
assert(
  Number.isInteger(rendererPort) &&
    rendererPort >= 1024 &&
    rendererPort <= 65535,
);
const rendererOrigin = `http://127.0.0.1:${rendererPort}`;
const reuseRenderer = process.env.WEBCG_V2_SOURCE_REUSE_RENDERER === "1";
const endpoint = "http://127.0.0.1:4185";
const auth = "http://127.0.0.1:56441/auth/v1";
const run = randomUUID().slice(0, 8);
const workspace = `source-review-team-${run}`;
const title = "큐시트 변경 웹 검증";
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
    4185,
    "api",
    ["--import", "tsx", "src/server.ts"],
    `${process.cwd()}/apps/api`,
    {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4185",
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
  const draft = authoringFixture().draft;
  draft.workspaceId = workspace;
  draft.metadata = { ...draft.metadata, programIds: [] };
  const text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  text.font = { id: font.id, revision: font.revision };
  draft.scene.elements = [text];
  draft.scene.fonts = [font.descriptor as (typeof draft.scene.fonts)[number]];
  draft.scene.assets = [];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  required(draft.scene.fields[0]).label = "방송 문구";
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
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
  next.data.values["title-field"] = "다음 문구";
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
    required(project.sequences[0]).blocks.find(
      (b) => b.sourceItemId === "first",
    ),
  ).id;
  project = (
    await api<{ project: PlayoutProject }>(
      "/playout-projects/project/commands",
      "POST",
      {
        expectedRevision: project.revision,
        edit: { kind: "sequence.duplicate", sequenceId, title: "독립 복사" },
      },
    )
  ).project;
  const copyId = required(project.sequences[1]).id;
  project = (
    await api<{ project: PlayoutProject }>(
      "/playout-projects/project/commands",
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.text",
          sequenceId,
          blockId: firstBlockId,
          fieldId: "title-field",
          value: "운영자가 조정한 문구",
        },
      },
    )
  ).project;
  const capturedSource = structuredClone(project.source);
  const capturedPlacement = required(project.sequences[0]).blocks.map((b) => [
    b.id,
    b.startGu,
    b.widthGu,
    b.trackId,
  ]);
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
      .poll(async () => (await readSession()).observed.hash)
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
  async function saveCue(values: Record<string, string>) {
    const current = await api<{
      cuesheet: { revision: number; title: string; airDate: string };
      items: (typeof first)[];
    }>("/cuesheets/cue");
    for (const item of current.items)
      if (values[item.id] !== undefined)
        item.data.values["title-field"] = required(values[item.id]);
    await api("/cuesheets/cue", "PUT", {
      expectedRevision: current.cuesheet.revision,
      title: current.cuesheet.title,
      airDate: current.cuesheet.airDate,
      items: current.items,
    });
  }
  await saveCue({ first: "기자가 고친 문구", next: "다음 새 문구" });
  await a
    .getByRole("button", { name: /큐시트 (변경 있음|고정본|확인 필요)/ })
    .click();
  const panel = a.locator(".source-review-panel");
  const blockReview = (name: string) =>
    panel
      .locator(".source-review-block")
      .filter({ has: a.locator("summary > strong", { hasText: name }) });
  await expect(panel.locator(".source-review-toolbar")).toContainText(
    "미반영 2개",
  );
  await blockReview("첫 그래픽").locator("summary").first().click();
  const firstCheck = panel.getByRole("checkbox", {
    name: "첫 그래픽 · 방송 문구 변경 선택",
    exact: true,
  });
  const firstChoice = panel.getByLabel("첫 그래픽 · 방송 문구 반영할 값", {
    exact: true,
  });
  const applyButton = panel.getByRole("button", {
    name: "선택 변경을 프로젝트에 반영",
    exact: true,
  });
  await expect(firstCheck).not.toBeChecked();
  await firstCheck.check();
  await expect(applyButton).toBeDisabled();
  await firstChoice.selectOption("project");
  await expect(applyButton).toBeEnabled();
  await a.getByRole("button", { name: "선택 그래픽", exact: true }).click();
  await a.getByRole("tab", { name: "큐시트 변경", exact: true }).click();
  await blockReview("첫 그래픽").locator("summary").first().click();
  await expect(firstCheck).toBeChecked();
  await expect(firstChoice).toHaveValue("project");
  check(
    "Source review preserves selected conflict choices across dock changes and requires an explicit source/project choice",
  );
  const kept = a.waitForResponse(
    (r) => r.url().endsWith("/source-apply") && r.request().method() === "POST",
  );
  await applyButton.click();
  await received(kept, 200);
  await expect(panel.locator(".source-review-toolbar")).toContainText(
    "미반영 1개",
  );
  project = await readProject();
  assert.equal(
    nativePlayoutUsage(
      required(
        required(project.sequences[0]).blocks.find(
          (b) => b.id === firstBlockId,
        ),
      ).usage,
    ).data.values["title-field"],
    "운영자가 조정한 문구",
  );
  assert.deepEqual(project.source, capturedSource);
  assert.deepEqual(
    required(project.sequences[0]).blocks.map((b) => [
      b.id,
      b.startGu,
      b.widthGu,
      b.trackId,
    ]),
    capturedPlacement,
  );
  assert.equal(
    nativePlayoutUsage(
      required(
        required(project.sequences.find((s) => s.id === copyId)).blocks[0],
      ).usage,
    ).data.values["title-field"],
    "처음 문구",
  );
  assert.equal((await pixels(output)).hash, before.hash);
  check(
    "Keeping the project value acknowledges only the selected source facet while geometry, immutable source, copied sequence and native output stay fixed",
  );
  await saveCue({ first: "기자 최종 문구" });
  await expect(panel.locator(".source-review-toolbar")).toContainText(
    "미반영 2개",
  );
  if ((await blockReview("첫 그래픽").getAttribute("open")) === null)
    await blockReview("첫 그래픽").locator("summary").first().click();
  await firstCheck.check();
  await firstChoice.selectOption("source");
  await saveCue({ first: "기자 최종 문구" });
  // A revision-only cue save also invalidates the previously reviewed token.
  await expect(firstCheck).not.toBeChecked();
  await expect(firstChoice).toHaveValue("source");
  await expect(applyButton).toBeDisabled();
  await firstCheck.check();
  check(
    "A new cue revision keeps the chosen value draft but requires checking the latest review again before applying",
  );
  const pattern = "**/playout-projects/project/source-apply";
  let committed = false;
  await a.route(pattern, async (route) => {
    const reply = await route.fetch({
      url: `${endpoint}${new URL(route.request().url()).pathname}`,
    });
    assert.equal(reply.status(), 200);
    committed = true;
    await route.abort("failed");
  });
  await applyButton.click();
  await expect.poll(() => committed).toBe(true);
  await expect(
    a.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeVisible();
  await expect(applyButton).toBeDisabled();
  await a.unroute(pattern);
  await a.getByRole("button", { name: "저장 결과 확인", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeHidden();
  await expect(panel.locator(".source-review-toolbar")).toContainText(
    "미반영 1개",
  );
  project = await readProject();
  assert.equal(
    nativePlayoutUsage(
      required(
        required(project.sequences[0]).blocks.find(
          (b) => b.id === firstBlockId,
        ),
      ).usage,
    ).data.values["title-field"],
    "기자 최종 문구",
  );
  assert.equal((await pixels(output)).hash, before.hash);
  assert.equal(
    (await readSession()).observed.hash,
    beforeSession.observed.hash,
  );
  assert.equal((await readSession()).sequence, beforeSession.sequence);
  check(
    "Lost source-apply response is resolved through the existing result button without repeating edits or altering the live output",
  );
  const failedRead = "**/playout-projects/project/source-review?*";
  await a.route(failedRead, (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await expect(panel.getByRole("alert")).toContainText(
    "변경 비교를 확인하지 못했습니다",
  );
  await expect(panel.locator(".source-review-block")).not.toHaveCount(0);
  await expect(applyButton).toBeDisabled();
  assert.equal((await pixels(output)).hash, before.hash);
  await a.unroute(failedRead);
  await panel
    .getByRole("button", { name: "변경 다시 확인", exact: true })
    .click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  check(
    "A failed comparison read preserves the last review and pauses applying while native output stays fixed",
  );
  for (const width of [1280, 390]) {
    await a.setViewportSize({ width, height: 1000 });
    await assertFrames(a, `source-review-${width}`);
    await a.screenshot({
      path: `${out}/source-review-${width}.png`,
      fullPage: true,
    });
  }
  const reader = await actor("C");
  await reader.goto(url("project"));
  await reader
    .getByRole("button", { name: /큐시트 (변경 있음|고정본|확인 필요)/ })
    .click();
  const readPanel = reader.locator(".source-review-panel");
  await expect(readPanel).toContainText("읽기 전용입니다");
  await expect(readPanel.locator(".source-review-toolbar")).toContainText(
    "미반영 1개",
  );
  await expect(readPanel.locator(".source-review-block")).toHaveCount(1);
  await readPanel.locator(".source-review-block > summary").click();
  await readPanel.locator(".source-review-values > summary").click();
  await expect(readPanel.locator(".source-review-values dd")).toContainText([
    "다음 문구",
    "다음 새 문구",
    "다음 문구",
  ]);
  await expect(
    readPanel.getByRole("button", {
      name: "선택 변경을 프로젝트에 반영",
      exact: true,
    }),
  ).toBeDisabled();
  check(
    "Read-only readers see the comparison without applying it; PVW and PGM remain 16:9 at 1280px and 390px",
  );
  let heldRead = false;
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  await reader.route(failedRead, async (route) => {
    const reply = await route.fetch({
      url: `${endpoint}${new URL(route.request().url()).pathname}${new URL(route.request().url()).search}`,
    });
    if (!heldRead) {
      heldRead = true;
      await readGate;
    }
    await route.fulfill({ response: reply }).catch(() => {});
  });
  try {
    await expect.poll(() => heldRead).toBe(true);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=$3,authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2",
      [workspace, accounts.C?.id, ["asset.use"]],
    );
    assert.equal(
      (
        await request(
          `/playout-projects/project/source-review?sequenceId=${sequenceId}`,
          "GET",
          undefined,
          "C",
        )
      ).status,
      403,
    );
    await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(readPanel.locator(".source-review-values dd")).toHaveCount(0);
    releaseRead();
    await expect(readPanel.locator(".source-review-values dd")).toHaveCount(0);
    assert.equal((await pixels(output)).hash, before.hash);
    check(
      "Revoking draft-reading authority clears comparison cells and a delayed formerly authorized response cannot restore them or alter native output",
    );
  } finally {
    releaseRead();
    await reader.unroute(failedRead);
  }
  await a.setViewportSize({ width: 1440, height: 1000 });
  await takeFirst();
  assert.notEqual(
    (await pixels(output, "source-after-explicit-take")).hash,
    before.hash,
  );
  const finalSession = await readSession();
  assert.equal(
    nativePlayoutUsage(
      required(finalSession.observed.snapshot.layers[0]).block.usage,
    ).data.values["title-field"],
    "기자 최종 문구",
  );
  check(
    "Only a newly prepared explicit TAKE changes the native renderer to the reviewed project value",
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
  console.log(
    `Passed ${checks.length} actual-browser source-review scenarios.`,
  );
} catch (e) {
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
