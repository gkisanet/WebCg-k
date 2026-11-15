import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
    { timeout: 20_000 },
  );
  await button(page, "텍스트").click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill("속보");
  await button(page, "자동 상자로 만들기").click();
  await button(page, "사각형").click();
}
async function leaveRows(page: Page) {
  await page.mouse.move(900, 100);
  await button(page, "선택").focus();
}

test("그룹·일반 레이어는 32px 행과 같은 아이콘 축을 쓰고 선택 배경과 가이드가 이어진다", async ({
  page,
}, info) => {
  await editor(page);
  await button(page, "그룹 선택: 자동 상자 1").click();
  await leaveRows(page);
  const data = await page
    .getByRole("region", { name: "그래픽 레이어 목록" })
    .evaluate((el) => {
      const group = el.querySelector<HTMLElement>(".ga-layer-group");
      if (!group) throw Error("group missing");
      const header = group.querySelector<HTMLElement>(".ga-group-header");
      const children = group.querySelector<HTMLElement>(".ga-layer-children");
      if (!header || !children) throw Error("group tree missing");
      const rows = [...children.querySelectorAll<HTMLElement>(".ga-layer-row")];
      const rootLeaf = [
        ...el.querySelectorAll<HTMLElement>(".ga-layer-row"),
      ].find((n) => n.dataset.grouped === "false");
      const [first, second] = rows;
      if (!rootLeaf || !first || !second) throw Error("layer rows missing");
      const icon = (n: HTMLElement, cls: string) => {
        const svg = n.querySelector(`${cls} > svg`);
        if (!svg) throw Error("layer icon missing");
        return svg.getBoundingClientRect().x;
      };
      const guide = getComputedStyle(children, "::before");
      return {
        heights: [header, rootLeaf, ...rows].map(
          (n) => n.getBoundingClientRect().height,
        ),
        headerEnd: header.getBoundingClientRect().bottom,
        childStart: first.getBoundingClientRect().top,
        childEnd: first.getBoundingClientRect().bottom,
        nextStart: second.getBoundingClientRect().top,
        rootIcon: icon(rootLeaf, ".ga-layer-name"),
        groupIcon: icon(header, ".ga-group-name"),
        childIcon: icon(first, ".ga-layer-name"),
        selected: group.dataset.selected,
        background: getComputedStyle(group).backgroundColor,
        headerBackground: getComputedStyle(header).backgroundColor,
        childBackgrounds: rows.map((n) => getComputedStyle(n).backgroundColor),
        borders: [header, ...rows].map((n) => getComputedStyle(n).borderWidth),
        guide: {
          top: guide.top,
          bottom: guide.bottom,
          width: guide.borderLeftWidth,
          color: guide.borderLeftColor,
        },
        primary: getComputedStyle(el).getPropertyValue("--primary"),
        overflow: el.scrollWidth > el.clientWidth,
      };
    });
  expect(data.heights.every((h) => h === 32)).toBe(true);
  expect(data.headerEnd).toBe(data.childStart);
  expect(data.childEnd).toBe(data.nextStart);
  expect(data.rootIcon).toBe(data.groupIcon);
  expect(data.childIcon - data.groupIcon).toBe(16);
  expect(data.selected).toBe("true");
  expect(data.headerBackground).not.toBe(data.background);
  expect(data.childBackgrounds.every((c) => c === "rgba(0, 0, 0, 0)")).toBe(
    true,
  );
  expect(data.borders.every((b) => b === "0px")).toBe(true);
  expect(data.guide).toMatchObject({
    top: "0px",
    bottom: "16px",
    width: "1px",
  });
  expect(data.overflow).toBe(false);
  await page.screenshot({
    path: info.outputPath("continuous-layer-tree.png"),
    fullPage: true,
  });

  const collapse = button(page, "자동 상자 1 접기");
  await collapse.focus();
  await page.keyboard.press("Enter");
  await expect(button(page, "레이어 선택: 텍스트 1")).toHaveCount(0);
  await button(page, "자동 상자 1 펼치기").press("Space");
  await expect(button(page, "레이어 선택: 텍스트 1")).toBeVisible();
  await button(page, "레이어 선택: 텍스트 1").click({ modifiers: ["Alt"] });
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toBeVisible();
});

test("눈·잠금은 hover와 키보드 포커스에서 보이고 실제 숨김·잠금 상태는 계속 표시한다", async ({
  page,
}) => {
  await editor(page);
  const row = page
    .locator(".ga-layer-row")
    .filter({ has: button(page, "레이어 선택: 사각형 1") });
  const eye = button(page, "사각형 1 숨기기");
  const lock = button(page, "사각형 1 잠그기");
  await leaveRows(page);
  await expect(eye).toHaveCSS("opacity", "0");
  await expect(lock).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(eye).toHaveCSS("opacity", "1");
  await expect(lock).toHaveCSS("opacity", "1");
  await leaveRows(page);
  await button(page, "레이어 선택: 사각형 1").focus();
  await page.keyboard.press("Tab");
  await expect(eye).toBeFocused();
  await expect(eye).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await leaveRows(page);
  await expect(button(page, "사각형 1 표시")).toHaveCSS("opacity", "1");
  await expect(lock).toHaveCSS("opacity", "0");
  await lock.click();
  await leaveRows(page);
  await expect(button(page, "사각형 1 잠금 해제")).toHaveCSS("opacity", "1");
  await button(page, "사각형 1 잠금 해제").click();
  await button(page, "사각형 1 표시").click();
  await leaveRows(page);
  await expect(button(page, "사각형 1 숨기기")).toHaveCSS("opacity", "0");
  await expect(button(page, "사각형 1 잠그기")).toHaveCSS("opacity", "0");
});
