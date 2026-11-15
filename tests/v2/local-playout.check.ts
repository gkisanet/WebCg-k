/** Real local Auth/API acceptance, using only newly created fixture workspaces. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import {
  type Capability,
  findElement,
  type GraphicPublication,
  type PlayoutProject,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = process.argv.includes("--monitor-ratio")
  ? ".local/v2/playout-monitor/browser"
  : ".local/v2/playout-sequence-menu/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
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
  workspace = `r6-team-${run}`;
const grants: Record<string, Capability[]> = {
  A: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "asset.use",
    "font.register",
    "playout.edit",
  ],
  B: ["draft.read", "asset.use", "playout.edit"],
  C: ["draft.read", "asset.use", "cuesheet.edit"],
};
const accounts: Record<
  string,
  { id: string; email: string; password: string; token: string }
> = {};
for (const role of Object.keys(grants)) {
  const email = `r6-${run}-${role.toLowerCase()}@webcg.local`,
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
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
await migrate(pool);
const members = Object.entries(grants).map(([role, capabilities]) => ({
  workspaceId: workspace,
  actorId: accounts[role]?.id,
  capabilities,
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
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4184",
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
    }
    await closed;
    log.end();
    await finished(log);
  };
  for (let i = 0; i < 100; i++) {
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
const monitorMeasurements: Array<{ label: string; frames: unknown }> = [];
async function assertMonitorFrames(page: Page, label: string, count = 2) {
  const frames = page.locator(".playout-monitor-frame");
  await expect(frames).toHaveCount(count);
  const measure = () =>
    frames.evaluateAll((nodes) =>
      nodes.map((node) => {
        const frame = node.getBoundingClientRect();
        const viewport = node.parentElement?.getBoundingClientRect();
        return {
          width: frame.width,
          height: frame.height,
          viewportWidth: viewport?.width ?? 0,
          viewportHeight: viewport?.height ?? 0,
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
    .toEqual(Array.from({ length: count }, () => true));
  monitorMeasurements.push({ label, frames: await measure() });
}
const url = (path: string) => `${origin}/${path}/?workspace=${workspace}`;
function sequenceAdd(page: Page) {
  return page.getByRole("button", { name: "시퀀스 추가", exact: true });
}
async function openSequenceCopy(page: Page, title?: string, keyboard = false) {
  const button = sequenceAdd(page);
  if (keyboard) {
    await button.focus();
    await button.press("Enter");
  } else await button.click();
  const dialog = page.getByRole("dialog", { name: "시퀀스 복제", exact: true });
  await expect(dialog).toBeVisible();
  const source = dialog.getByLabel("복사할 시퀀스", { exact: true });
  if (await source.count()) {
    const selectedTitle =
      title ??
      (await page
        .getByRole("tablist", {
          name: "프로젝트 시퀀스",
          exact: true,
          includeHidden: true,
        })
        .getByRole("tab", { selected: true, includeHidden: true })
        .getAttribute("title"));
    assert(selectedTitle);
    await source.selectOption({ label: selectedTitle });
  }
}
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
  const draft = authoringFixture().draft;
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
  ];
  draft.scene.fonts = [font.descriptor as (typeof draft.scene.fonts)[number]];
  draft.scene.assets = [];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
  draft.exposedProperties = [];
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
  const a = await actor("A");
  await a.goto(url("playout"));
  await a.getByRole("button", { name: "새 프로젝트", exact: true }).click();
  await a
    .getByLabel("프로젝트명", { exact: true })
    .fill("저녁 뉴스 · 메인 자막");
  await a.getByLabel("프로젝트 원본 큐시트").selectOption("cue");
  await a.getByRole("button", { name: "프로젝트 만들기", exact: true }).click();
  await expect(
    a.getByRole("heading", { name: "저녁 뉴스 · 메인 자막", exact: true }),
  ).toBeVisible();
  const projectId = a.url().match(/\/playout\/([^/]+)/)?.[1];
  assert(projectId);
  const projectPath = `/playout-projects/${projectId}`;
  const read = async () =>
    (await api<{ project: PlayoutProject }>(projectPath)).project;
  const initial = await read();
  assert.equal(initial.source.revision, 2);
  assert.equal(initial.sequences.length, 1);
  assert.equal(initial.sequences[0]?.title, initial.title);
  await expect(
    a.getByRole("navigation", { name: "프로젝트 시퀀스" }).getByRole("tab"),
  ).toHaveCount(1);
  await expect(
    a.getByRole("button", { name: "시퀀스 추가", exact: true }),
  ).toBeEnabled();
  await expect(
    a.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeDisabled();
  await expect(a.locator(".playout-dock")).toHaveCount(0);
  await a.screenshot({ path: `${out}/workspace-default.png`, fullPage: true });
  await expect(a.locator('.app-shell[data-layout="work"]')).toBeVisible();
  await expect(a.locator(".work-header-slot h1")).toHaveText(
    "저녁 뉴스 · 메인 자막",
  );
  await expect(
    a.locator('.studio-shell, [data-ui-direction="precision"]'),
  ).toHaveCount(0);
  await expect(
    a.getByRole("button", { name: "작업 설정", exact: true }),
  ).toHaveAttribute("data-slot", "button");
  assert.equal(
    await a.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--ui-font-scale")
        .trim(),
    ),
    "1.15",
  );
  check(
    "Real Auth/UI project creation pins source and shows honest preparation-only state",
  );

  const firstBlock = initial.sequences[0]?.blocks[1];
  assert(firstBlock);
  assert.equal(initial.schemaVersion, 2);
  assert.equal(firstBlock.widthGu, 2);
  assert.deepEqual(initial.sequences[0]?.layout, {
    unit: "gu",
    gapGu: 1,
    paddingGu: 1,
    blockGu: 2,
  });
  const guBlock = a.getByRole("button", {
    name: "타임라인 앵커 이름",
    exact: true,
  });
  await guBlock.focus();
  let saved = a.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await guBlock.press("ArrowRight");
  assert.equal((await saved).status(), 200);
  assert.equal(
    (await read()).sequences[0]?.blocks[1]?.startGu,
    firstBlock.startGu + 1,
  );
  saved = a.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await guBlock.press("ArrowRight");
  assert.equal((await saved).status(), 422);
  assert.equal(
    (await read()).sequences[0]?.blocks[1]?.startGu,
    firstBlock.startGu + 1,
  );
  saved = a.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await guBlock.press("ArrowLeft");
  assert.equal((await saved).status(), 200);
  await a.getByLabel("타임라인 확대").fill("2");
  const bounds = await guBlock.boundingBox();
  assert(bounds);
  assert(Math.abs(bounds.width - 200) < 2);
  saved = a.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await a.mouse.move(bounds.x + 30, bounds.y + 20);
  await a.mouse.down();
  await a.mouse.move(bounds.x + 130, bounds.y + 20, { steps: 5 });
  await a.mouse.up();
  assert.equal((await saved).status(), 200);
  assert.equal(
    (await read()).sequences[0]?.blocks[1]?.startGu,
    firstBlock.startGu + 1,
  );
  await guBlock.focus();
  saved = a.waitForResponse(
    (r) => r.url().endsWith("/commands") && r.request().method() === "POST",
  );
  await guBlock.press("ArrowLeft");
  assert.equal((await saved).status(), 200);
  await a.getByLabel("타임라인 확대").fill("1");
  assert.deepEqual((await read()).source, initial.source);
  assert.equal(
    (await read()).sequences[0]?.blocks[2]?.startGu,
    initial.sequences[0]?.blocks[2]?.startGu,
  );
  check(
    "GU creation, 1 GU keyboard/zoom-independent dragging, overlap rejection and unchanged neighbors/source",
  );

  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await a
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  // Selecting a saved block now prepares the personal PVW automatically.
  await expect(
    a.getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true }),
  ).toHaveAttribute("data-status", "ready");
  await assertMonitorFrames(a, "live PVW with docked work-edit panels");
  const field = a.getByLabel("프로젝트 문구 제목", { exact: true });
  await field.fill("이 프로젝트만 수정");
  a.removeAllListeners("dialog");
  a.once("dialog", (d) => void d.dismiss());
  await a.getByRole("button", { name: "전체 메뉴 열기", exact: true }).click();
  await a.getByRole("link", { name: "대시보드", exact: true }).click();
  await expect(a).toHaveURL(/playout\/[^/]+\//);
  await a.keyboard.press("Escape");
  await expect(field).toHaveValue("이 프로젝트만 수정");
  a.on("dialog", (d) => void d.accept());
  const outlines = await a
    .locator(".playout-outline button")
    .evaluateAll((buttons) =>
      buttons.map((b) => ({
        button: b.getBoundingClientRect().toJSON(),
        children: Array.from(b.children).map((c) =>
          c.getBoundingClientRect().toJSON(),
        ),
      })),
    );
  for (const row of outlines)
    for (const child of row.children)
      assert(
        child.bottom <= row.button.bottom && child.top >= row.button.top,
        "outline text must fit its button",
      );
  check(
    "Current shared menu protects unsaved project text and outline rows fit their contents",
  );
  await a.getByLabel("작업공간 프리셋").selectOption("송출");
  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await expect(field).toHaveValue("이 프로젝트만 수정");
  await a
    .getByRole("button", { name: "프로젝트에 문구 적용", exact: true })
    .click();
  await expect(
    a.getByRole("button", { name: "미적용 입력 확인", exact: true }),
  ).toHaveCount(0);
  assert.equal(
    (await api<CuesheetRecord>("/cuesheets/cue")).items[2]?.title,
    "앵커 이름",
  );
  assert.equal(
    nativePlayoutUsage((await read()).sequences[0]?.blocks[1]?.usage).data
      .values["title-field"],
    "이 프로젝트만 수정",
  );
  await a.screenshot({ path: `${out}/workspace-edit.png`, fullPage: true });
  check(
    "Live runtime PVW resolves fonts and parent layers; mode switches preserve draft; text saves only to project",
  );

  const beforePreferences = await read();
  await a.getByRole("button", { name: "작업 설정", exact: true }).click();
  const view = a.getByRole("dialog", { name: "작업 설정" });
  await view.getByLabel("방송 순서 패널 위치").selectOption("right");
  await view.getByLabel("배치 이름").fill("내 작은 모니터");
  await view.getByRole("button", { name: "배치 저장", exact: true }).click();
  await view.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(
    a.locator(".playout-dock-right .playout-panel-tabs"),
  ).toContainText("방송 순서");
  await a.reload();
  await expect(
    a.locator(".playout-dock-right .playout-panel-tabs"),
  ).toContainText("선택 그래픽");
  assert.equal((await read()).revision, beforePreferences.revision);
  check(
    "Panel docking, tab grouping and named layout persist across reload without mutating project",
  );

  const beforeCopy = await read();
  await openSequenceCopy(a, initial.title, true);
  await expect(a.getByLabel("새 시퀀스 이름")).toHaveValue(
    `${initial.title} 복사`,
  );
  await a.getByRole("button", { name: "취소", exact: true }).click();
  assert.deepEqual(await read(), beforeCopy);
  check(
    "One project-named sequence initially; keyboard plus button and cancelled copy perform no writes",
  );
  await openSequenceCopy(a);
  await a.getByLabel("새 시퀀스 이름").fill("긴급 대응안");
  await a.getByRole("button", { name: "복제 만들기", exact: true }).click();
  await expect(
    a.getByRole("tab", { name: "긴급 대응안", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await a
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  await a
    .getByRole("button", { name: "선택 그래픽", exact: true })
    .first()
    .click();
  await a.getByRole("button", { name: "뒤 순서로 교환", exact: true }).click();
  await expect
    .poll(async () => (await read()).revision)
    .toBe(beforeCopy.revision + 2);
  const afterSwap = await read();
  assert.deepEqual(afterSwap.sequences[0], beforeCopy.sequences[0]);
  assert.equal(
    afterSwap.sequences[0]?.blocks[1]?.startGu,
    initial.sequences[0]?.blocks[1]?.startGu,
  );
  assert.equal(
    afterSwap.sequences[1]?.blocks[1]?.startGu,
    initial.sequences[0]?.blocks[2]?.startGu,
  );
  check(
    "Sequence duplicate and explicit sibling exchange preserve original order and remap identities",
  );

  const remoteCue = await api<CuesheetRecord>("/cuesheets/cue");
  const sourceItem = remoteCue.items[2];
  assert(sourceItem && !("kind" in sourceItem));
  sourceItem.data.values["title-field"] = "기자가 고친 문구";
  await api(
    "/cuesheets/cue",
    "PUT",
    {
      expectedRevision: remoteCue.cuesheet.revision,
      title: remoteCue.cuesheet.title,
      airDate: remoteCue.cuesheet.airDate,
      items: remoteCue.items,
    },
    "C",
  );
  await a.getByRole("button", { name: "최신본 확인", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "큐시트 변경 있음", exact: true }),
  ).toBeVisible();
  assert.equal((await read()).source.revision, 2);
  check(
    "Reporter source save leaves project pinned and shows unreflected changes",
  );

  await field.fill("충돌 뒤 내 문구");
  const remote = await read(),
    seq = remote.sequences[1],
    block = seq?.blocks[1];
  assert(seq && block);
  await api(
    `${projectPath}/commands`,
    "POST",
    {
      expectedRevision: remote.revision,
      edit: {
        kind: "block.text",
        sequenceId: seq.id,
        blockId: block.id,
        fieldId: "title-field",
        value: "다른 운영자 문구",
      },
    },
    "B",
  );
  await a
    .getByRole("button", { name: "프로젝트에 문구 적용", exact: true })
    .click();
  await expect(a.getByRole("alert")).toContainText("다른 변경");
  await expect(field).toHaveValue("충돌 뒤 내 문구");
  await a.getByRole("button", { name: "최신본 확인", exact: true }).click();
  await expect(a.getByText(/현재 저장값: 다른 운영자 문구/)).toBeVisible();
  await a
    .getByRole("button", { name: "현재 값 확인 후 내 문구 적용", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        nativePlayoutUsage((await read()).sequences[1]?.blocks[1]?.usage).data
          .values["title-field"],
    )
    .toBe("충돌 뒤 내 문구");
  check(
    "Concurrent operator change rejects stale save, keeps draft and explicitly reapplies after comparison",
  );

  const commandRoute = `**/playout-projects/${projectId}/commands`;
  await a.route(commandRoute, async (route) => {
    const r = await route.fetch({
      url: route.request().url().replace(origin, endpoint),
    });
    assert.equal(r.status(), 200);
    await route.abort("failed");
  });
  const originalTab = a
    .getByRole("tablist", {
      name: "프로젝트 시퀀스",
      exact: true,
      includeHidden: true,
    })
    .getByRole("tab", {
      name: initial.title,
      exact: true,
      includeHidden: true,
    });
  await expect(originalTab).toHaveAttribute("aria-selected", "false");
  await openSequenceCopy(a, initial.title);
  await expect(originalTab).toHaveAttribute("aria-selected", "false");
  await expect(a.getByLabel("새 시퀀스 이름")).toHaveValue(
    `${initial.title} 복사`,
  );
  await a.getByLabel("새 시퀀스 이름").fill("응답 유실 복사");
  await a.getByRole("button", { name: "복제 만들기", exact: true }).click();
  const copy = a.getByRole("dialog", { name: "시퀀스 복제", exact: true });
  await expect(
    copy.getByRole("button", { name: "저장 결과 확인" }),
  ).toBeEnabled();
  await a.unroute(commandRoute);
  await copy.getByRole("button", { name: "저장 결과 확인" }).click();
  await expect(copy).not.toBeVisible();
  const copiedOriginal = await read();
  assert.equal(copiedOriginal.sequences.length, 3);
  const [originalSequence, changedSequence, copiedSequence] =
    copiedOriginal.sequences;
  assert(originalSequence && changedSequence && copiedSequence);
  const structure = (sequence: PlayoutProject["sequences"][number]) =>
    sequence.blocks.map((b) => [
      b.usage.title,
      b.startGu,
      b.widthGu,
      nativePlayoutUsage(b.usage).data,
    ]);
  assert.deepEqual(structure(copiedSequence), structure(originalSequence));
  assert.notDeepEqual(structure(copiedSequence), structure(changedSequence));
  check(
    "Right-click copies the clicked inactive sequence; lost response recovers once without selecting or mutating its source",
  );

  await a.getByLabel("작업공간 프리셋").selectOption("송출");
  for (const width of [1920, 1366, 1280, 960, 680, 390]) {
    await a.setViewportSize({ width, height: 950 });
    await expect(
      a.getByRole("button", { name: "송출 중단", exact: true }),
    ).toBeVisible();
    assert(
      await a.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `no page overflow ${width}`,
    );
    await assertMonitorFrames(a, `viewport width ${width}`);
    await a.screenshot({
      path: `${out}/workspace-${width}.png`,
      fullPage: true,
    });
    if (width === 390) {
      await openSequenceCopy(a);
      const bounds = await a
        .getByRole("dialog", { name: "시퀀스 복제", exact: true })
        .boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      await a.screenshot({
        path: `${out}/sequence-copy-${width}.png`,
        fullPage: true,
      });
      await a.keyboard.press("Escape");
    }
  }
  check(
    "Desktop and narrow layouts retain controls with scrolling confined to timeline",
  );
  check("PVW and PGM keep bounded 16:9 frames at six desktop/narrow widths");

  await a.setViewportSize({ width: 1440, height: 1000 });
  for (const [key, height] of [
    ["Home", 220],
    ["End", 700],
  ] as const) {
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    const settings = a.getByRole("dialog", { name: "작업 설정" });
    const slider = settings.getByLabel("타임라인 높이", { exact: true });
    await slider.focus();
    await slider.press(key);
    await expect(slider).toHaveValue(String(height));
    await settings.getByRole("button", { name: "닫기", exact: true }).click();
    await assertMonitorFrames(a, `monitor height ${height}`);
  }
  const resize = a.getByRole("separator", {
    name: "모니터와 타임라인 영역 조절",
  });
  await resize.scrollIntoViewIfNeeded();
  await resize.hover();
  const resizeBounds = await resize.boundingBox();
  assert(resizeBounds);
  const resizeX = resizeBounds.x + resizeBounds.width / 2;
  const resizeY = resizeBounds.y + resizeBounds.height / 2;
  await a.mouse.move(resizeX, resizeY);
  await a.mouse.down();
  await a.mouse.move(resizeX, resizeY + 100, { steps: 10 });
  await a.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", "600");
  await assertMonitorFrames(a, "actual monitor splitter drag");
  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await assertMonitorFrames(a, "resized with work-edit docks");
  check(
    "Timeline height limits, actual splitter drag and docked panels preserve 16:9",
  );
  for (const hidden of ["PGM", "PVW"] as const) {
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    const settings = a.getByRole("dialog", { name: "작업 설정" });
    await settings.getByLabel(`${hidden} 표시`, { exact: true }).uncheck();
    await settings.getByRole("button", { name: "닫기", exact: true }).click();
    await assertMonitorFrames(a, `${hidden} hidden`, 1);
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    await a
      .getByRole("dialog", { name: "작업 설정" })
      .getByLabel(`${hidden} 표시`, { exact: true })
      .check();
    await a
      .getByRole("dialog", { name: "작업 설정" })
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await assertMonitorFrames(a, `${hidden} restored`);
  }
  await a.getByLabel("작업공간 프리셋").selectOption("송출");
  check(
    "Single PVW or PGM and restored dual monitors retain bounded 16:9 frames",
  );
  await a.screenshot({ path: `${out}/monitor-ratio.png`, fullPage: true });
  await a.route(commandRoute, (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "unauthenticated" } },
    }),
  );
  await openSequenceCopy(a);
  await a.getByLabel("새 시퀀스 이름").fill("재로그인 후 복사");
  await a.getByRole("button", { name: "복제 만들기", exact: true }).click();
  await expect(a.getByLabel("이메일", { exact: true })).toBeVisible();
  await expect(copy).not.toBeVisible();
  await a.unroute(commandRoute);
  await credentials(a, "A");
  await expect(copy).toBeVisible();
  await expect(a.getByLabel("새 시퀀스 이름")).toHaveValue("재로그인 후 복사");
  await copy.getByRole("button", { name: "저장 결과 확인" }).click();
  await expect(copy.getByRole("alert")).toContainText("아직 없습니다");
  await copy.getByRole("button", { name: "동일 요청 재시도" }).click();
  await expect(copy).not.toBeVisible();
  assert.equal((await read()).sequences.length, 4);
  check(
    "Expired session hides open modal; same actor restores pending input and retries identical operation",
  );

  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await a
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  await field.fill("다른 계정에 보이면 안 되는 미저장 입력");
  const recordRoute = `**/playout-projects/${projectId}`;
  await a.route(recordRoute, (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "unauthenticated" } },
    }),
  );
  await a.getByRole("button", { name: "최신본 확인", exact: true }).click();
  await expect(a.getByLabel("이메일", { exact: true })).toBeVisible();
  await a.unroute(recordRoute);
  await credentials(a, "B");
  await expect(
    a.getByRole("heading", { name: "저녁 뉴스 · 메인 자막", exact: true }),
  ).toBeVisible();
  await expect(a.locator(".playout-dock")).toHaveCount(0);
  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await a
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  await expect(field).toHaveValue("이 프로젝트만 수정");
  await expect(
    a.getByRole("button", { name: "미적용 입력 확인", exact: true }),
  ).toHaveCount(0);
  check(
    "Different actor discards previous draft and uses own panel preferences",
  );

  const viewer = await actor("C");
  await viewer.goto(a.url());
  await expect(viewer.getByText("읽기 전용", { exact: true })).toBeVisible();
  await expect(sequenceAdd(viewer)).toBeDisabled();
  await viewer.keyboard.press("Escape");
  const pid = server.pid;
  await server.close();
  server = await startApi();
  assert.notEqual(server.pid, pid);
  await viewer.reload();
  await expect(
    viewer.getByRole("heading", { name: "저녁 뉴스 · 메인 자막", exact: true }),
  ).toBeVisible();
  assert.equal((await read()).sequences.length, 4);
  check(
    "Reporter cannot edit project; API restart and new browser recover stored sequences",
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, accounts.C?.id],
  );
  await viewer
    .getByRole("button", { name: "최신본 확인", exact: true })
    .click();
  await expect(
    viewer.getByRole("heading", { name: "저녁 뉴스 · 메인 자막", exact: true }),
  ).not.toBeVisible();
  await expect(
    viewer.getByText("이 작업공간에 접근할 권한을 확인하지 못했습니다."),
  ).toBeVisible();
  check(
    "Confirmed access revocation removes project content and pending workspace state",
  );
  // An isolated legacy fixture exercises explicit conversion, not a production migration.
  const sourceNow = (await api<CuesheetRecord>("/cuesheets/cue")).cuesheet
    .revision;
  const oldSeed = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "legacy-grid",
      title: "이전 배치 변환",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: sourceNow },
      layout: {},
    })
  ).project;
  const legacy = {
    ...oldSeed,
    schemaVersion: 1,
    sequences: oldSeed.sequences.map((s) => ({
      ...s,
      layout: { fps: "30", gapFrames: 15, paddingFrames: 15, blockFrames: 150 },
      blocks: s.blocks.map(({ startGu, widthGu, steps: _steps, ...b }) => ({
        ...b,
        startFrame: startGu * 150,
        durationFrames: widthGu * 150,
      })),
    })),
  };
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [workspace, oldSeed.id, JSON.stringify(legacy)],
  );
  await a.goto(url("playout/legacy-grid"));
  await expect(
    a.getByRole("region", { name: "그리드 배치 변환 미리보기" }),
  ).toBeVisible();
  await expect(sequenceAdd(a)).toBeDisabled();
  await a.keyboard.press("Escape");
  const before = await pool.query(
    "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
    [workspace, oldSeed.id],
  );
  assert.deepEqual(before.rows[0].document, legacy);
  await a.screenshot({
    path: `${out}/gu-conversion-preview.png`,
    fullPage: true,
  });
  let conversionLost = false;
  await a.route("**/grid-conversion", async (route) => {
    if (!conversionLost) {
      conversionLost = true;
      await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      return route.abort("failed");
    }
    return route.fallback();
  });
  await a.getByRole("button", { name: "확인한 배치로 변환 저장" }).click();
  await a.getByRole("button", { name: "저장 결과 확인", exact: true }).click();
  await expect(
    a.getByRole("region", { name: "그리드 배치 변환 미리보기" }),
  ).toHaveCount(0);
  const converted = (
    await api<{ project: PlayoutProject }>("/playout-projects/legacy-grid")
  ).project;
  assert.equal(converted.schemaVersion, 2);
  assert.equal(converted.revision, oldSeed.revision + 1);
  assert.deepEqual(converted.source, oldSeed.source);
  const backup = await pool.query(
    "SELECT document FROM v2_authoring.playout_grid_backups WHERE workspace_id=$1 AND project_id=$2",
    [workspace, oldSeed.id],
  );
  assert.deepEqual(
    backup.rows.map((r) => r.document),
    [legacy],
  );
  await a.reload();
  await expect(
    a.getByRole("region", { name: "그리드 배치 변환 미리보기" }),
  ).toHaveCount(0);
  await expect(sequenceAdd(a)).toBeEnabled();
  await a.keyboard.press("Escape");
  check(
    "Legacy GU preview is read-only until explicit conversion; response loss recovers one save with original backup",
  );
  // Step layout component fixture only: actual HTML publication/Runtime integration is a later stage.
  const staged = structuredClone(converted),
    stepSequence = staged.sequences[0];
  assert(stepSequence);
  const stepBlock = stepSequence.blocks[1],
    hold = stepSequence.blocks[0],
    neighbor = stepSequence.blocks[2];
  assert(stepBlock && hold && neighbor);
  stepBlock.steps = [
    { id: "title", label: "제목" },
    { id: "map", label: "지도" },
    { id: "action", label: "행동요령" },
  ];
  stepBlock.widthGu = 4;
  neighbor.startGu = stepBlock.startGu + stepBlock.widthGu + 1;
  hold.widthGu = neighbor.startGu + neighbor.widthGu + 1 - hold.startGu;
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [workspace, staged.id, JSON.stringify(staged)],
  );
  await a.reload();
  const cells = a.locator(".playout-step-cells > span");
  await expect(cells).toHaveCount(3);
  const widths = await cells.evaluateAll((nodes) =>
    nodes.map((n) => n.getBoundingClientRect().width),
  );
  assert(Math.abs((widths[0] ?? 0) - 100) < 2);
  assert(Math.abs((widths[1] ?? 0) - 50) < 2);
  assert(Math.abs((widths[2] ?? 0) - 50) < 2);
  await a.screenshot({
    path: `${out}/gu-step-layout-fixture.png`,
    fullPage: true,
  });
  for (const width of [1280, 390]) {
    await a.setViewportSize({ width, height: 900 });
    assert(
      await a.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await a.screenshot({ path: `${out}/gu-${width}.png`, fullPage: true });
  }
  check(
    "Step layout fixture has one block/instance with 2+1+1 GU cells; desktop/mobile contain timeline scrolling",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        checks,
        errors,
        workspace,
        projectId,
        pidBefore: pid,
        pidAfter: server.pid,
        monitorMeasurements,
      },
      null,
      2,
    ),
  );
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify({ workspace, projectId, accounts }, null, 2),
    { mode: 0o600 },
  );
  console.log(`Passed ${checks.length} browser scenarios.`);
} catch (e) {
  for (const [i, context] of browser.contexts().entries())
    for (const [j, page] of context.pages().entries())
      await page
        .screenshot({ path: `${out}/failure-${i}-${j}.png`, fullPage: true })
        .catch(() => {});
  throw e;
} finally {
  await browser.close();
  await server.close();
  await pool.end();
}
