/** Actual Auth/API gap selection and reversible ripple placement; only a new disposable project, no output commands. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { type PlayoutProject, placePlayoutBlocks } from "@webcg/contracts";
import {
  removeTimelineGap,
  timelineGaps,
} from "../../apps/studio/src/features/playout/timeline-editing";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-empty-gap/actual";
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
const original = (
  await api<{ project: PlayoutProject }>("/playout-projects/hd")
).project;
const cue = await api<{ cuesheet: { revision: number } }>(
  `/cuesheets/${original.source.cuesheetId}`,
);
const project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id: `empty-gap-review-${randomUUID().slice(0, 8)}`,
    title: "빈 공간 리플 편집 검증",
    outlet: "1TV",
    cuesheet: {
      id: original.source.cuesheetId,
      expectedRevision: cue.cuesheet.revision,
    },
    layout: {},
  })
).project;

const sequence = project.sequences[0];
assert(sequence);
const gap = timelineGaps(sequence).find(
  (item) => item.trackId === sequence.tracks[0]?.id,
);
assert(gap, "Expected root graphics with a bounded empty gap");
const track = sequence.tracks.find((item) => item.id === gap.trackId);
assert(track);
const expected = removeTimelineGap(sequence, gap);
const expectedSequence = placePlayoutBlocks(sequence, expected, true);
const geometry = (p: PlayoutProject) =>
  p.sequences[0]?.blocks.map((b) => [b.id, b.startGu, b.widthGu, b.trackId]);
const expectedGeometry = sequence.blocks.map((b) => [
  b.id,
  expected.find((p) => p.blockId === b.id)?.startGu ?? b.startGu,
  b.widthGu,
  b.trackId,
]);
const readProject = async () =>
  (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
    .project;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.context().routeWebSocket("**", (socket) => socket.close());
await page.addInitScript("globalThis.__name = value => value");
page.setDefaultTimeout(20000);
const errors: string[] = [],
  outputCommands: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/sessions/**/commands", (route) => {
  outputCommands.push(route.request().url());
  return route.abort();
});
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
  await expect(page.locator(".playout-workspace")).toBeVisible();
  const position = page.getByLabel("미리보기 위치", { exact: true });
  const beforePosition = await position.inputValue();
  const empty = page.getByRole("button", {
    name: `${track.title} 빈 공간 ${gap.startGu}–${gap.endGu} · ${gap.endGu - gap.startGu}칸`,
    exact: true,
  });
  await empty.click();
  await expect(empty).toHaveAttribute("aria-pressed", "true");
  await expect(position).toHaveValue(beforePosition);
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(0);
  await page.screenshot({ path: `${out}/selected-gap.png` });
  await empty.focus();
  await empty.press("Delete");
  await expect
    .poll(async () => geometry(await readProject()))
    .toEqual(expectedGeometry);
  const after = await readProject();
  assert.deepEqual(
    after.sequences[0]?.blocks.map((b) => [
      b.id,
      b.usage,
      b.widthGu,
      b.steps,
      b.transitions,
    ]),
    expectedSequence.blocks.map((b) => [
      b.id,
      b.usage,
      b.widthGu,
      b.steps,
      b.transitions,
    ]),
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => geometry(await readProject()))
    .toEqual(geometry(project));
  assert.deepEqual(
    (await readProject()).sequences[0]?.blocks.map((b) => b.transitions),
    sequence.blocks.map((b) => b.transitions),
  );
  const freshEmpty = page.getByRole("button", {
    name: `${track.title} 빈 공간 ${gap.startGu}–${gap.endGu} · ${gap.endGu - gap.startGu}칸`,
    exact: true,
  });
  await expect(freshEmpty).toBeVisible();
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  await expect
    .poll(async () => geometry(await readProject()))
    .toEqual(expectedGeometry);
  await page.reload();
  await expect(page.locator(".playout-block")).toHaveCount(
    sequence.blocks.length,
  );
  assert.deepEqual(geometry(await readProject()), expectedGeometry);
  assert.deepEqual(
    (await readProject()).sequences[0]?.blocks.map((b) => b.transitions),
    expectedSequence.blocks.map((b) => b.transitions),
  );
  await page.screenshot({ path: `${out}/gap-removed.png` });
  assert.deepEqual(errors, []);
  assert.deepEqual(outputCommands, []);
  const checks = [
    "native empty-grid selection with highlight",
    "gap selection preserves PVW and clears graphic selection",
    "Delete closes selected gap using actual API",
    "all graphics/input preserved; newly touching OUT/IN become CUT",
    "every later block on the selected track moves by the selected width",
    "keyboard undo restores full geometry and transitions",
    "redo closes the gap again",
    "reload retains server geometry",
    "no output commands or browser errors",
  ];
  await writeFile(
    `${out}/validation.json`,
    JSON.stringify(
      {
        projectId: project.id,
        workspace: fixture.workspace,
        gap,
        checks,
        outputCommands,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    `Actual empty-gap workflow: ${checks.length} checks passed; no output commands`,
  );
} finally {
  await browser.close();
}
