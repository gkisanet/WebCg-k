/** Real Auth/API acceptance. Creates only new records in the disposable
 * execution fixture; never starts a session or sends an output command. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { PlayoutProject } from "@webcg/contracts";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/workflow-entry";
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
const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${unsigned}.${createHmac("sha256", secrets.jwt).update(unsigned).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert.equal(login.status, 200);
const token = ((await login.json()) as { access_token: string }).access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
const apiOrigin = process.env.WEBCG_V2_ENTRY_API ?? "http://127.0.0.1:4280";
const origin = "http://127.0.0.1:5278";
const run = randomUUID().slice(0, 8);
const programId = `workflow-entry-${run}`;
const checks: string[] = [];
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${apiOrigin}${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const source = (await api<{ project: PlayoutProject }>("/playout-projects/hd"))
  .project.source;
await api("/programs", "POST", {
  id: programId,
  title: `업무 연결 검증 ${run}`,
});
const date = (offset: number) => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
};
const records: CuesheetRecord[] = [];
for (const [suffix, offset] of [
  ["past", -1],
  ["later", 7],
  ["nearest", 1],
] as const) {
  records.push(
    await api<CuesheetRecord>("/cuesheets/copies", "POST", {
      id: `${programId}-${suffix}`,
      sourceId: source.cuesheetId,
      title: `업무 연결 ${suffix} ${run}`,
      airDate: date(offset),
      programId,
    }),
  );
}
const projects: PlayoutProject[] = [];
for (const [index, record] of records.entries()) {
  projects.push(
    (
      await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
        id: `${programId}-${index}`,
        title: record.cuesheet.title,
        outlet: "1TV",
        cuesheet: {
          id: record.cuesheet.id,
          expectedRevision: record.cuesheet.revision,
        },
        layout: {},
      })
    ).project,
  );
}
const chosen = records[2];
const nearest = projects[2];
assert(chosen && nearest);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  timezoneId: "UTC",
});
page.setDefaultTimeout(30000);
const errors: string[] = [],
  writes: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  const path = new URL(request.url()).pathname;
  if (path.startsWith(base) && !["GET", "HEAD"].includes(request.method()))
    writes.push(path);
});
const url = (path: string, params: Record<string, string> = {}) =>
  `${origin}${path}?${new URLSearchParams({ workspace: fixture.workspace, ...params })}`;
try {
  await page.goto(`${origin}/login/`);
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await page.goto(url(`/programs/${programId}/`, { tab: "overview" }));
  const upcoming = page.getByRole("link", { name: /^다음 방송 / });
  await expect(upcoming).toContainText(date(1));
  await expect(upcoming).toHaveAttribute(
    "href",
    new RegExp(`/playout/${nearest.id}/`),
  );
  await page.screenshot({ path: `${out}/next-broadcast.png`, fullPage: true });
  checks.push(
    "ID order and past broadcast do not override the nearest future project",
  );

  await page.goto(url("/cuesheets/", { program: programId }));
  const row = page.getByRole("row").filter({ hasText: chosen.cuesheet.title });
  await row.getByRole("link", { name: "프로젝트 만들기", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "큐시트에서 프로젝트 만들기",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByLabel("프로젝트 원본 큐시트", { exact: true }),
  ).toHaveValue(chosen.cuesheet.id);
  await expect(dialog.getByLabel("프로젝트명", { exact: true })).toHaveValue(
    chosen.cuesheet.title,
  );
  await expect(dialog).toContainText(
    `r${chosen.cuesheet.revision}을 고정합니다.`,
  );
  await dialog.locator("summary").filter({ hasText: "기존 프로젝트" }).click();
  await expect(
    dialog.getByRole("link", { name: `${nearest.title} · 1TV`, exact: true }),
  ).toHaveAttribute("href", new RegExp(`/playout/${nearest.id}/`));
  assert.equal(writes.length, 0);
  await page.screenshot({ path: `${out}/create-from-cue.png`, fullPage: true });
  checks.push(
    "cue action opens the selected creation dialog with revision and existing projects without writing",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page).not.toHaveURL(/create=project/);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "송출 프로젝트", exact: true }),
  ).toBeVisible();
  await expect(dialog).not.toBeVisible();
  checks.push(
    "dismissed creation intent is removed and does not reopen on reload",
  );

  await page.goto(
    url("/playout/", { cue: chosen.cuesheet.id, create: "project" }),
  );
  await expect(dialog).toBeVisible();
  const title = `업무 연결 생성 ${run}`;
  await dialog.getByLabel("프로젝트명", { exact: true }).fill(title);
  const receipt = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `${base}/playout-projects` &&
      response.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "프로젝트 만들기", exact: true })
    .click();
  const response = await receipt;
  assert.equal(response.status(), 201);
  const created = ((await response.json()) as { project: PlayoutProject })
    .project;
  await expect(page).toHaveURL(new RegExp(`/playout/${created.id}/`));
  assert.equal(created.source.cuesheetId, chosen.cuesheet.id);
  assert.equal(created.source.revision, chosen.cuesheet.revision);
  assert.equal(created.title, title);
  assert.equal(
    writes.filter((path) => path === `${base}/playout-projects`).length,
    1,
  );
  assert.equal(writes.filter((path) => path.includes("/sessions")).length, 0);
  checks.push(
    "explicit creation pins the selected revision once and never starts output",
  );

  await page.goto(
    url("/playout/", { cue: `missing-${run}`, create: "project" }),
  );
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText(
    "연결된 큐시트를 찾을 수 없습니다",
  );
  await expect(
    dialog.getByRole("button", { name: "프로젝트 만들기", exact: true }),
  ).toBeDisabled();
  checks.push(
    "missing linked cue cannot create a project until an accessible source is selected",
  );
  assert.deepEqual(errors, []);
} finally {
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ programId, checks, errors, writes }, null, 2),
  );
  await browser.close();
}
console.log(
  JSON.stringify({
    checks: checks.length,
    errors: errors.length,
    writes: writes.length,
  }),
);
