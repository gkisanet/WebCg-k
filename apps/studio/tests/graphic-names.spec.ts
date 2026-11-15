import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
const group = (page: Page, name: string) => button(page, `그룹 선택: ${name}`);

test("추가·복제·자동 상자 전환에서 중복 없는 번호를 붙이고 저장 후 재열기에도 유지한다", async ({
  page,
}, info) => {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  const name = page.getByRole("textbox", { name: "요소 이름", exact: true });
  await button(page, "텍스트").click();
  await expect(name).toHaveValue("텍스트 1");
  await button(page, "텍스트").click();
  await expect(name).toHaveValue("텍스트 2");
  await name.fill("텍스트 7");
  await name.press("Tab");
  await button(page, "텍스트").click();
  await expect(name).toHaveValue("텍스트 8");
  await layer(page, "텍스트 1").click();
  await name.fill("방송 제목");
  await name.press("Tab");
  await button(page, "선택 요소 복제").click();
  await expect(name).toHaveValue("방송 제목 복사 1");
  await button(page, "선택 요소 복제").click();
  await expect(name).toHaveValue("방송 제목 복사 2");
  await expect(layer(page, "방송 제목")).toHaveCount(1);
  await button(page, "사각형").click();
  await expect(name).toHaveValue("사각형 1");
  await button(page, "사각형").click();
  await expect(name).toHaveValue("사각형 2");
  await layer(page, "사각형 1").click({ modifiers: ["Control"] });
  await button(page, "그룹 만들기").click();
  await expect(
    page.getByRole("textbox", { name: "그룹 이름", exact: true }),
  ).toHaveValue("그룹 1");
  await button(page, "선택 요소 복제").click();
  await expect(group(page, "그룹 1 복사 1")).toHaveCount(1);
  for (const index of [1, 2]) {
    await button(page, "텍스트").click();
    await button(page, "자동 상자로 만들기").click();
    await expect(group(page, `자동 상자 ${index}`)).toHaveAccessibleDescription(
      "자동 상자",
    );
    await expect(layer(page, `배경 ${index}`)).toHaveCount(1);
  }
  await button(page, "일반 그룹으로 전환").click();
  await expect(group(page, "그룹 2")).toHaveAccessibleDescription("일반 그룹");
  await expect(group(page, "자동 상자 2")).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(group(page, "자동 상자 2")).toHaveAccessibleDescription(
    "자동 상자",
  );
  await button(page, "다시 실행").click();
  await expect(group(page, "그룹 2")).toHaveAccessibleDescription("일반 그룹");
  await button(page, "자산").click();
  await button(page, "인물 일러스트 예시").click();
  await expect(name).toHaveValue("인물 일러스트 예시 1");
  await button(page, "인물 일러스트 예시").click();
  await expect(name).toHaveValue("인물 일러스트 예시 2");
  await button(page, "레이어").click();
  const labels = await page
    .locator(".ga-layer-name > span, .ga-group-name > span")
    .allTextContents();
  expect(new Set(labels).size).toBe(labels.length);
  await button(page, "목업 저장").click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      'a[aria-label="그래픽 에디터 열기"][href="/graphics/graphics-0/edit/"]',
    )
    .click();
  await expect(group(page, "그룹 2")).toHaveAccessibleDescription("일반 그룹");
  await expect(layer(page, "방송 제목")).toHaveCount(1);
  await expect(layer(page, "인물 일러스트 예시 2")).toHaveCount(1);
  await page.screenshot({
    path: info.outputPath("graphic-layer-numbering.png"),
  });
});
