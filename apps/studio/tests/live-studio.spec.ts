import { expect, type Page, test } from "@playwright/test";

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("라이브 퀵 스튜디오: 카메라 구도 · AI 피드 제안 · Confirm Gate · 송출 제어 · MCP/OBS", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/live-studio/");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "라이브 퀵 스튜디오",
  );
  await noOverflow(page);

  // 1. 대본 피드 예시 채우기 -> AI 제안 생성 -> 수정 -> 단일 승인 -> 모두 승인
  await page.getByRole("button", { name: "예시 채우기" }).click();
  await page.getByRole("button", { name: "자막 제안 받기" }).click();

  const proposals = page.locator(".ls-proposal-card");
  expect(await proposals.count()).toBeGreaterThanOrEqual(3);

  // 첫 번째 제안 수정 후 반영
  await proposals
    .first()
    .getByRole("button", { name: /제안 수정:/ })
    .click();
  const editHeadline = page.getByLabel("제안 핵심 문구 수정");
  await editHeadline.fill("1부: 제임스 웹과 차세대 우주 망원경");
  await page.getByRole("button", { name: "수정 반영" }).click();
  await expect(proposals.first()).toContainText(
    "1부: 제임스 웹과 차세대 우주 망원경",
  );

  // 단일 승인 -> 승인 큐에 추가 확인
  await proposals
    .first()
    .getByRole("button", { name: "승인 (큐 추가)" })
    .click();
  const queueItems = page.locator(".ls-queue-card");
  await expect(queueItems).toHaveCount(1);

  // 나머지 모두 승인
  await page.getByRole("button", { name: "모두 승인" }).click();
  expect(await queueItems.count()).toBeGreaterThanOrEqual(3);

  // 2. 시청자 Q&A 다중 라인 붙여넣기
  await page.getByRole("button", { name: "시청자 Q&A" }).click();
  await page
    .getByLabel("피드 데이터 입력")
    .fill(
      "[별빛관측자] 궤도 유지 연료는 얼마나 남았나요?\n과학팬: 다음 발사 일정도 궁금합니다!",
    );
  await page.getByRole("button", { name: "자막 제안 받기" }).click();
  await expect(proposals).toHaveCount(2);
  await expect(proposals.first()).toContainText("별빛관측자");
  await page.getByRole("button", { name: "모두 승인" }).click();

  // 3. 즉석 한 줄 입력 & 입력창 안에서 Space 키가 송출을 오발하지 않는지 검증
  await page.getByRole("button", { name: "즉석 한 줄" }).click();
  const feedInput = page.getByLabel("피드 데이터 입력");
  await feedInput.click();
  await feedInput.type("긴급 속보 테스트", { delay: 10 });
  // 입력 중 Space를 쳐도 ON AIR 상태가 되지 않아야 함
  await expect(page.locator(".ls-monitor-tally")).not.toContainText("ON AIR");
  await feedInput.press("Enter");
  await expect(page.locator(".ls-queue-list")).toContainText(
    "긴급 속보 테스트",
  );

  // 4. 송출 제어 (TAKE -> 다음 TAKE -> OUT -> Space TAKE -> CUT)
  const transport = page.locator(".ls-transport");
  await transport.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect(page.locator(".ls-monitor-tally")).toContainText("ON AIR");
  await expect(page.locator(".ls-cg-card")).toBeVisible();

  // 데스크톱 1440x1000 ON AIR 상태 스크린샷 캡처 (시각 검수용)
  await page.screenshot({
    path: "../../.local/v2/live-studio-preview/desktop-1440-onair.png",
  });

  await transport.getByRole("button", { name: "다음 TAKE" }).click();
  await expect(page.locator(".ls-monitor-tally")).toContainText("ON AIR");

  await transport.getByRole("button", { name: "OUT", exact: true }).click();
  await expect(page.locator(".ls-monitor-tally")).toContainText("PGM · 대기");

  // 입력창 바깥에서 Space 단축키로 TAKE 동작 확인
  await page.locator("h1").click();
  await page.keyboard.press("Space");
  await expect(page.locator(".ls-monitor-tally")).toContainText("ON AIR");

  await transport.getByRole("button", { name: "CUT", exact: true }).click();
  await expect(page.locator(".ls-monitor-tally")).toContainText("PGM · 대기");

  // 4-1. 멀티 레이어 동시 송출(상단 + 하단 동시 ON AIR -> 개별 레이어 OUT -> 남은 레이어 유지) & 구역 편집 토글
  await page
    .locator(".ls-queue-card")
    .nth(0)
    .getByRole("button", { name: "TAKE", exact: true })
    .click();
  await page
    .locator(".ls-queue-card")
    .nth(1)
    .getByRole("button", { name: "TAKE", exact: true })
    .click();
  await expect(page.locator(".ls-active-layer-pill")).toHaveCount(2);
  await page.getByRole("button", { name: "상단 레이어 내리기" }).click();
  await expect(page.locator(".ls-active-layer-pill")).toHaveCount(1);
  await expect(page.locator(".ls-monitor-tally")).toContainText("ON AIR");
  await transport.getByRole("button", { name: "CUT", exact: true }).click();

  await page.getByRole("button", { name: "구역 편집" }).click();
  await expect(page.getByRole("button", { name: "편집 완료" })).toBeVisible();
  await page.getByRole("button", { name: "편집 완료" }).click();

  // 5. 카메라 구도 모달: 프리셋 변경, 테마 변경, 그리드 저장
  await page.getByRole("button", { name: "카메라 구도" }).click();
  await expect(
    page.getByRole("heading", { name: "스튜디오 카메라 구도 · 채널 스타일" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /자료 화면 \+ 우측 진행자/ }).click();
  await page.getByRole("button", { name: "뉴스 클린" }).click();
  await page.getByRole("button", { name: "이 구도를 그리드로 저장" }).click();
  await page.getByRole("button", { name: "설정 완료" }).click();

  // 6. MCP · AI 연동 모달: 잘못된 JSON 거부 + 유효 JSON 가져오기
  await page.getByRole("button", { name: "MCP · AI 연동" }).click();
  await expect(page.getByLabel("MCP 프롬프트 미리보기")).toContainText(
    "자료 화면 + 우측 진행자",
  );
  await page.getByLabel("AI 제안 JSON 붙여넣기").fill("{ invalid json");
  await page.getByRole("button", { name: "제안함으로 가져오기" }).click();
  await expect(page.locator(".ls-alert")).toBeVisible();

  await page.getByLabel("AI 제안 JSON 붙여넣기").fill(
    JSON.stringify({
      proposals: [
        {
          kind: "data-card",
          zone: "side",
          title: "MCP 제안 카드",
          headline: "태양광 발전 효율 28.4%",
          subtext: "출처: 2026 에너지 리포트",
          badge: "DATA",
        },
      ],
    }),
  );
  await page.getByRole("button", { name: "제안함으로 가져오기" }).click();
  await expect(page.locator(".ls-proposal-list")).toContainText(
    "태양광 발전 효율 28.4%",
  );

  // 7. Phase 2: 실시간 커넥터 (YouTube 리허설 라이브 채팅 -> Confirm Gate 유입 검증)
  await page.getByRole("button", { name: "실시간 커넥터" }).click();
  await expect(
    page.getByRole("heading", {
      name: "실시간 커넥터 · YouTube 채팅 & 마이크 STT",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "YouTube 채팅 수신 시작" }).click();
  await expect(
    page.getByRole("button", { name: "채팅 수신 중지" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "닫기", exact: true }).first().click();

  // 리허설 채팅 1파(질문)가 AI 제안함에 안전하게 들어오고 자동 송출되지 않는지 확인
  await expect(page.locator(".ls-proposal-list")).toContainText("L2 궤도");
  await expect(page.locator(".ls-monitor-tally")).toContainText("PGM · 대기");

  // 커넥터 중지
  await page.getByRole("button", { name: "실시간 커넥터" }).click();
  await page.getByRole("button", { name: "채팅 수신 중지" }).click();
  await page.getByRole("button", { name: "닫기", exact: true }).first().click();

  // 8. Phase 2: OBS 직접 투명 출력 URL 발급 및 실시간 /live-output/ 창 동기화(TAKE -> CUT)
  await page.getByRole("button", { name: "OBS 연결" }).click();
  await page.getByRole("button", { name: "URL 발급" }).click();
  const obsInput = page.getByLabel("OBS 브라우저 소스 주소");
  await expect(obsInput).toHaveValue(
    /\/live-output\/\?output=live-studio&channel=[a-f0-9]{32}#local=1$/,
  );

  // 새 창으로 투명 출력창 열기 -> BroadcastChannel 실시간 동기화 검증
  const outputUrl = await obsInput.inputValue();
  await page.getByRole("button", { name: "닫기", exact: true }).first().click();

  const outputPage = await page.context().newPage();
  await outputPage.setViewportSize({ width: 1280, height: 720 });
  await outputPage.goto(outputUrl);
  await expect(outputPage.locator(".ls-output-window")).toHaveAttribute(
    "data-has-output",
    "false",
  );

  // Studio에서 TAKE -> 투명 출력창에 자막 카드가 즉시 표시되어야 함
  await transport.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect(outputPage.locator(".ls-cg-card")).toBeVisible();
  await outputPage.screenshot({
    path: "../../.local/v2/live-studio-preview/live-output-popup-onair.png",
  });

  // Studio에서 CUT -> 투명 출력창 자막이 즉시 소거되어야 함
  await transport.getByRole("button", { name: "CUT", exact: true }).click();
  await expect(outputPage.locator(".ls-cg-card")).toHaveCount(0);

  // 8-1. Phase 3: AI 동적 HTML 모션 스튜디오 -> 샌드박스 iframe 생성·보안 패치 검증·라이브러리 저장·OBS 팝업 동기화
  await page
    .locator(".ls-queue-card")
    .first()
    .getByRole("button", { name: /HTML 모션 설정:/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "AI 동적 HTML 모션 스튜디오" }),
  ).toBeVisible();
  // 모달 내부 샌드박스 iframe이 정상 마운트되었는지 확인
  await expect(
    page.locator('.ls-html-stage iframe[sandbox="allow-scripts"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: /데이터 인포 바/ }).click();
  await page.getByRole("button", { name: "HTML 라이브러리 저장" }).click();
  await expect(page.locator('[role="dialog"] .ls-notice-bar')).toContainText(
    "HTML 그래픽 라이브러리에 저장했습니다",
  );

  // 외부 AI · MCP 패치 탭에서 위험한 <script> 태그는 차단되고 안전 패치는 수용되는지 확인
  await page.getByRole("button", { name: "외부 AI · MCP 패치" }).click();
  await page.getByLabel("HTML 모션 패치 JSON 붙여넣기").fill(
    JSON.stringify({
      html: '<div><script src="https://evil.example/x.js"></script></div>',
      css: "",
      js: "",
    }),
  );
  await page
    .getByRole("button", { name: "패치 보안 검사 및 미리보기" })
    .click();
  await expect(page.locator('[role="dialog"] .ls-alert')).toContainText(
    "보안상",
  );

  // Phase 3 모달 스크린샷 캡처 후 큐 항목에 적용
  await page.getByRole("button", { name: "AI 모션 생성" }).click();
  await page.screenshot({
    path: "../../.local/v2/live-studio-preview/desktop-1440-phase3-html-studio.png",
  });
  await page.getByRole("button", { name: "큐 항목에 적용" }).click();
  await expect(page.locator(".ls-queue-card").first()).toContainText("HTML");

  // HTML 모션이 적용된 항목을 TAKE -> 스튜디오 모니터와 /live-output/ 팝업 모두 샌드박스 iframe으로 렌더링 확인
  await page
    .locator(".ls-queue-card")
    .first()
    .getByRole("button", { name: "TAKE", exact: true })
    .click();
  await expect(
    page.locator('.ls-screen iframe[sandbox="allow-scripts"]'),
  ).toBeVisible();
  await expect(outputPage.locator(".ls-output-window")).toHaveAttribute(
    "data-render-engine",
    "html-sandbox",
  );
  await expect(
    outputPage.locator('.ls-output-stage iframe[sandbox="allow-scripts"]'),
  ).toBeVisible();
  // WAAPI IN 모션 완료 시점 캡처
  await page.waitForTimeout(550);
  await outputPage.screenshot({
    path: "../../.local/v2/live-studio-preview/live-output-popup-phase3-html.png",
  });
  await page.screenshot({
    path: "../../.local/v2/live-studio-preview/desktop-1440-phase3-onair.png",
  });

  // CUT 시 샌드박스 iframe도 즉시 소거되는지 확인
  await transport.getByRole("button", { name: "CUT", exact: true }).click();
  await expect(
    outputPage.locator('.ls-output-stage iframe[sandbox="allow-scripts"]'),
  ).toHaveCount(0);
  await outputPage.close();

  // 9. 간편 메뉴 모드 토글 및 복원
  await page.getByRole("button", { name: "간편 메뉴 모드" }).click();
  await expect(
    page.getByRole("button", { name: "방송국 전체 메뉴" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "방송국 전체 메뉴" }).click();
  await expect(
    page.getByRole("button", { name: "간편 메뉴 모드" }),
  ).toBeVisible();

  // 10. 와이드 데스크톱(1920x1080) & 태블릿(1024x768) 가로 넘침 0 확인
  await page.setViewportSize({ width: 1920, height: 1080 });
  await noOverflow(page);

  await page.setViewportSize({ width: 1024, height: 900 });
  await noOverflow(page);

  expect(errors).toEqual([]);
});
