/** Actual Auth/API/Studio. Writes are confined to a new disposable workspace. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, chromium } from "@playwright/test";
import {
  type Capability,
  type DesignTaskContext,
  findElement,
  type GraphicPublication,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  RegisteredFont,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

const expect = baseExpect.configure({ timeout: 25000 });

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/cuesheet-task-refresh";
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
  endpoint = "http://127.0.0.1:4280",
  auth = "http://127.0.0.1:56441/auth/v1",
  run = randomUUID().slice(0, 8),
  workspace = `cue-task-refresh-${run}`;
function jwt(role: string) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
}
const anon = jwt("anon"),
  admin = jwt("service_role");
async function account(role: string) {
  const email = `${workspace}-${role}@webcg.local`,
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
  const { id } = (await created.json()) as { id: string };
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
  designer = await account("designer");
const grants: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "cuesheet.edit",
  "asset.use",
  "font.register",
];
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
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
      capabilities: grants,
      jobRole: "designer",
    },
  ],
);
await pool.end();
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
    `${method} ${path}: ${response.status} ${response.ok ? "" : await response.text()}`,
  );
  return response.json() as Promise<T>;
}
const cueId = "task-refresh-cue",
  readCue = () => api<CuesheetRecord>(`/cuesheets/${cueId}`);
const fonts = await api<{ items: RegisteredFont[] }>("/registered-fonts");
const registered = fonts.items.find(
  (font) =>
    font.key.includes("suit") && font.weight === 400 && font.style === "normal",
);
assert(registered);
const font = await api<StoredAsset>("/assets/fonts", "POST", {
  registeredKey: registered.key,
});
assert(font.kind === "font");
const draft = authoringFixture().draft,
  text = findElement(draft.scene.elements, "title");
assert(text?.type === "text");
draft.workspaceId = workspace;
draft.metadata = {
  title: "디자인 결과 갱신 검증",
  programIds: [],
  purposeRef: null,
};
text.font = { id: font.id, revision: font.revision };
text.text = "방송 문구";
text.x = 120;
text.y = 160;
draft.scene.elements = [text];
draft.scene.fonts = [font.descriptor];
draft.scene.assets = [];
draft.scene.assetFamilies = [];
draft.scene.fields = draft.scene.fields.filter(
  (field) => field.id === "title-field",
);
const titleField = draft.scene.fields[0];
assert(titleField);
titleField.label = "출연자 이름";
draft.form = draft.form.filter((field) => field.fieldId === "title-field");
draft.exposedProperties = [
  { id: "title-color", nodeId: "title", property: "color" },
];
await api("/drafts", "POST", { draft });
const { publication } = await api<{ publication: GraphicPublication }>(
  `/drafts/${draft.id}/publish`,
  "POST",
  { expectedRevision: 1 },
);
await api("/cuesheets", "POST", {
  id: cueId,
  title: "디자인 적용 갱신 검증",
  airDate: null,
});
const first = newUsage(cueId, workspace, publication, "first", "첫 그래픽"),
  second = newUsage(cueId, workspace, publication, "second", "다른 그래픽");
first.data.values["title-field"] = "현재 방송 문구";
second.data.values["title-field"] = "다른 방송 문구";
await api(`/cuesheets/${cueId}`, "PUT", {
  expectedRevision: 1,
  title: "디자인 적용 갱신 검증",
  airDate: null,
  items: [newSection(cueId, workspace, "section", "검증 기사"), first, second],
});
async function submit(color: string, label: string) {
  const cue = await readCue();
  const { taskId } = await api<{ taskId: string }>(
    "/communication/tasks/commands",
    "POST",
    {
      command: "create",
      cuesheetId: cueId,
      expectedCuesheetRevision: cue.cuesheet.revision,
      target: { kind: "entry", id: "first" },
      body: label,
      assigneeId: designer.id,
      due: null,
    },
  );
  await api(
    "/communication/tasks/commands",
    "POST",
    { command: "start", taskId, expectedRevision: 1 },
    designer,
  );
  const context = await api<DesignTaskContext>(
    `/communication/tasks/${taskId}/result-context`,
    "GET",
    undefined,
    designer,
  );
  const baseline = context.items
      .filter(isCuesheetGraphic)
      .filter((item) => item.id === "first"),
    drafts = structuredClone(baseline);
  const submitted = drafts[0];
  assert(submitted);
  submitted.instance.overrides["title-color"] = color;
  await api(
    "/communication/tasks/commands",
    "POST",
    {
      command: "submit",
      taskId,
      expectedRevision: context.taskRevision,
      result: { designStamp: context.designStamp, baseline, drafts },
    },
    designer,
  );
  return taskId;
}
const firstTask = await submit("#ff0000", "첫 결과 빨강");
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  reducedMotion: "reduce",
});
const page = await context.newPage(),
  errors: string[] = [],
  checks: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => void dialog.accept());
page.setDefaultTimeout(25000);
let commandPosts = 0;
page.on("request", (request) => {
  if (
    request.method() === "POST" &&
    /\/playout-sessions\/.*\/commands/.test(request.url())
  )
    commandPosts++;
});
const cueUrl = `${origin}/cuesheets/${cueId}/?workspace=${workspace}&selection=first`;
const preview = () =>
  page.locator('canvas[aria-label="큐시트 그래픽 미리보기"]');
const coloredPixels = (color: "red" | "green") =>
  preview().evaluate((canvas, color) => {
    const c = canvas as HTMLCanvasElement,
      context = c.getContext("2d");
    if (!context) throw Error("Missing preview context");
    const bytes = context.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const red = bytes[i] ?? 0,
        green = bytes[i + 1] ?? 0,
        blue = bytes[i + 2] ?? 0;
      if (
        (bytes[i + 3] ?? 0) > 180 &&
        (color === "red"
          ? red > 180 && green < 80 && blue < 80
          : green > 160 && red < 80 && blue < 80)
      )
        count++;
    }
    return count;
  }, color);
async function openResult(label: string) {
  await page
    .getByRole("button", { name: "관련 디자인 요청", exact: true })
    .click();
  await page.getByRole("button", { name: new RegExp(label) }).click();
  const detail = page.getByRole("dialog").last();
  await expect(
    detail.getByRole("button", { name: "큐시트에 적용", exact: true }),
  ).toBeEnabled();
  return detail;
}
async function closeRequests() {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
try {
  await page.goto(`${origin}/login/`);
  await page.getByLabel("이메일", { exact: true }).fill(reporter.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(reporter.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await page.goto(cueUrl);
  await expect(preview()).toBeVisible();
  const before = await readCue();
  const detail = await openResult("첫 결과 빨강");
  await detail
    .getByRole("button", { name: "큐시트에 적용", exact: true })
    .click();
  await expect(
    detail.getByText("큐시트에 반영되었습니다", { exact: true }),
  ).toBeVisible();
  await closeRequests();
  await expect(page.locator(".connected-cue-state")).toContainText(
    `저장 r${before.cuesheet.revision + 1}`,
  );
  await expect.poll(() => coloredPixels("red")).toBeGreaterThan(10);
  await expect(page.getByLabel("그래픽 준비 상태")).toContainText("준비 완료");
  await expect(
    page.getByRole("heading", { name: "첫 그래픽", exact: true }),
  ).toBeVisible();
  checks.push(
    "같은 큐시트에서 결과 적용 후 revision·실제 미리보기·준비 상태·선택 갱신",
  );
  await page.screenshot({ path: `${out}/applied.png` });

  await submit("#00ff00", "둘째 결과 초록");
  const input = page.getByRole("textbox", {
    name: "방송 문구 출연자 이름",
    exact: true,
  });
  await input.fill("저장하지 않은 기자 입력");
  const secondDetail = await openResult("둘째 결과 초록");
  await secondDetail
    .getByRole("button", { name: "큐시트에 적용", exact: true })
    .click();
  await expect(
    secondDetail.getByText("큐시트에 반영되었습니다", { exact: true }),
  ).toBeVisible();
  await closeRequests();
  await expect(input).toHaveValue("저장하지 않은 기자 입력");
  await expect(
    page.getByRole("heading", { name: "최신 저장본과 비교", exact: true }),
  ).toBeVisible();
  const saved = await readCue(),
    savedFirst = saved.items.find(isCuesheetGraphic);
  assert.equal(savedFirst?.data.values["title-field"], "현재 방송 문구");
  assert.equal(savedFirst?.instance.overrides["title-color"], "#00ff00");
  await page.screenshot({ path: `${out}/unsaved-preserved.png` });
  checks.push(
    "결과 적용은 서버 디자인만 갱신하고 미저장 기자 입력·선택을 보존해 기존 비교 표시",
  );
  await page
    .getByRole("checkbox", { name: "출연자 이름 변경 선택", exact: true })
    .check();
  await page
    .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "최신 저장본과 비교", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".connected-cue-state")).toHaveText(
    `저장 r${saved.cuesheet.revision + 1}`,
  );
  await expect(input).toHaveValue("저장하지 않은 기자 입력");
  await expect.poll(() => coloredPixels("green")).toBeGreaterThan(10);
  const merged = (await readCue()).items.find(isCuesheetGraphic);
  assert.equal(merged?.data.values["title-field"], "저장하지 않은 기자 입력");
  assert.equal(merged?.instance.overrides["title-color"], "#00ff00");
  checks.push(
    "기존 선택 입력 비교 저장으로 기자 문구와 적용된 디자인을 함께 보존",
  );
  assert.equal(commandPosts, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { workspace, cueId, firstTask, checks, errors, commandPosts },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks, errors, commandPosts }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      { errors, checks, text: await page.locator("body").innerText() },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
}
