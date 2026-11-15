/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type {
  HtmlGraphicPublication,
  PlayoutExecutionSession,
  PlayoutProject,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-workflow/live";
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
const id = `workflow-${randomUUID().slice(0, 8)}`;
const document = htmlTransitionFixture().publication.document;
await api("/catalog/html", "POST", {
  id,
  scope: "private",
  value: {
    kind: "html",
    title: "전환 검증 HTML",
    description: "",
    width: 1920,
    height: 1080,
    html: document.html,
    document,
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
  workspaceId: fixture.workspace,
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

const sequence = project.sequences[0];
const first = sequence?.blocks[0];
const child = sequence?.blocks.find((b) => b.parentBlockId);
assert(sequence && first && child);
assert.equal(Math.min(...sequence.blocks.map((b) => b.startGu)), 1);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
await context.routeWebSocket("**", (socket) => socket.close());
const page = await context.newPage();
const errors: string[] = [];
let controllerId: string | null = null;
context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(20000);
const checks: string[] = [];
const sessions = async () =>
  (
    await api<{ sessions: PlayoutExecutionSession[] }>(
      `/playout-projects/${project.id}/sessions`,
    )
  ).sessions;
const state = async (kind: "rehearsal" | "live") => {
  const session = (await sessions()).find((s) => s.identity.kind === kind);
  assert(session);
  return session;
};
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
    `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await expect(
    page.getByRole("spinbutton", { name: "미리보기 위치", exact: true }),
  ).toHaveValue("0");
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  checks.push("one-click claim; new project begins with blank GU 0");
  controllerId = (await state("rehearsal")).lease.holder?.controllerId ?? null;
  const openOutput = async (kind: "rehearsal" | "live") => {
    const popup = context.waitForEvent("page");
    await page
      .getByRole("button", { name: "출력창 메뉴", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "출력 창 열기", exact: true })
      .click();
    const output = await popup;
    await output.waitForURL(
      (url) => url.searchParams.get("output") === "program",
    );
    await expect
      .poll(async () => (await state(kind)).renderer?.restored)
      .toBe(true);
    await page.bringToFront();
    return output;
  };
  const rehearsal = await openOutput("rehearsal");
  const seek = async (gu: number) => {
    const field = page.getByRole("spinbutton", {
      name: "미리보기 위치",
      exact: true,
    });
    await field.fill(String(gu));
    await field.press("Enter");
  };
  const take = async (
    mode: "rehearsal" | "live",
    gu: number,
    layerCount: number,
  ) => {
    await seek(gu);
    const previous = (await state(mode)).progress;
    await expect
      .poll(async () => (await state(mode)).pendingCommandId)
      .toBeNull();
    await page.locator(".playout-playhead-handle").focus();
    await page.keyboard.press("Space");
    await expect
      .poll(async () => (await state(mode)).progress)
      .toBeGreaterThan(previous);
    const result = await state(mode);
    assert.equal(result.observed.snapshot.layers.length, layerCount);
    return result;
  };
  await take("rehearsal", first.startGu, 1);
  checks.push(
    "first track alone at its start; second track outside playhead is excluded",
  );
  const observed = await take("rehearsal", child.startGu, 2);
  const control = page.getByRole("group", { name: "출력 제어", exact: true });
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  const owner = observed.lease.holder;
  const timeline = await page.locator(".playout-timeline").elementHandle();
  assert(timeline);
  for (const name of ["작업 수정", "변경 검토", "송출"]) {
    await page.getByRole("button", { name: "화면 구성", exact: true }).click();
    await page
      .getByRole("dialog", { name: "화면 구성", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await page.keyboard.press("Escape");
    assert(
      await timeline.evaluate(
        (node) => node === window.document.querySelector(".playout-timeline"),
      ),
    );
    const unchanged = await state("rehearsal");
    assert.equal(unchanged.progress, observed.progress);
    assert.equal(unchanged.observed.hash, observed.observed.hash);
    await expect(
      page.locator(".playout-monitor.pgm [data-local-pgm]"),
    ).toHaveAttribute("data-local-pgm", "confirmed");
  }
  checks.push(
    "workspace views preserve the timeline DOM and confirmed renderer output without new commands",
  );

  checks.push("parent and child appear only at their overlapping GU");
  const beforeMode = await state("rehearsal");
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  await expect
    .poll(async () =>
      (await sessions()).some((item) => item.identity.kind === "live"),
    )
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  assert.deepEqual((await state("live")).lease.holder, owner);
  assert.equal((await state("live")).observed.snapshot.layers.length, 2);
  assert.equal(
    (await state("live")).identity.sessionId,
    beforeMode.identity.sessionId,
  );
  assert.equal(
    (await state("live")).renderer?.bootId,
    beforeMode.renderer?.bootId,
  );
  assert.equal((await state("live")).observed.hash, observed.observed.hash);
  assert.equal((await sessions()).length, 1);
  checks.push(
    "live switch retains operator, session, boot and graphics in one renderer",
  );
  const live = rehearsal;
  await expect(live.locator("#rehearsal-notice")).toBeHidden();
  await take("live", first.startGu, 1);
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await expect(
    page.locator(".playout-monitor.pgm [data-local-pgm]"),
  ).toHaveAttribute("data-local-pgm", "confirmed");
  assert.equal((await sessions()).length, 1);
  await live.screenshot({ path: `${out}/live-output.png` });
  await page.screenshot({ path: `${out}/workspace-live.png` });
  const wasDark = await page.evaluate(() =>
    window.document.documentElement.classList.contains("dark"),
  );
  for (const width of [1280, 1440, 1920])
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(
        (dark) =>
          window.document.documentElement.classList.toggle("dark", dark),
        theme === "dark",
      );
      const bounds = await control.boundingBox();
      assert(bounds);
      assert(
        bounds.x >= 0 && bounds.x + bounds.width <= width,
        `Control fits ${width}px ${theme}`,
      );
      await page.screenshot({
        path: `${out}/output-control-${width}-${theme}.png`,
      });
    }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(
    (dark) => window.document.documentElement.classList.toggle("dark", dark),
    wasDark,
  );
  checks.push(
    "compact fixed output actions fit 1280/1440/1920 with both global theme classes",
  );
  checks.push(
    "real independent live renderer applies one first-track layer; PGM watches live mode only",
  );
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect
    .poll(async () => (await state("live")).observed.snapshot.layers.length)
    .toBe(0);
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await page.screenshot({ path: `${out}/workspace-stopped.png` });
  checks.push("current renderer confirms live CUT; header labels remain fixed");
  await page.getByRole("radio", { name: "리허설", exact: true }).click();
  await expect(
    page.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeChecked();
  assert.equal((await state("rehearsal")).observed.snapshot.layers.length, 0);
  await expect(rehearsal.locator("#rehearsal-notice")).toBeHidden();
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeEnabled();
  assert((await sessions()).every((s) => s.lease.holder === null));
  checks.push(
    "one CUT stops the shared output in both modes; release clears the project lease",
  );
  await rehearsal.close();
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/validation.json`,
    JSON.stringify(
      { workspace: fixture.workspace, projectId: project.id, checks, errors },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks: checks.length,
      errors: errors.length,
      projectId: project.id,
    }),
  );
} finally {
  try {
    // Keep a failed assertion from leaving this new fixture's web output active.
    for (const s of await sessions()) {
      if (
        !controllerId ||
        s.lease.holder?.controllerId !== controllerId ||
        (s.lease.expiresAtMs ?? 0) <= Date.now()
      )
        continue;
      if (s.observed.snapshot.layers.length || s.pendingCommandId) {
        await api(
          `/playout-projects/${project.id}/sessions/${s.identity.sessionId}/commands`,
          "POST",
          {
            controllerId,
            epoch: s.lease.epoch,
            expectedProgress: s.progress,
            expectedObservedHash: s.observed.hash,
            expiresAtMs: Date.now() + 15000,
            command: { kind: "cut" },
          },
        );
        await expect
          .poll(async () => {
            const current = await state(s.identity.kind);
            return (
              current.observed.snapshot.layers.length === 0 &&
              current.pendingCommandId === null
            );
          })
          .toBe(true);
      }
    }
    const controlled = (await sessions()).find(
      (s) =>
        controllerId &&
        s.lease.holder?.controllerId === controllerId &&
        (s.lease.expiresAtMs ?? 0) > Date.now(),
    );
    if (controlled)
      await api(
        `/playout-projects/${project.id}/sessions/${controlled.identity.sessionId}/lease`,
        "POST",
        {
          kind: "release",
          controllerId,
          expectedEpoch: controlled.lease.epoch,
        },
      );
  } finally {
    await browser.close();
  }
}
