import { expect, type Page, test } from "@playwright/test";
import {
  linkProjectCue,
  type ProgramData,
  projectSourceChanged,
} from "../src/features/program/program-data";

function first<T>(items: T[]): T {
  const value = items[0];
  if (value === undefined) throw new Error("fixture missing");
  return value;
}

const panel = (page: Page) => page.locator("#playout-detail");
const row = (page: Page, index: number) =>
  page.locator(`button[data-resource-id="playout-${index}"]`);
const modal = (page: Page) =>
  page.getByRole("dialog", { name: "큐시트 연결 설정" });
async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function projects(page: Page) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "송출 프로젝트", exact: true })
    .click();
}
async function openLink(page: Page) {
  await panel(page)
    .getByRole("button", { name: /^큐시트 연결(?: 변경)?$/ })
    .click();
}

test("송출 상세·연결 취소/입력 보존·양방향 이동·역할/작업공간 분리", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/api\/|\/v1\//.test(r.url())) api.push(r.url());
  });
  await page.goto("/playout/");
  await page
    .getByRole("textbox", { name: "송출 프로젝트 검색" })
    .fill("저녁 본방송");
  await row(page, 4).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(panel(page).getByRole("term")).toHaveCount(0);
  await expect(panel(page)).not.toContainText("송출매체");
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "연결된 큐시트가 없습니다",
  );
  await openLink(page);
  await expect(
    modal(page).getByRole("button", { name: "연결 적용" }),
  ).toBeDisabled();
  await expect(
    modal(page).getByLabel("연결할 큐시트").locator("option"),
  ).toHaveCount(3);
  await modal(page).getByLabel("연결할 큐시트").selectOption("cuesheets-1");
  await page.mouse.click(8, 200);
  await expect(modal(page)).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "큐시트 연결", exact: true }),
  ).toBeFocused();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "연결된 큐시트가 없습니다",
  );
  await page.keyboard.press("Escape");
  await expect(row(page, 4)).toBeFocused();
  await row(page, 4).click();
  await openLink(page);
  await expect(modal(page).getByLabel("연결할 큐시트")).toHaveValue(
    "cuesheets-1",
  );
  await modal(page).getByRole("button", { name: "취소", exact: true }).click();
  await openLink(page);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await openLink(page);
  await modal(page).getByRole("button", { name: "연결 적용" }).click();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "09.26 저녁 종합뉴스",
  );
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await openLink(page);
  await expect(
    modal(page).getByRole("button", { name: "연결 적용" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await expect(page.locator("#cue-detail")).toBeVisible();
  const cueRow = page
    .locator("tbody tr")
    .filter({ has: page.locator('[data-resource-id="cuesheets-1"]') });
  await expect(cueRow.locator('[data-column="playout"]')).toHaveText("리허설");
  await page
    .getByRole("textbox", { name: "큐시트 검색" })
    .fill("다른 회차 검색");
  await page.getByRole("link", { name: "송출 프로젝트로 돌아가기" }).click();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "09.26 저녁 종합뉴스",
  );
  await expect(
    page.getByRole("textbox", { name: "송출 프로젝트 검색" }),
  ).toHaveValue("저녁 본방송");
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await expect(page.locator("#cue-detail")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "",
  );
  await page.getByRole("link", { name: "송출 프로젝트로 돌아가기" }).click();
  await panel(page).getByRole("link", { name: "프로그램 테마 열기" }).click();
  await expect(page.getByLabel("테마", { exact: true })).toHaveValue(
    "programs-1-base",
  );
  await page
    .getByLabel("테마", { exact: true })
    .selectOption("programs-1-anniversary");
  await page.getByRole("link", { name: "송출 프로젝트로 돌아가기" }).click();
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/playout-detail-desktop.png",
    fullPage: true,
  });
  await person(page, "박서윤");
  await projects(page);
  await row(page, 4).click();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "09.26 저녁 종합뉴스",
  );
  await expect(
    panel(page).getByRole("button", { name: /^큐시트 연결(?: 변경)?$/ }),
  ).toHaveCount(0);
  await person(page, "최도현");
  await projects(page);
  await row(page, 4).click();
  await openLink(page);
  await modal(page).getByLabel("연결할 큐시트").selectOption("cuesheets-4");
  await modal(page).getByRole("button", { name: "연결 적용" }).click();
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await expect(
    page
      .locator("tbody tr")
      .filter({ has: page.locator('[data-resource-id="cuesheets-1"]') })
      .locator('[data-column="playout"]'),
  ).toHaveText("준비 전");
  await expect(
    page
      .locator("tbody tr")
      .filter({ has: page.locator('[data-resource-id="cuesheets-4"]') })
      .locator('[data-column="playout"]'),
  ).toHaveText("리허설");
  await person(page, "정민준");
  await projects(page);
  await row(page, 4).click();
  await expect(
    panel(page).getByRole("button", { name: /^큐시트 연결(?: 변경)?$/ }),
  ).toHaveCount(0);
  await expect(panel(page).getByRole("link")).toHaveCount(0);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "문화 제작팀" }).click();
  await projects(page);
  await row(page, 4).click();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "연결된 큐시트가 없습니다",
  );
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await projects(page);
  await expect(page.locator("tbody tr")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "프로젝트를 선택하세요" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("송출 프로젝트의 연결 시점 테마 보존·명시적 갱신·송출 중 변경 잠금", async ({
  page,
}) => {
  await page.goto("/playout/?project=playout-5");
  const before = await panel(page)
    .locator(".usage-preview")
    .getAttribute("data-graphic-ref");
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await page
    .locator("#cue-detail")
    .getByRole("button", { name: "테마 변경" })
    .click();
  const theme = page.getByRole("dialog", { name: "큐시트 디자인 테마 변경" });
  await theme
    .getByLabel("적용할 디자인 테마")
    .selectOption({ label: "창사 기념 · v1" });
  await theme.getByRole("button", { name: "이 큐시트에 적용" }).click();
  await page.getByRole("link", { name: "송출 프로젝트로 돌아가기" }).click();
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await expect(panel(page).locator(".usage-preview")).toHaveAttribute(
    "data-graphic-ref",
    before ?? "",
  );
  await expect(panel(page).getByRole("status")).toContainText(
    "큐시트에 변경 사항이 있습니다",
  );
  await openLink(page);
  await modal(page).getByRole("button", { name: "연결 적용" }).click();
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "창사 기념 · v1",
  );
  await expect(panel(page).locator(".usage-preview")).not.toHaveAttribute(
    "data-graphic-ref",
    before ?? "",
  );
  await expect(
    panel(page).getByText("큐시트에 변경 사항이 있습니다", { exact: false }),
  ).toHaveCount(0);
  await row(page, 0).click();
  await expect(
    panel(page).getByRole("button", { name: "큐시트 연결 변경" }),
  ).toBeDisabled();
  await page
    .getByRole("textbox", { name: "송출 프로젝트 검색" })
    .fill("저녁 본방송");
  await expect(panel(page)).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  await page.locator(".broadcast-card").first().getByRole("link").click();
  await expect(panel(page).getByRole("heading", { level: 2 })).toContainText(
    "뉴스투데이",
  );
  await expect(
    page.getByRole("textbox", { name: "송출 프로젝트 검색" }),
  ).toHaveValue("");
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await page
    .locator("#cue-detail")
    .getByRole("button", { name: "테마 변경" })
    .click();
  await theme
    .getByLabel("적용할 디자인 테마")
    .selectOption({ label: "창사 기념 · v1" });
  await theme.getByRole("button", { name: "이 큐시트에 적용" }).click();
  await page.getByRole("link", { name: "송출 프로젝트로 돌아가기" }).click();
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await expect(
    panel(page).getByRole("button", { name: "큐시트 연결 변경" }),
  ).toBeDisabled();
});

test("송출 상세 반응형·미리보기·중첩 Escape/포커스·잘못된 URL", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/playout/?project=playout-5");
  const preview = panel(page).locator(".usage-preview");
  const first = await preview.getAttribute("data-graphic-ref");
  await panel(page).getByLabel("미리볼 그래픽").selectOption({ index: 1 });
  await expect(preview).not.toHaveAttribute("data-graphic-ref", first ?? "");
  await panel(page).getByRole("button", { name: "크게 보기" }).click();
  await expect(
    page.getByRole("dialog").locator(".usage-preview"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: "크게 보기" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "카드 보기" }).click();
  await expect(row(page, 5)).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(panel(page)).toBeVisible();
    const box = await panel(page).boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width + 1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  }
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/playout-detail-mobile.png",
    fullPage: true,
  });
  await openLink(page);
  await expect(
    modal(page).getByRole("button", { name: "취소" }),
  ).toBeInViewport();
  const bounds = await modal(page).boundingBox();
  expect(bounds?.y).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/playout-link-mobile.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await expect(
    panel(page).getByRole("button", { name: "큐시트 연결 변경" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(row(page, 5)).toBeFocused();
  await row(page, 4).click();
  await openLink(page);
  await modal(page).getByLabel("연결할 큐시트").selectOption("cuesheets-1");
  await page.mouse.click(4, 150);
  await expect(modal(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "연결된 큐시트가 없습니다",
  );
  await page.goto("/playout/?project=missing");
  await expect(
    page.getByRole("status").filter({ hasText: "프로젝트를 찾을 수 없습니다" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("연결은 고정 게시본을 복사하고 송출 중·다른 프로그램·누락/비호환 전체를 차단한다", () => {
  const item = {
    title: "예시",
    program: "프로그램",
    status: "준비 중",
    owner: "담당자",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const data: ProgramData = {
    programs: [{ ...item, id: "p", slots: [], defaultTheme: null }],
    grids: [],
    htmlGraphics: [],
    themes: [
      {
        id: "t",
        programId: "p",
        name: "테마",
        bindings: {},
        publications: [{ revision: 1, bindings: {} }],
      },
    ],
    graphics: [
      {
        ...item,
        id: "g",
        programId: "p",
        publications: [
          { revision: 1, variant: 1, fields: ["headline", "image"] },
        ],
      },
    ],
    cues: [
      {
        ...item,
        id: "c",
        programId: "p",
        workflow: {
          airDate: "미정",
          content: "준비 완료",
          design: "완료",
          requests: [],
        },
        theme: { themeId: "t", revision: 1 },
        entries: [
          {
            id: "e",
            slotId: "s",
            ref: { graphicId: "g", revision: 1 },
            headline: "기존 문구",
            image: "사진",
          },
        ],
      },
    ],
    projects: [
      {
        ...item,
        id: "j",
        programId: "p",
        source: null,
        previewEntryId: null,
        outlet: "1TV",
        broadcastDate: "2026-09-26",
        time: "20:00",
        resolution: "1920 × 1080",
      },
    ],
  };
  expect(linkProjectCue(data, "j", "c")).toBe(true);
  const stored = structuredClone(data.projects);
  first(first(data.cues).entries).headline = "새 문구";
  expect(data.projects).toEqual(stored);
  expect(projectSourceChanged(first(data.projects), first(data.cues))).toBe(
    true,
  );
  const failures = [
    (d: ProgramData) => {
      first(d.projects).status = "송출 중";
    },
    (d: ProgramData) => {
      first(d.cues).programId = "other";
    },
    (d: ProgramData) => {
      first(d.cues).entries = [];
    },
    (d: ProgramData) => {
      first(d.themes).publications = [];
    },
    (d: ProgramData) => {
      first(first(d.cues).entries).ref.revision = 9;
    },
    (d: ProgramData) => {
      first(first(d.graphics).publications).fields = ["headline"];
    },
    (d: ProgramData) => {
      first(d.cues).entries.push({
        ...first(first(d.cues).entries),
        id: "missing",
        ref: { graphicId: "unknown", revision: 1 },
      });
    },
  ];
  for (const fail of failures) {
    const invalid = structuredClone(data);
    fail(invalid);
    const before = structuredClone(invalid);
    expect(linkProjectCue(invalid, "j", "c")).toBe(false);
    expect(invalid).toEqual(before);
  }
  expect(linkProjectCue(data, "j", "missing")).toBe(false);
  expect(linkProjectCue(data, "missing", "c")).toBe(false);
  expect(linkProjectCue(data, "j", "c")).toBe(true);
  expect(first(data.projects).source?.entries[0]?.headline).toBe("새 문구");
  expect(projectSourceChanged(first(data.projects), first(data.cues))).toBe(
    false,
  );
});
