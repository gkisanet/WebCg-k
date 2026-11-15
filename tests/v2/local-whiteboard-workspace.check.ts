import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { Whiteboard } from "@webcg/contracts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/workspace-w3";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<"A" | "B", { email: string; password: string }>;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwt}.${createHmac("sha256", secrets.jwt).update(jwt).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert(login.ok);
const token = ((await login.json()) as { access_token: string }).access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4280${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const checks: string[] = [];
const id = randomUUID(),
  content = {
    name: `W3 보드 ${id.slice(0, 8)}`,
    width: 1920,
    height: 1080,
    strokes: [],
  };
const put = async (boardId: string, body: unknown, key = randomUUID()) =>
  fetch(`http://127.0.0.1:4280${base}/whiteboards/${boardId}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify(body),
  });
const first = { expectedRevision: 0, content },
  key = randomUUID();
const [a, b] = await Promise.all([put(id, first, key), put(id, first, key)]);
assert.equal(a.status, 200);
assert.equal(b.status, 200);
assert.deepEqual(await a.json(), await b.json());
assert.equal(
  (await put(id, { ...first, content: { ...content, name: "다른 요청" } }, key))
    .status,
  409,
);
assert.equal((await put(id, first)).status, 409);
assert.equal(
  (await put(randomUUID(), { ...first, content: { ...content, width: 500 } }))
    .status,
  400,
);
assert.equal(
  (await fetch(`http://127.0.0.1:4280${base}/whiteboards`)).status,
  401,
);
assert.equal(
  (
    await fetch(
      `http://127.0.0.1:4280/api/v2/workspaces/not-a-member/whiteboards`,
      { headers: { authorization: `Bearer ${token}` } },
    )
  ).status,
  403,
);
checks.push(
  "authenticated workspace isolation, validation, concurrent duplicate request and revision conflict",
);
const browser = await chromium.launch(),
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  }),
  page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const url = `http://127.0.0.1:5278/whiteboards/?workspace=${fixture.workspace}`;
const draw = async () => {
  const canvas = page.getByLabel("판서 입력 캔버스");
  const box = await canvas.boundingBox();
  assert(box && box.width > 100 && box.height > 100);
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, {
    steps: 12,
  });
  await page.mouse.up();
};
const strokes = () => page.getByLabel("판서 입력 캔버스");
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
  await page.goto(url);
  await page.getByLabel("판서 보드", { exact: true }).selectOption(id);
  await expect(strokes()).toBeVisible();
  await draw();
  await expect(strokes()).toHaveAttribute("data-strokes", "1");
  await page
    .getByRole("button", { name: "판서 실행 취소", exact: true })
    .click();
  await expect(strokes()).toHaveAttribute("data-strokes", "0");
  await page
    .getByRole("button", { name: "판서 다시 실행", exact: true })
    .click();
  await expect(strokes()).toHaveAttribute("data-strokes", "1");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("서버에 저장됨");
  const saved = await api<Whiteboard>(`/whiteboards/${id}`);
  assert.equal(saved.content.strokes.length, 1);
  assert(saved.content.strokes[0]?.points.some((p) => p.pressure > 0));
  await page.reload();
  await page.getByLabel("판서 보드", { exact: true }).selectOption(id);
  await expect(strokes()).toHaveAttribute("data-strokes", "1");
  checks.push(
    "actual authenticated save/reopen, pointer coordinates, pressure, undo and redo",
  );
  await page.getByRole("button", { name: "지우개", exact: true }).click();
  await draw();
  const alpha = await strokes().evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")?.getImageData(960, 540, 1, 1).data;
    return d?.[3];
  });
  assert.equal(alpha, 0);
  await page
    .getByRole("button", { name: "판서 전체 지우기", exact: true })
    .click();
  await page.getByRole("button", { name: "모두 지우기", exact: true }).click();
  await expect(strokes()).toHaveAttribute("data-strokes", "0");
  await page
    .getByRole("button", { name: "판서 실행 취소", exact: true })
    .click();
  await expect(strokes()).toHaveAttribute("data-strokes", "2");
  checks.push("eraser clears alpha only; clear is undoable");
  let dropped = false;
  await page.route("**/whiteboards/*", async (route) => {
    if (route.request().method() === "PUT" && !dropped) {
      dropped = true;
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "같은 요청 다시 저장", exact: true }),
  ).toBeEnabled();
  await page.reload();
  await page
    .getByRole("button", { name: "같은 요청 다시 저장", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("서버에 저장됨");
  assert.equal((await api<Whiteboard>(`/whiteboards/${id}`)).revision, 3);
  await page.unroute("**/whiteboards/*");
  checks.push(
    "lost save response survives refresh and retries same key without duplicate revision",
  );
  const remote = await api<Whiteboard>(`/whiteboards/${id}`);
  assert.equal(
    (
      await put(id, {
        expectedRevision: remote.revision,
        content: { ...remote.content, name: "다른 창 수정" },
      })
    ).status,
    200,
  );
  await page.getByLabel("판서 보드 이름").fill("내 초안");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("다른 창");
  await expect(page.getByLabel("판서 보드 이름")).toHaveValue("내 초안");
  await page
    .getByRole("button", { name: "사본으로 보관", exact: true })
    .click();
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("서버에 저장됨");
  checks.push(
    "concurrent editor conflict preserves draft and allows explicit copy",
  );
  await page.getByRole("button", { name: "보드 닫기", exact: true }).click();
  await page.getByRole("button", { name: "새 보드", exact: true }).click();
  await page.getByLabel("판서 해상도").selectOption("3840");
  await draw();
  await page.reload();
  await expect(strokes()).toHaveAttribute("data-strokes", "1");
  await expect(page.getByLabel("판서 해상도")).toHaveValue("3840");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("서버에 저장됨");
  checks.push("UHD document and unsaved draft recover after refresh");
  const project = JSON.parse(
    await readFile(".local/v2/workspace-w2/acceptance.json", "utf8"),
  ).projectId;
  await page.goto(
    `http://127.0.0.1:5278/playout/${project}/?workspace=${fixture.workspace}`,
  );
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "판서", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.getByLabel("송출할 판서 보드").selectOption(id);
  await expect(
    page.getByRole("img", { name: "판서 PVW · 읽기 전용" }),
  ).toBeVisible();
  await expect(page.getByLabel("판서 입력 캔버스")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "새 보드", exact: true }),
  ).toHaveCount(0);
  checks.push("product workspace displays read-only PVW without editing tools");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${out}/whiteboard-${width}.png` });
  }
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(JSON.stringify({ checks: checks.length, errors: errors.length }));
} catch (e) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw e;
} finally {
  await browser.close();
}
