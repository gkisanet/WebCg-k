import { expect, type Page, test } from "@playwright/test";
import {
  cueSchedule,
  cueScheduleParts,
  matchesBroadcastDate,
  validBroadcastDate,
} from "../src/components/broadcast-date";

async function go(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name, exact: true })
    .click();
}
const rows = (page: Page) => page.locator("tbody tr");
async function range(page: Page, from: string, to: string) {
  await page.getByLabel("방송 시작일", { exact: true }).fill(from);
  await page.getByLabel("방송 종료일", { exact: true }).fill(to);
}
async function editRow(page: Page, title: string) {
  await page
    .getByRole("button", { name: `${title} 더보기`, exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "기본 정보 수정", exact: true })
    .click();
  return page.getByRole("dialog", { name: /기본 정보 수정$/ });
}

test("큐시트 생성/수정 방송 일자·시간과 달력 기간·미정·복합 검색", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/cuesheets/");
  await expect(
    page
      .locator(".collection-toolbar")
      .getByLabel("방송 시작일", { exact: true }),
  ).toBeVisible();
  await range(page, "2026-09-26", "2026-09-26");
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  let form = page.getByRole("dialog");
  await form.getByLabel("이름", { exact: true }).fill("10월 특별 회차");
  await expect(form.getByLabel("방송 시간", { exact: true })).toBeDisabled();
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-03");
  await page.mouse.click(8, 100);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue(
    "2026-09-26",
  );
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  form = page.getByRole("dialog");
  await expect(form.getByLabel("방송 일자", { exact: true })).toHaveValue(
    "2026-10-03",
  );
  await form.getByRole("button", { name: "목록에 추가" }).click();
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue("");
  const row = rows(page).filter({ hasText: "10월 특별 회차" });
  await expect(row.locator('[data-column="airDate"]')).toHaveText("2026.10.03");
  form = await editRow(page, "10월 특별 회차");
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-05");
  await form.getByLabel("방송 시간", { exact: true }).fill("21:10");
  await page.keyboard.press("Escape");
  await expect(row.locator('[data-column="airDate"]')).toHaveText("2026.10.03");
  form = await editRow(page, "10월 특별 회차");
  await expect(form.getByLabel("방송 시간", { exact: true })).toHaveValue(
    "21:10",
  );
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await range(page, "2026-10-05", "2026-10-05");
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("특별");
  await page.getByLabel("프로그램 필터").selectOption("뉴스투데이");
  await expect(rows(page)).toHaveCount(1);
  await expect(row.locator('[data-column="airDate"]')).toContainText("21:10");
  await page.getByLabel("상태 필터", { exact: true }).selectOption("방송 완료");
  await expect(rows(page)).toHaveCount(0);
  await page.getByLabel("상태 필터", { exact: true }).selectOption("all");
  await range(page, "2026-10-06", "2026-10-05");
  await expect(
    page.locator(".broadcast-date-filter").getByRole("alert"),
  ).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await range(page, "2026-10-05", "2026-10-05");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/broadcast-date-cues.png",
    fullPage: true,
  });
  form = await editRow(page, "10월 특별 회차");
  await form.getByLabel("방송 일자", { exact: true }).fill("");
  await expect(form.getByLabel("방송 시간", { exact: true })).toHaveValue("");
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("button", { name: "일자 미정", exact: true }).click();
  await expect(row).toBeVisible();
  await expect(row.locator('[data-column="airDate"]')).toHaveText("미정");
  await expect(page.getByLabel("방송 시작일", { exact: true })).toBeDisabled();
  expect(errors).toEqual([]);
});

test("송출 프로젝트 생성/수정 방송 일자와 기간 검색·카드·모바일", async ({
  page,
}) => {
  await page.goto("/playout/");
  await expect(
    page
      .locator(".collection-toolbar")
      .getByLabel("방송 종료일", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "방송 일자", exact: true }),
  ).toBeVisible();
  await range(page, "2026-09-27", "2026-09-27");
  await expect(rows(page)).toHaveCount(1);
  await page
    .getByRole("button", { name: "새 송출 프로젝트", exact: true })
    .click();
  let form = page.getByRole("dialog");
  await form.getByLabel("프로젝트명", { exact: true }).fill("10월 특별 송출");
  await form.getByLabel("프로그램", { exact: true }).selectOption("programs-0");
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-03");
  await form.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue(
    "2026-09-27",
  );
  await page
    .getByRole("button", { name: "새 송출 프로젝트", exact: true })
    .click();
  form = page.getByRole("dialog");
  await expect(form.getByLabel("방송 일자", { exact: true })).toHaveValue(
    "2026-10-03",
  );
  await form.getByRole("button", { name: "프로젝트 만들기" }).click();
  const row = rows(page).filter({ hasText: "10월 특별 송출" });
  await expect(row.locator('[data-column="broadcastDate"]')).toHaveText(
    "2026.10.03",
  );
  await expect(page.locator("#playout-detail")).not.toContainText("2026.10.03");
  form = await editRow(page, "10월 특별 송출");
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-11-03");
  await form.getByLabel("시작 시간", { exact: true }).fill("23:50");
  await form.getByLabel("종료 시간", { exact: true }).fill("00:10");
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await range(page, "2026-11-03", "2026-11-03");
  await expect(rows(page)).toHaveCount(1);
  await expect(row.locator('[data-column="time"]')).toHaveText(
    "23:50 — 익일 00:10",
  );
  await page.getByRole("button", { name: "날짜 초기화", exact: true }).click();
  await page
    .getByRole("textbox", { name: "송출 프로젝트 검색" })
    .fill("2026-11-03");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "카드 보기", exact: true }).click();
  await expect(page.locator(".resource-card")).toContainText("2026.11.03");
  await page.getByRole("textbox", { name: "송출 프로젝트 검색" }).fill("");
  await range(page, "2026-11-03", "2026-11-03");
  await expect(page.locator(".resource-card")).toHaveCount(1);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/broadcast-date-project.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "송출 프로젝트 상세 닫기", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await expect(
    page.getByLabel("방송 시작일", { exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/broadcast-date-mobile.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("navigation")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("날짜 필터는 페이지를 처음으로 옮기고 왕복·사용자별 보존과 상세 직접 링크를 지원", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  for (let i = 0; i < 7; i++) {
    await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("이름", { exact: true }).fill(`추가 날짜 회차 ${i}`);
    await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-01");
    await form.getByRole("button", { name: "목록에 추가" }).click();
  }
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "2 / 2",
  );
  await range(page, "2026-10-01", "2026-10-01");
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "1 / 1",
  );
  await expect(rows(page)).toHaveCount(7);
  await page.getByRole("button", { name: "회차 정렬", exact: true }).click();
  await go(page, "프로그램");
  await go(page, "큐시트");
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue(
    "2026-10-01",
  );
  await expect(
    page.getByRole("columnheader", { name: "회차", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await range(page, "2026-09-26", "2026-09-26");
  await go(page, "대시보드");
  await page.locator('[data-home-key="cuesheets:cuesheets-2"]').click();
  await expect(page.locator("#cue-detail")).toContainText(
    "09.27 일요일 브리핑",
  );
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue("");
  await range(page, "2026-10-01", "2026-10-01");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /박서윤/ }).click();
  await go(page, "큐시트");
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /김하늘/ }).click();
  await go(page, "큐시트");
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue(
    "2026-10-01",
  );
});

test("방송 일자는 윤년과 기간 경계를 검사하고 시간 없이도 보존한다", () => {
  expect(validBroadcastDate("2024-02-29")).toBe(true);
  for (const value of ["2026-02-29", "2026-04-31", "0000-01-01", "2026-13-01"])
    expect(validBroadcastDate(value)).toBe(false);
  expect(cueSchedule("2026-10-03", "")).toBe("2026.10.03");
  expect(cueScheduleParts("2026.10.03")).toEqual({
    date: "2026-10-03",
    time: "",
  });
  const filter = {
    dateFrom: "2026-12-31",
    dateTo: "2027-01-01",
    undated: false,
  };
  expect(matchesBroadcastDate("2026-12-31", filter)).toBe(true);
  expect(matchesBroadcastDate("2027-01-01", filter)).toBe(true);
  expect(matchesBroadcastDate("2027-01-02", filter)).toBe(false);
  expect(matchesBroadcastDate("", filter)).toBe(false);
  expect(matchesBroadcastDate("", { ...filter, undated: true })).toBe(true);
});
