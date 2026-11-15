/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-ui";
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
    id: `ui-review-${randomUUID().slice(0, 8)}`,
    title: "송출 UI 고도화 검증",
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
const readSession = async () =>
  (
    await api<{ sessions: PlayoutExecutionSession[] }>(
      `/playout-projects/${project.id}/sessions`,
    )
  ).sessions[0];
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(20000);
const checks: string[] = [],
  errors: string[] = [],
  writes: string[] = [];
const record = (label: string) => {
  checks.push(label);
  console.log(label);
};
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  const path = new URL(request.url()).pathname;
  if (path.startsWith(base) && request.method() !== "GET") writes.push(path);
});
const commandCount = () =>
  writes.filter(
    (path) => path.includes("/sessions/") && path.endsWith("/commands"),
  ).length;
async function enter(target: Page, account = fixture.accounts.A) {
  await target.goto("http://127.0.0.1:5278/login/");
  await target.getByLabel("이메일", { exact: true }).fill(account.email);
  await target.getByLabel("비밀번호", { exact: true }).fill(account.password);
  await target.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    target.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible({ timeout: 30000 });
  await target.goto(
    `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await expect(target.locator(".playout-timeline")).toBeVisible();
}
try {
  await enter(page);
  const gu = page.getByLabel("미리보기 위치", { exact: true });
  await expect(gu).toHaveValue("0");
  await expect(
    page.getByRole("button", { name: "송출 조작 안내", exact: true }),
  ).toHaveAttribute("title", "리허설을 연결하세요.");
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await page.getByRole("button", { name: "선택 그래픽", exact: true }).click();
  const text = page.getByRole("textbox", { name: /^프로젝트 문구/ }).first();
  await text.fill("미적용 입력 안내 검증");
  await page
    .getByRole("button", { name: "미적용 입력 확인", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "미적용 입력", exact: true }),
  ).toContainText(child.usage.title);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "시퀀스 이름 변경", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "초안 버리기", exact: true }).click();
  await page
    .getByRole("button", { name: "시퀀스 이름 변경", exact: true })
    .click();
  await page.getByLabel("이름", { exact: true }).fill("검증 순서");
  await page.getByRole("button", { name: "이름 저장", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "검증 순서", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  record(
    "Disabled reasons and dirty-input navigation are visible; sequence rename persists with a stable accessible tab name",
  );

  await gu.fill("19");
  await page.getByRole("button", { name: "마커 관리", exact: true }).click();
  await page.getByRole("button", { name: "마커 추가", exact: true }).click();
  await expect(page.getByLabel("마커 위치", { exact: true })).toHaveValue("19");
  await page.getByLabel("마커 이름", { exact: true }).fill("빈 위치");
  await page.getByRole("button", { name: "마커 저장", exact: true }).click();
  await expect(page.locator(".playout-marker-pin")).toHaveCount(1);
  await gu.fill("0");
  await page
    .locator(".playout-timeline")
    .getByRole("button", { name: "빈 위치 19로 이동", exact: true })
    .click();
  await expect(gu).toHaveValue("19");
  record(
    "Markers start at the current playhead and seek exact GU even in an empty interval",
  );

  await page
    .getByRole("button", { name: `타임라인 ${last.usage.title}`, exact: true })
    .click();
  const resize = page.getByRole("button", {
    name: `${last.usage.title} 끝 폭 조절`,
    exact: true,
  });
  await resize.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === last.id,
        )?.widthGu,
    )
    .toBe(last.widthGu + 1);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === last.id,
        )?.widthGu,
    )
    .toBe(last.widthGu);
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === last.id,
        )?.widthGu,
    )
    .toBe(last.widthGu + 1);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === last.id,
        )?.widthGu,
    )
    .toBe(last.widthGu);
  record(
    "Direct GU width handles support keyboard editing and validated undo/redo without changing graphic inputs",
  );
  await page
    .getByRole("button", {
      name: `타임라인 ${parent.usage.title}`,
      exact: true,
    })
    .click();
  await page
    .getByRole("button", { name: "선택 블록 편집", exact: true })
    .click();
  await page
    .getByRole("button", { name: "하위 함께 선택", exact: true })
    .click();
  await page.getByLabel("이동량", { exact: true }).fill("1");
  await page.getByRole("button", { name: "이동 검토", exact: true }).click();
  const branchCount = sequence.blocks.filter(
    (block) => block.id === parent.id || block.parentBlockId === parent.id,
  ).length;
  await expect(page.locator(".playout-geometry-review li")).toHaveCount(
    branchCount,
  );
  await page
    .getByRole("button", { name: `변경 ${branchCount}개 적용`, exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === parent.id,
        )?.startGu,
    )
    .toBe(parent.startGu + 1);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === parent.id,
        )?.startGu,
    )
    .toBe(parent.startGu);
  record(
    "Explicit branch selection reviews and commits all placements atomically; undo restores the entire branch",
  );

  const children = sequence.blocks
      .filter((block) => block.parentBlockId === parent.id)
      .sort((a, b) => a.startGu - b.startGu),
    second = children[1];
  assert(second);
  await page
    .getByRole("button", { name: `타임라인 ${last.usage.title}`, exact: true })
    .click();
  await page
    .getByRole("button", {
      name: `타임라인 ${second.usage.title}`,
      exact: true,
    })
    .click();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === second.id,
        )?.startGu,
    )
    .toBe(second.startGu + 1);
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  await page
    .getByRole("button", {
      name: `타임라인 ${second.usage.title}`,
      exact: true,
    })
    .click({ modifiers: ["ControlOrMeta"] });
  await page
    .getByRole("button", { name: "선택 블록 편집", exact: true })
    .click();
  await page
    .getByRole("button", { name: "간격 닫기 검토", exact: true })
    .click();
  await page
    .getByRole("button", { name: "변경 1개 적용", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (block) => block.id === second.id,
        )?.startGu,
    )
    .toBe(child.startGu + child.widthGu);
  record(
    "Ctrl multi-selection closes only the reviewed sibling gap and retains parent geometry",
  );
  await page
    .getByRole("button", { name: "타임라인 전체 맞춤", exact: true })
    .click();
  await expect
    .poll(() => page.getByLabel("타임라인 확대").inputValue())
    .not.toBe("1");
  await page.getByLabel("타임라인 확대").fill("1");
  await page
    .getByRole("button", { name: "PVW 모니터 확대", exact: true })
    .click();
  const enlarged = page.getByRole("dialog", {
    name: "PVW · 개인 미리보기",
    exact: true,
  });
  await expect(enlarged.locator(".playout-monitor-frame")).toBeVisible();
  await page.keyboard.press("Escape");
  record(
    "Timeline fit and personal monitor enlargement preserve broadcast framing",
  );

  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  const connection = page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
  await connection
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    connection.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const popup = page.context().waitForEvent("page");
  await connection
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await popup;
  output.on("pageerror", (error) => errors.push(error.message));
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 30000 },
  );
  await page.bringToFront();
  await connection.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(page.locator(".playout-monitor-empty")).toContainText(
    "현재 출력 없음",
  );
  const reader = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  reader.on("pageerror", (error) => errors.push(error.message));
  await enter(reader, fixture.accounts.B);
  await page.bringToFront();
  await gu.fill("6");
  const beforeShared = await readSession();
  assert(beforeShared);
  const commandsBeforeFollow = commandCount();
  await page
    .getByRole("button", { name: "공동 조작 설정", exact: true })
    .click();
  await page
    .getByRole("button", { name: "메인 위치 공유", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const readerGu = reader.getByLabel("미리보기 위치", { exact: true });
  await expect(readerGu).toHaveValue("6", { timeout: 15000 });
  await expect(reader.locator(".playout-shared-playhead")).toHaveAttribute(
    "data-gu",
    "6",
  );
  await readerGu.fill("18");
  await expect(readerGu).toHaveValue("18");
  await reader
    .getByRole("button", { name: "공동 조작 설정", exact: true })
    .click();
  await reader
    .getByRole("button", { name: "메인 위치로 복귀", exact: true })
    .click();
  await expect(readerGu).toHaveValue("6");
  await reader
    .getByLabel("메인 추종 방식", { exact: true })
    .selectOption("auto");
  await reader.keyboard.press("Escape");
  await readerGu.fill("18");
  await reader
    .getByRole("slider", { name: "타임라인 미리보기 위치", exact: true })
    .focus();
  await expect(readerGu).toHaveValue("6", { timeout: 10000 });
  await readerGu.fill("18");
  await readerGu.dispatchEvent("compositionstart");
  await reader
    .getByRole("slider", { name: "타임라인 미리보기 위치", exact: true })
    .focus();
  await reader.waitForTimeout(3400);
  await expect(readerGu).toHaveValue("18");
  await readerGu.dispatchEvent("compositionend");
  await expect(readerGu).toHaveValue("6", { timeout: 10000 });
  const afterShared = await readSession();
  assert.equal(afterShared?.observed.hash, beforeShared.observed.hash);
  assert.equal(afterShared?.progress, beforeShared.progress);
  assert.equal(commandCount(), commandsBeforeFollow);
  await reader
    .getByRole("button", { name: "공동 조작 설정", exact: true })
    .click();
  await expect(
    reader.getByRole("button", { name: "메인 위치 공유", exact: true }),
  ).toBeDisabled();
  await reader.close();
  await page.bringToFront();
  record(
    "Two accounts share a separately fenced main cursor; manual/3-second follow and IME exclusion send no output commands or progress changes",
  );

  await page
    .getByRole("button", { name: "시간 진행 계획", exact: true })
    .click();
  const plan = page.getByRole("dialog", { name: /^시간 진행 계획/ });
  await plan.getByRole("button", { name: "단계 추가", exact: true }).click();
  await plan
    .getByLabel("시간 단계 1 대상", { exact: true })
    .selectOption(child.id);
  await plan.getByLabel("시간 단계 1 대기 초", { exact: true }).fill("0.5");
  await plan.getByRole("button", { name: "단계 추가", exact: true }).click();
  await plan
    .getByLabel("시간 단계 2 대상", { exact: true })
    .selectOption(child.id);
  await plan
    .getByLabel("시간 단계 2 동작", { exact: true })
    .selectOption("out");
  await plan.getByLabel("시간 단계 2 대기 초", { exact: true }).fill("1");
  await expect(
    plan.getByRole("button", { name: "시간 계획 자동 시작", exact: true }),
  ).toBeDisabled();
  await plan
    .getByRole("button", { name: "시간 계획 저장", exact: true })
    .click();
  await expect(
    plan.getByRole("button", { name: "시간 계획 저장", exact: true }),
  ).toBeDisabled();
  const geometryBefore = (await readProject()).sequences[0]?.blocks;
  await plan
    .getByRole("button", { name: "시간 계획 자동 시작", exact: true })
    .click();
  await expect(plan).toContainText("시간 계획 완료", { timeout: 30000 });
  const timed = await readSession();
  assert(timed);
  assert.equal(timed.progress, 2);
  assert.equal(timed.sequence, 2);
  assert.equal(timed.observed.snapshot.layers.length, 1);
  assert.equal(timed.observed.snapshot.layers[0]?.blockId, parent.id);
  assert.deepEqual((await readProject()).sequences[0]?.blocks, geometryBefore);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    timed.observed.hash,
  );
  record(
    "A saved millisecond plan performs actual TAKE then OUT only after confirmed application; GU and native inputs stay unchanged",
  );
  await plan.getByLabel("시간 단계 1 대기 초", { exact: true }).fill("3");
  await plan
    .getByRole("button", { name: "시간 계획 저장", exact: true })
    .click();
  await expect(
    plan.getByRole("button", { name: "시간 계획 자동 시작", exact: true }),
  ).toBeEnabled();
  const beforeCancel = commandCount();
  await plan
    .getByRole("button", { name: "시간 계획 자동 시작", exact: true })
    .click();
  await expect(
    plan.getByRole("button", { name: "자동 진행 중단", exact: true }),
  ).toBeEnabled();
  await plan
    .getByRole("button", { name: "자동 진행 중단", exact: true })
    .click();
  await page.waitForTimeout(3500);
  assert.equal(commandCount(), beforeCancel);
  assert.equal((await readSession())?.observed.hash, timed.observed.hash);
  record(
    "Stopping an automatic wait preserves the last output and does not enqueue the next step",
  );
  await plan
    .getByRole("button", { name: "시간 계획 자동 시작", exact: true })
    .click();
  const latest = await readProject();
  await api(`/playout-projects/${project.id}/commands`, "POST", {
    expectedRevision: latest.revision,
    edit: {
      kind: "sequence.rename",
      sequenceId: sequence.id,
      title: "외부 변경 순서",
    },
  });
  await expect(plan.getByRole("status")).toContainText(/저장본.*(변경|중단)/, {
    timeout: 15000,
  });
  assert.equal(commandCount(), beforeCancel);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "최신본 확인", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "외부 변경 순서", exact: true }),
  ).toBeVisible();
  record(
    "A concurrent server revision stops the timed plan before another command; reload does not restart it",
  );
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect
    .poll(async () => (await readSession())?.observed.snapshot.layers.length)
    .toBe(0);
  await page
    .getByRole("button", { name: "PGM 모니터 확대", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: /^PGM ·/ })).toContainText(
    "현재 출력 없음",
  );
  await page.keyboard.press("Escape");
  record(
    "PGM enlargement shows confirmed transparent output and closes independently of the command target",
  );

  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "작업 설정", exact: true });
  await settings
    .getByLabel("방송 순서 패널 위치", { exact: true })
    .selectOption("left");
  await settings
    .getByLabel("선택 그래픽 패널 위치", { exact: true })
    .selectOption("right");
  await settings.getByRole("button", { name: "닫기", exact: true }).click();
  await page
    .getByRole("button", { name: `타임라인 ${child.usage.title}`, exact: true })
    .click();
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    const scroll = await page.locator(".playout-timeline-scroll").boundingBox();
    assert(scroll && scroll.height >= 150);
    for (const frame of await page.locator(".playout-monitor-frame").all()) {
      const rect = await frame.boundingBox();
      assert(rect && Math.abs(rect.width / rect.height - 16 / 9) < 0.02);
    }
    await page.screenshot({
      path: `${out}/workspace-${width}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await settings.getByLabel("화면 테마", { exact: true }).selectOption("dark");
  await settings.getByRole("button", { name: "닫기", exact: true }).click();
  await page.screenshot({ path: `${out}/workspace-dark.png`, fullPage: true });
  record(
    "1280/1440/1920px keep both docks, actionable timeline height and 16:9 monitors without page overflow; dark theme captured",
  );
  const beforeTabs = commandCount();
  await page.goto(
    `http://127.0.0.1:5278/communication/?workspace=${fixture.workspace}&tab=tasks`,
  );
  const tabs = page.getByRole("tablist", { name: "소통 메뉴", exact: true });
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await tabs.getByRole("tab", { name: /^소식/ }).click();
  await expect(page).toHaveURL(/tab=news/);
  await tabs.getByRole("tab", { name: /^소식/ }).focus();
  await page.keyboard.press("Home");
  await expect(tabs.getByRole("tab", { name: /^내 할 일/ })).toBeFocused();
  await expect(tabs.getByRole("tab", { name: /^내 할 일/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(/tab=tasks/);
  assert.equal(commandCount(), beforeTabs);
  record(
    "Authenticated communication uses common Tabs with keyboard activation and preserves URL navigation without output commands",
  );
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>("/playout-projects/hd")).project,
    original,
  );
  assert.equal(errors.length, 0);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { projectId: project.id, checks, errors, outputCommands: commandCount() },
      null,
      2,
    ),
  );
  console.log(
    `Passed ${checks.length} UI flows; pageerror 0; original fixture unchanged`,
  );
} catch (error) {
  await page
    .screenshot({ path: `${out}/failure.png`, fullPage: true })
    .catch(() => {});
  throw error;
} finally {
  await browser.close();
}
