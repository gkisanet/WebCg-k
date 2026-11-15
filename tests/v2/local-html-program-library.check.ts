/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type {
  CatalogRecord,
  HtmlGraphicPublication,
  PlayoutProject,
} from "@webcg/contracts";
import { isCuesheetHtml } from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/html-program-library";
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
  const response = await fetch(`http://127.0.0.1:4183${base}${path}`, {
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
// The execution fixture may stop before its old UI grants qualification.
// Qualify only this disposable workspace's authenticated owner through the API.
const actorId = JSON.parse(
  Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
).sub as string;
const operators = await api<{
  items: { actorId: string; allowed: boolean; authorityRevision: number }[];
}>("/rehearsal-operators");
const operator = operators.items.find((item) => item.actorId === actorId);
assert(operator);
if (!operator.allowed)
  await api(`/rehearsal-operators/${actorId}`, "PUT", {
    allowed: true,
    expectedRevision: operator.authorityRevision,
  });
const tag = randomUUID().slice(0, 8),
  programA = `html-a-${tag}`,
  programB = `html-b-${tag}`,
  prefix = `매핑 검증 ${tag}`;
await api("/programs", "POST", {
  id: programA,
  title: `HTML 프로그램 A ${tag}`,
});
await api("/programs", "POST", {
  id: programB,
  title: `HTML 프로그램 B ${tag}`,
});
const browser = await chromium.launch(),
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
await context.routeWebSocket("**", (socket) => socket.close());
await context.route("**/api/v2/**", async (route) => {
  try {
    const u = new URL(route.request().url());
    const r = await route.fetch({
      url: `http://127.0.0.1:4183${u.pathname}${u.search}`,
    });
    await route.fulfill({ response: r });
  } catch {
    try {
      await route.abort();
    } catch {}
  }
});
const page = await context.newPage(),
  errors: string[] = [],
  checks: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(30000);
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
    `http://127.0.0.1:5278/html-graphics/?workspace=${fixture.workspace}&program=${programA}`,
  );
  await page
    .getByRole("button", { name: "새 HTML 그래픽", exact: true })
    .click();
  const creation = page.getByRole("dialog", { name: "새 HTML 그래픽" });
  await expect(creation).toBeVisible();
  await expect(
    creation.getByRole("combobox", { name: "프로그램", exact: true }),
  ).toHaveValue(programA);
  await creation
    .getByLabel("HTML 그래픽 이름", { exact: true })
    .fill(`${prefix} A`);
  const createdResponse = page.waitForResponse(
    (r) => r.url().endsWith("/catalog/html") && r.request().method() === "POST",
  );
  await creation
    .getByRole("button", { name: "HTML 그래픽 만들기", exact: true })
    .click();
  const created = await createdResponse;
  assert.equal(created.status(), 201);
  const source = (await created.json()) as CatalogRecord;
  assert.equal(source.value.programId, programA);
  checks.push(
    "HTML creation inherits the current program and persists its mapping",
  );
  await page
    .getByRole("button", { name: "라이브러리에 게시", exact: true })
    .click();
  const publish = page.getByRole("dialog", { name: "HTML 그래픽 게시" });
  await expect(
    publish.getByRole("combobox", { name: "프로그램", exact: true }),
  ).toHaveValue(programA);
  const publicationResponse = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/catalog/html/${source.id}/publications`) &&
      r.request().method() === "POST",
  );
  await publish
    .getByRole("button", { name: "검사 후 게시", exact: true })
    .click();
  const response = await publicationResponse;
  assert.equal(response.status(), 200);
  const pubA = (await response.json()) as HtmlGraphicPublication;
  assert.equal(pubA.programId, programA);
  await expect(publish).not.toBeVisible();
  checks.push(
    "publication defaults to the created program and fixes the playout mapping",
  );
  const others: HtmlGraphicPublication[] = [];
  for (const [programId, suffix] of [
    [programB, "B"],
    [null, "공용"],
  ] as const) {
    const id = `html-${suffix}-${tag}`;
    await api("/catalog/html", "POST", {
      id,
      scope: "private",
      value: { ...source.value, title: `${prefix} ${suffix}`, programId },
    });
    others.push(
      await api<HtmlGraphicPublication>(
        `/catalog/html/${id}/publications`,
        "POST",
        { expectedRevision: 1, programId },
      ),
    );
  }
  const common = others[1];
  assert(common);
  const projectId = `html-map-${tag}`;
  await api("/cuesheets", "POST", {
    id: projectId,
    title: `${prefix} 큐시트`,
    airDate: null,
    programId: programA,
  });
  const usage = {
    ...htmlTransitionFixture().block.usage,
    workspaceId: fixture.workspace,
    cuesheetId: projectId,
    htmlInputs: {},
    htmlStep: common.document.steps[0]?.id,
    ref: { id: common.id, revision: common.revision },
  };
  await api(`/cuesheets/${projectId}`, "PUT", {
    expectedRevision: 1,
    title: `${prefix} 큐시트`,
    airDate: null,
    items: [usage],
  });
  const project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: projectId,
      title: `${prefix} 송출`,
      outlet: "1TV",
      cuesheet: { id: projectId, expectedRevision: 2 },
      layout: {},
    })
  ).project;
  assert.equal(project.programId, programA);
  await page.goto(
    `http://127.0.0.1:5278/playout/${projectId}/?workspace=${fixture.workspace}`,
  );
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "HTML 제어", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const panel = page.locator('[data-panel-body="html"]');
  await expect(page.locator('[data-panel-body="timeline"]')).toBeHidden();
  await expect(panel.getByLabel("HTML 프로그램 범위")).toHaveValue("program");
  await panel.getByLabel("HTML 그래픽 검색").fill(prefix);
  await panel.getByRole("button", { name: "검색", exact: true }).click();
  await expect(
    panel.getByRole("button", {
      name: `${prefix} A 불러오기`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", {
      name: `${prefix} 공용 불러오기`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", {
      name: `${prefix} B 불러오기`,
      exact: true,
    }),
  ).toHaveCount(0);
  checks.push(
    "HTML panel opens only current-program and common publications by default",
  );
  await panel.getByLabel("HTML 프로그램 범위").selectOption("common");
  await expect(
    panel.getByRole("button", {
      name: `${prefix} 공용 불러오기`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", {
      name: `${prefix} A 불러오기`,
      exact: true,
    }),
  ).toHaveCount(0);
  await panel.getByLabel("HTML 프로그램 범위").selectOption("all");
  await expect(
    panel.getByRole("button", {
      name: `${prefix} B 불러오기`,
      exact: true,
    }),
  ).toBeVisible();
  checks.push(
    "common-only and explicit all-program scope never leak into the default scope",
  );
  await panel.getByLabel("HTML 프로그램 범위").selectOption("program");
  await panel
    .getByRole("button", {
      name: `${prefix} A 불러오기`,
      exact: true,
    })
    .click();
  await expect(
    panel.getByRole("article", { name: `${prefix} A 제어 카드`, exact: true }),
  ).toBeVisible();
  await expect(
    panel.locator(
      `.html-cards-library [data-thumbnail-ref="html:${pubA.id}@${pubA.revision}"]`,
    ),
  ).toHaveAttribute("data-thumbnail-state", /poster|playing/, {
    timeout: 60000,
  });
  await page.screenshot({ path: `${out}/program-html-picker.png` });
  const updated = await api<{ project: PlayoutProject }>(
    `/playout-projects/${projectId}`,
  );
  const entries = updated.project.sequences.flatMap((s) => [
    ...s.blocks,
    ...(s.waiting ?? []),
  ]);
  assert(
    entries.some(
      (entry) =>
        isCuesheetHtml(entry.usage) &&
        entry.usage.ref.id === pubA.id &&
        entry.usage.ref.revision === pubA.revision,
    ),
  );
  const sessions = await api<{ sessions: unknown[] }>(
    `/playout-projects/${projectId}/sessions`,
  );
  assert.equal(sessions.sessions.length, 0);
  checks.push(
    "import pins the selected publication in an independent control card without sending output",
  );
  await page.screenshot({ path: `${out}/html-panel-imported.png` });
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ programA, programB, projectId, checks, errors }, null, 2),
  );
  console.log(JSON.stringify({ checks: checks.length, errors: errors.length }));
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await browser.close();
}
