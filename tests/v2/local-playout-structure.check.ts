/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { PlayoutProject } from "@webcg/contracts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-structure";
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
let project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id: `structure-review-${randomUUID().slice(0, 8)}`,
    title: "복제·삭제·화면 탐색 검증",
    outlet: "1TV",
    cuesheet: {
      id: original.source.cuesheetId,
      expectedRevision: cue.cuesheet.revision,
    },
    layout: {},
  })
).project;
const sequence = project.sequences[0],
  child = sequence?.blocks.find((block) => !!block.parentBlockId),
  parent = sequence?.blocks.find(
    (block) =>
      !block.parentBlockId &&
      sequence.blocks.some((item) => item.parentBlockId === block.id),
  ),
  last = sequence?.blocks.filter((block) => !block.parentBlockId).at(-1);
assert(sequence && child && parent && last && last.id !== parent.id);
const readProject = async () =>
  (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
    .project;
project = (
  await api<{ project: PlayoutProject }>(
    `/playout-projects/${project.id}/commands`,
    "POST",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "marker.upsert",
        sequenceId: sequence.id,
        marker: {
          id: "far-marker",
          gu: 160,
          label: "확대 기준",
          note: "",
          color: "#112233",
        },
      },
    },
  )
).project;
project = (
  await api<{ project: PlayoutProject }>(
    `/playout-projects/${project.id}/commands`,
    "POST",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "sequence.time-plan",
        sequenceId: sequence.id,
        events: [
          { id: "take-parent", blockId: parent.id, action: "take", delayMs: 0 },
        ],
      },
    },
  )
).project;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(15000);
await page.addInitScript("globalThis.__name=value=>value");
const errors: string[] = [],
  writes: string[] = [],
  checks: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() !== "GET" && new URL(r.url()).pathname.startsWith(base))
    writes.push(new URL(r.url()).pathname);
});
await page.route("**/sessions/**/commands", (route) => route.abort());
const check = (label: string) => {
  checks.push(label);
  console.log(label);
};
const timeline = page.getByRole("region", { name: "시퀀스 타임라인" });
const shell = (id: string) =>
  page.locator(`.playout-block-shell[data-block-id="${id}"]`);
const blocks = async () => (await readProject()).sequences[0]?.blocks ?? [];
const originalIds = sequence.blocks.map((b) => b.id);
const branches = sequence.blocks.filter(
  (b) => b.id === parent.id || b.parentBlockId === parent.id,
);
const focus = () => timeline.focus();
const undo = async () => {
  await expect(
    page.getByRole("button", { name: "배치 실행 취소", exact: true }),
  ).toBeEnabled();
  await focus();
  await page.keyboard.press("Control+z");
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
  await shell(parent.id).locator(".playout-block").click();
  let drop = true;
  await page.route(
    `**/playout-projects/${project.id}/commands`,
    async (route) => {
      if (drop) {
        drop = false;
        await route.fetch();
        await route.abort("failed");
      } else await route.continue();
    },
  );
  await page.keyboard.press("Control+d");
  await expect(
    page.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  const savedCopies = (await blocks()).filter(
    (b) => !originalIds.includes(b.id),
  );
  assert.equal(savedCopies.length, branches.length);
  await page
    .getByRole("button", { name: "저장 결과 확인", exact: true })
    .click();
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(branches.length);
  assert(savedCopies.every((b) => b.sourceOrigin?.kind === "publication"));
  await page.screenshot({ path: `${out}/duplicated.png` });
  check(
    "Ctrl+D duplicates a parent and its descendants once; lost response recovery selects independent copies",
  );
  await undo();
  await expect
    .poll(async () => (await blocks()).map((b) => b.id))
    .toEqual(originalIds);
  await page.keyboard.press("Control+Shift+z");
  await expect
    .poll(async () =>
      (await blocks())
        .filter((b) => !originalIds.includes(b.id))
        .map((b) => b.id),
    )
    .toEqual(savedCopies.map((b) => b.id));
  const copiedParent = savedCopies.find((b) => !b.parentBlockId);
  assert(copiedParent);
  await shell(copiedParent.id).locator(".playout-block").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect
    .poll(
      async () =>
        (await blocks()).find((b) => b.id === copiedParent.id)?.startGu,
    )
    .toBe(copiedParent.startGu + 1);
  await undo();
  await expect
    .poll(
      async () =>
        (await blocks()).find((b) => b.id === copiedParent.id)?.startGu,
    )
    .toBe(copiedParent.startGu);
  await undo();
  await expect
    .poll(async () => (await blocks()).map((b) => b.id))
    .toEqual(originalIds);
  check(
    "Undo/redo keeps copy IDs and works across structural edits and a later geometry edit",
  );
  await shell(parent.id).locator(".playout-block").click();
  const beforeCancel = writes.length;
  await page.keyboard.press("Delete");
  await expect(page.getByRole("dialog")).toContainText(
    `하위 블록을 포함한 ${branches.length}개`,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(timeline).toBeFocused();
  assert.equal(writes.length, beforeCancel);
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `${branches.length}개 삭제`, exact: true })
    .click();
  await expect
    .poll(async () => (await blocks()).length)
    .toBe(originalIds.length - branches.length);
  assert.equal((await readProject()).sequences[0]?.timePlan?.length, 0);
  await undo();
  await expect
    .poll(async () => (await blocks()).map((b) => b.id))
    .toEqual(originalIds);
  assert.deepEqual(
    (await readProject()).sequences[0]?.timePlan,
    project.sequences[0]?.timePlan,
  );
  check(
    "Delete reviews descendant scope, Escape sends nothing, undo restores block order and timing; no ripple",
  );
  const gu = page.getByRole("spinbutton", { name: "미리보기 위치" });
  await gu.focus();
  const beforeKeys = writes.length;
  await page.keyboard.press("Control+d");
  await page.keyboard.press("Delete");
  assert.equal(writes.length, beforeKeys);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const scroll = page.locator(".playout-timeline-scroll");
  await scroll.evaluate((node) => {
    node.scrollLeft = 900;
  });
  const bounds = await scroll.boundingBox();
  assert(bounds);
  const x = bounds.x + 450,
    y = bounds.y + 35;
  const anchor = async () =>
    scroll.evaluate((node, offset) => {
      const select = document.querySelector<HTMLSelectElement>(
        'select[aria-label="타임라인 확대"]',
      );
      return (node.scrollLeft + offset - 100) / (50 * Number(select?.value));
    }, 450);
  const beforeZoom = await anchor();
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -180);
  await page.keyboard.up("Control");
  await expect
    .poll(async () =>
      Number(
        await page.getByLabel("타임라인 확대", { exact: true }).inputValue(),
      ),
    )
    .toBeGreaterThan(1);
  assert(Math.abs((await anchor()) - beforeZoom) < 0.1);
  const beforeShift = await scroll.evaluate((node) => node.scrollLeft);
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 180);
  await page.keyboard.up("Shift");
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(beforeShift + 100);
  await focus();
  const beforePan = await scroll.evaluate((node) => node.scrollLeft);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(x - 140, y, { steps: 6 });
  await page.mouse.up({ button: "middle" });
  await expect
    .poll(() => scroll.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(beforePan + 100);
  assert.equal(writes.length, beforeKeys);
  check(
    "Input fields ignore editing shortcuts; Ctrl+wheel preserves GU anchor, Shift+wheel and middle-button drag pan without writes",
  );
  await page.reload();
  await timeline.waitFor();
  await expect
    .poll(async () => (await blocks()).map((b) => b.id))
    .toEqual(originalIds);
  const current = await readProject();
  assert.deepEqual(current.source, project.source);
  assert.deepEqual(
    current.sequences[0]?.markers,
    project.sequences[0]?.markers,
  );
  assert.equal(writes.filter((path) => path.includes("/sessions/")).length, 0);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: `${out}/final.png` });
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ projectId: project.id, checks, writes, errors }, null, 2),
  );
  console.log(
    JSON.stringify({
      checks: checks.length,
      writes: writes.length,
      errors,
      out,
    }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
