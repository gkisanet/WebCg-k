import { expect, type Page, type Route, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("다시 연 제작 모달은 현재 문서 해상도로 셀을 환산하고 이전 시안 적용을 막는다", async ({
  page,
}) => {
  await editor(page);
  await open(page);
  await generate(page);
  await button(page, "취소").click();
  const width = page.getByRole("spinbutton", {
    name: "화면 너비",
    exact: true,
  });
  await width.fill("3840");
  await width.press("Enter");
  const height = page.getByRole("spinbutton", {
    name: "화면 높이",
    exact: true,
  });
  await height.fill("2160");
  await height.press("Enter");
  await button(page, "AI SVG").click();
  await expect(
    modal(page).getByText("3840 × 475px", { exact: true }),
  ).toBeVisible();
  await expect(button(page, "SVG 삽입")).toBeDisabled();
  await generate(page);
  await button(page, "SVG 삽입").click();
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("1685");
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toHaveValue("3840");
});

test("실제 참고 작업대의 제작 도구에서 SVG 모달을 열고 기존 배치를 유지한다", async ({
  page,
}, info) => {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(
    page.getByRole("region", { name: "그래픽 제작 작업대" }),
  ).toBeVisible({ timeout: 20000 });
  await button(page, "AI SVG").click();
  const dialog = page.getByRole("dialog", {
    name: "AI SVG 만들기",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "SVG 영역 선택: 전체 화면", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "만들고 싶은 그래픽" })
    .fill("방송 그래픽 배경 장식");
  await dialog.getByRole("button", { name: "SVG 생성", exact: true }).click();
  await expect(
    dialog.getByText("미리보기 준비 완료", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("svg-workbench-1440.png") });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(button(page, "AI SVG")).toBeFocused();
});
async function editor(page: Page, query = "") {
  await page.route(/\/graphic-svg-fixture\/?(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/graphic-svg-fixture.tsx"></script></body></html>',
    }),
  );
  await page.goto(`/graphic-svg-fixture/${query}`);
  await expect(button(page, "AI SVG")).toBeVisible();
}
const modal = (page: Page) =>
  page.getByRole("dialog", { name: "AI SVG 만들기", exact: true });
async function open(page: Page) {
  await button(page, "AI SVG").click();
  await expect(modal(page)).toBeVisible();
  await modal(page)
    .getByRole("combobox", { name: "그리드", exact: true })
    .selectOption("lower");
  await modal(page)
    .getByRole("button", { name: "SVG 영역 선택: 하단 자막", exact: true })
    .click();
  await modal(page)
    .getByRole("textbox", { name: "만들고 싶은 그래픽" })
    .fill("남색 자막 배경과 청록 강조선");
}
async function generate(page: Page) {
  await modal(page)
    .getByRole("button", { name: /^(SVG 생성|수정 요청으로 생성)$/ })
    .click();
  await expect(
    modal(page).getByText("미리보기 준비 완료", { exact: true }),
  ).toBeVisible();
}
function result(route: Route, color = "#102b39") {
  const body = route.request().postDataJSON();
  return {
    requestId: body.requestId,
    baseRevision: body.baseRevision,
    svg: `<svg viewBox="0 0 1920 238"><rect width="1920" height="238" fill="${color}"/></svg>`,
    reply: "검증용 SVG 시안",
    model: "fixture",
    provider: "openrouter",
    usage: { inputTokens: 1, outputTokens: 2, costUsd: 0 },
  };
}

test("영역에 맞는 시안을 검토하고 한 번에 삽입/undo하며 저장·재진입을 보존한다", async ({
  page,
}) => {
  await editor(page);
  await open(page);
  await expect(
    modal(page).getByText("1920 × 238px", { exact: true }),
  ).toBeVisible();
  await generate(page);
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(0);
  await modal(page)
    .getByRole("button", { name: "영역 확대", exact: true })
    .click();
  await expect(
    modal(page).getByRole("img", { name: "선택 영역 SVG 시안" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await modal(page)
    .getByRole("button", { name: "SVG 다운로드", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("graphic.svg");
  await modal(page)
    .getByRole("button", { name: "SVG 삽입", exact: true })
    .click();
  await expect(modal(page)).toHaveCount(0);
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("842");
  await expect(
    page.getByRole("spinbutton", { name: "높이", exact: true }),
  ).toHaveValue("238");
  await expect(button(page, "AI로 수정")).toBeVisible();
  await expect(button(page, "이미지 바꾸기")).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "연결할 입력", exact: true }),
  ).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(0);
  await button(page, "다시 실행").click();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(1);
  await button(page, "저장").click();
  const saved = JSON.parse(
    (await page.getByTestId("saved-svg-document").textContent()) ?? "{}",
  );
  expect(saved.elements[0].vector.svg).toContain("#102b39");
  await button(page, "두 번째 그래픽 열기").click();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(0);
  await button(page, "첫 번째 그래픽 열기").click();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(1);
});
test("닫기·재열기에서 요청과 시안을 보존하며 모달 키가 원본 이력을 바꾸지 않는다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "사각형").click();
  await open(page);
  await generate(page);
  await modal(page)
    .getByRole("button", { name: "영역 확대", exact: true })
    .focus();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Escape");
  await expect(modal(page)).toHaveCount(0);
  await expect(button(page, "AI SVG")).toBeFocused();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(1);
  await button(page, "AI SVG").click();
  await expect(
    modal(page).getByRole("textbox", { name: "만들고 싶은 그래픽" }),
  ).toHaveValue("남색 자막 배경과 청록 강조선");
  await expect(
    modal(page).getByText("미리보기 준비 완료", { exact: true }),
  ).toBeVisible();
  await expect(
    modal(page).getByRole("button", { name: "SVG 삽입", exact: true }),
  ).toBeEnabled();
});
test("생성 중 영역 변경은 이전 조건의 응답을 자동 적용하지 않는다", async ({
  page,
}) => {
  let pending: Route | undefined;
  await page.route("**/__svg_fixture/generate", (route) => {
    pending = route;
  });
  await editor(page, "?network=1");
  await open(page);
  await button(page, "SVG 생성").click();
  await expect.poll(() => !!pending).toBe(true);
  await modal(page)
    .getByRole("button", { name: "SVG 영역 선택: 자료 화면", exact: true })
    .click();
  if (!pending) throw Error("missing request");
  await pending.fulfill({ json: result(pending) });
  await expect(
    modal(page).getByText(/원본 또는 제작 조건이 변경된 시안/),
  ).toBeVisible();
  await expect(button(page, "SVG 삽입")).toBeDisabled();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(0);
});
test("불연속 영역·AI 미설정·열람 상태에서 생성을 차단한다", async ({
  page,
}) => {
  await editor(page);
  await open(page);
  await modal(page)
    .getByRole("combobox", { name: "그리드", exact: true })
    .selectOption("four");
  await button(page, "SVG 영역 선택: 영역 1").click();
  await button(page, "SVG 영역 선택: 영역 4").click();
  await expect(modal(page).getByText(/빈틈없이 붙은 직사각형/)).toBeVisible();
  await expect(button(page, "SVG 생성")).toBeDisabled();
  await page.goto("/graphic-svg-fixture/?disabled=1");
  await open(page);
  await expect(
    modal(page).getByText(/모델·API 키가 설정되지 않았습니다/),
  ).toBeVisible();
  await expect(button(page, "SVG 생성")).toBeDisabled();
  await page.goto("/graphic-svg-fixture/?readonly=1");
  await expect(button(page, "AI SVG")).toBeDisabled();
});
test("실패·생성 취소는 요청과 이전 시안을 보존하며 늦은 결과를 삽입하지 않는다", async ({
  page,
}) => {
  let request = 0;
  let pending: Route | undefined;
  await page.route("**/__svg_fixture/generate", async (route) => {
    request++;
    if (request === 1) await route.fulfill({ json: result(route) });
    else if (request === 2)
      await route.fulfill({ status: 503, body: "unavailable" });
    else pending = route;
  });
  await editor(page, "?network=1");
  await open(page);
  await generate(page);
  await button(page, "수정 요청으로 생성").click();
  await expect(modal(page).getByRole("alert")).toContainText(
    "이전 시안은 유지",
  );
  await expect(button(page, "SVG 삽입")).toBeEnabled();
  await button(page, "수정 요청으로 생성").click();
  await expect.poll(() => !!pending).toBe(true);
  await button(page, "생성 취소").click();
  await expect(modal(page).getByRole("alert")).toContainText("취소했습니다");
  await button(page, "취소").click();
  if (!pending) throw Error("missing cancelled request");
  await pending.fulfill({ json: result(pending, "#000000") });
  await button(page, "AI SVG").click();
  await expect(
    modal(page).getByText("미리보기 준비 완료", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveCount(0);
});
test("기존 SVG 재수정은 요소 ID와 배치를 유지하며 교체도 한 번에 되돌린다", async ({
  page,
}) => {
  await editor(page);
  await open(page);
  await generate(page);
  await button(page, "SVG 삽입").click();
  const id = await page
    .locator(".ga-board [data-element-id]")
    .getAttribute("data-element-id");
  await button(page, "AI로 수정").click();
  const dialog = page.getByRole("dialog", {
    name: "AI로 SVG 수정",
    exact: true,
  });
  await dialog
    .getByRole("textbox", { name: "만들고 싶은 그래픽" })
    .fill("색상을 바꿔줘");
  await dialog.getByLabel("주 색상", { exact: true }).fill("#123456");
  await dialog
    .getByRole("button", { name: "수정 요청으로 생성", exact: true })
    .click();
  await expect(
    dialog.getByText("미리보기 준비 완료", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "SVG 교체 적용", exact: true })
    .click();
  await expect(page.locator(".ga-board [data-element-id]")).toHaveAttribute(
    "data-element-id",
    id ?? "",
  );
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("842");
  await button(page, "저장").click();
  expect(
    JSON.parse(
      (await page.getByTestId("saved-svg-document").textContent()) ?? "{}",
    ).elements[0].vector.svg,
  ).toContain("#123456");
  await button(page, "되돌리기").click();
  await button(page, "저장").click();
  expect(
    JSON.parse(
      (await page.getByTestId("saved-svg-document").textContent()) ?? "{}",
    ).elements[0].vector.svg,
  ).toContain("#102b39");
});
test("세 데스크톱 크기와 다크 테마에서 제작 모달의 입력·미리보기·삽입을 유지한다", async ({
  page,
}, info) => {
  await editor(page);
  await open(page);
  await generate(page);
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    const box = await modal(page).boundingBox();
    expect(box?.width).toBeGreaterThan(1000);
    await expect
      .poll(async () => (await modal(page).boundingBox())?.height ?? height)
      .toBeLessThanOrEqual(height - 24);
    await expect(button(page, "SVG 삽입")).toBeInViewport();
    const overflow = await modal(page).evaluate(
      (element) => element.scrollWidth > element.clientWidth + 1,
    );
    expect(overflow).toBe(false);
    await page.screenshot({ path: info.outputPath(`svg-${width}.png`) });
  }
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({ path: info.outputPath("svg-dark.png") });
  await expect(button(page, "SVG 삽입")).toBeEnabled();
});
