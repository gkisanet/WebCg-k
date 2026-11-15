/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { PlayoutProject } from "@webcg/contracts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-editing";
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
    id: `editing-review-${randomUUID().slice(0, 8)}`,
    title: "타임라인 직접 편집 검증",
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
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.context().routeWebSocket("**", (socket) => socket.close());
page.setDefaultTimeout(15000);
// tsx preserves function names inside serialized browser callbacks.
await page.addInitScript("globalThis.__name = value => value");
const errors: string[] = [],
  writes: string[] = [],
  checks: string[] = [];
const record = (label: string) => {
  checks.push(label);
  console.log(label);
};
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (
    new URL(request.url()).pathname.startsWith(base) &&
    request.method() !== "GET"
  )
    writes.push(new URL(request.url()).pathname);
});
await page.route("**/sessions/**/commands", (route) => route.abort());
const shell = (id: string) =>
  page.locator(`.playout-block-shell[data-block-id="${id}"]`);
const blockButton = (id: string) => shell(id).locator(".playout-block");
const geometry = (value: PlayoutProject) =>
  value.sequences[0]?.blocks.map(({ id, startGu, widthGu, trackId }) => ({
    id,
    startGu,
    widthGu,
    trackId,
  }));
const saved = async (id: string) =>
  (await readProject()).sequences[0]?.blocks.find((block) => block.id === id);
async function undo() {
  const button = page.getByRole("button", {
    name: "배치 실행 취소",
    exact: true,
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect
    .poll(async () => geometry(await readProject()))
    .toEqual(geometry(project));
  await expect(
    page.getByRole("button", { name: "배치 다시 실행", exact: true }),
  ).toBeEnabled();
}
async function startDrag(id: string, dx: number, dy = 0) {
  const r = await blockButton(id).boundingBox();
  assert(r);
  const x = r.x + Math.min(r.width / 2, 40),
    y = r.y + 12;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
}
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible({ timeout: 30000 });
  await page.goto(
    `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await expect(page.locator(".playout-timeline")).toBeVisible();
  await expect(blockButton(last.id)).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".playout-work-body")
        .evaluate((element) => getComputedStyle(element).display),
    )
    .toBe("flex");
  const sizes = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1920, 1080],
  ]) {
    assert(width && height);
    await page.setViewportSize({ width, height });
    await expect(
      page.getByRole("separator", { name: "모니터와 타임라인 영역 조절" }),
    ).toHaveAttribute("aria-valuenow", String(Math.round(height * 0.45 - 90)));
    const measurement = await page.evaluate(() => {
      const box = (selector: string) => {
        const node = document.querySelector(selector);
        assertNode(node);
        const r = node.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      };
      function assertNode(node: Element | null): asserts node is Element {
        if (!node) throw new Error("Missing layout node");
      }
      const body = document.querySelector(".playout-work-body");
      assertNode(body);
      return {
        width: innerWidth,
        height: innerHeight,
        documentHeight: document.documentElement.scrollHeight,
        bodyScroll: body.scrollHeight - body.clientHeight,
        pvw: box(".pvw .playout-monitor-frame"),
        pgm: box(".pgm .playout-monitor-frame"),
        timeline: box(".playout-timeline"),
        tracks: box(".playout-timeline-scroll"),
        row: box(".playout-track"),
      };
    });
    assert(
      measurement.bodyScroll <= 1 && measurement.documentHeight <= height,
      JSON.stringify(measurement),
    );
    assert(measurement.timeline.y + measurement.timeline.h <= height);
    if (width === 1440) {
      assert(
        measurement.pvw.w >= 530 &&
          measurement.pgm.w >= 530 &&
          measurement.timeline.h >= 310,
        JSON.stringify(measurement),
      );
      assert(
        measurement.tracks.h >= 28 + measurement.row.h * 3,
        JSON.stringify(measurement),
      );
    }
    sizes.push(measurement);
    await page.screenshot({ path: `${out}/workspace-${width}.png` });
  }
  await writeFile(`${out}/layout.json`, JSON.stringify(sizes, null, 2));
  record(
    "Three desktop viewports keep monitors and timeline visible; 1440px fits three tracks, two 530px monitors and a 315px automatic timeline",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await blockButton(child.id).click();
  await blockButton(last.id).click({ modifiers: ["Control"] });
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(2);
  await blockButton(last.id).click({ modifiers: ["Control"] });
  await blockButton(child.id).click({ modifiers: ["Control"] });
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(0);
  await blockButton(parent.id).click();
  await blockButton(last.id).click({ modifiers: ["Shift"] });
  assert(
    (await page.locator('.playout-block[data-selected="true"]').count()) > 1,
  );
  record("Ctrl toggles to an empty selection; Shift extends an ordered range");
  // Drag from empty track space over the whole stack.
  const content = await page.locator(".playout-timeline-content").boundingBox();
  assert(content);
  await page.mouse.move(content.x + 800, content.y + 160);
  await page.mouse.down();
  await page.mouse.move(content.x + 102, content.y + 29, { steps: 10 });
  await expect(page.locator(".playout-selection-box")).toBeVisible();
  await page.mouse.up();
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(sequence.blocks.length);
  await startDrag(parent.id, 100);
  await page.mouse.up();
  await expect
    .poll(async () => (await saved(parent.id))?.startGu)
    .toBe(parent.startGu + 2);
  for (const block of sequence.blocks)
    assert.equal((await saved(block.id))?.startGu, block.startGu + 2);
  await undo();
  record(
    "Marquee selection moves a parent and its selected children exactly once in one atomic save; undo restores all geometry",
  );
  await blockButton(parent.id).click();
  await startDrag(parent.id, 50);
  await page.mouse.up();
  await expect
    .poll(async () => (await saved(child.id))?.startGu)
    .toBe(child.startGu + 1);
  await undo();
  record("Moving a parent includes its descendants automatically");
  const trackIndex = sequence.tracks.findIndex(
    (track) => track.id === last.trackId,
  );
  const targetIndex = trackIndex === 0 ? 1 : 0;
  const row = await page.locator(".playout-track").first().boundingBox();
  assert(row);
  await blockButton(last.id).click();
  await startDrag(last.id, 0, (targetIndex - trackIndex) * row.height);
  await expect(
    page.locator('.playout-track[data-drop-target="true"]'),
  ).toHaveAttribute("data-track-id", sequence.tracks[targetIndex]?.id ?? "");
  await page.mouse.up();
  await expect
    .poll(async () => (await saved(last.id))?.trackId)
    .toBe(sequence.tracks[targetIndex]?.id);
  await undo();
  record(
    "Vertical pointer drag saves to the destination track and can be undone",
  );
  const beforeInvalid = writes.length;
  await blockButton(child.id).click();
  await startDrag(child.id, 700);
  await expect(shell(child.id)).toHaveAttribute("data-invalid", "true");
  await page.mouse.up();
  await expect(page.getByRole("alert")).toContainText(
    "이 위치로 이동할 수 없습니다",
  );
  assert.equal(writes.length, beforeInvalid);
  assert.deepEqual(geometry(await readProject()), geometry(project));
  record("An invalid drop is shown before release and sends no save request");
  await blockButton(last.id).click();
  const resize = shell(last.id).locator(".playout-resize-end");
  const r = await resize.boundingBox();
  assert(r);
  const endGu = last.startGu + last.widthGu + 2;
  await page.getByLabel("미리보기 위치", { exact: true }).fill(String(endGu));
  await page.mouse.move(r.x + r.width / 2, r.y + 8);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 + 94, r.y + 8, { steps: 10 });
  await expect(page.locator(".playout-snap-guide")).toBeVisible();
  await page.keyboard.down("Alt");
  await page.mouse.move(r.x + r.width / 2 + 93, r.y + 8);
  await expect(page.locator(".playout-snap-guide")).toHaveCount(0);
  await page.keyboard.up("Alt");
  await page.mouse.move(r.x + r.width / 2 + 94, r.y + 8);
  await expect(page.locator(".playout-snap-guide")).toBeVisible();
  await page.mouse.up();
  await expect
    .poll(async () => (await saved(last.id))?.widthGu)
    .toBe(last.widthGu + 2);
  await undo();
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  await expect
    .poll(async () => (await saved(last.id))?.widthGu)
    .toBe(last.widthGu + 2);
  await undo();
  record(
    "Edge trim snaps to the playhead; Alt releases snap; geometry persists through undo and redo",
  );
  const beforeCancel = writes.length;
  await startDrag(last.id, 100);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(writes.length, beforeCancel);
  assert.deepEqual(geometry(await readProject()), geometry(project));
  await page.reload();
  await expect(blockButton(last.id)).toBeVisible();
  const final = await readProject();
  assert.deepEqual(geometry(final), geometry(project));
  for (const block of sequence.blocks) {
    const after = final.sequences[0]?.blocks.find(
      (item) => item.id === block.id,
    );
    assert.deepEqual(after?.usage, block.usage);
    assert.deepEqual(after?.steps, block.steps);
    assert.deepEqual(after?.transitions, block.transitions);
  }
  assert(
    writes.every(
      (path) => path === `${base}/playout-projects/${project.id}/commands`,
    ),
    JSON.stringify(writes),
  );
  assert.deepEqual(errors, []);
  record(
    "Escape cancels; reload preserves accepted geometry; inputs, steps and transitions are unchanged; zero execution commands or page errors",
  );
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 720 });
    for (const preset of ["작업 수정", "변경 검토", "송출"]) {
      await page
        .getByRole("button", { name: "작업 설정", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "설정 분류" })
        .getByRole("button", { name: "작업공간·배치", exact: true })
        .click();
      await page.getByLabel("작업공간 프리셋").selectOption(preset);
      await page.keyboard.press("Escape");
      const bounds = await page.evaluate(() => {
        const body = document.querySelector(".playout-work-body");
        const timeline = document.querySelector(".playout-timeline");
        const upper = document.querySelector(".playout-upper");
        const controls = document.querySelector(".playout-output-tools");
        if (!body || !timeline || !upper || !controls)
          throw new Error("layout");
        return {
          scroll: body.scrollHeight - body.clientHeight,
          width: body.clientWidth,
          timelineWidth: timeline.clientWidth,
          controlsBottom: controls.getBoundingClientRect().bottom,
          upperBottom: upper.getBoundingClientRect().bottom,
        };
      });
      assert(
        bounds.scroll <= 1,
        `${width} ${preset}: ${JSON.stringify(bounds)}`,
      );
      assert(bounds.timelineWidth >= bounds.width - 2);
      assert(
        bounds.controlsBottom <= bounds.upperBottom + 1,
        `${width} ${preset}: ${JSON.stringify(bounds)}`,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const splitter = page.getByRole("separator", {
    name: "모니터와 타임라인 영역 조절",
  });
  await expect(splitter).toHaveAttribute("aria-valuenow", "315");
  const heightBefore = Number(await splitter.getAttribute("aria-valuenow"));
  await splitter.focus();
  await splitter.press("ArrowUp");
  await expect(splitter).toHaveAttribute(
    "aria-valuenow",
    String(heightBefore + 10),
  );
  await page.reload();
  await expect(splitter).toHaveAttribute(
    "aria-valuenow",
    String(heightBefore + 10),
  );
  record(
    "Editing/review/broadcast presets retain full-width tracks and visible controls at two desktop sizes; splitter preference persists after reload",
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true });
  throw error;
} finally {
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ project: project.id, checks, errors, writes }, null, 2),
  );
  await browser.close();
}
