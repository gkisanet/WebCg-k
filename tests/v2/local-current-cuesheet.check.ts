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
import sharp from "sharp";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import {
  toViewport,
  viewportTransform,
} from "../../packages/scene/src/coordinates";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { authoringFixture } from "./fixtures/authoring";
import { verifyCurrentCueItemEditor } from "./local-current-cue-editor.check";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-cue-editor/browser";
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
  workspace = `cue-text-${run}`;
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
  B: ["draft.read", "asset.use", "playout.edit"],
  C: ["draft.read", "asset.use", "cuesheet.edit"],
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
async function graphicPixel(
  page: Page,
  scene: { width: number; height: number },
  position: { x: number; y: number },
) {
  const canvas = page.locator(".cue-work-inspector .playout-preview canvas");
  const size = await canvas.evaluate((node) => {
    const canvas = node as HTMLCanvasElement;
    return { width: canvas.width, height: canvas.height };
  });
  const point = toViewport(
    position,
    viewportTransform(scene, { ...size, left: 0, top: 0, dpr: 1 }),
  );
  return canvas.evaluate((node, point) => {
    const context = (node as HTMLCanvasElement).getContext("2d");
    if (!context) throw Error("2D canvas expected");
    return Array.from(
      context.getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data,
    );
  }, point);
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
  const photoBytes = await sharp({
    create: { width: 320, height: 180, channels: 3, background: "#e79938" },
  })
    .png()
    .toBuffer();
  const blueBytes = await sharp({
    create: { width: 320, height: 180, channels: 3, background: "#3267cf" },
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
    c = await actor("C");
  assert(font.kind === "font");
  if (process.argv.includes("--item-editor-only")) {
    const readOnly = await actor("B");
    await verifyCurrentCueItemEditor({
      a,
      c,
      readOnly,
      api,
      workspace,
      font,
      draft,
      out,
      url,
      check,
      reauthenticate: (page) => credentials(page, "A"),
    });
  } else {
    const open = async (page: Page) => {
      await page.goto(url("cuesheets/cue"));
      await expect(
        page.getByRole("heading", { name: "10월 1일 저녁 뉴스", exact: true }),
      ).toBeVisible();
      const selection = page.getByRole("button", {
        name: "그래픽 앵커 이름",
        exact: true,
      });
      await expect
        .poll(
          async () =>
            (await selection.isEnabled()) ||
            !!(await page
              .getByRole("button", { name: "저장 결과 확인", exact: true })
              .count()),
        )
        .toBe(true);
      if (
        await page
          .getByRole("button", { name: "저장 결과 확인", exact: true })
          .count()
      )
        await page
          .getByRole("button", { name: "저장 결과 확인", exact: true })
          .click();
      await page
        .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
        .click();
      await expect(
        page.getByLabel("방송 문구 제목", { exact: true }),
      ).toBeVisible();
    };
    const headline = (page: Page) =>
      page.getByLabel("방송 문구 제목", { exact: true });
    const roleField = (page: Page) =>
      page.getByLabel("방송 문구 직함", { exact: true });
    const save = async (page: Page) => {
      await page
        .getByRole("button", { name: "항목 저장", exact: true })
        .click();
      await expect(
        page.getByText(
          "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
          { exact: true },
        ),
      ).toBeVisible();
    };
    const read = () => api<CuesheetRecord>("/cuesheets/cue");
    const values = async (itemId = "first") => {
      const record = await read();
      const item = record.items.find((i) => i.id === itemId);
      assert(item && !("kind" in item));
      return item.data.values;
    };
    await open(a);
    await open(c);
    await expect(a.locator('.app-shell[data-layout="work"]')).toBeVisible();
    await expect(
      a.locator(".cue-work-inspector .playout-preview"),
    ).toHaveAttribute("data-status", "ready");
    await expect(
      a.locator('.studio-shell, [data-ui-direction="precision"]'),
    ).toHaveCount(0);
    await expect(roleField(a)).toHaveValue("기본 직함");
    await roleField(a).fill("");
    const photoField = (page: Page) =>
      page.getByRole("region", { name: "방송 사진 현장", exact: true });
    const picker = (page: Page) =>
      page.getByRole("dialog", { name: "현장 방송 사진 선택", exact: true });
    const choose = async (page: Page, name: string) => {
      await photoField(page)
        .getByRole("button", { name: /현장 사진/ })
        .click();
      await picker(page)
        .getByRole("button", { name: new RegExp(name) })
        .click();
      await expect(
        picker(page).getByRole("img", {
          name: "선택한 방송 사진",
          exact: true,
        }),
      ).toBeVisible();
      await picker(page)
        .getByRole("button", { name: "사진 적용", exact: true })
        .click();
    };
    await expect(
      photoField(a).getByText("default-photo.png", { exact: true }),
    ).toBeVisible();
    await photoField(a)
      .getByRole("button", { name: /현장 사진/ })
      .click();
    await picker(a).getByLabel("팀 사진 등록", { exact: true }).setInputFiles({
      name: "replacement-blue.png",
      mimeType: "image/png",
      buffer: blueBytes,
    });
    await expect(
      picker(a).getByRole("img", { name: "선택한 방송 사진", exact: true }),
    ).toBeVisible();
    await picker(a)
      .getByRole("button", { name: "사진 적용", exact: true })
      .click();
    await expect(
      photoField(a).getByText("replacement-blue.png", { exact: true }),
    ).toBeVisible();
    assert.equal(
      (await values())["photo-field"],
      undefined,
      "applying photo only changes the draft",
    );
    await save(a);
    await expect(
      a.locator(".cue-work-inspector .playout-preview"),
    ).toHaveAttribute("data-status", "ready");
    const pixel = await graphicPixel(a, pub.definition.base, {
      x: pub.definition.base.width * 0.2,
      y: pub.definition.base.height * 0.2,
    });
    assert.deepEqual(
      pixel,
      [50, 103, 207, 255],
      "new photo must reach the actual graphic canvas",
    );
    const savedPhoto = (await values())["photo-field"];
    assert(
      savedPhoto &&
        typeof savedPhoto !== "string" &&
        savedPhoto.type === "asset",
    );
    await open(a);
    await expect(
      photoField(a).getByText("replacement-blue.png", { exact: true }),
    ).toBeVisible();
    const savedItem = (await read()).items.find((i) => i.id === "first");
    assert(savedItem && !("kind" in savedItem));
    assert.deepEqual(savedItem.instance.overrides, { "photo-fit": "contain" });
    assert.deepEqual(
      pub.definition.base.elements.find((e) => e.id === "photo"),
      photo,
    );
    await photoField(a)
      .getByRole("button", { name: /현장 사진/ })
      .click();
    await picker(a)
      .getByRole("button", { name: /replacement-blue.png/ })
      .click();
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      await expect(
        picker(a).getByRole("button", { name: "사진 적용", exact: true }),
      ).toBeVisible();
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await a.screenshot({
        path: `${out}/photo-picker-${width}.png`,
        fullPage: true,
      });
    }
    await picker(a).getByRole("button", { name: "취소", exact: true }).click();
    await a.setViewportSize({ width: 1440, height: 1000 });
    check(
      "Photo upload, explicit apply, save and reopen preserve crop/overrides and pinned publication",
    );

    await open(c);
    await choose(a, "default-photo.png");
    await headline(c).fill("사진과 독립적으로 저장한 문구");
    await save(c);
    await save(a);
    assert.equal(
      (await values())["title-field"],
      "사진과 독립적으로 저장한 문구",
    );
    assert.deepEqual((await values())["photo-field"], photo.source);
    check(
      "Photo and text fields merge without overwriting another reporter's work",
    );

    await open(c);
    await choose(a, "replacement-blue.png");
    await photoField(c)
      .getByRole("button", { name: "사진 선택 해제", exact: true })
      .click();
    await save(c);
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByLabel("현장 변경 선택", { exact: true }),
    ).not.toBeChecked();
    await expect(
      a.getByRole("img", { name: "내 사진", exact: true }),
    ).toBeVisible();
    await a.getByLabel("현장 변경 선택", { exact: true }).check();
    await a
      .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    assert.deepEqual((await values())["photo-field"], savedPhoto);
    await photoField(a)
      .getByRole("button", { name: "사진 선택 해제", exact: true })
      .click();
    await save(a);
    await open(a);
    assert.equal((await values())["photo-field"], undefined);
    await expect(
      photoField(a).getByText("default-photo.png", { exact: true }),
    ).toBeVisible();
    check(
      "Same photo conflicts require review; clearing the selection restores the publication default",
    );

    await photoField(a)
      .getByRole("button", { name: /현장 사진/ })
      .click();
    await picker(a)
      .getByLabel("팀 사진 등록", { exact: true })
      .setInputFiles({
        name: "bad.gif",
        mimeType: "image/gif",
        buffer: Buffer.from("bad"),
      });
    await expect(picker(a).getByRole("alert")).toContainText("16MB 이하");
    await picker(a)
      .getByLabel("팀 사진 등록", { exact: true })
      .setInputFiles({
        name: "broken.png",
        mimeType: "image/png",
        buffer: Buffer.from("bad"),
      });
    await expect(picker(a).getByRole("alert")).not.toContainText("16MB 이하");
    await expect(
      picker(a).getByRole("button", { name: "사진 적용", exact: true }),
    ).toBeDisabled();
    await picker(a).getByRole("button", { name: "취소", exact: true }).click();
    assert.equal((await values())["photo-field"], undefined);
    check("Unsupported and corrupt files cannot become a photo selection");

    const uploadRoute = `**/api/v2/workspaces/${workspace}/assets/images?*`;
    const uploadKeys: string[] = [];
    let uploadDropped = false;
    await a.route(uploadRoute, async (route) => {
      uploadKeys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!uploadDropped) {
        uploadDropped = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 201);
        await route.abort("failed");
      } else await route.fallback();
    });
    await photoField(a)
      .getByRole("button", { name: /현장 사진/ })
      .click();
    await picker(a).getByLabel("팀 사진 등록", { exact: true }).setInputFiles({
      name: "lost-response.png",
      mimeType: "image/png",
      buffer: photoBytes,
    });
    await picker(a)
      .getByRole("button", { name: "같은 사진 등록 요청 재시도", exact: true })
      .click();
    await expect(
      picker(a).getByRole("img", { name: "선택한 방송 사진", exact: true }),
    ).toBeVisible();
    assert.equal(uploadKeys.length, 2);
    assert.equal(uploadKeys[0], uploadKeys[1]);
    const registered = await api<{ items: StoredAsset[] }>(
      "/assets?scope=workspace",
    );
    assert.equal(
      registered.items.filter((i) => i.name === "lost-response.png").length,
      1,
    );
    await picker(a).getByRole("button", { name: "취소", exact: true }).click();
    assert.equal((await values())["photo-field"], undefined);
    await a.unroute(uploadRoute);
    check(
      "Lost upload response retries the same key once; cancel leaves the cuesheet unchanged",
    );

    let finishUpload: (() => void) | undefined;
    const holdUpload = new Promise<void>((resolve) => {
      finishUpload = resolve;
    });
    let arrivedUpload: (() => void) | undefined;
    const uploadArrived = new Promise<void>((resolve) => {
      arrivedUpload = resolve;
    });
    let completedUpload: (() => void) | undefined;
    const uploadComplete = new Promise<void>((resolve) => {
      completedUpload = resolve;
    });
    await a.route(uploadRoute, async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      arrivedUpload?.();
      await holdUpload;
      await route.fulfill({ response });
      completedUpload?.();
    });
    await photoField(a)
      .getByRole("button", { name: /현장 사진/ })
      .click();
    await picker(a).getByLabel("팀 사진 등록", { exact: true }).setInputFiles({
      name: "late-photo.png",
      mimeType: "image/png",
      buffer: photoBytes,
    });
    await uploadArrived;
    await picker(a).getByRole("button", { name: "취소", exact: true }).click();
    await a
      .getByRole("button", { name: "그래픽 기자 이름", exact: true })
      .click();
    finishUpload?.();
    await uploadComplete;
    await a.unroute(uploadRoute);
    await expect(
      photoField(a).getByText("default-photo.png", { exact: true }),
    ).toBeVisible();
    await expect(
      a.getByRole("button", { name: "항목 저장", exact: true }),
    ).toBeDisabled();
    assert.equal((await values("second"))["photo-field"], undefined);
    check(
      "A cancelled late upload never attaches to the next selected graphic",
    );
    await open(a);
    await open(c);

    const adjustments = (page: Page) =>
      page.getByRole("dialog", { name: "이번만 편집", exact: true });
    const openAdjust = async (page: Page, node = "현장 사진") => {
      await page
        .getByRole("button", { name: "이번만 편집", exact: true })
        .click();
      await adjustments(page)
        .getByRole("button", { name: `레이어 선택: ${node}`, exact: true })
        .click();
    };
    const applyAdjust = async (page: Page) =>
      adjustments(page)
        .getByRole("button", { name: "이번 항목에 적용", exact: true })
        .click();
    const overrides = async () => {
      const item = (await read()).items.find((i) => i.id === "first");
      assert(item && !("kind" in item));
      return item.instance.overrides;
    };
    await headline(a).fill("보정 전 입력 유지");
    await openAdjust(a);
    await adjustments(a)
      .getByLabel("현장 사진 · 사진 크롭 가로 시작", { exact: true })
      .fill("0.9");
    await expect(
      adjustments(a).getByRole("button", {
        name: "이번 항목에 적용",
        exact: true,
      }),
    ).toBeDisabled();
    await adjustments(a)
      .getByLabel("현장 사진 · 사진 크롭 가로 시작", { exact: true })
      .fill("0.2");
    await adjustments(a)
      .getByLabel("현장 사진 · 사진 크롭 너비", { exact: true })
      .fill("0.6");
    await adjustments(a)
      .getByLabel("현장 사진 · 사진 맞춤", { exact: true })
      .selectOption("stretch");
    await adjustments(a)
      .getByLabel("현장 사진 · 불투명도", { exact: true })
      .fill("0.5");
    await adjustments(a)
      .getByRole("button", { name: "레이어 선택: 방송 제목", exact: true })
      .click();
    await adjustments(a)
      .getByLabel("방송 제목 · 가로 위치", { exact: true })
      .fill("200");
    await adjustments(a)
      .getByLabel("방송 제목 · 글자 크기", { exact: true })
      .fill("56");
    await adjustments(a)
      .getByLabel("방송 제목 · 자간", { exact: true })
      .fill("2.5");
    await adjustments(a)
      .getByLabel("방송 제목 · 글자 색상", { exact: true })
      .fill("#fff");
    await expect(
      adjustments(a).getByRole("button", {
        name: "이번 항목에 적용",
        exact: true,
      }),
    ).toBeDisabled();
    await adjustments(a)
      .getByLabel("방송 제목 · 글자 색상", { exact: true })
      .fill("#ffffff80");
    await adjustments(a)
      .getByLabel("방송 제목 · 줄바꿈", { exact: true })
      .selectOption("none");
    await adjustments(a)
      .getByRole("button", { name: "레이어 선택: 자막 배경", exact: true })
      .click();
    await adjustments(a)
      .getByLabel("자막 배경 · 채움 색상", { exact: true })
      .fill("#cc3344");
    await expect(adjustments(a).locator(".playout-preview")).toHaveAttribute(
      "data-status",
      "ready",
    );
    await applyAdjust(a);
    await expect(headline(a)).toHaveValue("보정 전 입력 유지");
    assert.deepEqual(
      await overrides(),
      { "photo-fit": "contain" },
      "applying the dialog must not save remotely",
    );
    await save(a);
    await open(a);
    assert.equal((await overrides())["title-spacing"], 2.5);
    assert.deepEqual((await overrides())["photo-crop"], {
      x: 0.2,
      y: 0.1,
      width: 0.6,
      height: 0.8,
    });
    await expect(
      a.locator(".cue-work-inspector .playout-preview"),
    ).toHaveAttribute("data-status", "ready");
    const bandPixel = await graphicPixel(a, pub.definition.base, {
      x: pub.definition.base.width * 0.85,
      y: pub.definition.base.height * 0.75,
    });
    assert.deepEqual(bandPixel, [204, 51, 68, 255]);
    check(
      "Exposed properties validate incomplete/crop/color inputs, preserve text, and reach saved runtime pixels",
    );

    await openAdjust(a, "방송 제목");
    await expect(
      adjustments(a).getByLabel("방송 제목 · 자간", { exact: true }),
    ).toHaveValue("2.5");
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      if (width < 1001)
        await adjustments(a)
          .getByRole("button", { name: "속성", exact: true })
          .click();
      await expect(
        adjustments(a).getByLabel("방송 제목 · 글자 크기", { exact: true }),
      ).toBeVisible();
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (width >= 1001)
        await expect(
          adjustments(a).locator(".playout-preview"),
        ).toHaveAttribute("data-status", "ready");
      await a.screenshot({
        path: `${out}/adjustments-${width}.png`,
        fullPage: true,
      });
    }
    await adjustments(a)
      .getByLabel("방송 제목 · 글자 크기", { exact: true })
      .fill("90");
    await adjustments(a)
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await a.setViewportSize({ width: 1440, height: 1000 });
    await openAdjust(a, "방송 제목");
    await expect(
      adjustments(a).getByLabel("방송 제목 · 글자 크기", { exact: true }),
    ).toHaveValue("90");
    await adjustments(a)
      .getByRole("button", { name: "이번 편집 되돌리기", exact: true })
      .click();
    await expect(
      adjustments(a).getByLabel("방송 제목 · 글자 크기", { exact: true }),
    ).toHaveValue("56");
    await adjustments(a)
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    check(
      "Reviewed modal panels work on small screens; closing preserves a draft and undo restores its prior value",
    );

    await open(c);
    await openAdjust(a, "방송 제목");
    await adjustments(a)
      .getByLabel("방송 제목 · 가로 위치", { exact: true })
      .fill("240");
    await applyAdjust(a);
    await openAdjust(c, "방송 제목");
    await adjustments(c)
      .getByLabel("방송 제목 · 글자 크기", { exact: true })
      .fill("60");
    await applyAdjust(c);
    await roleField(c).fill("보정 중 기자 직함");
    await save(c);
    await save(a);
    assert.equal((await overrides())["title-size"], 60);
    assert.equal((await overrides())["title-x"], 240);
    assert.equal((await values())["role-field"], "보정 중 기자 직함");
    check(
      "Different adjustment properties and data fields merge independently",
    );

    await open(c);
    await openAdjust(a, "방송 제목");
    await adjustments(a)
      .getByLabel("방송 제목 · 가로 위치", { exact: true })
      .fill("300");
    await applyAdjust(a);
    await openAdjust(c, "방송 제목");
    await adjustments(c)
      .getByLabel("방송 제목 · 가로 위치", { exact: true })
      .fill("320");
    await applyAdjust(c);
    await save(c);
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByLabel("방송 제목 · 가로 위치 보정 선택", { exact: true }),
    ).not.toBeChecked();
    await expect(a.getByText("서버 보정: 320", { exact: true })).toBeVisible();
    await a
      .getByLabel("방송 제목 · 가로 위치 보정 선택", { exact: true })
      .check();
    await a
      .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    assert.equal((await overrides())["title-x"], 300);
    check(
      "Same adjustment conflicts show baseline/server/local values and require explicit selection",
    );

    await open(c);
    await openAdjust(a);
    await adjustments(a)
      .getByRole("button", { name: "허용된 보정 초기화", exact: true })
      .click();
    await applyAdjust(a);
    await openAdjust(c, "방송 제목");
    await adjustments(c)
      .getByLabel("방송 제목 · 세로 위치", { exact: true })
      .fill("730");
    await applyAdjust(c);
    await save(c);
    await save(a);
    assert.deepEqual(
      await overrides(),
      { "title-y": 730 },
      "reset must not remove newly added remote adjustments",
    );
    assert.equal((await values())["title-field"], "보정 전 입력 유지");
    await openAdjust(a, "방송 제목");
    await adjustments(a)
      .getByRole("button", {
        name: "방송 제목 · 세로 위치 초기화",
        exact: true,
      })
      .click();
    await expect(
      adjustments(a).getByLabel("방송 제목 · 세로 위치", { exact: true }),
    ).toHaveValue("720");
    await applyAdjust(a);
    await save(a);
    assert.deepEqual(await overrides(), {});
    const otherItem = (await read()).items.find((i) => i.id === "second");
    assert(otherItem && !("kind" in otherItem));
    assert.deepEqual(otherItem.instance.overrides, {});
    check(
      "Per-property/all reset restores defaults and preserves content, other items and concurrent new adjustments",
    );
    await open(a);
    await open(c);

    await roleField(a).fill("");
    await headline(a).fill("새 화면에서 수정한 문구");
    await a
      .getByRole("button", { name: "그래픽 기자 이름", exact: true })
      .click();
    await headline(a).fill("두 번째 항목 초안");
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("새 화면에서 수정한 문구");
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    await a
      .getByRole("dialog", { name: "작업 설정" })
      .getByLabel("선택 항목 상세 표시")
      .uncheck();
    await a
      .getByRole("dialog", { name: "작업 설정" })
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("새 화면에서 수정한 문구");
    await save(a);
    await a
      .getByRole("button", { name: "그래픽 기자 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("두 번째 항목 초안");
    await save(a);
    await open(a);
    await expect(headline(a)).toHaveValue("새 화면에서 수정한 문구");
    assert.equal((await values())["role-field"], "");
    assert.equal((await values("second"))["title-field"], "두 번째 항목 초안");
    check(
      "Shared current tree/settings/preview preserve separate item drafts; save and reopen use real API",
    );

    await open(c);
    await headline(a).fill("기자 A 문구");
    await roleField(c).fill("기자 C 직함");
    await save(c);
    await save(a);
    assert.equal((await values())["title-field"], "기자 A 문구");
    assert.equal((await values())["role-field"], "기자 C 직함");
    check(
      "Concurrent edits to separate fields on the same graphic both survive",
    );

    await open(c);
    await headline(a).fill("충돌 후 선택 문구");
    await headline(c).fill("서버에 먼저 저장한 문구");
    await save(c);
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await expect(
      a.getByRole("button", { name: "최신본 비교", exact: true }),
    ).toBeVisible();
    await expect(headline(a)).toHaveValue("충돌 후 선택 문구");
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByLabel("제목 변경 선택", { exact: true }),
    ).not.toBeChecked();
    await expect(
      a.getByText("서버 입력: 서버에 먼저 저장한 문구", { exact: true }),
    ).toBeVisible();
    await a.getByLabel("제목 변경 선택", { exact: true }).check();
    await headline(c).fill("검토 중 다시 저장한 문구");
    await save(c);
    await a
      .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
      .click();
    await expect(
      a.getByRole("button", { name: "최신본 비교", exact: true }),
    ).toBeVisible();
    assert.equal((await values())["title-field"], "검토 중 다시 저장한 문구");
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await a.getByLabel("제목 변경 선택", { exact: true }).check();
    await a
      .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    assert.equal((await values())["title-field"], "충돌 후 선택 문구");
    assert.equal((await values())["role-field"], "기자 C 직함");
    check(
      "Same-field conflict requires selection; another change during review is rejected again",
    );

    let dropped = false;
    const itemRoute = `**/api/v2/workspaces/${workspace}/cuesheets/cue/items`;
    await a.route(itemRoute, async (route) => {
      if (!dropped && route.request().method() === "PUT") {
        dropped = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 200);
        await route.abort("failed");
      } else await route.fallback();
    });
    await headline(a).fill("응답 유실 문구");
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await expect(
      a.getByRole("button", { name: "저장 결과 확인", exact: true }),
    ).toBeVisible();
    const committedRevision = (await read()).cuesheet.revision;
    await a
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    assert.equal((await read()).cuesheet.revision, committedRevision);
    await a.unroute(itemRoute);
    check(
      "Lost response resolves the committed request without duplicate save",
    );

    let denied = false;
    const keys: string[] = [];
    await a.route(itemRoute, async (route) => {
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!denied) {
        denied = true;
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      } else await route.fallback();
    });
    await headline(a).fill("재로그인 후 보존 문구");
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await expect(
      a.getByLabel("방송 문구 제목", { exact: true }),
    ).not.toBeVisible();
    await credentials(a, "A");
    await expect(headline(a)).toHaveValue("재로그인 후 보존 문구");
    await a
      .getByRole("button", { name: "동일 요청 재시도", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    await a.unroute(itemRoute);
    check(
      "401 hides drafts; same-account login restores the exact pending request",
    );

    await headline(a).fill("구조 변경 전 초안");
    const before = await read();
    const swapped = [...before.items];
    const secondItem = swapped[3],
      firstItem = swapped[2];
    assert(secondItem && firstItem);
    [swapped[2], swapped[3]] = [secondItem, firstItem];
    await api("/cuesheets/cue", "PUT", {
      expectedRevision: before.cuesheet.revision,
      title: before.cuesheet.title,
      airDate: before.cuesheet.airDate,
      items: swapped,
    });
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByText("항목 구조 또는 게시본이 바뀌었습니다.", { exact: false }),
    ).toBeVisible();
    await expect(
      a.getByLabel("제목 변경 선택", { exact: true }),
    ).toBeDisabled();
    await a
      .getByRole("button", { name: "이 항목은 서버 입력 사용", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("재로그인 후 보존 문구");
    check(
      "Structural changes block reapplication instead of silently restoring old order",
    );

    await headline(a).fill("메뉴 이동 보호");
    a.removeAllListeners("dialog");
    a.once("dialog", (d) => void d.dismiss());
    await a
      .getByRole("button", { name: "전체 메뉴 열기", exact: true })
      .click();
    await a.getByRole("link", { name: "대시보드", exact: true }).click();
    await expect(a).toHaveURL(/cuesheets\/cue/);
    await a.keyboard.press("Escape");
    await expect(headline(a)).toHaveValue("메뉴 이동 보호");
    a.on("dialog", (d) => void d.accept());
    await a.getByRole("button", { name: "입력 취소", exact: true }).click();
    for (const width of [1920, 1280, 960, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      if (width <= 1000)
        await a.getByRole("button", { name: "상세", exact: true }).click();
      await expect(headline(a)).toBeVisible();
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `overflow ${width}`,
      );
      if (width >= 1001) {
        const divider = await a
          .getByRole("separator", { name: "상세 패널 너비", exact: true })
          .boundingBox();
        assert(
          divider && divider.width <= 12,
          "panel divider must not occupy a content column",
        );
      }
      await a.screenshot({
        path: `${out}/workspace-${width}.png`,
        fullPage: true,
      });
    }
    check(
      "Menu navigation protects drafts; shared workspace works at 1920/1280/960/390px",
    );

    await a.setViewportSize({ width: 1440, height: 1000 });
    const creationDialog = (page: Page) =>
      page.getByRole("dialog", { name: "새 섹션", exact: true });
    const createSection = async (page: Page, title: string) => {
      await page
        .getByRole("button", { name: "섹션 추가", exact: true })
        .click();
      await creationDialog(page)
        .getByLabel("섹션 이름", { exact: true })
        .fill(title);
      await creationDialog(page)
        .getByRole("button", { name: "섹션 만들기", exact: true })
        .click();
    };
    const sectionNotice = (page: Page) =>
      page.getByText(
        "섹션을 저장했습니다. 그래픽 입력과 송출 프로젝트 고정본은 유지됩니다.",
        { exact: true },
      );
    const selectSection = async (page: Page, title: string) => {
      await page
        .getByRole("button", { name: `섹션 ${title}`, exact: true })
        .click();
      await expect(page.getByLabel("섹션 이름", { exact: true })).toBeVisible();
    };
    const renameSection = async (page: Page, title: string) => {
      await page.getByLabel("섹션 이름", { exact: true }).fill(title);
      await page
        .getByRole("button", { name: "섹션 이름 저장", exact: true })
        .click();
    };
    const initialSections = await api<CuesheetRecord>("/cuesheets", "POST", {
      id: "empty",
      title: "빈 큐시트 검증",
      airDate: null,
    });
    assert.equal(initialSections.items.length, 1);
    assert.equal(initialSections.items[0]?.title, "기본 섹션");
    await a.goto(url("cuesheets/empty"));
    await expect(
      a.getByRole("button", { name: "섹션 기본 섹션", exact: true }),
    ).toBeVisible();
    await a.getByRole("button", { name: "섹션 추가", exact: true }).click();
    await creationDialog(a)
      .getByLabel("섹션 이름", { exact: true })
      .fill("   ");
    await expect(
      creationDialog(a).getByRole("button", {
        name: "섹션 만들기",
        exact: true,
      }),
    ).toBeDisabled();
    await creationDialog(a)
      .getByLabel("섹션 이름", { exact: true })
      .fill("첫 꼭지");
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      await expect(
        creationDialog(a).getByRole("button", {
          name: "섹션 만들기",
          exact: true,
        }),
      ).toBeVisible();
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await a.screenshot({
        path: `${out}/section-create-${width}.png`,
        fullPage: true,
      });
    }
    await creationDialog(a)
      .getByRole("button", { name: "섹션 만들기", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    await expect(a.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "첫 꼭지",
    );
    await a.setViewportSize({ width: 1440, height: 1000 });
    await a.reload();
    await expect(a.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "첫 꼭지",
    );
    await renameSection(a, "첫 꼭지 이름 수정");
    await expect(sectionNotice(a)).toBeVisible();
    await a.reload();
    await expect(a.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "첫 꼭지 이름 수정",
    );
    check(
      "New cuesheet keeps its automatic default section, adds named sections, rejects blank names, and reopens saved names on desktop/mobile",
    );

    await open(a);
    await roleField(a).fill("섹션 추가 중 보존한 초안");
    await createSection(a, "추가 꼭지");
    await expect(sectionNotice(a)).toBeVisible();
    const added = (await read()).items.at(-1);
    assert(added && "kind" in added && added.title === "추가 꼭지");
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(roleField(a)).toHaveValue("섹션 추가 중 보존한 초안");
    await save(a);
    assert.equal((await values())["role-field"], "섹션 추가 중 보존한 초안");
    await selectSection(a, "추가 꼭지");
    await a
      .getByLabel("섹션 이름", { exact: true })
      .fill("선택 이동 후 보존한 이름");
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await selectSection(a, "추가 꼭지");
    await expect(a.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "선택 이동 후 보존한 이름",
    );
    await a
      .getByRole("button", { name: "섹션 이름 저장", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    check(
      "Own section creation preserves and safely saves graphic drafts; section name drafts survive selection changes",
    );

    await open(c);
    await selectSection(a, "선택 이동 후 보존한 이름");
    await a
      .getByLabel("섹션 이름", { exact: true })
      .fill("동시 문구 보존 이름");
    await roleField(c).fill("다른 기자의 최신 직함");
    await save(c);
    await a
      .getByRole("button", { name: "섹션 이름 저장", exact: true })
      .click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByRole("region", { name: "섹션 변경 비교", exact: true }),
    ).toBeVisible();
    await a
      .getByRole("button", { name: "최신본에 섹션 변경만 저장", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    assert.equal((await values())["role-field"], "다른 기자의 최신 직함");
    await open(c);
    await selectSection(c, "동시 문구 보존 이름");
    await a.getByLabel("섹션 이름", { exact: true }).fill("내 최종 섹션 이름");
    await renameSection(c, "서버 섹션 이름");
    await expect(sectionNotice(c)).toBeVisible();
    await a
      .getByRole("button", { name: "섹션 이름 저장", exact: true })
      .click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByText("최신본: 서버 섹션 이름", { exact: true }),
    ).toBeVisible();
    await renameSection(c, "검토 중 다시 수정한 이름");
    await expect(sectionNotice(c)).toBeVisible();
    await a
      .getByRole("button", { name: "최신본에 섹션 변경만 저장", exact: true })
      .click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByText("최신본: 검토 중 다시 수정한 이름", { exact: true }),
    ).toBeVisible();
    await a
      .getByRole("button", { name: "최신본에 섹션 변경만 저장", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    check(
      "Section conflicts reapply only the section intent onto reviewed data and reject another edit during review",
    );

    const sectionRoute = `**/api/v2/workspaces/${workspace}/cuesheets/cue`;
    let lostSection = false;
    await a.route(sectionRoute, async (route) => {
      if (!lostSection && route.request().method() === "PUT") {
        lostSection = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 200);
        await route.abort("failed");
      } else await route.fallback();
    });
    await createSection(a, "응답 유실 섹션");
    await creationDialog(a)
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    assert.equal(
      (await read()).items.filter((i) => i.title === "응답 유실 섹션").length,
      1,
    );
    await a.unroute(sectionRoute);
    check(
      "Lost section-create response recovers one committed section without duplication",
    );

    await a.context().tracing.start({ screenshots: true, snapshots: true });
    const sectionKeys: string[] = [];
    let section401 = false;
    await a.route(sectionRoute, async (route) => {
      if (route.request().method() !== "PUT") {
        await route.fallback();
        return;
      }
      sectionKeys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!section401) {
        section401 = true;
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      } else await route.fallback();
    });
    await createSection(a, "재인증 섹션");
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await expect(creationDialog(a)).not.toBeVisible();
    await credentials(a, "A");
    await expect(
      creationDialog(a).getByLabel("섹션 이름", { exact: true }),
    ).toHaveValue("재인증 섹션");
    await creationDialog(a)
      .getByRole("button", { name: "동일 요청 재시도", exact: true })
      .click();
    await expect(sectionNotice(a)).toBeVisible();
    assert.equal(sectionKeys.length, 2);
    assert.equal(sectionKeys[0], sectionKeys[1]);
    assert.equal(
      (await read()).items.filter((i) => i.title === "재인증 섹션").length,
      1,
    );
    await a.unroute(sectionRoute);
    check(
      "Section modal hides on 401 and restores the identical request after same-account login",
    );

    await selectSection(a, "내 최종 섹션 이름");
    await a
      .getByLabel("섹션 이름", { exact: true })
      .fill("삭제된 섹션의 내 초안");
    const beforeRemoval = await read();
    await api("/cuesheets/cue", "PUT", {
      expectedRevision: beforeRemoval.cuesheet.revision,
      title: beforeRemoval.cuesheet.title,
      airDate: beforeRemoval.cuesheet.airDate,
      items: beforeRemoval.items.filter((i) => i.id !== added.id),
    });
    await a
      .getByRole("button", { name: "섹션 이름 저장", exact: true })
      .click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(
      a.getByRole("button", { name: "최신본에 섹션 변경만 저장", exact: true }),
    ).toBeDisabled();
    await expect(a.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "삭제된 섹션의 내 초안",
    );
    await a
      .getByRole("button", {
        name: "섹션 변경 버리고 최신본 사용",
        exact: true,
      })
      .click();
    assert(!(await read()).items.some((i) => i.id === added.id));
    check(
      "A deleted section cannot be resurrected by an old rename; its unsaved name remains reviewable",
    );
    await open(a);
    await open(c);

    const library = (page: Page) =>
      page.getByRole("region", { name: "그래픽 라이브러리", exact: true });
    const insertDialog = (page: Page) =>
      page.getByRole("dialog", { name: "그래픽 담기", exact: true });
    const beginInsert = async (page: Page, title: string) => {
      await library(page)
        .getByRole("button", {
          name: `${pub.metadata.title} 미리보기·담기`,
          exact: true,
        })
        .click();
      await insertDialog(page)
        .getByLabel("큐시트 항목 이름", { exact: true })
        .fill(title);
      await expect(
        insertDialog(page).getByRole("button", {
          name: "섹션에 담기",
          exact: true,
        }),
      ).toBeEnabled();
    };
    const finishInsert = async (page: Page) => {
      await insertDialog(page)
        .getByRole("button", { name: "섹션에 담기", exact: true })
        .click();
      await expect(insertDialog(page)).not.toBeVisible();
    };
    await headline(a).fill("담기 전 미저장 문구");
    await beginInsert(a, "긴급 그래픽");
    await expect(
      insertDialog(a).getByRole("img", {
        name: "담을 그래픽 미리보기",
        exact: true,
      }),
    ).toBeVisible();
    const beforeInsert = await read();
    // Publish again while the user is reviewing r1. The selected revision remains r1.
    const source = await api<{ draft: typeof draft }>(`/drafts/${draft.id}`);
    const r2 = (
      await api<{ publication: GraphicPublication }>(
        `/drafts/${draft.id}/publish`,
        "POST",
        { expectedRevision: source.draft.revision },
      )
    ).publication;
    assert.equal(r2.definition.revision, 2);
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await expect
        .poll(() =>
          insertDialog(a).evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        )
        .toBe(true);
      const dialogBox = await insertDialog(a).boundingBox();
      const insertButtonBox = await insertDialog(a)
        .getByRole("button", { name: "섹션에 담기", exact: true })
        .boundingBox();
      assert(
        dialogBox &&
          insertButtonBox &&
          insertButtonBox.x >= dialogBox.x &&
          insertButtonBox.x + insertButtonBox.width <=
            dialogBox.x + dialogBox.width,
      );
      await a.screenshot({
        path: `${out}/library-insert-${width}.png`,
        fullPage: true,
      });
    }
    await a.setViewportSize({ width: 1440, height: 1000 });
    await finishInsert(a);
    const afterInsert = await read();
    const inserted = afterInsert.items.find((i) => i.title === "긴급 그래픽");
    assert(inserted && !("kind" in inserted));
    assert.equal(inserted.instance.definitionRef.revision, 1);
    assert.equal(inserted.parentId, null);
    assert.deepEqual(inserted.data.values, {});
    assert.deepEqual(
      afterInsert.items.filter((i) => i.id !== inserted.id),
      beforeInsert.items,
    );
    const following =
      afterInsert.items[
        afterInsert.items.findIndex((i) => i.id === inserted.id) + 1
      ];
    assert(following && "kind" in following && following.kind === "section");
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("담기 전 미저장 문구");
    await save(a);
    await headline(a).fill("재로그인 후 보존 문구");
    await save(a);
    await a
      .getByRole("button", { name: "그래픽 긴급 그래픽", exact: true })
      .click();
    await headline(a).fill("추가한 그래픽의 방송 문구");
    await save(a);
    await open(a);
    await a
      .getByRole("button", { name: "그래픽 긴급 그래픽", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("추가한 그래픽의 방송 문구");
    check(
      "Library inserts a fixed reviewed revision at section end, retains parent trees and local drafts, and reopens saved inputs after newer publication",
    );

    await open(c);
    await beginInsert(a, "충돌 후 담기");
    await roleField(c).fill("동료의 동시 직함");
    await save(c);
    await insertDialog(a)
      .getByRole("button", { name: "섹션에 담기", exact: true })
      .click();
    await insertDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await expect(
      insertDialog(a).getByRole("region", {
        name: "그래픽 담기 비교",
        exact: true,
      }),
    ).toBeVisible();
    // Another change while reviewing must produce another real 409.
    await roleField(c).fill("검토 중 다시 바뀐 직함");
    await save(c);
    await insertDialog(a)
      .getByRole("button", { name: "최신본에 새 그래픽만 담기", exact: true })
      .click();
    await insertDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await insertDialog(a)
      .getByRole("button", { name: "최신본에 새 그래픽만 담기", exact: true })
      .click();
    await expect(insertDialog(a)).not.toBeVisible();
    const afterConflict = await read();
    assert.equal((await values())["role-field"], "검토 중 다시 바뀐 직함");
    assert.equal(
      afterConflict.items.filter((i) => i.title === "충돌 후 담기").length,
      1,
    );
    check(
      "Insertion conflicts preserve concurrent fields and require a fresh review if the source changes again",
    );

    let lostInsert = false;
    await a.route(sectionRoute, async (route) => {
      if (!lostInsert && route.request().method() === "PUT") {
        lostInsert = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 200);
        await route.abort("failed");
      } else await route.fallback();
    });
    await beginInsert(a, "응답 유실 그래픽");
    await insertDialog(a)
      .getByRole("button", { name: "섹션에 담기", exact: true })
      .click();
    await expect(
      insertDialog(a).getByRole("button", { name: "취소", exact: true }),
    ).toBeDisabled();
    await insertDialog(a)
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
    await expect(insertDialog(a)).not.toBeVisible();
    assert.equal(
      (await read()).items.filter((i) => i.title === "응답 유실 그래픽").length,
      1,
    );
    await a.unroute(sectionRoute);
    check(
      "Lost insertion response recovers the committed item once and locks cancellation until resolved",
    );

    let insert401 = false;
    const insertKeys: string[] = [];
    await a.route(sectionRoute, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      insertKeys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!insert401) {
        insert401 = true;
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      } else await route.fallback();
    });
    await beginInsert(a, "재인증 그래픽");
    await insertDialog(a)
      .getByRole("button", { name: "섹션에 담기", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await expect(insertDialog(a)).not.toBeVisible();
    await credentials(a, "A");
    await expect(
      insertDialog(a).getByLabel("큐시트 항목 이름", { exact: true }),
    ).toHaveValue("재인증 그래픽");
    await insertDialog(a)
      .getByRole("button", { name: "동일 요청 재시도", exact: true })
      .click();
    await expect(insertDialog(a)).not.toBeVisible();
    assert.equal(insertKeys.length, 2);
    assert.equal(insertKeys[0], insertKeys[1]);
    assert.equal(
      (await read()).items.filter((i) => i.title === "재인증 그래픽").length,
      1,
    );
    await a.unroute(sectionRoute);
    check(
      "Insertion dialog hides on 401 and resumes the identical frozen request after same-account login",
    );

    await selectSection(a, "응답 유실 섹션");
    await beginInsert(a, "삭제된 섹션에 넣으면 안 됨");
    const removing = await read();
    const target = removing.items.find((i) => i.title === "응답 유실 섹션");
    assert(target);
    await api("/cuesheets/cue", "PUT", {
      expectedRevision: removing.cuesheet.revision,
      title: removing.cuesheet.title,
      airDate: removing.cuesheet.airDate,
      items: removing.items.filter((i) => i.id !== target.id),
    });
    await insertDialog(a)
      .getByRole("button", { name: "섹션에 담기", exact: true })
      .click();
    await insertDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await expect(
      insertDialog(a).getByRole("button", {
        name: "최신본에 새 그래픽만 담기",
        exact: true,
      }),
    ).toBeDisabled();
    await insertDialog(a)
      .getByRole("button", { name: "취소", exact: true })
      .click();
    assert(
      !(await read()).items.some(
        (i) => i.title === "삭제된 섹션에 넣으면 안 됨",
      ),
    );
    check(
      "Deleted insertion target cannot fall back to another section or resurrect the deleted section",
    );

    await open(a);
    const exactPubRoute = `**/api/v2/workspaces/${workspace}/publications/${pub.definition.id}/revisions/2`;
    let releasePublication: (() => void) | undefined;
    let requestedPublication: (() => void) | undefined;
    const publicationRequested = new Promise<void>((resolve) => {
      requestedPublication = resolve;
    });
    const publicationGate = new Promise<void>((resolve) => {
      releasePublication = resolve;
    });
    let completedPublication: (() => void) | undefined;
    const publicationComplete = new Promise<void>((resolve) => {
      completedPublication = resolve;
    });
    await a.route(exactPubRoute, async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      requestedPublication?.();
      await publicationGate;
      await route.fulfill({ response });
      completedPublication?.();
    });
    await library(a)
      .getByRole("button", {
        name: `${pub.metadata.title} 미리보기·담기`,
        exact: true,
      })
      .click();
    await publicationRequested;
    await expect(
      insertDialog(a).getByRole("button", { name: "섹션에 담기", exact: true }),
    ).toBeDisabled();
    const beforeCancel = (await read()).items.length;
    await insertDialog(a)
      .getByRole("button", { name: "취소", exact: true })
      .click();
    await selectSection(a, "재인증 섹션");
    releasePublication?.();
    await publicationComplete;
    await a.unroute(exactPubRoute);
    assert.equal((await read()).items.length, beforeCancel);
    await expect(insertDialog(a)).not.toBeVisible();
    check(
      "Late exact-publication loading cannot insert into a newly selected section after cancellation",
    );

    const listRoute = `**/api/v2/workspaces/${workspace}/publications?**`;
    await a.route(listRoute, (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unavailable" } }),
      }),
    );
    await library(a)
      .getByRole("button", { name: "게시본 새로고침", exact: true })
      .click();
    await expect(
      library(a).getByRole("button", { name: "목록 다시 확인", exact: true }),
    ).toBeVisible();
    await a.unroute(listRoute);
    await library(a)
      .getByRole("button", { name: "목록 다시 확인", exact: true })
      .click();
    await expect(library(a).locator("article")).toHaveCount(1);
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    const panelSettings = a.getByRole("dialog", { name: "작업 설정" });
    await panelSettings.getByLabel("그래픽 라이브러리 표시").uncheck();
    await panelSettings
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await expect(library(a)).not.toBeVisible();
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    await panelSettings.getByLabel("그래픽 라이브러리 표시").check();
    await panelSettings
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await expect(library(a)).toBeVisible();
    check(
      "Library errors are retryable and workspace settings independently hide or restore its panel",
    );

    // Actual server pagination/search, with a dozen additional published fixtures.
    for (let index = 0; index < 12; index++) {
      const copy = structuredClone(draft);
      copy.id = `library-draft-${index}`;
      copy.graphicId = `library-graphic-${String(index).padStart(2, "0")}`;
      copy.metadata.title = `라이브러리 검증 ${index}`;
      await api("/drafts", "POST", { draft: copy });
      await api(`/drafts/${copy.id}/publish`, "POST", { expectedRevision: 1 });
    }
    await library(a)
      .getByRole("button", { name: "게시본 새로고침", exact: true })
      .click();
    const libraryTitles: string[] = [];
    for (const [pageIndex, expectedCount] of [12, 1].entries()) {
      await expect(
        library(a).getByText(`${pageIndex + 1}/2쪽 · 13개`, { exact: true }),
      ).toBeVisible();
      await expect(library(a).locator("article")).toHaveCount(expectedCount);
      libraryTitles.push(
        ...(await library(a).locator("article strong").allTextContents()),
      );
      if (pageIndex < 1)
        await library(a)
          .getByRole("button", { name: "다음", exact: true })
          .click();
    }
    assert.deepEqual(
      libraryTitles.sort(),
      [
        pub.metadata.title,
        ...Array.from({ length: 12 }, (_, index) => `라이브러리 검증 ${index}`),
      ].sort(),
    );
    await expect(
      library(a).getByRole("button", { name: "다음", exact: true }),
    ).toBeDisabled();
    await library(a).getByRole("button", { name: "이전", exact: true }).click();
    await expect(
      library(a).getByText("1/2쪽 · 13개", { exact: true }),
    ).toBeVisible();
    await expect(library(a).locator("article")).toHaveCount(12);
    await library(a).getByLabel("큐시트 그래픽 검색").fill("없는 그래픽 검색");
    await library(a)
      .getByRole("button", { name: "그래픽 검색", exact: true })
      .click();
    await expect(
      library(a).getByText("검색 결과가 없습니다.", {
        exact: true,
      }),
    ).toBeVisible();
    await library(a).getByLabel("큐시트 그래픽 검색").fill(pub.metadata.title);
    await library(a)
      .getByRole("button", { name: "그래픽 검색", exact: true })
      .click();
    await expect(library(a).locator("article")).toHaveCount(1);
    for (const width of [1280, 960, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      if (width <= 1000)
        await a
          .getByRole("button", { name: "라이브러리", exact: true })
          .click();
      await expect(library(a)).toBeVisible();
      assert(
        await a.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await a.screenshot({
        path: `${out}/library-panel-${width}.png`,
        fullPage: true,
      });
    }
    await a.setViewportSize({ width: 1440, height: 1000 });
    check(
      "Published library paginates/searches real server data, shows empty results, and switches panels on compact screens",
    );
    await open(a);
    await open(c);

    await api("/cuesheets", "POST", {
      id: "structure",
      title: "배치 검증 뉴스",
      airDate: null,
    });
    const moveGraphic = (
      id: string,
      title: string,
      parentId: string | null = null,
    ) => ({ ...newUsage("structure", workspace, pub, id, title), parentId });
    const moveInitial = [
      newSection("structure", workspace, "move-s1", "첫 꼭지"),
      moveGraphic("move-p", "유지 그래픽"),
      moveGraphic("move-a", "자식 A", "move-p"),
      moveGraphic("move-b", "자식 B", "move-p"),
      moveGraphic("move-q", "독립 그래픽"),
      newSection("structure", workspace, "move-s2", "두 번째 꼭지"),
      moveGraphic("move-r", "다른 꼭지 그래픽"),
    ];
    const readMove = () => api<CuesheetRecord>("/cuesheets/structure");
    const resetMove = async () => {
      const current = await readMove();
      await api("/cuesheets/structure", "PUT", {
        expectedRevision: current.cuesheet.revision,
        title: current.cuesheet.title,
        airDate: null,
        items: moveInitial,
      });
    };
    const openMove = async (page: Page, title = "유지 그래픽") => {
      await page.goto(url("cuesheets/structure"));
      await page
        .getByRole("button", { name: `그래픽 ${title}`, exact: true })
        .click();
      await expect(headline(page)).toBeVisible();
    };
    const moveDialog = (page: Page) =>
      page.getByRole("dialog", { name: "배치 변경 확인", exact: true });
    const confirmMove = async (page: Page) => {
      await moveDialog(page)
        .getByRole("button", { name: "배치 저장", exact: true })
        .click();
      await expect(moveDialog(page)).not.toBeVisible();
      await expect(
        page.getByText(
          "배치를 저장했습니다. 미저장 입력과 송출 프로젝트 고정본은 유지됩니다.",
          { exact: true },
        ),
      ).toBeVisible();
    };
    await resetMove();
    const initialMove = await readMove();
    const moveProject = (
      await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
        id: "structure-pinned",
        title: "구조 고정본",
        outlet: "1TV",
        cuesheet: {
          id: "structure",
          expectedRevision: initialMove.cuesheet.revision,
        },
        layout: {},
      })
    ).project;
    const pinnedMove = JSON.stringify(moveProject.source);
    await openMove(a);
    await a
      .getByRole("button", { name: "선택 항목 아래로", exact: true })
      .click();
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 1000 });
      await expect
        .poll(() =>
          moveDialog(a).evaluate((e) => e.scrollWidth <= e.clientWidth),
        )
        .toBe(true);
      await a.screenshot({
        path: `${out}/structure-dialog-${width}.png`,
        fullPage: true,
      });
    }
    await moveDialog(a)
      .getByRole("button", { name: "취소", exact: true })
      .click();
    assert.deepEqual(await readMove(), initialMove);
    await a.setViewportSize({ width: 1440, height: 1000 });
    await a
      .getByRole("button", { name: "선택 항목 아래로", exact: true })
      .click();
    await confirmMove(a);
    const moved = await readMove();
    assert.deepEqual(
      moved.items.map((i) => i.id),
      ["move-s1", "move-q", "move-p", "move-a", "move-b", "move-s2", "move-r"],
    );
    assert.deepEqual(
      new Map(moved.items.map((i) => [i.id, i])),
      new Map(initialMove.items.map((i) => [i.id, i])),
    );
    await selectSection(a, "두 번째 꼭지");
    await a
      .getByRole("button", { name: "선택 항목 위로", exact: true })
      .click();
    await confirmMove(a);
    assert.deepEqual(
      (await readMove()).items.map((i) => i.id),
      ["move-s2", "move-r", "move-s1", "move-q", "move-p", "move-a", "move-b"],
    );
    await openMove(a);
    check(
      "Moves carry complete graphic branches and section contents; preview cancel is read-only and saved order reopens on desktop/mobile",
    );

    await resetMove();
    await openMove(a, "자식 A");
    await headline(a).fill("이동 중 보존 문구");
    await a
      .getByRole("button", { name: "선택 그래픽 내어쓰기", exact: true })
      .click();
    await confirmMove(a);
    await expect(headline(a)).toHaveValue("이동 중 보존 문구");
    await save(a);
    assert.equal(
      (await readMove()).items.find((i) => i.id === "move-a")?.parentId,
      null,
    );
    const rowA = a.locator('[data-cue-id="move-a"]');
    await rowA.focus();
    await rowA.press("Tab");
    await expect(moveDialog(a)).toBeVisible();
    await confirmMove(a);
    assert.equal(
      (await readMove()).items.find((i) => i.id === "move-a")?.parentId,
      "move-p",
    );
    await rowA.focus();
    await rowA.press("Alt+ArrowUp");
    await confirmMove(a);
    assert.deepEqual(
      (await readMove()).items.slice(1, 4).map((i) => i.id),
      ["move-p", "move-a", "move-b"],
    );
    await rowA.focus();
    await rowA.press("Shift+Tab");
    await confirmMove(a);
    assert.equal(
      (await readMove()).items.find((i) => i.id === "move-a")?.parentId,
      null,
    );
    check(
      "Toolbar and keyboard outdent/indent/sibling moves preserve editable unsaved input and save with updated context tokens",
    );

    await resetMove();
    await openMove(a);
    await a
      .locator('[data-cue-move="move-p"]')
      .dragTo(a.locator('[data-cue-id="move-s2"]'));
    await confirmMove(a);
    assert.deepEqual(
      (await readMove()).items.map((i) => i.id),
      ["move-s1", "move-q", "move-s2", "move-r", "move-p", "move-a", "move-b"],
    );
    await a.getByLabel("이동할 섹션", { exact: true }).selectOption("move-s1");
    await a.getByRole("button", { name: "섹션으로 이동", exact: true }).click();
    await confirmMove(a);
    assert.deepEqual(
      (await readMove()).items.map((i) => i.id),
      ["move-s1", "move-q", "move-p", "move-a", "move-b", "move-s2", "move-r"],
    );
    const beforeCycle = await readMove();
    await a
      .locator('[data-cue-move="move-p"]')
      .dragTo(a.locator('[data-cue-id="move-a"]'));
    await expect(moveDialog(a)).not.toBeVisible();
    assert.deepEqual(await readMove(), beforeCycle);
    check(
      "Dragging and explicit section selection move full branches across sections; dropping into a descendant is rejected",
    );

    await resetMove();
    await openMove(a, "자식 A");
    await openMove(c, "자식 A");
    await headline(a).fill("구조 변경 후 내 초안");
    await a
      .getByRole("button", { name: "선택 그래픽 내어쓰기", exact: true })
      .click();
    await headline(c).fill("동료의 먼저 저장한 문구");
    await save(c);
    await moveDialog(a)
      .getByRole("button", { name: "배치 저장", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await roleField(c).fill("배치 검토 중 최신 직함");
    await save(c);
    await moveDialog(a)
      .getByRole("button", { name: "최신본에 배치만 저장", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "최신본에 배치만 저장", exact: true })
      .click();
    await expect(moveDialog(a)).not.toBeVisible();
    const savedMoveA = (await readMove()).items.find((i) => i.id === "move-a");
    assert(savedMoveA && !("kind" in savedMoveA));
    assert.equal(savedMoveA.parentId, null);
    assert.equal(
      savedMoveA.data.values["title-field"],
      "동료의 먼저 저장한 문구",
    );
    assert.equal(
      savedMoveA.data.values["role-field"],
      "배치 검토 중 최신 직함",
    );
    await expect(headline(a)).toHaveValue("구조 변경 후 내 초안");
    await a.getByRole("button", { name: "항목 저장", exact: true }).click();
    await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
    await expect(a.getByLabel("제목 변경 선택", { exact: true })).toBeEnabled();
    await a.getByLabel("제목 변경 선택", { exact: true }).check();
    await a
      .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
      .click();
    await expect(
      a.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
    check(
      "Reviewed structure saves retain concurrent fields and recheck newer writes; rebased drafts still conflict on the original same-field token",
    );

    await resetMove();
    await openMove(a);
    await openMove(c);
    await a
      .getByRole("button", { name: "선택 항목 아래로", exact: true })
      .click();
    await selectSection(c, "두 번째 꼭지");
    await c
      .getByRole("button", { name: "선택 항목 위로", exact: true })
      .click();
    await confirmMove(c);
    const otherOrder = await readMove();
    await moveDialog(a)
      .getByRole("button", { name: "배치 저장", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "최신본 비교", exact: true })
      .click();
    await expect(
      moveDialog(a).getByRole("button", {
        name: "최신본에 배치만 저장",
        exact: true,
      }),
    ).toBeDisabled();
    await moveDialog(a)
      .getByRole("button", {
        name: "배치 변경 취소하고 최신본 보기",
        exact: true,
      })
      .click();
    assert.deepEqual(await readMove(), otherOrder);
    check(
      "Another operator's structural change blocks stale relative moves and requires selecting again on the latest order",
    );

    await resetMove();
    await openMove(a);
    const moveRoute = `**/api/v2/workspaces/${workspace}/cuesheets/structure`;
    let lostMove = false;
    await a.route(moveRoute, async (route) => {
      if (!lostMove && route.request().method() === "PUT") {
        lostMove = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 200);
        await route.abort("failed");
      } else await route.fallback();
    });
    await a
      .getByRole("button", { name: "선택 항목 아래로", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "배치 저장", exact: true })
      .click();
    await expect(
      moveDialog(a).getByRole("button", { name: "취소", exact: true }),
    ).toBeDisabled();
    const committedMove = await readMove();
    await moveDialog(a)
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
    await expect(moveDialog(a)).not.toBeVisible();
    assert.deepEqual(await readMove(), committedMove);
    await a.unroute(moveRoute);
    check(
      "Lost move response resolves the committed order once and freezes the request until its outcome is known",
    );

    await resetMove();
    await openMove(a);
    let move401 = false;
    const moveKeys: string[] = [];
    await a.route(moveRoute, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      moveKeys.push(route.request().headers()["idempotency-key"] ?? "");
      if (!move401) {
        move401 = true;
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      } else await route.fallback();
    });
    await a
      .getByRole("button", { name: "선택 항목 아래로", exact: true })
      .click();
    await moveDialog(a)
      .getByRole("button", { name: "배치 저장", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await expect(moveDialog(a)).not.toBeVisible();
    await credentials(a, "A");
    await moveDialog(a)
      .getByRole("button", { name: "동일 요청 재시도", exact: true })
      .click();
    await expect(moveDialog(a)).not.toBeVisible();
    assert.equal(moveKeys.length, 2);
    assert.equal(moveKeys[0], moveKeys[1]);
    await a.unroute(moveRoute);
    assert.equal(
      JSON.stringify(
        (
          await api<{ project: PlayoutProject }>(
            "/playout-projects/structure-pinned",
          )
        ).project.source,
      ),
      pinnedMove,
    );
    check(
      "Reauthentication restores the same move request and all source structure edits leave the playout snapshot pinned",
    );
    await open(a);
    await open(c);

    await a.context().tracing.stop({ path: `${out}/structure-trace.zip` });
    // Episode copies start in the list and use the same saved record as the editor.
    await open(a);
    const savedHeadline = await headline(a).inputValue();
    await headline(a).fill("미저장 회차 입력");
    await expect(
      a.getByRole("button", { name: "회차 복제", exact: true }),
    ).toHaveCount(0);
    await headline(a).fill(savedHeadline);
    const openEpisodeCopy = async () => {
      const source = await read();
      await a.goto(url("cuesheets"));
      await a
        .getByRole("row")
        .filter({
          has: a.getByRole("link", {
            name: source.cuesheet.title,
            exact: true,
          }),
        })
        .getByRole("button", { name: "회차 복제", exact: true })
        .click();
    };
    const copyDialog = () =>
      a.getByRole("dialog", { name: "큐시트 회차 복제", exact: true });
    await openEpisodeCopy();
    await expect(copyDialog().getByLabel("새 회차 이름")).not.toHaveValue("");
    await copyDialog().getByLabel("새 회차 이름").fill("새 회차 복제 검증");
    await copyDialog().getByLabel("새 방송일").fill("2026-10-03");
    for (const width of [1280, 390]) {
      await a.setViewportSize({ width, height: 900 });
      const bounds = await copyDialog().evaluate((el) => ({
        w: el.scrollWidth,
        client: el.clientWidth,
      }));
      assert(bounds.w <= bounds.client + 1);
      await a.screenshot({
        path: `${out}/episode-copy-${width}.png`,
        fullPage: true,
      });
    }
    await a.setViewportSize({ width: 1440, height: 1000 });
    const beforeCopy = await read();
    await copyDialog()
      .getByRole("button", { name: "새 회차 만들기", exact: true })
      .click();
    const copiedLink = copyDialog().getByRole("link", {
      name: "복제한 큐시트 열기",
    });
    await expect(copiedLink).toBeVisible();
    const copiedId = (await copiedLink.getAttribute("href"))?.match(
      /cuesheets\/([^/]+)/,
    )?.[1];
    assert(copiedId);
    const copiedRecord = await api<CuesheetRecord>(`/cuesheets/${copiedId}`);
    assert.equal(copiedRecord.cuesheet.airDate, "2026-10-03");
    const copiedIds = new Map(
      beforeCopy.items.map((item, index) => [
        item.id,
        copiedRecord.items[index]?.id,
      ]),
    );
    for (const [index, original] of beforeCopy.items.entries()) {
      const copy = copiedRecord.items[index];
      assert(copy && copy.id !== original.id && copy.cuesheetId === copiedId);
      assert.equal(
        copy.parentId,
        original.parentId ? copiedIds.get(original.parentId) : null,
      );
      assert.equal(copy.title, original.title);
      if (!("kind" in original) && !("kind" in copy)) {
        assert.deepEqual(copy.data, original.data);
        assert.deepEqual(copy.instance, { ...original.instance, id: copy.id });
      }
    }
    assert.deepEqual(await read(), beforeCopy);
    await copiedLink.click();
    await expect(
      a.getByRole("heading", { name: "새 회차 복제 검증", exact: true }),
    ).toBeVisible();
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue(savedHeadline);
    await expect(
      a.locator(".cue-work-inspector .playout-preview"),
    ).toHaveAttribute("data-status", "ready");
    await headline(a).fill("새 회차에서만 수정");
    await save(a);
    assert.deepEqual(await read(), beforeCopy);
    const persistedCopy = await api<CuesheetRecord>(`/cuesheets/${copiedId}`);
    check(
      "Episode copy from the list preserves text/photos/overrides/pinned releases and hierarchy with new identities; editing the reopened copy leaves source untouched; the editor omits episode copy and 1280/390px dialogs fit",
    );

    await open(a);
    await openEpisodeCopy();
    await expect(copyDialog().getByLabel("새 회차 이름")).not.toHaveValue("");
    await copyDialog().getByLabel("새 회차 이름").fill("최신본 재검토 회차");
    const changeSource = async () => {
      const base = await read();
      return api<CuesheetRecord>("/cuesheets/cue", "PUT", {
        expectedRevision: base.cuesheet.revision,
        title: base.cuesheet.title,
        airDate: base.cuesheet.airDate,
        items: base.items,
      });
    };
    await changeSource();
    await copyDialog()
      .getByRole("button", { name: "새 회차 만들기", exact: true })
      .click();
    await expect(copyDialog().getByText(/검토한 뒤 원본이 변경/)).toBeVisible();
    await expect(
      copyDialog().getByRole("button", { name: "새 회차 만들기", exact: true }),
    ).toBeDisabled();
    await copyDialog()
      .getByRole("button", { name: "복제할 최신본 다시 확인", exact: true })
      .click();
    await expect(
      copyDialog().getByRole("button", { name: "새 회차 만들기", exact: true }),
    ).toBeEnabled();
    await expect(copyDialog().getByLabel("새 회차 이름")).toHaveValue(
      "최신본 재검토 회차",
    );
    // Changing once more after refresh must conflict again, never silently copy it.
    await changeSource();
    await copyDialog()
      .getByRole("button", { name: "새 회차 만들기", exact: true })
      .click();
    await expect(copyDialog().getByText(/검토한 뒤 원본이 변경/)).toBeVisible();
    await copyDialog()
      .getByRole("button", { name: "복제할 최신본 다시 확인", exact: true })
      .click();
    await expect(
      copyDialog().getByRole("button", { name: "새 회차 만들기", exact: true }),
    ).toBeEnabled();
    const copiesRoute = `**/api/v2/workspaces/${workspace}/cuesheets/copies`;
    let lostCopy = false;
    let copyRequests = 0;
    let copyKey: string | undefined;
    await a.route(copiesRoute, async (route) => {
      copyRequests++;
      copyKey = route.request().headers()["idempotency-key"];
      if (!lostCopy) {
        lostCopy = true;
        const response = await route.fetch({
          url: route.request().url().replace(origin, endpoint),
        });
        assert.equal(response.status(), 201);
        await route.abort("failed");
      } else await route.fallback();
    });
    await copyDialog()
      .getByRole("button", { name: "새 회차 만들기", exact: true })
      .click();
    await expect(
      copyDialog().getByRole("button", { name: "복제 결과 확인", exact: true }),
    ).toBeEnabled();
    await expect(copyDialog().getByLabel("새 회차 이름")).toBeDisabled();
    await changeSource();
    await copyDialog()
      .getByRole("button", { name: "복제 결과 확인", exact: true })
      .click();
    await expect(copiedLink).toBeVisible();
    assert.equal(copyRequests, 1);
    const auditCopy = await pool.query(
      "SELECT target_id FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.duplicate' AND key=$2",
      [workspace, copyKey],
    );
    assert.equal(auditCopy.rowCount, 1);
    await a.unroute(copiesRoute);
    await copyDialog()
      .getByRole("button", { name: "닫기", exact: true })
      .first()
      .click();
    check(
      "Source revision is rechecked after every review; lost copy response recovers its original result after source changes, with one audit/write",
    );

    // The list shares the same dialog and retains the frozen request across 401.
    await a.goto(url("cuesheets"));
    await a
      .getByRole("row")
      .filter({
        has: a.getByRole("link", { name: "새 회차 복제 검증", exact: true }),
      })
      .getByRole("button", { name: "회차 복제", exact: true })
      .click();
    await expect(copyDialog().getByLabel("새 회차 이름")).not.toHaveValue("");
    await copyDialog().getByLabel("새 회차 이름").fill("로그인 복구 회차");
    const requests: { body: string | null; key: string | undefined }[] = [];
    await a.route(copiesRoute, async (route) => {
      requests.push({
        body: route.request().postData(),
        key: route.request().headers()["idempotency-key"],
      });
      if (requests.length === 1)
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      else await route.fallback();
    });
    await copyDialog()
      .getByRole("button", { name: "새 회차 만들기", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await expect(copyDialog()).not.toBeVisible();
    await credentials(a, "A");
    await expect(copyDialog().getByLabel("새 회차 이름")).toHaveValue(
      "로그인 복구 회차",
    );
    await copyDialog()
      .getByRole("button", { name: "같은 복제 요청 재시도", exact: true })
      .click();
    await expect(copiedLink).toBeVisible();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    await a.unroute(copiesRoute);
    await copyDialog()
      .getByRole("button", { name: "닫기", exact: true })
      .first()
      .click();
    await expect(
      a.getByRole("link", { name: "로그인 복구 회차", exact: true }),
    ).toBeVisible();
    check(
      "List episode copy updates the list; reauthentication hides the portal and restores the exact body/key without creating another request",
    );

    const readOnly = await actor("B");
    await open(readOnly);
    await expect(
      readOnly.getByRole("button", { name: "회차 복제", exact: true }),
    ).toHaveCount(0);
    await expect(headline(readOnly)).toBeDisabled();
    await expect(
      readOnly.getByRole("group", { name: "큐시트 배치 조작", exact: true }),
    ).toHaveCount(0);
    await expect(readOnly.locator("[data-cue-move]")).toHaveCount(0);
    await expect(
      library(readOnly)
        .getByRole("button", { name: /미리보기·담기/ })
        .first(),
    ).toBeDisabled();
    await expect(
      photoField(readOnly).getByRole("button", { name: /현장 사진/ }),
    ).toBeDisabled();
    await expect(
      readOnly.getByRole("button", { name: "항목 저장", exact: true }),
    ).toHaveCount(0);
    await openAdjust(readOnly, "방송 제목");
    await expect(
      adjustments(readOnly).getByLabel("방송 제목 · 글자 크기", {
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      adjustments(readOnly).getByRole("button", {
        name: "이번 항목에 적용",
        exact: true,
      }),
    ).toBeDisabled();
    await adjustments(readOnly)
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await expect(
      readOnly.getByRole("button", { name: "섹션 추가", exact: true }),
    ).toHaveCount(0);
    await selectSection(readOnly, "오늘의 현장");
    await expect(
      readOnly.getByLabel("섹션 이름", { exact: true }),
    ).toBeDisabled();
    await expect(
      readOnly.getByRole("button", { name: "섹션 이름 저장", exact: true }),
    ).toBeDisabled();
    const beforeRestartMove = await readMove();
    const pid = server.pid;
    await server.close();
    server = await startApi();
    assert.notEqual(server.pid, pid);
    assert.deepEqual(await readMove(), beforeRestartMove);
    assert.deepEqual(
      await api<CuesheetRecord>(`/cuesheets/${copiedId}`),
      persistedCopy,
    );
    await open(readOnly);
    await expect(headline(readOnly)).toHaveValue("재로그인 후 보존 문구");
    assert.equal(
      JSON.stringify(
        (await api<{ project: PlayoutProject }>("/playout-projects/pinned"))
          .project.source,
      ),
      originalPinned,
    );
    const projectPage = await actor("A");
    await projectPage.goto(url("playout/pinned"));
    await projectPage
      .getByRole("button", { name: "화면 구성", exact: true })
      .click();
    const changes = projectPage.getByRole("checkbox", {
      name: /^큐시트 변경 [1-9]\d*개 표시$/,
    });
    await expect(changes).toBeVisible();
    await changes.check();
    await projectPage.keyboard.press("Escape");
    await expect(projectPage.getByText(/^미반영 [1-9]\d*개$/)).toBeVisible();
    check(
      "Read-only role and API restart preserve values; existing project remains pinned and reports source change",
    );

    await verifyCurrentCueItemEditor({
      a,
      c,
      readOnly,
      api,
      workspace,
      font,
      draft,
      out,
      url,
      check,
      reauthenticate: (page) => credentials(page, "A"),
    });
    await open(a);
    await open(c);
    await a.setViewportSize({ width: 1440, height: 1000 });
    await headline(a).fill("다른 계정에게 보이면 안 되는 초안");
    const readRoute = `**/api/v2/workspaces/${workspace}/cuesheets/cue`;
    let lockOnce = false;
    await a.route(readRoute, async (route) => {
      if (!lockOnce) {
        lockOnce = true;
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "authentication_required" } }),
        });
      } else await route.fallback();
    });
    await a.getByRole("button", { name: "큐시트 더보기", exact: true }).click();
    await a
      .getByRole("menuitem", { name: "저장본 다시 확인", exact: true })
      .click();
    await expect(
      a.getByRole("heading", { name: "다시 로그인", exact: true }),
    ).toBeVisible();
    await credentials(a, "B");
    await a
      .getByRole("button", { name: "그래픽 앵커 이름", exact: true })
      .click();
    await expect(headline(a)).toHaveValue("재로그인 후 보존 문구");
    await expect(headline(a)).toBeDisabled();
    await expect(
      a.getByText("다른 계정에게 보이면 안 되는 초안", { exact: true }),
    ).toHaveCount(0);
    check(
      "Changing account discards the prior reporter's private unsaved input",
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id=$2",
      [workspace, accounts.C?.id],
    );
    // Focus revalidates access; the old menu may already have been removed.
    await c.bringToFront();
    await c.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      c.getByText("이 작업공간에 접근할 권한을 확인하지 못했습니다.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(headline(c)).not.toBeVisible();
    check("Confirmed access revocation removes the whole cuesheet workspace");
  }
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
    await context.tracing
      .stop({ path: `${out}/failure-trace-${i}.zip` })
      .catch(() => {});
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
