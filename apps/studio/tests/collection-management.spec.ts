import { expect, type Page, test } from "@playwright/test";
import { basicInfo, updateBasicInfo } from "../src/components/basic-info";
import { dashboardItems } from "../src/features/dashboard/dashboard-data";
import {
  archiveIssue,
  duplicateItem,
  setItemArchived,
} from "../src/features/library/collection-management";
import {
  applyTheme,
  captureCue,
  linkProjectCue,
  type ProgramData,
} from "../src/features/program/program-data";
import { type Item, people } from "../src/model";
import { openMenuPage } from "./workspace-navigation";

const rows = (page: Page) => page.locator("tbody tr");
const menuButton = (page: Page, id: string) =>
  page.locator(`button[data-edit-id="${id}"]`);
async function action(page: Page, id: string, name: string) {
  await menuButton(page, id).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  return page.getByRole("dialog");
}
async function go(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name, exact: true })
    .click();
}
async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}

test("큐시트 복제는 취소 입력/필터/포커스를 보존하고 새로운 날짜와 담당 회차로 연다", async ({
  page,
}) => {
  const errors: string[] = [];
  const api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("/api/")) api.push(request.url());
  });
  await page.goto("/cuesheets/");
  await page
    .getByRole("textbox", { name: "큐시트 검색" })
    .fill("토요일 본방송");
  await page.getByLabel("방송 시작일", { exact: true }).fill("2026-09-26");
  await page.getByLabel("방송 종료일", { exact: true }).fill("2026-09-26");
  let form = await action(page, "cuesheets-0", "복제해서 새로 만들기");
  await expect(form.getByRole("heading")).toHaveText("큐시트 복제");
  await form.getByLabel("회차명", { exact: true }).fill("다음 주 토요일 방송");
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-03");
  await form.getByLabel("방송 시간", { exact: true }).fill("14:00");
  await page.mouse.click(8, 150);
  await expect(form).toHaveCount(0);
  await expect(menuButton(page, "cuesheets-0")).toBeFocused();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "토요일 본방송",
  );
  form = await action(page, "cuesheets-0", "복제해서 새로 만들기");
  await expect(form.getByLabel("회차명", { exact: true })).toHaveValue(
    "다음 주 토요일 방송",
  );
  await expect(form.getByLabel("방송 일자", { exact: true })).toHaveValue(
    "2026-10-03",
  );
  await form.getByRole("button", { name: "복제 만들기", exact: true }).click();
  const copy = rows(page).filter({ hasText: "다음 주 토요일 방송" });
  await expect(copy.locator('[data-column="airDate"]')).toContainText(
    "2026.10.03",
  );
  await expect(copy.locator('[data-column="content"]')).toHaveText("작성 중");
  await expect(copy.locator('[data-column="design"]')).toHaveText("대기");
  await expect(copy.locator('[data-column="playout"]')).toHaveText("준비 전");
  await expect(page.locator("#cue-detail").getByTestId("cue-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await expect(page.getByLabel("방송 시작일", { exact: true })).toHaveValue("");
  await expect(rows(page)).toHaveCount(6);
  await expect(
    page.locator(
      'tr:has(button[data-edit-id="cuesheets-0"]) [data-column="playout"]',
    ),
  ).toHaveText("송출 중");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/management-cue-copy.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("큐시트 보관·직접 링크·복원은 기존 프로젝트 적용본을 유지하고 새 연결에서 제외한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  await menuButton(page, "cuesheets-0").click();
  await expect(
    page.getByRole("menuitem", { name: "보관", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  const sourceRow = rows(page).filter({ has: menuButton(page, "cuesheets-2") });
  let form = await action(page, "cuesheets-2", "보관");
  await page.keyboard.press("Escape");
  await expect(sourceRow).toBeVisible();
  await expect(menuButton(page, "cuesheets-2")).toBeFocused();
  form = await action(page, "cuesheets-2", "보관");
  await form.getByRole("button", { name: "보관하기", exact: true }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(sourceRow).toHaveCount(0);
  await go(page, "대시보드");
  await expect(
    page.locator('[data-home-key="cuesheets:cuesheets-2"]'),
  ).toHaveCount(0);
  await go(page, "송출 프로젝트");
  await page.locator('button[data-resource-id="playout-5"]').click();
  await expect(
    page.locator("#playout-detail").getByTestId("project-cue"),
  ).toHaveText("09.27 일요일 브리핑");
  await page
    .getByRole("button", { name: "큐시트 연결 변경", exact: true })
    .click();
  await expect(
    page
      .getByLabel("연결할 큐시트", { exact: true })
      .locator('option[value="cuesheets-2"]'),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("link", { name: "연결된 큐시트 열기", exact: true })
    .click();
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("archived");
  await expect(rows(page)).toHaveCount(1);
  const archiveHint = page
    .locator("#cue-detail")
    .getByRole("button", { name: "보관된 큐시트 안내", exact: true });
  await archiveHint.click();
  await expect(archiveHint).toBeFocused();
  // Clicking closes the tooltip; keyboard re-entry exposes its help text.
  await archiveHint.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("tooltip")).toHaveText(
    "보관된 큐시트입니다. 내용을 변경하려면 목록에서 복원해 주세요.",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.locator("#cue-detail").getByRole("button", { name: "테마 변경" }),
  ).toHaveCount(0);
  await expect(
    page
      .locator("#cue-detail")
      .getByRole("button", { name: "디자인 요청", exact: true }),
  ).toHaveCount(0);
  await menuButton(page, "cuesheets-2").click();
  await expect(
    page.getByRole("menuitem", { name: "기본 정보 수정" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "복원", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "복원하기", exact: true })
    .click();
  await expect(
    page.getByText("보관된 항목이 없습니다", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("보관 상태 필터").selectOption("active");
  await expect(rows(page)).toHaveCount(5);
  await expect(sourceRow.locator('[data-column="airDate"]')).toContainText(
    "2026.09.27",
  );
  await expect(sourceRow.locator('[data-column="design"]')).toHaveText("완료");
  await go(page, "대시보드");
  await expect(
    page.locator('[data-home-key="cuesheets:cuesheets-2"]'),
  ).toBeVisible();
});

test("송출 중 프로젝트는 복제만 가능하고 복사본은 준비 중·별도 매체/날짜로 보관·복원한다", async ({
  page,
}) => {
  await page.goto("/playout/");
  await page.getByRole("button", { name: "카드 보기", exact: true }).click();
  await menuButton(page, "playout-0").click();
  await expect(
    page.getByRole("menuitem", { name: "보관", exact: true }),
  ).toBeDisabled();
  await page.getByRole("menuitem", { name: "복제해서 새로 만들기" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("프로젝트명", { exact: true }).fill("다음 주 2TV 송출");
  await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-03");
  await form.getByLabel("송출매체", { exact: true }).selectOption("2TV");
  await form.getByRole("button", { name: "복제 만들기" }).click();
  const id = new URL(page.url()).searchParams.get("project") ?? "";
  expect(id).not.toBe("playout-0");
  await expect(page.locator(`button[data-resource-id="${id}"]`)).toContainText(
    "준비 중",
  );
  await expect(page.locator(`button[data-resource-id="${id}"]`)).toContainText(
    "2TV",
  );
  await expect(
    page.locator("#playout-detail").getByTestId("project-cue"),
  ).toHaveText("09.26 토요일 본방송");
  await expect(
    page.locator("#playout-detail").getByTestId("project-theme"),
  ).toHaveText("2026 기본 · v1");
  await action(page, id, "보관");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "보관하기", exact: true })
    .click();
  await expect(page.locator(".resource-card")).toHaveCount(6);
  await page.getByLabel("보관 상태 필터").selectOption("archived");
  await expect(page.locator(".resource-card")).toHaveCount(1);
  await expect(page.locator(".resource-card")).toContainText("보관됨");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await expect(rows(page).locator('[data-column="outlet"]')).toHaveText("2TV");
  await expect(rows(page).locator('[data-column="broadcastDate"]')).toHaveText(
    "2026.10.03",
  );
  await page.locator(`button[data-resource-id="${id}"]`).click();
  await expect(
    page.getByRole("button", { name: "큐시트 연결 변경" }),
  ).toBeDisabled();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/management-archive.png",
    fullPage: true,
  });
  await action(page, id, "복원");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "복원하기", exact: true })
    .click();
  await page.getByLabel("보관 상태 필터").selectOption("all");
  await expect(rows(page)).toHaveCount(7);
  await expect(
    rows(page)
      .filter({ has: menuButton(page, "playout-0") })
      .locator('[data-column="status"]'),
  ).toHaveText("송출 중");
});

test("복제 입력·보관 필터의 사용자/공간 격리와 모바일 취소/제출·역할별 관리 메뉴", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  let form = await action(page, "cuesheets-4", "복제해서 새로 만들기");
  await form.getByLabel("회차명", { exact: true }).fill("김하늘 임시 복제");
  await page.keyboard.press("Escape");
  await page.getByLabel("보관 상태 필터").selectOption("all");
  await person(page, "박서윤");
  await go(page, "큐시트");
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("active");
  form = await action(page, "cuesheets-4", "복제해서 새로 만들기");
  await expect(form.getByLabel("회차명", { exact: true })).not.toHaveValue(
    "김하늘 임시 복제",
  );
  await page.keyboard.press("Escape");
  await person(page, "이지안");
  await openMenuPage(page, "큐시트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(0);
  await person(page, "김하늘");
  await go(page, "큐시트");
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("all");
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: /문화 제작팀/ }).click();
  await go(page, "큐시트");
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("active");
  form = await action(page, "cuesheets-4", "복제해서 새로 만들기");
  await expect(form.getByLabel("회차명", { exact: true })).not.toHaveValue(
    "김하늘 임시 복제",
  );
  await page.keyboard.press("Escape");
  form = await action(page, "cuesheets-4", "보관");
  await form.getByRole("button", { name: "보관하기", exact: true }).click();
  await expect(rows(page)).toHaveCount(4);
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: /보도 제작팀/ }).click();
  await go(page, "큐시트");
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("all");
  await expect(rows(page)).toHaveCount(5);
  await page.setViewportSize({ width: 390, height: 844 });
  form = await action(page, "cuesheets-4", "복제해서 새로 만들기");
  await expect(form.getByLabel("회차명", { exact: true })).toHaveValue(
    "김하늘 임시 복제",
  );
  await form.getByLabel("회차명", { exact: true }).fill("   ");
  await expect(
    form.getByRole("button", { name: "복제 만들기" }),
  ).toBeDisabled();
  await form
    .getByLabel("회차명", { exact: true })
    .fill("휴대폰에서 만든 새 회차");
  await expect(
    form.getByRole("button", { name: "복제 만들기" }),
  ).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/management-copy-mobile.png",
    fullPage: false,
  });
  await form.getByRole("button", { name: "복제 만들기" }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: "휴대폰에서 만든 새 회차", exact: true })
      .last(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rows(page)).toHaveCount(6);
});

test("복제·보관 뒤 페이지 보정, 정렬·기간 검색과 보관 보기 왕복", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  for (let i = 0; i < 6; i++) {
    const form = await action(page, "cuesheets-4", "복제해서 새로 만들기");
    await form.getByLabel("회차명", { exact: true }).fill(`복제 회차 ${i}`);
    await form.getByLabel("방송 일자", { exact: true }).fill("2026-10-03");
    await form.getByRole("button", { name: "복제 만들기" }).click();
  }
  await page.getByRole("button", { name: "회차 정렬", exact: true }).click();
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "2 / 2",
  );
  const id = await rows(page)
    .locator("button[data-edit-id]")
    .getAttribute("data-edit-id");
  await action(page, id ?? "", "보관");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "보관하기" })
    .click();
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "1 / 1",
  );
  await expect(
    page.getByRole("columnheader", { name: "회차", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await page.getByLabel("보관 상태 필터").selectOption("all");
  await page.getByLabel("방송 시작일", { exact: true }).fill("2026-10-03");
  await page.getByLabel("방송 종료일", { exact: true }).fill("2026-10-03");
  await expect(rows(page)).toHaveCount(6);
  await go(page, "프로그램");
  await go(page, "큐시트");
  await expect(page.getByLabel("보관 상태 필터")).toHaveValue("all");
  await expect(rows(page)).toHaveCount(6);
});

function sample(): ProgramData {
  const base: Item = {
    id: "program",
    title: "뉴스",
    program: "뉴스",
    owner: people[0].name,
    status: "준비 완료",
    date: "어제",
    detail: "예시",
    variant: 0,
  };
  const data: ProgramData = {
    programs: [
      {
        ...base,
        slots: [{ id: "headline", name: "주요 화면" }],
        defaultTheme: { themeId: "new-theme", revision: 9 },
      },
    ],
    themes: [],
    graphics: [],
    grids: [],
    htmlGraphics: [],
    projects: [],
    cues: [
      {
        ...base,
        id: "cue",
        programId: "program",
        status: "방송 완료",
        theme: { themeId: "old-theme", revision: 2 },
        workflow: {
          airDate: "2026.09.26 · 14:00",
          content: "준비 완료",
          design: "요청됨",
          requests: [
            {
              id: "request",
              author: "기자",
              body: "디자인 변경",
              time: "어제",
            },
          ],
        },
        entries: [
          {
            id: "entry",
            slotId: "headline",
            ref: { graphicId: "graphic", revision: 3 },
            headline: "원본 문구",
            image: "원본 이미지",
          },
        ],
      },
    ],
  };
  const cue = data.cues[0];
  if (!cue) throw new Error("fixture cue required");
  data.projects.push({
    ...base,
    id: "project",
    programId: "program",
    status: "송출 중",
    broadcastDate: "2026-09-26",
    outlet: "1TV",
    time: "14:00 — 14:40",
    resolution: "1920 × 1080",
    source: captureCue(cue),
    previewEntryId: "entry",
  });
  return data;
}

test("복제는 원본/송출 적용본을 깊게 분리하고 기존 게시본·순서를 유지하며 진행 상태를 초기화한다", () => {
  const data = sample();
  const source = structuredClone(data.cues[0]);
  const input = {
    title: "새 방송",
    broadcastDate: "2026-10-03",
    cueTime: "19:00",
    outlet: "2TV",
  };
  const cueCopy = duplicateItem(data, "cuesheets", "cue", input, people[0]);
  expect(cueCopy).not.toBeNull();
  const copy = data.cues.find((cue) => cue.id === cueCopy?.id);
  expect(copy?.theme).toEqual(source?.theme);
  expect(copy?.entries.map(({ id: _id, ...entry }) => entry)).toEqual(
    source?.entries.map(({ id: _id, ...entry }) => entry),
  );
  expect(copy?.entries[0]?.id).not.toBe(source?.entries[0]?.id);
  expect(copy?.workflow).toEqual({
    airDate: "2026.10.03 · 19:00",
    content: "작성 중",
    design: "대기",
    requests: [],
  });
  expect(copy?.status).toBe("작성 중");
  const original = data.cues.find((cue) => cue.id === "cue");
  if (original?.entries[0]) original.entries[0].headline = "큐시트만 갱신";
  const projectCopy = duplicateItem(
    data,
    "playout",
    "project",
    input,
    people[0],
  );
  const copiedProject = data.projects.find(
    (project) => project.id === projectCopy?.id,
  );
  expect(copiedProject?.status).toBe("준비 중");
  expect(copiedProject?.source?.entries[0]?.headline).toBe("원본 문구");
  expect(copiedProject?.previewEntryId).toBe("entry");
  if (copy?.entries[0]) copy.entries[0].headline = "복사본만 편집";
  if (copiedProject?.source?.entries[0])
    copiedProject.source.entries[0].headline = "복제 송출만 편집";
  expect(
    data.projects.find((project) => project.id === "project")?.source
      ?.entries[0]?.headline,
  ).toBe("원본 문구");
  expect(original?.entries[0]?.headline).toBe("큐시트만 갱신");
  expect(original?.workflow.requests).toHaveLength(1);
  expect(data.programs[0]?.defaultTheme).toEqual({
    themeId: "new-theme",
    revision: 9,
  });
});

test("보관은 송출 중·역할 검사를 지키고 연결/변경을 차단하며 복원과 재복제를 지원한다", () => {
  const data = sample();
  expect(archiveIssue(data, "cuesheets", "cue")).toContain("송출 중");
  expect(setItemArchived(data, "cuesheets", "cue", true, people[0])).toBe(
    false,
  );
  expect(setItemArchived(data, "playout", "project", true, people[0])).toBe(
    false,
  );
  const project = data.projects[0];
  if (!project) throw new Error("fixture project required");
  project.status = "준비 중";
  const original = structuredClone(data);
  const designer = people.find(
    (person) =>
      person.roles.includes("design") && !person.roles.includes("production"),
  );
  if (!designer) throw new Error("designer required");
  expect(setItemArchived(data, "cuesheets", "cue", true, designer)).toBe(false);
  const input = {
    title: "새 방송",
    broadcastDate: "",
    cueTime: "",
    outlet: "1TV",
  };
  expect(duplicateItem(data, "cuesheets", "cue", input, designer)).toBeNull();
  expect(
    duplicateItem(
      data,
      "cuesheets",
      "cue",
      { ...input, broadcastDate: "2026-02-29" },
      people[0],
    ),
  ).toBeNull();
  expect(setItemArchived(data, "cuesheets", "cue", true, people[0])).toBe(true);
  expect(data.projects).toEqual(original.projects);
  expect(basicInfo(data, "cuesheets", "cue")).toBeNull();
  expect(
    updateBasicInfo(data, "cuesheets", "cue", { title: "금지" }, people[0]),
  ).toBe(false);
  expect(applyTheme(data, "cue", { themeId: "new-theme", revision: 9 })).toBe(
    false,
  );
  expect(linkProjectCue(data, "project", "cue")).toBe(false);
  expect(
    duplicateItem(data, "cuesheets", "cue", input, people[0])?.archivedAt,
  ).toBeUndefined();
  expect(setItemArchived(data, "playout", "project", true, people[0])).toBe(
    true,
  );
  const dashboard = dashboardItems(data, people[0], "news");
  expect(
    [...dashboard.work, ...dashboard.schedule].some(
      (entry) => entry.item.id === "project" || entry.item.id === "cue",
    ),
  ).toBe(false);
  expect(setItemArchived(data, "playout", "project", false, people[0])).toBe(
    true,
  );
  expect(setItemArchived(data, "cuesheets", "cue", false, people[0])).toBe(
    true,
  );
  expect(data.cues.find((cue) => cue.id === "cue")?.workflow).toEqual(
    original.cues[0]?.workflow,
  );
  expect(data.projects[0]?.source).toEqual(original.projects[0]?.source);
});
