import { expect, type Page, test } from "@playwright/test";
import { brokenPeopleImport } from "../../../tests/v2/fixtures/html-import-repair";

async function enter(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.locator('.hg-runtime-frame[data-active="true"]'),
  ).toBeVisible();
}
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "외부 AI 코드 가져오기", exact: true });
const frame = (page: Page) =>
  page.locator('.hg-runtime-frame[data-active="true"]').contentFrame();
async function paste(page: Page, source: string) {
  await page
    .getByRole("button", { name: "코드 가져오기", exact: true })
    .click();
  await dialog(page)
    .getByLabel("외부 AI 응답 또는 HTML 코드", { exact: true })
    .fill(source);
  await dialog(page)
    .getByRole("button", { name: "내용 확인", exact: true })
    .click();
}
async function stage(page: Page) {
  await dialog(page)
    .getByRole("button", { name: "코드 초안으로 가져오기", exact: true })
    .click();
  await expect(dialog(page)).toBeHidden();
}
async function apply(page: Page) {
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
}

test("손상된 JSON·닫는 태그를 복구하고 3명·9개 입력·단계를 유지한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  let aiCalls = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await enter(page);
  await page.route("**/api/html-ai/generate", (route) => {
    aiCalls++;
    return route.abort();
  });
  await paste(page, brokenPeopleImport);
  const summary = dialog(page).getByRole("region", { name: "가져오기 확인" });
  await expect(summary).toContainText("입력 9개 · 조작 0개 · 단계 2개");
  await expect(summary).toContainText("JSON 코드 문자열");
  await expect(summary).toContainText("HTML 닫는 태그");
  await expect(summary).toContainText("추정해 복구");
  await expect(
    dialog(page).getByLabel("외부 AI 응답 또는 HTML 코드", { exact: true }),
  ).toHaveValue(brokenPeopleImport);
  await page.screenshot({
    path: info.outputPath("repaired-import-summary.png"),
  });
  await stage(page);
  await expect(
    frame(page).getByRole("heading", { name: "실시간 경제 지표", exact: true }),
  ).toBeVisible();
  await apply(page);
  await expect(frame(page).locator("[data-field]")).toHaveCount(9);
  await expect(
    frame(page).locator(".graphic-root > .content-layer > .person-col"),
  ).toHaveCount(3);
  await expect(frame(page).locator(".bg-layer .content-layer")).toHaveCount(0);
  for (const name of ["김민서", "박준혁", "이수진"])
    await expect(
      frame(page).getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  for (const role of ["경제부 기자", "산업부 기자", "국제부 기자"])
    await expect(frame(page).getByText(role, { exact: true })).toBeVisible();
  await expect(frame(page).locator('[data-step="detail"]:visible')).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "입력값", exact: true }).click();
  await page.getByLabel("2번 이름", { exact: true }).fill("박준혁 수정");
  await page.getByLabel("2번 이름", { exact: true }).press("Enter");
  await expect(frame(page).locator('[data-field="person2_name"]')).toHaveText(
    "박준혁 수정",
  );
  await expect(frame(page).locator('[data-field="person1_name"]')).toHaveText(
    "김민서",
  );
  await expect(frame(page).locator('[data-field="person3_name"]')).toHaveText(
    "이수진",
  );
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(frame(page).locator('[data-step="detail"]:visible')).toHaveCount(
    3,
  );
  await expect(
    frame(page).locator('[data-field="person1_detail"]'),
  ).toContainText("전 뉴욕 특파원");
  await expect(
    frame(page).locator('[data-field="person2_detail"]'),
  ).toContainText("전 도쿄 특파원");
  await expect(
    frame(page).locator('[data-field="person3_detail"]'),
  ).toContainText("전 워싱턴 특파원");
  await page.screenshot({
    path: info.outputPath("repaired-people-detail.png"),
  });
  await page
    .getByRole("button", { name: "코드 가져오기", exact: true })
    .click();
  await expect(
    dialog(page).getByLabel("외부 AI 응답 또는 HTML 코드", { exact: true }),
  ).toHaveValue(brokenPeopleImport);
  expect(aiCalls).toBe(0);
  expect(errors).toEqual([]);
});

test("복구 위치가 모호하면 원문과 현재 그래픽을 유지한다", async ({ page }) => {
  await enter(page);
  const raw = '<section><h2 data-field="name"><p data-field="role">';
  await paste(page, raw);
  await expect(dialog(page).getByRole("alert")).toContainText(
    "다른 data-field 요소 안",
  );
  await expect(
    dialog(page).getByLabel("외부 AI 응답 또는 HTML 코드", { exact: true }),
  ).toHaveValue(raw);
  await expect(
    dialog(page).getByRole("button", {
      name: "코드 초안으로 가져오기",
      exact: true,
    }),
  ).toBeDisabled();
  await dialog(page).getByRole("button", { name: "취소", exact: true }).click();
  await expect(
    frame(page).getByRole("heading", { name: "실시간 경제 지표", exact: true }),
  ).toBeVisible();
});

test("채팅 AI의 HTML 전체를 가져와 일반 스크립트·DOM 준비·인라인 버튼을 격리 실행한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await enter(page);
  const source = `<!DOCTYPE html><html><head><style>html,body{margin:0;color:white;background:#102b39} h1{font-size:90px} button{font-size:40px}</style></head><body class="external-body" onload="this.dataset.loaded='yes'"><h1 id="title">외부 그래픽</h1><button onclick="increment()">점수 +1</button><p id="score">0</p><script>
  let score = 0;
  function increment() { document.getElementById('score').textContent = String(++score); }
  document.addEventListener('DOMContentLoaded', () => { document.getElementById('title').textContent = '외부 AI 그래픽 준비'; });
  globalThis.importPageProbe = true;
  try { parent.document.body.dataset.importEscaped = 'yes'; } catch { document.body.dataset.parentAccess = 'blocked'; }
  </script></body></html>`;
  await paste(page, source);
  await expect(
    dialog(page).getByRole("region", { name: "가져오기 확인" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => Object.hasOwn(globalThis, "importPageProbe")),
  ).toBe(false);
  await stage(page);
  await expect(
    frame(page).getByRole("heading", { name: "실시간 경제 지표", exact: true }),
  ).toBeVisible();
  await apply(page);
  await expect(
    frame(page).getByRole("heading", {
      name: "외부 AI 그래픽 준비",
      exact: true,
    }),
  ).toBeVisible();
  await expect(frame(page).locator("body.external-body")).toHaveAttribute(
    "data-parent-access",
    "blocked",
  );
  await expect(frame(page).locator("body.external-body")).toHaveAttribute(
    "data-loaded",
    "yes",
  );
  await frame(page)
    .getByRole("button", { name: "점수 +1", exact: true })
    .click();
  await expect(frame(page).locator("#score")).toHaveText("1");
  expect(
    await page.evaluate(() => document.body.dataset.importEscaped),
  ).toBeUndefined();
  await page.screenshot({ path: info.outputPath("external-html-import.png") });
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(
    frame(page).getByRole("heading", { name: "실시간 경제 지표", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("v1 JSON 입력·기본값·onData를 현재 방송 입력과 연결한다", async ({
  page,
}) => {
  await enter(page);
  const legacy = {
    name: "v1 발언자",
    source_code: {
      html: '<h1 data-cg-bind="title"></h1><p id="running" data-cg-class="active:running">대기</p><p id="conditional" data-cg-if="running">진행 중</p>',
      css: "h1{color:white;font-size:80px}",
      js: 'webcgk.onData(data => { document.getElementById("running").textContent = data.running ? "진행" : "정지"; });',
    },
    dashboard_schema: {
      properties: {
        title: { type: "string", title: "방송 제목" },
        running: { type: "boolean", title: "타이머 진행" },
      },
    },
    replicant_defaults: { title: "외부 발언자", running: false },
  };
  await paste(
    page,
    `다음 JSON을 사용하세요.\n\`\`\`json\n${JSON.stringify(legacy)}\n\`\`\``,
  );
  await stage(page);
  await apply(page);
  await expect(
    frame(page).getByRole("heading", { name: "외부 발언자", exact: true }),
  ).toBeVisible();
  await expect(frame(page).locator("#running")).toHaveText("정지");
  await expect(frame(page).locator("#conditional")).toBeHidden();
  await page.getByLabel("타이머 진행", { exact: true }).check();
  await expect(frame(page).locator("#running")).toHaveText("진행");
  await expect(frame(page).locator("#running")).toHaveClass(/active/);
  await expect(frame(page).locator("#conditional")).toBeVisible();
});

test("파일 묶음 선택·기존 초안 복원·실패 입력 보존과 외부 AI 요청문 복사를 제공한다", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await enter(page);
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: "JS", exact: true }).click();
  const code = page.getByRole("textbox", { name: "JS 코드 보기", exact: true });
  await code.fill("// 보존할 코드 초안");
  await page
    .getByRole("button", { name: "코드 가져오기", exact: true })
    .click();
  await dialog(page)
    .getByRole("button", { name: "외부 AI 요청문 복사", exact: true })
    .click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    'kind:"toggle"',
  );
  await dialog(page)
    .getByLabel("HTML·JSON 파일 선택", { exact: true })
    .setInputFiles({
      name: "bundle.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          plugins: [
            { name: "첫 그래픽", html: "<h1>첫 번째</h1>" },
            { name: "둘째 그래픽", html: "<h1>두 번째</h1>" },
          ],
        }),
      ),
    });
  await dialog(page)
    .getByRole("button", { name: "내용 확인", exact: true })
    .click();
  await dialog(page)
    .getByLabel("가져올 그래픽", { exact: true })
    .selectOption("1");
  await stage(page);
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "HTML 코드 보기", exact: true }),
  ).toContainText("두 번째");
  await page
    .getByRole("button", { name: "가져오기 전 코드 복원", exact: true })
    .click();
  await page.getByRole("tab", { name: "JS", exact: true }).click();
  await expect(code).toContainText("보존할 코드 초안");
  await paste(page, "잘못된 외부 응답");
  await expect(dialog(page).getByRole("alert")).toContainText("HTML 전체 문서");
  await dialog(page)
    .getByLabel("HTML·JSON 파일 선택", { exact: true })
    .setInputFiles({
      name: "large.html",
      mimeType: "text/html",
      buffer: Buffer.alloc(2_000_001, 32),
    });
  await expect(dialog(page).getByRole("alert")).toContainText("2MB");
  await expect(
    dialog(page).getByLabel("외부 AI 응답 또는 HTML 코드", { exact: true }),
  ).toHaveValue("잘못된 외부 응답");
  await dialog(page).getByRole("button", { name: "취소", exact: true }).click();
  await expect(code).toContainText("보존할 코드 초안");
});
