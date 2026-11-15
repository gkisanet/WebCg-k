/** Real Auth/API/Studio presence and handoff; only a new isolated workspace, no output commands. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { HtmlGraphicPublication, PlayoutProject } from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/operator-dashboard/actual";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<
    "A" | "B" | "C",
    { id: string; email: string; password: string }
  >;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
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
const workspace = `dashboard-team-${randomUUID().slice(0, 8)}`;
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
await migrate(pool);
await bootstrapWorkspace(
  pool,
  {
    workspaceId: workspace,
    actorId: fixture.accounts.A.id,
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "cuesheet.edit",
      "asset.use",
      "playout.edit",
      "playout.rehearse",
    ],
  },
  [
    {
      workspaceId: workspace,
      actorId: fixture.accounts.B.id,
      capabilities: ["draft.read", "asset.use", "playout.rehearse"],
    },
    {
      workspaceId: workspace,
      actorId: fixture.accounts.C.id,
      capabilities: ["draft.read", "asset.use"],
    },
  ],
);
// Refuse to reuse another process; this test owns only its new isolated API.
try {
  await fetch("http://127.0.0.1:4184/api/v2/session", {
    signal: AbortSignal.timeout(500),
  });
  throw new Error("port_4184_in_use");
} catch (error) {
  if (error instanceof Error && error.message === "port_4184_in_use")
    throw error;
}
const log = createWriteStream(`${out}/api.log`, { mode: 0o600 });
const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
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
server.stdout.pipe(log);
server.stderr.pipe(log);
process.once("exit", () => server.kill());
await expect
  .poll(
    async () => {
      try {
        return (await fetch("http://127.0.0.1:4184/api/v2/session")).status;
      } catch {
        return 0;
      }
    },
    { timeout: 20000 },
  )
  .toBe(401);
const base = `/api/v2/workspaces/${workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4184${base}${path}`, {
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
const id = `workflow-${randomUUID().slice(0, 8)}`;
const graphicDocument = htmlTransitionFixture().publication.document;
await api("/catalog/html", "POST", {
  id,
  scope: "private",
  value: {
    kind: "html",
    title: "전환 검증 HTML",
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
await api("/cuesheets", "POST", {
  id,
  title: "전환 검증 큐시트",
  airDate: null,
});
const usage = {
  ...htmlTransitionFixture().block.usage,
  workspaceId: workspace,
  cuesheetId: id,
  ref: { id: publication.id, revision: publication.revision },
};
await api(`/cuesheets/${id}`, "PUT", {
  expectedRevision: 1,
  title: "전환 검증 큐시트",
  airDate: null,
  items: [
    usage,
    {
      ...usage,
      id: "child-html",
      parentId: usage.id,
      title: "두 번째 트랙 HTML",
    },
  ],
});
let project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: "송출 흐름 검증 · 예시 화면",
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 2 },
    layout: {},
  })
).project;
for (const item of project.sequences[0]?.blocks ?? []) {
  project = (
    await api<{ project: PlayoutProject }>(
      `/playout-projects/${project.id}/commands`,
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.transitions",
          sequenceId: project.sequences[0]?.id,
          blockId: item.id,
          transitions: {
            in: { kind: "fade", durationMs: 300 },
            out: { kind: "fade", durationMs: 300 },
          },
        },
      },
    )
  ).project;
}

const browser = await chromium.launch();
const contexts = [];
const errors: string[] = [];
const checks: string[] = [];
try {
  const pages = [];
  for (const role of ["A", "B", "C"] as const) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    contexts.push(context);
    await context.route("**/api/v2/**", async (route) => {
      const url = new URL(route.request().url());
      url.host = "127.0.0.1:4184";
      await route.fulfill({
        response: await route.fetch({ url: url.toString() }),
      });
    });
    const page = await context.newPage();
    pages.push(page);
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await page.goto("http://127.0.0.1:5278/login/");
    await page
      .getByLabel("이메일", { exact: true })
      .fill(fixture.accounts[role].email);
    await page
      .getByLabel("비밀번호", { exact: true })
      .fill(fixture.accounts[role].password);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
    await page.goto(
      `http://127.0.0.1:5278/playout/${project.id}/?workspace=${workspace}`,
    );
    await expect(
      page.getByRole("region", { name: "송출 운영 대시보드" }),
    ).toBeVisible();
  }
  const [a, b, c] = pages;
  assert(a && b && c);
  const operators = a.getByRole("group", { name: "송출 담당", exact: true });
  const viewers = a.getByRole("group", { name: "조회 참여", exact: true });
  await expect(operators.getByRole("button")).toHaveCount(2, {
    timeout: 25000,
  });
  await expect(viewers.getByRole("button")).toHaveCount(1, { timeout: 25000 });
  await expect(
    a.getByRole("button", { name: "계정 메뉴", exact: true }),
  ).toHaveCount(0);
  await expect(a.getByRole("button", { name: /공동 조작/ })).toHaveCount(0);
  checks.push(
    "real Auth/API: two eligible operators, one viewer, removed menus",
  );
  await a.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  await expect(
    operators.getByRole("button", { name: /현재 조작자/ }),
  ).toHaveCount(1, { timeout: 25000 });
  await a.screenshot({ path: `${out}/guide-5.png` });
  const pvw = (page: typeof a) =>
    page.getByRole("spinbutton", { name: "미리보기 위치", exact: true });
  await pvw(a).fill("1");
  await pvw(a).press("Enter");
  await pvw(b).fill("2");
  await pvw(b).press("Enter");
  await expect(pvw(a)).toHaveValue("1");
  await expect(pvw(c)).toHaveValue("0");
  await operators.getByRole("button", { name: /인계 가능/ }).click();
  await a.getByRole("button", { name: /님에게 조작권 넘기기/ }).click();
  await expect(
    b.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible({ timeout: 25000 });
  await expect(
    a.getByRole("button", { name: "조작 중", exact: true }),
  ).toHaveCount(0);
  await expect(pvw(a)).toHaveValue("1");
  await expect(pvw(b)).toHaveValue("2");
  await expect(pvw(c)).toHaveValue("0");
  checks.push(
    "explicit A-to-B PGM handoff preserves all three independent PVW positions",
  );
  await expect(
    c.getByRole("button", { name: "타임라인 초기화", exact: true }),
  ).toBeDisabled();
  await expect(
    c.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeDisabled();
  for (const width of [1280, 1440, 1920]) {
    await b.setViewportSize({ width, height: 1000 });
    const bar = b.getByRole("region", { name: "송출 운영 대시보드" });
    const rect = await bar.boundingBox();
    assert(
      rect &&
        rect.height === 44 &&
        rect.x >= 0 &&
        rect.x + rect.width <= width + 1,
    );
    assert(
      await b.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await b.screenshot({ path: `${out}/${width}.png` });
  }
  checks.push(
    "dashboard fixed at 44px and fits 1280/1440/1920 desktop widths; viewer actions disabled",
  );
  await b.setViewportSize({ width: 1440, height: 1000 });
  await b.screenshot({ path: `${out}/guide-6.png` });
  await c
    .getByRole("link", { name: "송출 프로젝트 목록으로 돌아가기", exact: true })
    .click();
  await expect(viewers.getByRole("button")).toHaveCount(0, { timeout: 25000 });
  checks.push("leaving project removes viewer presence");
  await b.getByRole("button", { name: "조작 중", exact: true }).click();
  await b
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  await expect(
    b.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeVisible();
  const count = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal(count.rows[0].n, 0);
  assert.deepEqual(errors, []);
  checks.push("no output command, no page error");
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { workspace, projectId: project.id, checks, errors },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks, errors }));
} catch (error) {
  for (const [i, context] of contexts.entries()) {
    const page = context.pages()[0];
    if (page) {
      await page.screenshot({ path: `${out}/failure-${i}.png` });
      await writeFile(
        `${out}/failure-${i}.txt`,
        await page.locator("body").innerText(),
      );
    }
  }
  throw error;
} finally {
  await Promise.all(
    contexts.map((context) => context.unrouteAll({ behavior: "ignoreErrors" })),
  );
  await browser.close();
  await pool.end();
  server.kill();
  log.end();
}
