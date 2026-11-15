/** Actual local Auth/API/browser verification; only a new project in a disposable fixture is edited. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const studio = "http://127.0.0.1:5278";
const endpoint = "http://127.0.0.1:4280";
const auth = "http://127.0.0.1:56441/auth/v1";
const out = ".local/v2/playout-refinement";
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
const jwtBody = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwtBody}.${createHmac("sha256", secrets.jwt).update(jwtBody).digest("base64url")}`;
const account = fixture.accounts.A;
const login = await fetch(`${auth}/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: anon, "content-type": "application/json" },
  body: JSON.stringify(account),
  signal: AbortSignal.timeout(10000),
});
assert.equal(login.status, 200);
const token = ((await login.json()) as { access_token: string }).access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${endpoint}${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method !== "GET" ? { "idempotency-key": randomUUID() } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const source = (await api<{ project: PlayoutProject }>("/playout-projects/hd"))
  .project;
const cue = await api<{ cuesheet: { revision: number } }>(
  `/cuesheets/${source.source.cuesheetId}`,
);
const project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id: `timeline-review-${randomUUID().slice(0, 8)}`,
    title: "타임라인 기본 조작 검증",
    outlet: "1TV",
    cuesheet: {
      id: source.source.cuesheetId,
      expectedRevision: cue.cuesheet.revision,
    },
    layout: {},
  })
).project;
const sequence = project.sequences[0];
const child = sequence?.blocks.find((block) => !!block.parentBlockId);
assert(sequence && child);
const checks: string[] = [];
const errors: string[] = [];
const writes: Array<{ method: string; path: string }> = [];
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(20000);
const record = (label: string) => {
  checks.push(label);
  console.log(label);
};
async function enter(target: Page, person = account) {
  await target.goto(`${studio}/login/`);
  await target.getByLabel("이메일", { exact: true }).fill(person.email);
  await target.getByLabel("비밀번호", { exact: true }).fill(person.password);
  await target.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    target.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible({ timeout: 25000 });
  await target.goto(
    `${studio}/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await expect(target.locator(".playout-timeline")).toBeVisible();
}
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  const url = new URL(request.url());
  if (url.pathname.startsWith(base) && request.method() !== "GET")
    writes.push({ method: request.method(), path: url.pathname });
});
try {
  await enter(page);
  const playhead = page.locator(".playout-playhead");
  const guInput = page.getByLabel("미리보기 위치", { exact: true });
  await expect(playhead).toHaveAttribute("data-gu", "0");
  await expect(page.locator(".playout-session-bar")).toContainText(
    "실행 세션 없음",
  );
  await expect(
    page.getByRole("button", { name: "리허설 연결 설정", exact: true }),
  ).toBeVisible();
  record("Playhead is visible at 0 GU before a rehearsal session exists");
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await expect(guInput).toHaveValue(String(child.startGu));
  await expect(
    page.getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true }),
  ).toHaveAttribute("data-status", "ready", { timeout: 30000 });
  record(
    "Selecting a graphic moves the personal playhead and renders its saved PVW composition without a separate preview click",
  );
  for (const zoom of ["0.5", "1", "2", "3"]) {
    await page.getByLabel("타임라인 확대").fill(zoom);
    const content = page.locator(".playout-timeline-content");
    await page.locator(".playout-timeline-scroll").evaluate((node) => {
      node.scrollLeft = 130;
    });
    const rect = await content.boundingBox();
    const ruler = await page
      .getByRole("slider", { name: "타임라인 미리보기 위치" })
      .boundingBox();
    assert(rect && ruler);
    const targetGu = 6;
    await page.mouse.click(
      rect.x + 100 + targetGu * 50 * Number(zoom),
      ruler.y + 8,
    );
    await expect(guInput).toHaveValue(String(targetGu));
    const line = await playhead.boundingBox();
    assert(
      line &&
        Math.abs(line.x - (rect.x + 100 + targetGu * 50 * Number(zoom))) < 1,
    );
  }
  record(
    "Ruler seeking and the playhead stay aligned across zoom levels and horizontal scrolling",
  );
  await page.getByLabel("타임라인 확대").fill("1");
  await page.locator(".playout-timeline-scroll").evaluate((node) => {
    node.scrollLeft = 0;
  });
  const handle = page.getByRole("button", {
    name: "미리보기 playhead",
    exact: true,
  });
  const handleRect = await handle.boundingBox();
  assert(handleRect);
  await page.mouse.move(handleRect.x + 8, handleRect.y + 8);
  await page.mouse.down();
  await page.mouse.move(handleRect.x + 8 + 100, handleRect.y + 8);
  await page.mouse.up();
  await expect(guInput).toHaveValue("8");
  const slider = page.getByRole("slider", { name: "타임라인 미리보기 위치" });
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(guInput).toHaveValue("0");
  await page.keyboard.press("ArrowRight");
  await expect(guInput).toHaveValue("1");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(guInput).toHaveValue("6");
  await page
    .getByRole("button", { name: "미리보기 처음으로", exact: true })
    .click();
  await page
    .getByRole("button", { name: "미리보기 다음 위치", exact: true })
    .click();
  await expect(guInput).toHaveValue(String(child.startGu));
  await page
    .getByRole("button", { name: "미리보기 이전 위치", exact: true })
    .click();
  await expect(guInput).toHaveValue("0");
  await guInput.fill("20");
  await expect(
    page.getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true }),
  ).toHaveAttribute("data-status", "waiting");
  await expect(
    page.getByText("이 위치에 그래픽이 없습니다.", { exact: true }),
  ).toBeVisible();
  assert.equal(writes.length, 0);
  record(
    "Drag, keyboard, previous/next and empty-position PVW navigation send no project edits or output commands",
  );
  const inMenu = page.getByRole("button", {
    name: `${child.usage.title} IN 전환`,
    exact: true,
  });
  const outMenu = page.getByRole("button", {
    name: `${child.usage.title} OUT 전환`,
    exact: true,
  });
  await expect(inMenu).toHaveAttribute("data-transition", "fade");
  await expect(outMenu).toHaveAttribute("data-transition", "fade");
  await inMenu.click();
  await expect(inMenu).toHaveAttribute("data-transition", "cut");
  await inMenu.click();

  await expect(inMenu).toHaveAttribute("data-transition", "fade");
  await expect(outMenu).toHaveAttribute("data-transition", "fade");
  await outMenu.click();
  await expect(outMenu).toHaveAttribute("data-transition", "cut");
  await outMenu.click();
  await expect(outMenu).toHaveAttribute("data-transition", "fade");
  await page.getByLabel("OUT 페이드 시간", { exact: true }).fill("1000");
  await page.getByLabel("OUT 페이드 시간", { exact: true }).press("Enter");
  await expect(outMenu).toBeEnabled();
  await expect(outMenu).toHaveAttribute("data-transition", "fade");
  const saved = (
    await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`)
  ).project;
  const savedChild = saved.sequences[0]?.blocks.find(
    (block) => block.id === child.id,
  );
  assert.deepEqual(savedChild?.transitions, {
    in: { kind: "fade", durationMs: 300 },
    out: { kind: "fade", durationMs: 1000 },
  });
  assert.deepEqual(savedChild?.usage, child.usage);
  assert.deepEqual(
    saved.sequences[0]?.blocks.filter((block) => block.id !== child.id),
    sequence.blocks.filter((block) => block.id !== child.id),
  );
  await page.reload();
  await expect(inMenu).toHaveAttribute("data-transition", "fade");
  await expect(outMenu).toHaveAttribute("data-transition", "fade");
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await expect(page.getByLabel("IN 페이드 시간", { exact: true })).toHaveValue(
    "300",
  );
  record(
    "Independent IN/OUT fade durations persist after reload and the toolbar identifies the saved time; other blocks and inputs remain unchanged",
  );
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await page
      .getByRole("button", {
        name: `타임라인 ${child.usage.title}`,
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("img", {
        name: "프로젝트 PVW 합성 미리보기",
        exact: true,
      }),
    ).toHaveAttribute("data-status", "ready");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    for (const monitor of await page.locator(".playout-monitor-frame").all()) {
      const bounds = await monitor.boundingBox();
      assert(bounds && Math.abs(bounds.width / bounds.height - 16 / 9) < 0.02);
    }
    await page.screenshot({
      path: `${out}/workspace-${width}.png`,
      fullPage: true,
    });
  }
  record(
    "1280/1440/1920px layouts keep horizontal timeline overflow contained and PVW/PGM frames at 16:9",
  );
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
  await expect(dialog).toContainText(
    "타임라인과 PVW는 연결 전에도 사용할 수 있습니다.",
  );
  await expect(
    dialog.getByRole("button", { name: "리허설 시작", exact: true }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  assert(
    writes.every(
      (write) =>
        write.path === `${base}/playout-projects/${project.id}/commands`,
    ),
  );
  assert.deepEqual(
    (
      await api<{ sessions: unknown[] }>(
        `/playout-projects/${project.id}/sessions`,
      )
    ).sessions,
    [],
  );
  assert.equal(errors.length, 0);
  record(
    "The visible rehearsal entry explains the connection flow; all browsing remains separate from execution and no session is created",
  );
  const reader = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const readerWrites: string[] = [];
  reader.on("pageerror", (error) => errors.push(error.message));
  reader.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith(base) &&
      request.method() !== "GET"
    )
      readerWrites.push(request.method());
  });
  await enter(reader, fixture.accounts.B);
  await expect(reader.locator(".playout-session-bar")).toContainText(
    "읽기 전용",
  );
  await expect(
    reader.getByRole("button", {
      name: `${child.usage.title} IN 전환`,
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    reader.getByRole("button", {
      name: `${child.usage.title} OUT 전환`,
      exact: true,
    }),
  ).toBeDisabled();
  await reader
    .getByLabel("미리보기 위치", { exact: true })
    .fill(String(child.startGu));
  await expect(reader.locator(".playout-playhead")).toHaveAttribute(
    "data-gu",
    String(child.startGu),
  );
  await expect(
    reader.getByRole("img", {
      name: "프로젝트 PVW 합성 미리보기",
      exact: true,
    }),
  ).toHaveAttribute("data-status", "ready");
  assert.equal(readerWrites.length, 0);
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
      .project,
    saved,
  );
  record(
    "A real read-only account can seek and preview while both transition controls remain disabled and no writes occur",
  );
  await reader.close();
  await page.bringToFront();
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const popup = page.context().waitForEvent("page");
  await dialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await popup;
  output.on("pageerror", (error) => errors.push(error.message));
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 30000 },
  );
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "송출 후보 준비", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "송출 후보 준비", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "TAKE", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect(page.locator('.playout-block[data-active="true"]')).toHaveCount(
    2,
    { timeout: 30000 },
  );
  const readSession = async () =>
    (
      await api<{ sessions: PlayoutExecutionSession[] }>(
        `/playout-projects/${project.id}/sessions`,
      )
    ).sessions[0];
  const applied = await readSession();
  assert(applied);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    applied.observed.hash,
  );
  assert.equal(applied.sequence, applied.progress);
  const visiblePixels = (target: Page, selector: string) =>
    target.locator(selector).evaluateAll((nodes) =>
      nodes.reduce((total, node) => {
        const canvas = node as HTMLCanvasElement;
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(0, 0, canvas.width, canvas.height).data;
        let count = 0;
        if (pixels)
          for (let index = 3; index < pixels.length; index += 4)
            if (pixels[index]) count++;
        return total + count;
      }, 0),
    );
  await expect(output.locator("#output-composite")).toBeVisible();
  await expect
    .poll(() => visiblePixels(output, "#output-composite canvas"), {
      timeout: 10000,
    })
    .toBeGreaterThan(0);
  const pgm = page.locator(".playout-monitor.pgm .playout-preview");
  await expect(pgm).toHaveAttribute(
    "data-observed-hash",
    applied.observed.hash,
  );
  await expect(pgm).toHaveAttribute("data-status", "ready", { timeout: 30000 });
  const pgmPixels = await visiblePixels(page, ".playout-monitor.pgm canvas");
  assert(pgmPixels > 0);
  record(
    "The existing rehearsal connection, output window, candidate preparation and TAKE still apply the selected parent/child composition",
  );
  const commandsBeforeSeek = writes.filter(
    (write) =>
      write.path.includes("/sessions/") && write.path.endsWith("/commands"),
  ).length;
  await guInput.fill("20");
  await expect(
    page.getByText("이 위치에 그래픽이 없습니다.", { exact: true }),
  ).toBeVisible();
  const afterSeek = await readSession();
  assert.equal(afterSeek?.observed.hash, applied.observed.hash);
  assert.equal(afterSeek?.sequence, applied.sequence);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    applied.observed.hash,
  );
  await expect(pgm).toHaveAttribute(
    "data-observed-hash",
    applied.observed.hash,
  );
  await expect(pgm).toHaveAttribute("data-status", "ready");
  assert.equal(
    await visiblePixels(page, ".playout-monitor.pgm canvas"),
    pgmPixels,
  );
  assert.equal(
    writes.filter(
      (write) =>
        write.path.includes("/sessions/") && write.path.endsWith("/commands"),
    ).length,
    commandsBeforeSeek,
  );
  await page.screenshot({
    path: `${out}/workspace-rehearsal.png`,
    fullPage: true,
  });
  record(
    "Seeking the personal playhead during an applied rehearsal leaves the native renderer digest, confirmed progress and PGM unchanged and sends no execution command",
  );
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await page
    .getByRole("button", { name: `${child.usage.title} OUT`, exact: true })
    .click();
  await expect(page.locator('.playout-block[data-active="true"]')).toHaveCount(
    1,
    { timeout: 30000 },
  );
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect(page.locator('.playout-block[data-active="true"]')).toHaveCount(
    0,
    { timeout: 30000 },
  );
  await expect
    .poll(async () => (await readSession())?.observed.snapshot.layers.length)
    .toBe(0);
  await expect
    .poll(() =>
      output.locator("#scene").evaluate((node) => {
        const canvas = node as HTMLCanvasElement;
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(0, 0, canvas.width, canvas.height).data;
        if (!pixels) return false;
        for (let index = 3; index < pixels.length; index += 4)
          if (pixels[index]) return false;
        return true;
      }),
    )
    .toBe(true);
  record(
    "Selected OUT retains the parent; project CUT clears the native output to transparent",
  );
  await output.close();
  const sequenceTabs = page.getByRole("tablist", {
    name: "프로젝트 시퀀스",
    exact: true,
  });
  const originalTab = sequenceTabs.getByRole("tab").first();
  await expect(originalTab).toHaveAttribute("data-slot", "tabs-trigger");
  await originalTab.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  const sequenceAdd = page.getByRole("button", {
    name: "시퀀스 추가",
    exact: true,
  });
  await sequenceAdd.focus();
  await page.keyboard.press("Enter");
  const copyDialog = page.getByRole("dialog", {
    name: "시퀀스 복제",
    exact: true,
  });
  await expect(
    copyDialog.getByLabel("복사할 시퀀스", { exact: true }),
  ).toHaveCount(0);
  await expect(
    copyDialog.getByLabel("새 시퀀스 이름", { exact: true }),
  ).toHaveValue(`${sequence.title} 복사`);
  const beforeCopyCancel = writes.length;
  await copyDialog.getByRole("button", { name: "취소", exact: true }).click();
  assert.equal(writes.length, beforeCopyCancel);
  await sequenceAdd.click();
  await page
    .getByLabel("새 시퀀스 이름", { exact: true })
    .fill("UI 검증 대체안");
  await page.getByRole("button", { name: "복제 만들기", exact: true }).click();
  const alternateTab = sequenceTabs.getByRole("tab", {
    name: "UI 검증 대체안",
    exact: true,
  });
  await expect(alternateTab).toHaveAttribute("aria-selected", "true");
  await expect(sequenceTabs.getByRole("tab")).toHaveCount(2);
  record(
    "The plus button copies the only sequence without a source selector; keyboard activation/cancel are safe and the former context menu is absent",
  );

  const outputBeforeTabs = await readSession();
  assert(outputBeforeTabs);
  await alternateTab.focus();
  await page.keyboard.press("Home");
  await expect(originalTab).toHaveAttribute("aria-selected", "true");
  await expect(originalTab).toBeFocused();
  await expect(alternateTab).toHaveAttribute("tabindex", "-1");
  const assertLinkedPanel = async (tab: import("@playwright/test").Locator) => {
    const controls = await tab.getAttribute("aria-controls");
    assert(controls);
    const panel = page.locator(`[id="${controls}"]`);
    await expect(panel).toHaveAttribute("role", "tabpanel");
    await expect(panel).toHaveAttribute("data-slot", "tabs-content");
    await expect(panel).toHaveAttribute(
      "aria-labelledby",
      (await tab.getAttribute("id")) as string,
    );
    await expect(panel).toBeVisible();
  };
  await assertLinkedPanel(originalTab);
  await page.keyboard.press("ArrowRight");
  await expect(alternateTab).toHaveAttribute("aria-selected", "true");
  await assertLinkedPanel(alternateTab);
  await page.keyboard.press("ArrowRight");
  await expect(originalTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(alternateTab).toHaveAttribute("aria-selected", "true");
  record(
    "Sequence tabs use Radix arrow/Home/End navigation, roving focus and linked tab panels",
  );

  await page
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .focus();
  await page.keyboard.press("Alt+ArrowRight");
  const readProject = async () =>
    (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
      .project;
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[1]?.blocks.find(
          (b) => b.usage.title === "앵커 이름",
        )?.startGu,
    )
    .toBe(child.startGu + 1);
  const beforeMultiCopy = await readProject();
  await sequenceAdd.click();
  const sourceSelect = copyDialog.getByLabel("복사할 시퀀스", { exact: true });
  await expect(sourceSelect).toHaveValue("");
  await expect(
    copyDialog.getByRole("button", { name: "복제 만들기", exact: true }),
  ).toBeDisabled();
  await sourceSelect.selectOption(sequence.id);
  await expect(
    copyDialog.getByLabel("새 시퀀스 이름", { exact: true }),
  ).toHaveValue(`${sequence.title} 복사`);
  await copyDialog
    .getByLabel("새 시퀀스 이름", { exact: true })
    .fill("선택 원본 복사");
  await sourceSelect.selectOption(beforeMultiCopy.sequences[1]?.id as string);
  await expect(
    copyDialog.getByLabel("새 시퀀스 이름", { exact: true }),
  ).toHaveValue("선택 원본 복사");
  await copyDialog.getByRole("button", { name: "취소", exact: true }).click();
  assert.deepEqual(await readProject(), beforeMultiCopy);
  await sequenceAdd.click();
  await expect(sourceSelect).toHaveValue("");
  await sourceSelect.selectOption(sequence.id);
  await copyDialog
    .getByLabel("새 시퀀스 이름", { exact: true })
    .fill("UI 검증 원본 복사");
  await copyDialog
    .getByRole("button", { name: "복제 만들기", exact: true })
    .click();
  await expect(sequenceTabs.getByRole("tab")).toHaveCount(3);
  await expect(
    sequenceTabs.getByRole("tab", {
      name: "UI 검증 원본 복사",
      exact: true,
    }),
  ).toHaveAttribute("aria-selected", "true");
  const afterMultiCopy = await readProject();
  assert.deepEqual(
    afterMultiCopy.sequences.slice(0, 2),
    beforeMultiCopy.sequences,
  );
  assert.equal(
    afterMultiCopy.sequences[2]?.blocks.find(
      (b) => b.usage.title === "앵커 이름",
    )?.startGu,
    child.startGu,
  );
  assert(
    afterMultiCopy.sequences[2]?.blocks.every(
      (b) => !sequence.blocks.some((original) => original.id === b.id),
    ),
  );
  await alternateTab.click();
  record(
    "With multiple sequences, plus requires an explicit source; changing the source preserves a custom name, cancel writes nothing, and copying a non-active source uses its saved placement and new IDs",
  );
  // The rehearsal renews its lease in the background; tabs must send no edit/output commands.
  const commandWrites = () =>
    writes.filter((write) => write.path.endsWith("/commands")).length;
  const editsBeforeTabs = commandWrites();

  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "작업 설정", exact: true });
  for (const name of ["선택 그래픽", "큐시트 변경", "조작 기록", "마커"]) {
    await settings
      .getByLabel(`${name} 패널 위치`, { exact: true })
      .selectOption("right");
  }
  await settings
    .getByLabel("방송 순서 패널 위치", { exact: true })
    .selectOption("left");
  await settings.getByRole("button", { name: "닫기", exact: true }).click();
  const dock = page.getByRole("complementary", {
    name: "오른쪽 작업 패널",
    exact: true,
  });
  const dockList = dock.getByRole("tablist", {
    name: "오른쪽 작업 패널 탭",
    exact: true,
  });
  const inspectorTab = dockList.getByRole("tab", {
    name: "선택 그래픽",
    exact: true,
  });
  await expect(dockList.getByRole("tab")).toHaveCount(4);
  await page
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  const textDraft = dock
    .getByRole("textbox", { name: /^프로젝트 문구/ })
    .first();
  await textDraft.fill("패널 전환 중 보존할 문구");
  await inspectorTab.focus();
  await page.keyboard.press("End");
  const markersTab = dockList.getByRole("tab", { name: "마커", exact: true });
  await expect(markersTab).toHaveAttribute("aria-selected", "true");
  await assertLinkedPanel(markersTab);
  await page.keyboard.press("Home");
  await expect(inspectorTab).toHaveAttribute("aria-selected", "true");
  const inspectorBounds = await inspectorTab.boundingBox();
  const dockListBounds = await dockList.boundingBox();
  assert(inspectorBounds && dockListBounds);
  assert(
    inspectorBounds.x >= dockListBounds.x - 1 &&
      inspectorBounds.x + inspectorBounds.width <=
        dockListBounds.x + dockListBounds.width + 1,
  );
  await expect(textDraft).toHaveValue("패널 전환 중 보존할 문구");
  await assertLinkedPanel(inspectorTab);
  record(
    "Dock tabs share keyboard navigation and keep unapplied text drafts when their panels are switched",
  );

  const pgmTabs = page.getByRole("combobox", { name: "PGM 보기", exact: true });
  await expect(pgmTabs.locator("option")).not.toHaveCount(1);
  await pgmTabs.focus();
  await page.keyboard.press("End");
  await expect(pgmTabs).toHaveValue("combined");
  await page.keyboard.press("Home");
  await expect(pgmTabs).toHaveValue("current");
  await expect(page.locator("[data-command-project-id]")).toHaveAttribute(
    "data-command-project-id",
    project.id,
  );
  assert.equal(commandWrites(), editsBeforeTabs);
  assert.equal(
    (await readSession())?.observed.hash,
    outputBeforeTabs.observed.hash,
  );
  record(
    "PGM tabs use the same linked keyboard behavior; switching all three tab areas changes no saved project or execution command target",
  );

  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await expect(sequenceAdd).toBeInViewport();
    for (const list of [sequenceTabs, dockList]) {
      await expect(list).toHaveAttribute("data-slot", "tabs-list");
      for (const tab of await list.getByRole("tab").all()) {
        await expect(tab.locator("svg.lucide")).toHaveCount(1);
      }
    }
    await page.screenshot({ path: `${out}/tabs-${width}.png`, fullPage: true });
  }
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await settings.getByLabel("화면 테마", { exact: true }).selectOption("dark");
  await settings.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(alternateTab).toHaveCSS("color", "rgb(228, 228, 231)");
  await page.screenshot({ path: `${out}/tabs-dark.png`, fullPage: true });
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await settings.getByLabel("화면 테마", { exact: true }).selectOption("light");
  await settings.getByRole("button", { name: "닫기", exact: true }).click();
  record(
    "Three shadcn tab groups with Lucide labels contain overflow at 1280/1440/1920px; light and dark views are captured",
  );

  await page.getByRole("button", { name: "초안 버리기", exact: true }).click();
  await dockList.getByRole("tab", { name: "큐시트 변경", exact: true }).click();
  await dock
    .getByRole("button", { name: "큐시트 변경 패널 숨기기", exact: true })
    .click();
  await expect(dockList.getByRole("tab")).toHaveCount(3);
  await expect(
    dockList.getByRole("tab", { name: "선택 그래픽", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await dockList
    .getByRole("tab", { name: "조작 기록", exact: true })
    .dispatchEvent("dragstart", { dataTransfer });
  const leftDock = page.getByRole("complementary", {
    name: "왼쪽 작업 패널",
    exact: true,
  });
  await leftDock.dispatchEvent("drop", { dataTransfer });
  await expect(
    leftDock.getByRole("tab", { name: "조작 기록", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dockList.getByRole("tab")).toHaveCount(2);
  await dataTransfer.dispose();
  assert.equal(commandWrites(), editsBeforeTabs);
  record(
    "Closing a dock tab selects a remaining panel; dragging a shadcn trigger moves its panel between docks without a server write",
  );
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>("/playout-projects/hd")).project,
    source,
  );
  assert.equal(errors.length, 0);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        workspace: fixture.workspace,
        projectId: project.id,
        checks,
        writes,
        errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await page
    .screenshot({ path: `${out}/failure.png`, fullPage: true })
    .catch(() => {});
  throw error;
} finally {
  await browser.close();
}
