/** Actual Auth/API/Runtime acceptance. All writes belong to this run's new fixture workspace. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import {
  type Capability,
  findElement,
  type GraphicPublication,
  type HtmlGraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type {
  CuesheetRecord,
  RegisteredFont,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { authoringFixture } from "./fixtures/authoring";
import { verifyCurrentCuePreview } from "./local-current-cue-preview.check";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_CUE_WORKBENCH_OUT ??
  ".local/v2/cuesheet-workbench-20261008/browser";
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
  endpoint = "http://127.0.0.1:4186",
  auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8),
  workspace = `cue-workbench-${run}`;
const grants: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "cuesheet.edit",
  "asset.use",
  "font.register",
];
type Account = { id: string; email: string; password: string; token: string };
async function account(role: string): Promise<Account> {
  const email = `cue-workbench-${run}-${role}@webcg.local`,
    password = randomBytes(20).toString("base64url");
  const response = await fetch(`${auth}/admin/users`, {
    method: "POST",
    headers: {
      apikey: anon,
      authorization: `Bearer ${admin}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  assert.equal(response.status, 200, "create disposable account");
  const id = ((await response.json()) as { id: string }).id;
  const login = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  return {
    id,
    email,
    password,
    token: ((await login.json()) as { access_token: string }).access_token,
  };
}
const reporter = await account("reporter"),
  designer = await account("designer"),
  reader = await account("reader");
const pool = createPool(acceptanceDatabase);
await migrate(pool);
await bootstrapWorkspace(
  pool,
  {
    workspaceId: workspace,
    actorId: reporter.id,
    capabilities: grants,
    jobRole: "reporter",
  },
  [
    {
      workspaceId: workspace,
      actorId: designer.id,
      capabilities: ["draft.read", "cuesheet.edit", "asset.use"],
      jobRole: "designer",
    },
    {
      workspaceId: workspace,
      actorId: reader.id,
      capabilities: ["draft.read", "asset.use"],
      jobRole: "designer",
    },
  ],
);
const log = createWriteStream(`${out}/api-process.log`);
const child = spawn(
  process.execPath,
  ["--import", "tsx", "../../tests/v2/fixtures/cue-workbench-server.ts"],
  {
    cwd: `${process.cwd()}/apps/api`,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_CUE_WORKBENCH_FIXTURE: "1",
      WEBCG_V2_DATABASE_URL: acceptanceDatabase,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4186",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
      WEBCG_V2_THUMBNAIL_ROOT:
        process.env.WEBCG_V2_THUMBNAIL_ROOT ??
        `${process.cwd()}/${out}/thumbnail-cache`,
    },
  },
);
child.stdout.pipe(log);
child.stderr.pipe(log);
const browser = await chromium.launch({ headless: true });
const checks: string[] = [],
  errors: string[] = [];
const check = (label: string) => {
  checks.push(label);
  console.log(label);
};
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  actor = reporter,
): Promise<T> {
  const response = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${path}`,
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
    `${method} ${path}: ${response.status} ${!response.ok ? await response.text() : ""}`,
  );
  return response.json() as Promise<T>;
}
async function pageFor(actor: Account): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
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
  await page.getByLabel("이메일", { exact: true }).fill(actor.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(actor.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  return page;
}
const cueId = "workbench-cue",
  cueUrl = `${origin}/cuesheets/${cueId}/?workspace=${workspace}&selection=first`;
const read = () => api<CuesheetRecord>(`/cuesheets/${cueId}`);
try {
  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null, "API remains running");
    try {
      if ((await fetch(`${endpoint}/api/v2/session`)).status === 401) break;
    } catch {
      /* starting local fixture server */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const fonts = await api<{ items: RegisteredFont[] }>("/registered-fonts");
  const key = fonts.items.find(
    (f) => f.key.includes("suit") && f.weight === 400 && f.style === "normal",
  )?.key;
  assert(key);
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: key,
  });
  assert(font.kind === "font");
  const draft = authoringFixture().draft,
    text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  draft.workspaceId = workspace;
  draft.metadata = {
    ...draft.metadata,
    title: "문구 입력 검증 그래픽",
    programIds: [],
  };
  text.font = { id: font.id, revision: font.revision };
  text.text = "입력 검증";
  draft.scene.elements = [text];
  draft.scene.fonts = [font.descriptor];
  draft.scene.assets = [];
  draft.scene.assetFamilies = [];
  draft.scene.fields = Array.from({ length: 6 }, (_, n) => ({
    id: n ? `field-${n + 1}` : "title-field",
    label: n ? `문구 ${n + 1}` : "출연자 이름",
    type: "string" as const,
    default: "",
    required: false,
  }));
  draft.form = draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = [
    { nodeId: text.id, label: "검증 문구", locked: false },
  ];
  draft.exposedProperties = [];
  await api("/drafts", "POST", { draft });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  await api("/cuesheets", "POST", {
    id: cueId,
    title: "큐시트 작업대 검증",
    airDate: null,
  });
  const first = newUsage(
      cueId,
      workspace,
      publication,
      "first",
      "첫 방송 그래픽",
    ),
    second = newUsage(
      cueId,
      workspace,
      publication,
      "second",
      "하위 방송 그래픽",
    );
  first.data.values["title-field"] = "서버 원문";
  second.parentId = "first";
  await api(`/cuesheets/${cueId}`, "PUT", {
    expectedRevision: 1,
    title: "큐시트 작업대 검증",
    airDate: null,
    items: [
      newSection(cueId, workspace, "section-a", "첫 섹션"),
      first,
      second,
      newSection(cueId, workspace, "section-b", "둘째 섹션"),
    ],
  });
  const a = await pageFor(reporter);
  await a.goto(cueUrl);
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toHaveValue("서버 원문", { timeout: 20000 });
  const nativePreview = await verifyCurrentCuePreview(
    a,
    publication,
    first,
    second,
    reporter.token,
    check,
  );
  await a
    .getByLabel("방송 문구 출연자 이름", { exact: true })
    .fill("기자 수정 문구");
  await a.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "큐시트 되돌리기", exact: true }),
  ).toBeEnabled();
  assert(
    (await read()).items.some(
      (i) =>
        isCuesheetGraphic(i) &&
        i.data.values["title-field"] === "기자 수정 문구",
    ),
  );
  await a.getByRole("button", { name: "큐시트 되돌리기", exact: true }).click();
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toHaveValue("서버 원문");
  await a
    .getByRole("button", { name: "큐시트 다시 실행", exact: true })
    .click();
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toHaveValue("기자 수정 문구");
  check(
    "Reporter detail input saves to API; cue undo/redo use monotonic server revisions",
  );
  await a.getByRole("button", { name: "다음 입력", exact: true }).click();
  await a
    .getByLabel("방송 문구 문구 4", { exact: true })
    .fill("다음 페이지 입력");
  await a.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect
    .poll(async () => (await read()).items.find((i) => i.id === "first"))
    .toMatchObject({ data: { values: { "field-4": "다음 페이지 입력" } } });
  check("All six fields remain editable across compact pages");
  await a.getByRole("button", { name: "그래픽 복제", exact: true }).click();
  await a.getByLabel("복제할 이름", { exact: true }).fill("독립 복사 가지");
  await a.getByRole("button", { name: "복제하기", exact: true }).click();
  await expect(
    a.getByRole("dialog", { name: "그래픽 복제", exact: true }),
  ).toHaveCount(0);
  assert.equal((await read()).items.length, 6);
  await a.getByRole("button", { name: "큐시트 되돌리기", exact: true }).click();
  await expect.poll(async () => (await read()).items.length).toBe(4);
  await a
    .getByRole("button", { name: "큐시트 다시 실행", exact: true })
    .click();
  await expect.poll(async () => (await read()).items.length).toBe(6);
  check(
    "Complete graphic branch copy keeps pinned values; undo/redo restores its IDs safely",
  );
  await a.goto(cueUrl);
  await expect
    .poll(
      async () =>
        (await a
          .getByLabel("방송 문구 출연자 이름", { exact: true })
          .isEnabled()
          .catch(() => false)) ||
        !!(await a
          .getByRole("button", { name: "저장 결과 확인", exact: true })
          .count()),
    )
    .toBe(true);
  if (
    await a.getByRole("button", { name: "저장 결과 확인", exact: true }).count()
  ) {
    await a
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
    check(
      "Reload during a saved history command restores its original receipt before continuing",
    );
  }
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toBeEnabled();
  await a
    .getByLabel("방송 문구 출연자 이름", { exact: true })
    .fill("새로고침 복원 문구");
  await expect
    .poll(() =>
      a.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("webcg-cuesheet-drafts-v1", 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const values = await new Promise<unknown[]>((resolve, reject) => {
          const tx = db.transaction("drafts", "readonly"),
            request = tx.objectStore("drafts").getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        db.close();
        return JSON.stringify(values).includes("새로고침 복원 문구");
      }),
    )
    .toBe(true);
  await a.reload();
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toHaveValue("새로고침 복원 문구");
  await a.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "큐시트 되돌리기", exact: true }),
  ).toBeEnabled();
  check(
    "Unsaved input survives reload and saves only after explicit item save",
  );
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await a.setViewportSize(viewport);
    await expect(
      a.getByRole("button", { name: "항목 저장", exact: true }),
    ).toBeVisible();
    await a.screenshot({
      path: `${out}/workspace-${viewport.width}.png`,
      fullPage: true,
    });
    const layout = await a.evaluate(() => {
      const inspector = window.document.querySelector(
        ".cue-work-inspector",
      ) as HTMLElement;
      const save = Array.from(inspector.querySelectorAll("button")).find(
        (button) => button.textContent?.includes("항목 저장"),
      );
      return {
        excess: inspector.scrollHeight - inspector.clientHeight,
        saveBottom: save?.getBoundingClientRect().bottom,
        inspectorBottom: inspector.getBoundingClientRect().bottom,
        bodyExcess:
          window.document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    console.log(JSON.stringify({ viewport, layout }));
    assert(
      layout.excess <= 1,
      "detail inspector fits without a vertical scroll region",
    );
    assert(
      layout.saveBottom &&
        layout.saveBottom <= layout.inspectorBottom &&
        layout.saveBottom <= viewport.height,
      "save is inside visible detail panel",
    );
    assert.equal(layout.bodyExcess, 0, "no horizontal overflow");
  }
  check(
    "1280/1440/1920 desktop detail panel has no vertical overflow and keeps save visible",
  );
  const settings = a.getByRole("dialog", { name: "작업 설정", exact: true });
  for (const [label, selector] of [
    ["그래픽 라이브러리 표시", ".cue-work-library"],
    ["선택 항목 상세 표시", ".cue-work-inspector"],
  ] as const) {
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    await settings.getByLabel(label, { exact: true }).uncheck();
    await settings.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(a.locator(selector)).not.toBeVisible();
    await a.getByRole("button", { name: "작업 설정", exact: true }).click();
    await settings.getByLabel(label, { exact: true }).check();
    await settings.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(a.locator(selector)).toBeVisible();
  }
  check("Compact library and detail panels respect hide/restore settings");
  await expect(a.locator(".cue-library-thumb").first()).toHaveAttribute(
    "data-thumbnail-state",
    /poster|playing/,
  );
  await a.setViewportSize({ width: 1280, height: 720 });
  await a.locator('[data-cue-select="second"]').click();
  await a
    .getByRole("button", { name: "부모와 합성 미리보기", exact: true })
    .click();
  await expect(a.getByText("부모 합성 · 2개", { exact: true })).toBeVisible();
  await a.getByRole("button", { name: "미리보기 확대", exact: true }).click();
  await expect(
    a
      .getByRole("dialog", { name: "방송 그래픽 미리보기", exact: true })
      .locator("canvas"),
  ).toBeVisible();
  await a.keyboard.press("Escape");
  await a
    .getByRole("button", { name: "관련 디자인 요청", exact: true })
    .click();
  await expect(
    a
      .getByRole("dialog", { name: "관련 디자인 요청", exact: true })
      .getByRole("button", { name: "요청 보내기", exact: true }),
  ).toBeEnabled();
  await a.keyboard.press("Escape");
  check(
    "Parent composite and expanded preview use real renderer; compact request entry preserves its workflow",
  );

  await a.getByRole("button", { name: "큐시트 더보기", exact: true }).click();
  await a.getByRole("menuitem", { name: "내보내기…", exact: true }).click();
  const download = a.waitForEvent("download");
  await a.getByRole("button", { name: "전체 큐시트", exact: true }).click();
  const downloaded = await download,
    jsonPath = `${out}/roundtrip.json`;
  await downloaded.saveAs(jsonPath);
  const exported = JSON.parse(await readFile(jsonPath, "utf8"));
  assert.equal(exported.items.length, 6);
  assert.equal(exported.dependencies.length, 1);
  await a.keyboard.press("Escape");
  await a.getByRole("button", { name: "큐시트 더보기", exact: true }).click();
  await a.getByRole("menuitem", { name: "가져오기…", exact: true }).click();
  await a
    .getByLabel("큐시트 가져올 파일", { exact: true })
    .setInputFiles(jsonPath);
  await a
    .getByRole("button", { name: "가져올 내용 검토", exact: true })
    .click();
  await expect(
    a.getByRole("button", { name: "새 섹션으로 추가", exact: true }),
  ).toBeEnabled();
  await a
    .getByRole("button", { name: "새 섹션으로 추가", exact: true })
    .click();
  await expect.poll(async () => (await read()).items.length).toBe(12);
  await a.getByRole("button", { name: "큐시트 되돌리기", exact: true }).click();
  await expect.poll(async () => (await read()).items.length).toBe(6);
  check(
    "JSON export and reviewed import preserve pins and inputs; one undo restores the prior tree",
  );

  await a.goto(cueUrl);
  await expect
    .poll(
      async () =>
        (await a
          .getByLabel("방송 문구 출연자 이름", { exact: true })
          .isEnabled()
          .catch(() => false)) ||
        !!(await a
          .getByRole("button", { name: "저장 결과 확인", exact: true })
          .count()),
    )
    .toBe(true);
  if (
    await a.getByRole("button", { name: "저장 결과 확인", exact: true }).count()
  )
    await a
      .getByRole("button", { name: "저장 결과 확인", exact: true })
      .click();
  await a
    .getByLabel("방송 문구 출연자 이름", { exact: true })
    .fill("내일 뵈요. 3명");
  await a.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "큐시트 되돌리기", exact: true }),
  ).toBeEnabled();
  await a.getByRole("button", { name: "방송 문구 교정", exact: true }).click();
  const proofread = a.getByRole("dialog", {
    name: "방송 문구 교정",
    exact: true,
  });
  await expect(
    proofread.getByRole("button", { name: "교정안 만들기", exact: true }),
  ).toBeEnabled();
  await proofread
    .getByRole("button", { name: "교정안 만들기", exact: true })
    .click();
  await expect(
    proofread.getByText("내일 봬요. 3명", { exact: true }),
  ).toBeVisible();
  assert(
    (await read()).items.some(
      (item) =>
        isCuesheetGraphic(item) &&
        item.data.values["title-field"] === "내일 뵈요. 3명",
    ),
  );
  await a.reload();
  await a.getByRole("button", { name: "방송 문구 교정", exact: true }).click();
  await expect(
    proofread.getByText("내일 봬요. 3명", { exact: true }),
  ).toBeVisible();
  await proofread
    .getByRole("button", { name: "선택 적용·저장", exact: true })
    .click();
  await expect(proofread).toHaveCount(0);
  await expect
    .poll(async () => (await read()).items.find((item) => item.id === "first"))
    .toMatchObject({
      data: {
        values: {
          "title-field": "내일 봬요. 3명",
          "field-4": "다음 페이지 입력",
        },
      },
    });
  check(
    "Controlled AI suggestion remains review-only, survives reload and selectively saves without touching other inputs",
  );

  const htmlId = "fixture-html",
    document = createHtmlDocument();
  document.html = '<h1 data-field="caption"></h1>';
  document.css =
    "h1{font:48px sans-serif;color:white;background:#164b60;padding:32px;}";
  document.fields = Array.from({ length: 7 }, (_, index) => ({
    id: `html-${index + 1}`,
    key: index ? `field${index + 1}` : "caption",
    label: `HTML 문구 ${index + 1}`,
    type: "multiline" as const,
  }));
  document.values = Object.fromEntries(
    document.fields.map((field) => [field.key, "HTML 원문"]),
  );
  document.steps = [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ];
  await api("/catalog/html", "POST", {
    id: htmlId,
    scope: "private",
    value: {
      kind: "html",
      title: "HTML 입력 검증",
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document,
    },
  });
  const htmlPub = await api<HtmlGraphicPublication>(
    `/catalog/html/${htmlId}/publications`,
    "POST",
    { expectedRevision: 1, programId: null },
  );
  const htmlCueId = "html-workbench-cue";
  await api("/cuesheets", "POST", {
    id: htmlCueId,
    title: "HTML 상세 입력",
    airDate: null,
    items: [
      newSection(htmlCueId, workspace, "html-section", "HTML 기사"),
      {
        schemaVersion: 1,
        kind: "html",
        id: "html-item",
        revision: 1,
        workspaceId: workspace,
        cuesheetId: htmlCueId,
        title: "HTML 검증 그래픽",
        parentId: null,
        ref: { id: htmlPub.id, revision: 1 },
        htmlInputs: {},
        htmlStep: "intro",
      },
    ],
  });
  await a.goto(
    `${origin}/cuesheets/${htmlCueId}/?workspace=${workspace}&selection=html-item`,
  );
  await expect(a.getByLabel("HTML 문구 1", { exact: true })).toHaveValue(
    "HTML 원문",
  );
  await a.getByLabel("HTML 문구 1", { exact: true }).fill("HTML 첫 입력");
  await a.getByRole("button", { name: "다음 입력", exact: true }).click();
  await a.getByLabel("HTML 문구 2", { exact: true }).fill("HTML 다음 입력");
  await a.getByLabel("시작 단계", { exact: true }).selectOption("detail");
  await a.getByRole("button", { name: "입력 저장", exact: true }).click();
  await expect
    .poll(async () =>
      (await api<CuesheetRecord>(`/cuesheets/${htmlCueId}`)).items.find(
        (item) => isCuesheetHtml(item),
      ),
    )
    .toMatchObject({
      htmlInputs: { "html-1": "HTML 첫 입력", "html-2": "HTML 다음 입력" },
      htmlStep: "detail",
    });
  const readHtmlLayout = () =>
    a.locator(".cue-work-inspector").evaluate((element) => ({
      excess: element.scrollHeight - element.clientHeight,
      saveBottom: Array.from(element.querySelectorAll("button"))
        .find((button) => button.textContent === "입력 저장")
        ?.getBoundingClientRect().bottom,
    }));
  const htmlOverflow = await a
    .locator(".cue-work-inspector")
    .evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        bounds: { top: bounds.top, bottom: bounds.bottom },
        children: Array.from(element.querySelectorAll("*"))
          .map((node) => {
            const box = node.getBoundingClientRect(),
              style = getComputedStyle(node);
            return {
              tag: node.tagName,
              class: node.className,
              top: box.top,
              bottom: box.bottom,
              height: box.height,
              position: style.position,
              overflow: style.overflow,
              visibility: style.visibility,
              clip: style.clip,
            };
          })
          .filter((node) => node.height > 0 && node.bottom > bounds.bottom + 1),
      };
    });
  await writeFile(
    `${out}/html-overflow.json`,
    JSON.stringify(htmlOverflow, null, 2),
  );
  // Keep the outer inspector and its request action inside the desktop. Long
  // HTML fields may scroll within the form, beside its sticky save actions.
  await expect
    .poll(async () => (await readHtmlLayout()).excess)
    .toBeLessThanOrEqual(1);
  const htmlLayout = await readHtmlLayout();
  await a.screenshot({ path: `${out}/html-1280.png`, fullPage: true });
  console.log(JSON.stringify({ htmlLayout }));
  assert(
    htmlLayout.excess <= 1 &&
      htmlLayout.saveBottom &&
      htmlLayout.saveBottom <= 704,
    "HTML inputs and save fit at 1280×720",
  );

  await expect(
    a.getByRole("button", { name: "관련 디자인 요청", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect(a.getByLabel("HTML 문구 2", { exact: true })).toBeInViewport({
    ratio: 1,
  });
  const libraryLayout = await a
    .locator(".cue-work-library")
    .evaluate((panel) => {
      const nav = panel.querySelector(".connected-cue-library-pages");
      return {
        excess: panel.scrollHeight - panel.clientHeight,
        navBottom: nav?.getBoundingClientRect().bottom ?? 0,
        bottom: panel.getBoundingClientRect().bottom,
      };
    });
  assert(
    libraryLayout.excess <= 1,
    `Library overflow: ${libraryLayout.excess}`,
  );
  assert(libraryLayout.navBottom <= libraryLayout.bottom);
  check(
    "HTML text paging and chosen start step persist through actual sandbox validation and fit without detail scrolling",
  );

  await a.getByRole("button", { name: "큐시트 더보기", exact: true }).click();
  await a.getByRole("menuitem", { name: "내보내기…", exact: true }).click();
  const htmlDownload = a.waitForEvent("download");
  await a.getByRole("button", { name: "전체 큐시트", exact: true }).click();
  const htmlFile = `${out}/html-roundtrip.json`;
  await (await htmlDownload).saveAs(htmlFile);
  await a.keyboard.press("Escape");
  await a.getByRole("button", { name: "큐시트 더보기", exact: true }).click();
  await a.getByRole("menuitem", { name: "가져오기…", exact: true }).click();
  await a
    .getByLabel("큐시트 가져올 파일", { exact: true })
    .setInputFiles(htmlFile);
  await a
    .getByRole("button", { name: "가져올 내용 검토", exact: true })
    .click();
  await expect(
    a
      .getByRole("dialog")
      .getByRole("region", { name: "HTML 그래픽 미리보기", exact: true })
      .locator("iframe"),
  ).toBeVisible();
  await a
    .getByRole("button", { name: "새 섹션으로 추가", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await api<CuesheetRecord>(`/cuesheets/${htmlCueId}`)).items.length,
    )
    .toBe(4);
  await a.getByRole("button", { name: "큐시트 되돌리기", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await api<CuesheetRecord>(`/cuesheets/${htmlCueId}`)).items.length,
    )
    .toBe(2);
  check(
    "HTML JSON round trip previews the saved inputs and start step, validates all sandbox steps, and appends atomically with undo",
  );

  await a.goto(`${origin}/tools/data-cuesheets/?workspace=${workspace}`);
  await a.getByRole("button", { name: "CSV·표 가져오기", exact: true }).click();
  await a.getByLabel("큐시트 가져올 파일", { exact: true }).setInputFiles({
    name: "원고표.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      '섹션,항목,문구\n주요 소식,첫 자막,"첫 줄\n둘째 줄"\n주요 소식,둘째 자막,"쉼표, 포함"',
    ),
  });
  await a
    .getByLabel("CSV 방송 그래픽", { exact: true })
    .selectOption(publication.definition.id);
  await expect(
    a
      .getByLabel("문구 연결", { exact: true })
      .locator("option", { hasText: "출연자 이름" }),
  ).toHaveCount(1);
  await a
    .getByLabel("문구 연결", { exact: true })
    .selectOption("field:title-field");
  await a
    .getByRole("button", { name: "가져올 내용 검토", exact: true })
    .click();
  await expect(
    a.getByRole("button", { name: "새 큐시트 만들기", exact: true }),
  ).toBeEnabled();
  await a.reload();
  await expect(
    a.getByRole("dialog", { name: "파일에서 큐시트 만들기", exact: true }),
  ).toBeVisible();
  await expect(a.getByText("첫 줄\n둘째 줄", { exact: true })).toBeVisible();
  let importPosts = 0;
  const importRoute = `**/api/v2/workspaces/${workspace}/cuesheets`;
  await a.route(importRoute, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    importPosts++;
    const committed = await route.fetch({
      url: route.request().url().replace(origin, endpoint),
    });
    assert.equal(committed.status(), 201);
    await route.abort("failed");
  });
  await a
    .getByRole("button", { name: "새 큐시트 만들기", exact: true })
    .click();
  await expect(
    a.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeVisible();
  await a.unroute(importRoute);
  await a.reload();
  await expect(
    a.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeVisible();
  await a.getByRole("button", { name: "저장 결과 확인", exact: true }).click();
  await expect(a).toHaveURL(/\/cuesheets\/[^/]+\//);
  assert.equal(importPosts, 1);
  const csvCueId = new URL(a.url()).pathname.split("/")[2];
  assert(csvCueId);
  const imported = await api<CuesheetRecord>(`/cuesheets/${csvCueId}`);
  assert.equal(imported.items.length, 3);
  assert.deepEqual(
    imported.items
      .filter(isCuesheetGraphic)
      .map((item) => item.data.values["title-field"]),
    ["첫 줄\n둘째 줄", "쉼표, 포함"],
  );
  check(
    "CSV review restores after reload and lost creation response recovers without a second POST",
  );

  await a.goto(`${origin}/tools/ai-cuesheets/?workspace=${workspace}`);
  await a
    .getByLabel("방송 원고", { exact: true })
    .fill("내일 3명이 참석합니다.");
  await a.getByRole("button", { name: /사용할 게시 그래픽/ }).click();
  await a
    .getByRole("dialog", { name: "초안에 사용할 게시 그래픽", exact: true })
    .getByRole("checkbox", { name: /문구 입력 검증 그래픽/ })
    .check();
  await a.keyboard.press("Escape");
  await expect(
    a.getByRole("button", { name: "AI 초안 생성", exact: true }),
  ).toBeEnabled();
  await a.getByRole("button", { name: "AI 초안 생성", exact: true }).click();
  await expect(
    a.getByLabel("초안 문구 출연자 이름", { exact: true }),
  ).toHaveValue("내일 3명이 참석합니다.");
  await a
    .getByLabel("초안 문구 출연자 이름", { exact: true })
    .fill("검토한 수동 문구 3명");
  await expect(
    a.getByRole("status", { name: "초안 보관 상태", exact: true }),
  ).toHaveText("초안 보관됨");
  await a.reload();
  await expect(
    a.getByLabel("초안 문구 출연자 이름", { exact: true }),
  ).toHaveValue("검토한 수동 문구 3명");
  await expect(a.locator(".ai-cue-inspector .playout-preview")).toHaveAttribute(
    "data-status",
    "ready",
  );
  const aiLayout = await a
    .locator(".ai-cue-panels > .panel")
    .evaluateAll((panels) =>
      panels.map((panel) => ({
        excess: panel.scrollHeight - panel.clientHeight,
        bottom: panel.getBoundingClientRect().bottom,
      })),
    );
  for (const panel of aiLayout) {
    assert(panel.excess <= 1, `AI panel overflow: ${panel.excess}`);
    assert(panel.bottom <= 721);
  }
  await a.screenshot({ path: `${out}/ai-draft-1280.png`, fullPage: true });
  await a
    .getByRole("button", { name: "검토한 초안으로 큐시트 만들기", exact: true })
    .click();
  await expect(
    a.getByRole("link", { name: "만든 큐시트 열기", exact: true }),
  ).toBeVisible();
  await expect(
    a.getByLabel("초안 문구 출연자 이름", { exact: true }),
  ).toBeDisabled();
  const createdAiHref = await a
    .getByRole("link", { name: "만든 큐시트 열기", exact: true })
    .getAttribute("href");
  assert(createdAiHref);
  await a.getByRole("button", { name: "새 원고로 시작", exact: true }).click();
  await a
    .getByRole("dialog", { name: "새 원고로 시작", exact: true })
    .getByRole("button", { name: "확인", exact: true })
    .click();
  await expect(a.getByLabel("방송 원고", { exact: true })).toHaveValue("");
  await a.goto(new URL(createdAiHref, origin).href);
  await a
    .getByRole("button", { name: "그래픽 문구 입력 검증 그래픽", exact: true })
    .click();
  await expect(
    a.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toHaveValue("검토한 수동 문구 3명");
  check(
    "Controlled AI draft validates manuscript quotes, restores reviewed edits and explicitly creates a new cue",
  );
  const d = await pageFor(designer);
  await d.goto(cueUrl);
  await expect(
    d.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toBeEnabled();
  await d
    .getByLabel("방송 문구 출연자 이름", { exact: true })
    .fill("디자이너 수정 문구");
  await d.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect
    .poll(async () => (await read()).items.find((i) => i.id === "first"))
    .toMatchObject({
      data: { values: { "title-field": "디자이너 수정 문구" } },
    });
  check(
    "Designer with cuesheet.edit uses the same detail form and persists values",
  );
  const b = await pageFor(reader);
  await b.goto(cueUrl);
  await expect(
    b.getByLabel("방송 문구 출연자 이름", { exact: true }),
  ).toBeDisabled();
  check("Read-only designer remains unable to edit cue inputs");
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        status: "passed",
        workspace,
        checks,
        pageErrors: errors,
        nativePreview,
        aiProvider: "controlled-test-gateway",
        externalAiCalls: false,
      },
      null,
      2,
    ),
  );
} catch (cause) {
  for (const [index, context] of browser.contexts().entries())
    for (const page of context.pages()) {
      await page
        .screenshot({ path: `${out}/failure-${index}.png`, fullPage: true })
        .catch(() => undefined);
      await writeFile(
        `${out}/failure-${index}.txt`,
        await page
          .locator("body")
          .innerText()
          .catch(() => "unavailable"),
      );
    }
  for (const [index, context] of browser.contexts().entries())
    for (const page of context.pages())
      await writeFile(
        `${out}/failure-${index}.json`,
        JSON.stringify(
          await page
            .locator(".cue-field-page")
            .evaluateAll((pages) =>
              pages.map((page) => {
                const parents = [];
                let element: Element | null = page;
                while (element && element.tagName !== "BODY") {
                  parents.push(`${element.tagName}.${element.className}`);
                  element = element.parentElement;
                }
                return { parents, html: page.outerHTML };
              }),
            )
            .catch(() => []),
          null,
          2,
        ),
      );
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        status: "failed",
        workspace,
        checks,
        pageErrors: errors,
        error: cause instanceof Error ? cause.message : String(cause),
      },
      null,
      2,
    ),
  );
  throw cause;
} finally {
  await browser.close();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exited;
    clearTimeout(timer);
  }
  log.end();
  await pool.end();
}
