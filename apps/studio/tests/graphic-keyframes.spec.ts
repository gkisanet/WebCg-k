import { expect, type Locator, type Page, test } from "@playwright/test";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const pane = (page: Page) =>
  page.getByRole("region", { name: "애니메이션 타임라인", exact: true });
async function number(scope: Page | Locator, name: string, value: number) {
  const input = scope.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await button(page, "레이어 선택: 이름").click();
  await button(pane(page), "단계 추가").click();
  await page
    .getByRole("textbox", { name: "단계 이름", exact: true })
    .fill("변화");
  await button(page.getByRole("dialog"), "단계 만들기").click();
}
async function advanced(page: Page) {
  await button(pane(page), "변화 이름 동작 메뉴").click();
  await page
    .getByRole("menuitem", { name: "키프레임·곡선 편집", exact: true })
    .click();
  return page.getByRole("dialog", { name: "동작 설정", exact: true });
}
const transformX = (page: Page) =>
  page
    .locator('.ga-board > svg [data-element-id="name"]')
    .evaluate(
      (el) =>
        (el as SVGGraphicsElement).transform.baseVal.consolidate()?.matrix.e ??
        0,
    );

test("속성별 키프레임·곡선을 적용하고 실제 프레임 탐색·저장·재열기에서 보존한다", async ({
  page,
}, info) => {
  await editor(page);
  const modal = await advanced(page);
  await modal
    .getByRole("combobox", { name: "동작 종류", exact: true })
    .selectOption("change");
  await modal
    .getByRole("combobox", { name: "속도 변화", exact: true })
    .selectOption("linear");
  await number(modal, "동작 길이", 1);
  await number(modal, "가로 이동", 100);
  await button(modal, "키프레임 추가").click();
  await number(modal, "선택 키프레임 값", 300);
  const curve = modal.getByRole("group", {
    name: "다음 구간 곡선",
    exact: true,
  });
  await curve
    .getByRole("checkbox", { name: "직접 곡선 편집", exact: true })
    .check();
  await number(curve, "다음 구간 곡선 X1", 0);
  await number(curve, "다음 구간 곡선 Y1", 0);
  await number(curve, "다음 구간 곡선 X2", 0);
  await number(curve, "다음 구간 곡선 Y2", 1);
  await modal
    .getByRole("combobox", { name: "키프레임 속성", exact: true })
    .selectOption("opacity");
  await button(modal, "키프레임 추가").click();
  await number(modal, "선택 키프레임 값", 50);
  await page.screenshot({
    path: info.outputPath("keyframe-dialog.png"),
    fullPage: true,
  });
  await button(modal, "설정 적용").click();
  await expect(pane(page).locator(".gm-bar-keyframe")).toHaveCount(1);
  await button(pane(page), "변화 완료 화면").click();
  await page
    .getByRole("slider", { name: "단계 재생 위치", exact: true })
    .fill("500");
  await expect.poll(() => transformX(page)).toBeCloseTo(464, 4);
  await expect(
    page.locator('.ga-board > svg [data-element-id="name"]'),
  ).toHaveAttribute("opacity", "0.5");
  await page
    .getByRole("slider", { name: "단계 재생 위치", exact: true })
    .fill("750");
  // Invert x=t^3; y=3t²-2t³. This interval falls from 300 to 100.
  await expect
    .poll(() => transformX(page))
    .toBeCloseTo(464 - 200 * (3 * Math.cbrt(0.5) ** 2 - 1), 4);
  await button(page, "목업 저장").click();
  // Reference data lives in the current provider session; real reload is
  // verified against the authenticated product API separately.
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기", exact: true })
    .click();
  await page
    .getByRole("link", { name: "그래픽 에디터 열기", exact: true })
    .and(page.locator('a[href="/graphics/graphics-0/edit/"]'))
    .click();
  await expect(page).toHaveURL(/\/graphics\/graphics-0\/edit\/?$/);
  await expect(pane(page)).toBeVisible();
  const reopened = await advanced(page);
  await expect(
    reopened.getByRole("button", {
      name: "가로 이동 50.0% 키프레임",
      exact: true,
    }),
  ).toBeVisible();
  await button(reopened, "가로 이동 50.0% 키프레임").click();
  await expect(
    reopened.getByRole("spinbutton", { name: "선택 키프레임 값", exact: true }),
  ).toHaveValue("300");
  await expect(
    reopened.getByRole("spinbutton", {
      name: "다음 구간 곡선 X2",
      exact: true,
    }),
  ).toHaveValue("0");
  await button(reopened, "취소").click();
  await expect(button(page, "목업 저장")).toBeDisabled();
});

test("키프레임 이동·삭제와 곡선 조절은 취소·한 번 되돌리기·길이 변경을 지원한다", async ({
  page,
}) => {
  await editor(page);
  let modal = await advanced(page);
  await button(modal, "키프레임 추가").click();
  await number(modal, "선택 키프레임 값", 200);
  const marker = button(modal, "가로 이동 50.0% 키프레임");
  await marker.press("ArrowRight");
  await expect(
    modal.getByRole("spinbutton", { name: "선택 키프레임 시간", exact: true }),
  ).toHaveValue("51");
  const rail = modal.getByRole("group", {
    name: "가로 이동 키프레임 위치",
    exact: true,
  });
  const markerBox = await button(
      modal,
      "가로 이동 51.0% 키프레임",
    ).boundingBox(),
    railBox = await rail.boundingBox();
  if (!markerBox || !railBox) throw Error("keyframe rail");
  await page.mouse.move(
    markerBox.x + markerBox.width / 2,
    markerBox.y + markerBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    railBox.x + railBox.width * 0.7,
    markerBox.y + markerBox.height / 2,
  );
  await page.mouse.up();
  expect(
    Number(
      await modal
        .getByRole("spinbutton", { name: "선택 키프레임 시간", exact: true })
        .inputValue(),
    ),
  ).toBeCloseTo(70, 0);
  const curve = modal.getByRole("group", { name: "속도 곡선", exact: true });
  await curve
    .getByRole("checkbox", { name: "직접 곡선 편집", exact: true })
    .check();
  await button(curve, "속도 곡선 조절점 1").press("ArrowRight");
  await expect(
    curve.getByRole("spinbutton", { name: "속도 곡선 X1", exact: true }),
  ).toHaveValue("0.26");
  await button(modal, "취소").click();
  modal = await advanced(page);
  await expect(modal.locator(".gm-keyframe-point")).toHaveCount(0);
  await button(modal, "키프레임 추가").click();
  await number(modal, "선택 키프레임 값", 200);
  await button(modal, "설정 적용").click();
  modal = await advanced(page);
  await number(modal, "동작 길이", 2);
  await button(modal, "설정 적용").click();
  await button(pane(page), "변화 완료 화면").click();
  await page
    .getByRole("slider", { name: "단계 재생 위치", exact: true })
    .fill("1000");
  await expect.poll(() => transformX(page)).toBeCloseTo(364, 4);
  await button(page, "원본 디자인 보기").click();
  await button(page, "되돌리기").click();
  modal = await advanced(page);
  await expect(
    modal.getByRole("spinbutton", { name: "동작 길이", exact: true }),
  ).toHaveValue("0.5");
  await button(modal, "가로 이동 50.0% 키프레임").press("Delete");
  await expect(modal.locator(".gm-keyframe-point")).toHaveCount(0);
  await button(modal, "취소").click();
});
