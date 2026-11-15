/** Real local Auth/API acceptance, using only newly created fixture workspaces. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import {
  type Capability,
  findElement,
  type GraphicPublication,
  type PlayoutProject,
  type WorkflowCatalog,
} from "@webcg/contracts";
import sharp from "sharp";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { authoringFixture } from "./fixtures/authoring";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-cuesheet-handoff/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
// Integration runs opt into the guarded isolated DB; legacy local commands retain their own fresh-workspace behavior.
const acceptanceDatabase = process.env.WEBCG_V2_TEST_DATABASE_URL
  ? fixtureDatabaseUrl()
  : `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`;
const origin = "http://127.0.0.1:5278",
  endpoint = "http://127.0.0.1:4184",
  auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8),
  workspace = `cue-handoff-${run}`;
const grants: Record<string, Capability[]> = {
  A: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "asset.use",
    "asset.upload",
    "font.register",
    "playout.edit",
  ],
  B: ["draft.read", "asset.use", "asset.upload", "cuesheet.edit"],
  C: ["draft.read", "asset.use"],
  D: ["draft.read", "asset.use", "cuesheet.edit"],
};
const accounts: Record<
  string,
  { id: string; email: string; password: string; token: string }
> = {};
for (const role of Object.keys(grants)) {
  const email = `cue-text-${run}-${role.toLowerCase()}@webcg.local`,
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
const pool = createPool(acceptanceDatabase);
await migrate(pool);
const members = Object.entries(grants).map(([role, capabilities]) => ({
  workspaceId: workspace,
  actorId: accounts[role]?.id,
  capabilities,
  jobRole: ["B", "D"].includes(role) ? "designer" : "reporter",
}));
await bootstrapWorkspace(pool, members[0], members.slice(1));
async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4184, "127.0.0.1", () =>
      probe.close((e) => (e ? reject(e) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/api-process.log`, { flags: "a" });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: `${process.cwd()}/apps/api`,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: acceptanceDatabase,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4184",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  const close = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    log.end();
  };
  // The isolated integration DB may contain thousands of retained output
  // fixtures. Let real startup recovery finish before declaring it unavailable.
  for (let i = 0; i < 600; i++) {
    if (child.exitCode !== null) throw new Error("API process exited; see log");
    try {
      if ((await fetch(`${endpoint}/api/v2/session`)).status === 401)
        return { close, pid: child.pid };
    } catch {
      /* Starting. */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  await close();
  throw new Error("API readiness timeout");
}
let server = await startApi();
const browser = await chromium.launch({ headless: true });
const errors: string[] = [],
  checks: string[] = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
const url = (path: string) => `${origin}/${path}/?workspace=${workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  role = "A",
): Promise<T> {
  const r = await fetch(`${endpoint}/api/v2/workspaces/${workspace}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accounts[role]?.token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert(
    r.ok,
    `${method} ${path}: ${r.status} ${await (!r.ok ? r.text() : Promise.resolve(""))}`,
  );
  return r.json() as Promise<T>;
}
async function credentials(page: Page, role: string) {
  const a = accounts[role];
  assert(a);
  await page.getByLabel("이메일", { exact: true }).fill(a.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(a.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}
async function actor(role: string) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  await context.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${origin}/login/`);
  await credentials(page, role);
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  return page;
}
try {
  const fonts = await api<{ items: Array<{ key: string }> }>(
    "/registered-fonts",
  );
  const fontKey =
    fonts.items.find((f) => f.key.includes("suit") && f.key.includes("400"))
      ?.key ?? fonts.items[0]?.key;
  assert(fontKey);
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: fontKey,
  });
  assert.equal(font.kind, "font");
  const photoBytes = await sharp({
    create: { width: 320, height: 180, channels: 3, background: "#e79938" },
  })
    .png()
    .toBuffer();

  const photoResponse = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/assets/images?scope=workspace&name=default-photo.png`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${accounts.A?.token}`,
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      body: photoBytes,
    },
  );
  assert.equal(photoResponse.status, 201);
  const defaultPhoto = (await photoResponse.json()) as StoredAsset;
  assert(defaultPhoto.kind === "image");
  const draft = authoringFixture().draft;
  const photo = findElement(draft.scene.elements, "photo");
  assert(photo?.type === "image");
  photo.source = { type: "asset", asset: { id: defaultPhoto.id, revision: 1 } };
  photo.x = 100;
  photo.y = 100;
  photo.width = 640;
  photo.height = 360;
  photo.rotationDeg = 0;
  photo.fit = "cover";
  photo.crop = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
  draft.workspaceId = workspace;
  draft.metadata.programIds = [];
  const text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  text.font = { id: font.id, revision: font.revision };
  text.x = 140;
  text.y = 720;
  text.fontSize = 68;
  draft.scene.elements = [
    {
      type: "rect",
      id: "band",
      x: 100,
      y: 695,
      width: 1640,
      height: 190,
      fill: "#165f57",
      rotationDeg: 0,
      origin: { x: 0, y: 0 },
      clip: null,
      opacity: 1,
      blendMode: "normal",
      mask: null,
      effects: [],
      layoutItem: null,
    },
    text,
    photo,
  ];
  draft.scene.elements.push({
    ...structuredClone(text),
    id: "role",
    y: 820,
    fontSize: 32,
    text: "직함",
    fieldId: "role-field",
  });
  draft.scene.fonts = [font.descriptor as (typeof draft.scene.fonts)[number]];
  draft.scene.assets = [defaultPhoto.descriptor];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  draft.scene.fields.push({
    id: "role-field",
    label: "직함",
    type: "string",
    required: false,
    default: "기본 직함",
  });
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
  draft.form.push({ fieldId: "role-field", help: "", semanticId: null });
  draft.scene.fields.push({
    id: "photo-field",
    label: "현장",
    type: "image",
    required: false,
    default: photo.source,
  });
  draft.form.push({ fieldId: "photo-field", help: "", semanticId: null });
  draft.exposedProperties = [
    { id: "photo-fit", nodeId: "photo", property: "fit" },
    { id: "photo-crop", nodeId: "photo", property: "crop" },
    { id: "photo-opacity", nodeId: "photo", property: "opacity" },
    { id: "title-x", nodeId: "title", property: "x" },
    { id: "title-y", nodeId: "title", property: "y" },
    { id: "title-size", nodeId: "title", property: "fontSize" },
    { id: "title-spacing", nodeId: "title", property: "letterSpacing" },
    { id: "title-color", nodeId: "title", property: "color" },
    { id: "title-wrap", nodeId: "title", property: "wrap" },
    { id: "band-fill", nodeId: "band", property: "fill" },
  ];
  draft.elementMetadata = [
    { nodeId: "title", label: "방송 제목", locked: false },
    { nodeId: "photo", label: "현장 사진", locked: false },
    { nodeId: "band", label: "자막 배경", locked: false },
  ];
  await api("/drafts", "POST", { draft });
  const pub = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  await api("/cuesheets", "POST", {
    id: "cue",
    title: "10월 1일 저녁 뉴스",
    airDate: "2026-10-01",
  });
  const parent = newUsage("cue", workspace, pub, "hold", "현장 연결");
  parent.data.values["title-field"] = "현장 연결";
  const first = newUsage("cue", workspace, pub, "first", "앵커 이름");
  first.parentId = parent.id;
  first.instance.overrides = { "photo-fit": "contain" };
  first.data.values["title-field"] = "김민수 · 앵커";
  const second = newUsage("cue", workspace, pub, "second", "기자 이름");
  second.parentId = parent.id;
  second.data.values["title-field"] = "박지연 · 기자";
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title: "10월 1일 저녁 뉴스",
    airDate: "2026-10-01",
    items: [
      newSection("cue", workspace, "section", "오늘의 현장"),
      parent,
      first,
      second,
    ],
  });
  const initial = await api<CuesheetRecord>("/cuesheets/cue");
  const { project: pinned } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "pinned",
      title: "고정본 보존 검증",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: initial.cuesheet.revision },
      layout: {},
    },
  );
  const originalPinned = JSON.stringify(pinned.source);
  const a = await actor("A"),
    b = await actor("B"),
    d = await actor("D");
  const path = "/cuesheets/cue/workflow";
  const catalog = () => api<WorkflowCatalog>(path);
  const panel = (p: Page) =>
    p.getByRole("dialog", { name: "오늘의 현장 · 의뢰·검토", exact: true });
  const open = async (p: Page) => {
    await p.goto(url("cuesheets/cue"));
    await p.getByText("이전 인계", { exact: true }).click();
    await p.getByRole("button", { name: "의뢰·검토", exact: true }).click();
    await expect(panel(p)).toBeVisible();
  };
  const close = async (p: Page) => {
    await panel(p)
      .getByRole("button", { name: "의뢰 창 닫기", exact: true })
      .click();
    await expect(panel(p)).not.toBeVisible();
  };
  const command = async (p: Page, name: string) => {
    const response = p.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes("/workflow/"),
    );
    await panel(p).getByRole("button", { name, exact: true }).click();
    assert.equal((await response).status(), 200, name);
    await expect(
      panel(p).getByRole("button", { name: "의뢰 창 닫기", exact: true }),
    ).toBeEnabled();
  };
  await open(a);
  await panel(a)
    .getByLabel("필요한 작업·전달사항")
    .fill("현장 이름 자막을 준비해 주세요. 사진은 참고 이미지와 맞춰 주세요.");
  await panel(a)
    .getByRole("button", { name: "참고 이미지 첨부", exact: true })
    .click();
  await panel(a)
    .getByRole("button", { name: /default-photo.png/ })
    .click();
  await panel(a)
    .getByRole("button", { name: "사진 적용", exact: true })
    .click();
  await command(a, "의뢰 저장");
  await expect(
    panel(a).getByText("디자이너 2명에게 전달됨", { exact: true }),
  ).toBeVisible();
  assert.equal((await catalog()).sections[0]?.handoff?.attachments.length, 1);
  await close(a);
  // The current tasks tab contains design tasks. Historical handoff messages
  // remain under each cue's explicit "previous handoff" UI, not that task list.
  const notifications = (role: string) =>
    api<{ items: { id: string; title: string; read: boolean }[] }>(
      "/handoff-notifications",
      "GET",
      undefined,
      role,
    );
  for (const role of ["B", "D"])
    assert(
      (await notifications(role)).items.some(
        (row) => row.title === "오늘의 현장",
      ),
    );
  await b.goto(url("communication"));
  await expect(
    b.getByRole("table", { name: "디자인 요청 목록 목록", exact: true }),
  ).toBeVisible();
  await b.getByRole("tab", { name: "소식", exact: true }).click();
  await expect(
    b.getByRole("button", { name: "소식 새로고침", exact: true }),
  ).toBeVisible();
  await b.reload();
  await expect(
    b.getByRole("tab", { name: "소식", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await b.goto(url("handoff"));
  await expect(b).toHaveURL(/\/communication\/.*tab=tasks/);
  check(
    "Current communication tabs restore connected news; historical handoff notifications are independently delivered through the legacy API",
  );
  const unread = (await notifications("B")).items[0];
  assert(unread);
  await api(`/handoff-notifications/${unread.id}/read`, "PUT", {}, "B");
  assert.equal(
    (
      await api<{ items: { read: boolean }[] }>(
        "/handoff-notifications",
        "GET",
        undefined,
        "B",
      )
    ).items[0]?.read,
    true,
  );
  assert.equal(
    (
      await api<{ items: { read: boolean }[] }>(
        "/handoff-notifications",
        "GET",
        undefined,
        "D",
      )
    ).items[0]?.read,
    false,
  );
  assert.equal(
    (await api<{ items: unknown[] }>("/handoff-notifications")).items.length,
    0,
  );
  await open(b);
  await expect(panel(b)).toBeVisible();
  await command(b, "작업 맡기");
  assert.equal(
    (await catalog()).sections[0]?.handoff?.assignee?.id,
    accounts.B?.id,
  );
  check(
    "Reporter saves request and team reference image; both designers receive historical notifications, read state is personal, and explicit previous-handoff entry opens the correct section for claiming",
  );
  await close(b);

  await open(a);
  await open(d);
  await panel(a)
    .getByLabel("필요한 작업·전달사항")
    .fill("기자의 긴급 추가 의뢰");
  await panel(d)
    .getByLabel("필요한 작업·전달사항")
    .fill("디자이너가 먼저 정리한 의뢰");
  await command(d, "의뢰 저장");
  await panel(a)
    .getByRole("button", { name: "의뢰 저장", exact: true })
    .click();
  await expect(panel(a).getByText(/다른 작업자가 내용이나 상태/)).toBeVisible();
  await panel(a)
    .getByRole("button", { name: "최신 현황 비교", exact: true })
    .click();
  await expect(
    panel(a).getByRole("region", { name: "의뢰 변경 비교" }),
  ).toContainText("디자이너가 먼저 정리한 의뢰");
  await panel(a)
    .getByRole("button", {
      name: "내 의뢰 유지하고 최신 기준 사용",
      exact: true,
    })
    .click();
  await panel(d)
    .getByLabel("필요한 작업·전달사항")
    .fill("검토하는 동안 다시 수정");
  await command(d, "의뢰 저장");
  await panel(a)
    .getByRole("button", { name: "의뢰 저장", exact: true })
    .click();
  await expect(panel(a).getByText(/다른 작업자가 내용이나 상태/)).toBeVisible();
  await panel(a)
    .getByRole("button", { name: "최신 현황 비교", exact: true })
    .click();
  await panel(a)
    .getByRole("button", {
      name: "내 의뢰 유지하고 최신 기준 사용",
      exact: true,
    })
    .click();
  await command(a, "의뢰 저장");
  await close(a);
  await close(d);
  check(
    "Conflicting requests preserve the local body/attachments, compare server contents explicitly, and reject another write after review",
  );

  await open(b);
  await open(d);
  await command(d, "작업 인계받기");
  await panel(b)
    .getByRole("button", { name: "의뢰 완료", exact: true })
    .click();
  // Claim changes the handoff revision but not content, so independent stage confirmation is valid.
  await expect(
    panel(b).getByText("의뢰 · 완료", { exact: true }),
  ).toBeVisible();
  await close(d);
  await close(b);
  await open(b);
  await command(b, "작업 인계받기");
  await panel(b)
    .getByLabel("검토 의견", { exact: true })
    .fill("단계 확인 중 보존할 검토 의견");
  for (const stage of ["그래픽 준비", "데이터 입력", "최종 보정"])
    await command(b, `${stage} 완료`);
  await expect(panel(b).getByLabel("검토 의견", { exact: true })).toHaveValue(
    "단계 확인 중 보존할 검토 의견",
  );
  await command(b, "검토 요청");
  await expect(
    panel(b).getByRole("region", { name: "제출 당시 자료" }),
  ).toBeVisible();
  await expect(panel(b).locator(".playout-preview")).toHaveAttribute(
    "data-status",
    "ready",
  );
  for (const width of [1280, 390]) {
    await b.setViewportSize({ width, height: 900 });
    const box = await panel(b).evaluate((el) => ({
      scroll: el.scrollWidth,
      width: el.clientWidth,
    }));
    assert(box.scroll <= box.width + 1);
    await b.screenshot({ path: `${out}/handoff-${width}.png`, fullPage: true });
  }
  await b.setViewportSize({ width: 1440, height: 1000 });
  await close(b);
  await open(a);
  await expect(
    panel(a).getByRole("button", { name: "수정 요청", exact: true }),
  ).toBeDisabled();
  await panel(a)
    .getByLabel("검토 의견", { exact: true })
    .fill("이름 표기를 한 번 더 확인해 주세요.");
  await command(a, "수정 요청");
  await expect(
    panel(a).getByRole("button", { name: "제출본 승인", exact: true }),
  ).toBeDisabled();
  await close(a);
  await open(b);
  await command(b, "검토 요청");
  await close(b);
  await open(a);
  await command(a, "제출본 승인");
  await expect(panel(a).getByText("확인 완료", { exact: true })).toBeVisible();
  const approved = (await catalog()).sections[0]?.handoff?.submission;
  assert(approved?.valid);
  await close(a);
  check(
    "Designer takeover, four preparation steps, fixed rendered submission, required change comments, resubmission and approval work at desktop/mobile widths",
  );

  const original = await api<CuesheetRecord>("/cuesheets/cue");
  const editedItems = structuredClone(original.items);
  const changed = editedItems.find((i) => i.id === "first");
  assert(changed && !("kind" in changed));
  changed.data.values["title-field"] = "승인 후 변경된 문구";
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: original.cuesheet.revision,
    title: original.cuesheet.title,
    airDate: original.cuesheet.airDate,
    items: editedItems,
  });
  await open(a);
  await expect(
    panel(a).getByText("재제출 필요", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(a).getByRole("button", { name: "제출본 승인", exact: true }),
  ).toBeDisabled();
  const afterEdit = (await catalog()).sections[0]?.handoff?.submission;
  assert.equal(afterEdit?.valid, false);
  assert.deepEqual(afterEdit?.items, approved.items);
  await close(a);
  check(
    "Editing approved source content invalidates approval while the immutable submission retains its prior text/photo/overrides",
  );

  const writeRoute = `**/api/v2/workspaces/${workspace}/cuesheets/cue/workflow/section/handoff`;
  await open(a);
  await panel(a).getByLabel("필요한 작업·전달사항").fill("응답 유실 의뢰");
  const requests: { key: string | undefined; body: string | null }[] = [];
  let lost = false;
  await a.route(writeRoute, async (route) => {
    requests.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postData(),
    });
    if (!lost) {
      lost = true;
      const response = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      assert.equal(response.status(), 200);
      await route.abort("failed");
    } else await route.fallback();
  });
  await panel(a)
    .getByRole("button", { name: "의뢰 저장", exact: true })
    .click();
  await expect(
    panel(a).getByRole("button", { name: "동일 요청 재시도", exact: true }),
  ).toBeEnabled();
  await expect(
    panel(a).getByRole("button", { name: "의뢰 창 닫기", exact: true }),
  ).toBeDisabled();
  await command(a, "동일 요청 재시도");
  assert.deepEqual(requests[0], requests[1]);
  const audit = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
    [workspace, requests[0]?.key],
  );
  assert.equal(audit.rows[0].n, 1);
  await a.unroute(writeRoute);
  await panel(a)
    .getByLabel("필요한 작업·전달사항")
    .fill("재로그인 후 보존 의뢰");
  const authRequests: typeof requests = [];
  await a.route(writeRoute, async (route) => {
    authRequests.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postData(),
    });
    if (authRequests.length === 1)
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "authentication_required" } }),
      });
    else await route.fallback();
  });
  await panel(a)
    .getByRole("button", { name: "의뢰 저장", exact: true })
    .click();
  await expect(
    a.getByRole("heading", { name: "다시 로그인", exact: true }),
  ).toBeVisible();
  await expect(panel(a)).not.toBeVisible();
  await credentials(a, "A");
  await expect(panel(a).getByLabel("필요한 작업·전달사항")).toHaveValue(
    "재로그인 후 보존 의뢰",
  );
  await command(a, "동일 요청 재시도");
  assert.deepEqual(authRequests[0], authRequests[1]);
  await a.unroute(writeRoute);
  await close(a);
  check(
    "Lost response retries commit once; 401 hides the portal and restores body, attachments and the exact immutable command for the same account",
  );

  const c = await actor("C");
  await open(c);
  await expect(panel(c).getByLabel("필요한 작업·전달사항")).toBeDisabled();
  await expect(
    panel(c).getByRole("button", { name: "의뢰 저장", exact: true }),
  ).toBeDisabled();
  await expect(
    panel(c).getByRole("button", { name: "작업 맡기", exact: true }),
  ).toHaveCount(0);
  await close(c);
  const beforeRestart = await catalog();
  await server.close();
  server = await startApi();
  assert.deepEqual(await catalog(), beforeRestart);
  assert.equal(
    JSON.stringify(
      (await api<{ project: PlayoutProject }>("/playout-projects/pinned"))
        .project.source,
    ),
    originalPinned,
  );
  const copy = await api<CuesheetRecord>("/cuesheets/copies", "POST", {
    id: randomUUID(),
    sourceId: "cue",
    title: "의뢰 이월 없음",
    airDate: null,
  });
  const copyWorkflow = await api<WorkflowCatalog>(
    `/cuesheets/${copy.cuesheet.id}/workflow`,
  );
  assert(
    copyWorkflow.sections.every(
      (s) => !s.handoff && Object.keys(s.steps).length === 0,
    ),
  );
  check(
    "Read-only role cannot mutate, server restart preserves handoff, playout remains pinned and episode copies do not inherit assignment/submission/approval",
  );

  await open(a);
  await panel(a)
    .getByLabel("필요한 작업·전달사항")
    .fill("다른 계정에게 보이면 안 되는 의뢰");
  let force401 = false;
  await a.route(writeRoute, async (route) => {
    if (!force401) {
      force401 = true;
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "authentication_required" } }),
      });
    } else await route.fallback();
  });
  await panel(a)
    .getByRole("button", { name: "의뢰 저장", exact: true })
    .click();
  await expect(
    a.getByRole("heading", { name: "다시 로그인", exact: true }),
  ).toBeVisible();
  await credentials(a, "C");
  await expect(panel(a)).not.toBeVisible();
  await a.getByText("이전 인계", { exact: true }).click();
  await a.getByRole("button", { name: "의뢰·검토", exact: true }).click();
  await expect(panel(a).getByLabel("필요한 작업·전달사항")).toHaveValue(
    "재로그인 후 보존 의뢰",
  );
  await close(a);
  check(
    "Changing account discards the previous owner's private request draft and pending command",
  );
  assert(
    (await notifications("D")).items.some((row) => row.title === "오늘의 현장"),
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='reporter' WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, accounts.D?.id],
  );
  assert.equal((await notifications("D")).items.length, 0);
  await open(c);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, accounts.C?.id],
  );
  // Current access revalidation can close the portal before its refresh
  // button is clicked. Exercise focus recovery and assert the revoked state.
  await c.bringToFront();
  await c.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    c.getByText("이 작업공간에 접근할 권한을 확인하지 못했습니다.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(panel(c)).not.toBeVisible();
  check(
    "Revoked designer role removes historical notification API rows; confirmed read-access revocation closes the handoff portal and clears the retained workspace",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ checks, errors, workspace }, null, 2),
  );
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify({ workspace, accounts }, null, 2),
    { mode: 0o600 },
  );
  console.log(`Passed ${checks.length} browser scenarios.`);
} catch (error) {
  for (const [i, context] of browser.contexts().entries())
    for (const [j, page] of context.pages().entries())
      await page
        .screenshot({ path: `${out}/failure-${i}-${j}.png`, fullPage: true })
        .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await server.close();
  await pool.end();
}
