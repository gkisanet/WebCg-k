import { expect, type Page, test } from "@playwright/test";

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("AI 쇼 빌더 4단계 워크플로: 형식·플러그인 → 장면별 큐 사전 편집 → 테마·질감 랜덤 → 지능형 레이아웃 전환 및 생성", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/show-builder/");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "AI 쇼 빌더",
  );
  await noOverflow(page);

  // ── Stage 1: 형식 선택 · 실시간 HTML 플러그인 토글 · 샘플 대본 확인 ──
  await expect(page.locator('[data-stage="1"]')).toBeVisible();
  await page.getByRole("button", { name: "현재 형식 샘플 불러오기" }).click();
  await page.getByRole("button", { name: /발언\/토론 스피킹 타이머/ }).click();
  await page.screenshot({
    path: "../../.local/v2/show-builder-preview/stage-1-format.png",
  });

  // ── Stage 2: 대본 분할 → 장면별 추천 큐시트 사전 편집 (문구 수정 + 큐 추가) ──
  await page.getByRole("button", { name: "장면·큐시트로 분할하기" }).click();
  await expect(page.locator('[data-stage="2"]')).toBeVisible();
  await noOverflow(page);

  const firstScene = page.locator('[data-scene-index="0"]');
  await expect(firstScene).toBeVisible();
  const initialCueCount = await firstScene.locator(".sb-cue-row").count();
  expect(initialCueCount).toBeGreaterThanOrEqual(1);

  // 첫 번째 큐의 핵심 제목을 사전 편집
  const firstHeadline = firstScene.getByLabel("핵심 제목").first();
  await firstHeadline.fill("사건의 지평선 — 빛도 탈출할 수 없는 중력 경계");
  await expect(firstHeadline).toHaveValue(
    "사건의 지평선 — 빛도 탈출할 수 없는 중력 경계",
  );

  // 장면에 새 자막 큐 추가 확인
  await firstScene.getByRole("button", { name: "자막 큐 추가" }).click();
  await expect(firstScene.locator(".sb-cue-row")).toHaveCount(
    initialCueCount + 1,
  );
  await page.screenshot({
    path: "../../.local/v2/show-builder-preview/stage-2-cues.png",
  });

  // ── Stage 3: 테마 무드 전환 · 팔레트 셔플 · 글래스 블러(Blur) 질감 ──
  await page
    .getByRole("button", { name: "3단계 테마·질감 꾸미기" })
    .first()
    .click();
  await expect(page.locator('[data-stage="3"]')).toBeVisible();
  await noOverflow(page);

  await page.getByRole("button", { name: /비비드 게임 · 스트리밍/ }).click();
  await page.getByRole("button", { name: "프로스티드 글래스 (Blur)" }).click();
  await page.getByRole("button", { name: "팔레트 셔플" }).click();
  await expect(page.locator('[data-stage="3"]')).toContainText(
    "HTML 그래픽 (Blur 지원)",
  );
  await page.screenshot({
    path: "../../.local/v2/show-builder-preview/stage-3-theme.png",
  });

  // ── Stage 4: 지능형 반응형 레이아웃(세로형 <-> 가로형 실시간 모핑) + 패키지 생성 & 승격 ──
  await page
    .getByRole("button", { name: "4단계 지능형 레이아웃 배치" })
    .click();
  await expect(page.locator('[data-stage="4"]')).toBeVisible();
  await noOverflow(page);

  const flowBadge = page.getByTestId("adaptive-flow-badge");

  // 우측 세로 팁 카드 프리셋 → 세로형 (Vertical) 판정 확인
  await page.getByRole("button", { name: "우측 세로 팁 카드" }).click();
  await expect(flowBadge).toContainText("세로형 (Vertical)");
  await expect(
    page.getByTestId("active-layout-zone").locator('[data-flow="vertical"]'),
  ).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/show-builder-preview/stage-4-layout-vertical.png",
  });

  // 하단 가로 띠 프리셋 → 가로형 (Horizontal) 자동 전환 확인
  await page.getByRole("button", { name: "하단 가로 띠" }).click();
  await expect(flowBadge).toContainText("가로형 (Horizontal)");
  await expect(
    page.getByTestId("active-layout-zone").locator('[data-flow="horizontal"]'),
  ).toBeVisible();

  // 쇼 패키지 일괄 생성 실행 및 결과 대시보드 / 공용 승격 확인
  await page
    .getByRole("button", { name: "쇼 패키지 일괄 생성" })
    .first()
    .click();
  const builtResult = page.getByTestId("built-package-result");
  await expect(builtResult).toBeVisible();
  await expect(builtResult).toContainText("showpkg-");

  const firstPromoteBtn = builtResult
    .getByRole("button", { name: "공용 승격" })
    .first();
  await firstPromoteBtn.click();
  await expect(
    builtResult.getByRole("button", { name: "승격됨" }).first(),
  ).toBeVisible();

  await page.screenshot({
    path: "../../.local/v2/show-builder-preview/stage-4-layout-built.png",
  });

  expect(pageErrors).toEqual([]);
});
