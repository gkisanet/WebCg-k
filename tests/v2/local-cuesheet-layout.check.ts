/** Actual Auth/API layout and input checks; writes only a new cue/HTML in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import {
  type CuesheetItem,
  type HtmlGraphicPublication,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/cuesheet-cleanup";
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

const id = `cue-layout-${randomUUID().slice(0, 8)}`;
const graphicDocument = htmlTransitionFixture().publication.document;
await api("/catalog/html", "POST", {
  id,
  scope: "private",
  value: {
    kind: "html",
    title: "큐시트 배치 검증 HTML",
    description: "",
    width: 1920,
    height: 1080,
    html: graphicDocument.html,
    document: graphicDocument,
  },
});
const publication = await api<HtmlGraphicPublication>(
  `/catalog/html/${id}/publications`,
  "POST",
  { expectedRevision: 1, programId: null },
);
const source = await api<{ items: CuesheetItem[] }>("/cuesheets/cue");
await api("/cuesheets", "POST", {
  id,
  title: "큐시트 화면 정리 검증",
  airDate: null,
});
await api(`/cuesheets/${id}`, "PUT", {
  expectedRevision: 1,
  title: "큐시트 화면 정리 검증",
  airDate: null,
  items: [
    ...source.items.map((item) => ({ ...item, cuesheetId: id })),
    {
      ...htmlTransitionFixture().block.usage,
      id: "html",
      parentId: null,
      title: "HTML 입력 확인",
      workspaceId: fixture.workspace,
      cuesheetId: id,
      ref: { id: publication.id, revision: publication.revision },
    },
  ],
});
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.addInitScript("globalThis.__name = value => value");
await context.routeWebSocket("**", (socket) => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors: string[] = [];
const commands: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (
    r.method() === "POST" &&
    /\/sessions\/[^/]+\/commands$/.test(new URL(r.url()).pathname)
  )
    commands.push(r.url());
});
const checks: string[] = [];
const measurements: unknown[] = [];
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
  await page.goto(
    `http://127.0.0.1:5278/cuesheets/${id}/?workspace=${fixture.workspace}`,
  );
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  const detail = page.getByRole("region", {
    name: "선택 항목 상세",
    exact: true,
  });
  const tree = page.getByRole("tree", { name: "큐시트 항목 트리" });
  await library
    .getByRole("button", { name: "child 미리보기·담기", exact: true })
    .waitFor();
  await library.getByRole("tab", { name: "묶음", exact: true }).click();
  await expect(
    library.locator("header").getByRole("button", { name: "게시본 새로고침" }),
  ).toHaveCount(0);
  await library.getByRole("tab", { name: "단일 그래픽", exact: true }).click();
  await expect(
    library.locator("header").getByRole("button", { name: "게시본 새로고침" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "큐시트 키보드 조작" }).focus();
  await expect(page.getByRole("tooltip")).toContainText("방향키로 선택");
  await page.keyboard.press("Escape");
  await tree.getByText("현장 연결", { exact: true }).click();
  const text = detail.getByRole("textbox").first();
  await expect(text).toHaveValue("현장 연결", { timeout: 20000 });
  await text.fill("미저장 입력 보존 확인");
  const save = detail.getByRole("button", { name: "항목 저장", exact: true });
  await expect(save).toBeEnabled();
  for (const [width, height, scale] of [
    [1280, 720, 1],
    [1440, 900, 1],
    [1920, 1080, 1],
    [1280, 720, 1.25],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      (scale) =>
        document.documentElement.style.setProperty(
          "--ui-font-scale",
          String(scale),
        ),
      scale,
    );
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    const m = await page.evaluate(() => {
      const list = document.querySelector(
        ".cue-library-content > .cue-work-library-items",
      ) as HTMLElement;
      const pane = document.querySelector(".cue-work-inspector") as HTMLElement;
      const save = Array.from(pane.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("항목 저장"),
      );
      if (!save) throw Error("Save button missing");
      const b = list.getBoundingClientRect(),
        s = save.getBoundingClientRect();
      return {
        width: innerWidth,
        height: innerHeight,
        visibleCards: Array.from(list.children).filter((c) => {
          const r = c.getBoundingClientRect();
          return r.top >= b.top && r.bottom <= b.bottom;
        }).length,
        listHeight: b.height,
        saveBottom: s.bottom,
        saveVisible: !!document
          .elementFromPoint(s.x + s.width / 2, s.y + s.height / 2)
          ?.closest("button"),
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        paneOverflow: pane.scrollWidth > pane.clientWidth + 1,
      };
    });
    assert(!m.horizontalOverflow && !m.paneOverflow, JSON.stringify(m));
    assert(m.saveVisible && m.saveBottom <= height, JSON.stringify(m));
    if (width === 1440) assert(m.visibleCards >= 6, JSON.stringify(m));
    measurements.push(m);
    await expect(text).toHaveValue("미저장 입력 보존 확인");
    await page.screenshot({
      path: `${out}/native-${width}-${scale}.png`,
      fullPage: true,
    });
  }
  checks.push(
    "four desktop/font-scale layouts, visible save, usable library height",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1"),
  );
  const separator = page.getByRole("separator", { name: "상세 패널 너비" });
  await separator.focus();
  await page.keyboard.press("Home");
  await expect(text).toHaveValue("미저장 입력 보존 확인");
  await save.click();
  await expect
    .poll(async () => {
      const cue = await api<{ items: CuesheetItem[] }>(`/cuesheets/${id}`);
      const item = cue.items.find((i) => i.id === "hold");
      return item && isCuesheetGraphic(item)
        ? item.data.values["title-field"]
        : null;
    })
    .toBe("미저장 입력 보존 확인");
  await expect(save).toBeDisabled();
  await separator.focus();
  await page.keyboard.press("End");
  checks.push(
    "keyboard panel resize preserves draft; native input saved through real API",
  );
  const pages = library.getByRole("navigation", {
    name: "그래픽 라이브러리 페이지",
  });
  await pages.getByRole("button", { name: "다음", exact: true }).click();
  await expect(pages).toContainText(/2\/\d+쪽/);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(pages).toContainText(/2\/\d+쪽/);
  await library.getByLabel("그래픽 형식").selectOption("scene");
  await expect(pages).toContainText("1/1쪽 · 3개");
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .fill("hold");
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .press("Enter");
  await expect(pages).toContainText("1/1쪽 · 1개");
  await library
    .getByRole("button", { name: "hold 미리보기·담기", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "섹션에 담기", exact: true }),
  ).toBeEnabled({ timeout: 20000 });
  await dialog
    .getByRole("button", { name: "섹션에 담기", exact: true })
    .click();
  await expect(dialog).toHaveCount(0, { timeout: 20000 });
  checks.push("pagination survives resize; format/search/preview/insert works");
  await tree.getByText("HTML 입력 확인", { exact: true }).click();
  const htmlText = detail.getByRole("textbox").first();
  await expect(htmlText).toBeVisible();
  await htmlText.fill("HTML 문구 보존 확인");
  await tree.getByText("앵커 이름", { exact: true }).click();
  await tree.getByText("HTML 입력 확인", { exact: true }).click();
  await expect(htmlText).toHaveValue("HTML 문구 보존 확인");
  const htmlSave = detail.getByRole("button", {
    name: "입력 저장",
    exact: true,
  });
  await expect(htmlSave).toBeEnabled({ timeout: 20000 });
  await htmlSave.click();
  await expect(htmlSave).toBeDisabled({ timeout: 20000 });
  await expect
    .poll(
      async () => {
        const saved = await api<{ items: CuesheetItem[] }>(`/cuesheets/${id}`);
        return JSON.stringify(
          saved.items.find((i) => i.id === "html"),
        ).includes("HTML 문구 보존 확인");
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(detail.getByText("저장됨", { exact: true })).toBeVisible();
  await page.screenshot({ path: `${out}/html-1280.png`, fullPage: true });
  await page.reload();
  await tree.getByText("HTML 입력 확인", { exact: true }).click();
  await expect(detail.getByRole("textbox").first()).toHaveValue(
    "HTML 문구 보존 확인",
    { timeout: 20000 },
  );
  checks.push("HTML draft survives selection and saved text survives reload");
  assert.equal(commands.length, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { id, checks, measurements, errors, outputCommands: commands.length },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks,
      measurements,
      errors,
      outputCommands: commands.length,
    }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true });
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      { id, checks, measurements, errors, error: String(error) },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
}
