import { expect, type Page, test } from "@playwright/test";
import { changeCue } from "../src/features/cuesheet/cue-work";
import { duplicateItem } from "../src/features/library/collection-management";
import {
  captureCue,
  type ProgramData,
  projectSourceChanged,
} from "../src/features/program/program-data";
import { type Item, people } from "../src/model";
import { openMenuPage, switchWorkWorkspace } from "./workspace-navigation";

const section = (page: Page, name: string) =>
  page.getByRole("button", { name: `섹션 ${name}`, exact: true });
async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function openCue(page: Page, id = "cuesheets-1") {
  await page.goto(`/cuesheets/${id}/`);
  await expect(
    page.getByRole("region", { name: "큐시트 구성", exact: true }),
  ).toBeVisible();
}
async function addSection(page: Page, title: string) {
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "새 섹션", exact: true });
  await dialog.getByLabel("섹션 이름", { exact: true }).fill(title);
  await dialog
    .getByRole("button", { name: "섹션 만들기", exact: true })
    .click();
  await expect(page.getByLabel("섹션 이름", { exact: true })).toHaveValue(
    title,
  );
}

test("목록에서 작업 화면·섹션 모달 취소·초안 왕복·전달사항 저장과 섹션 순서", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/api\/|\/v1\//.test(request.url())) api.push(request.url());
  });
  await page.goto("/cuesheets/");
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("09.26 저녁");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await expect(
    page
      .locator("#cue-detail")
      .getByRole("button", { name: "디자인 요청", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(page).toHaveURL(/\/cuesheets\/cuesheets-1\//);
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "새 섹션" });
  await expect(
    dialog.getByRole("button", { name: "섹션 만들기" }),
  ).toBeDisabled();
  await dialog.getByLabel("섹션 이름", { exact: true }).fill("지역 축제 현장");
  await page.mouse.click(5, 150);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "섹션 추가", exact: true }),
  ).toBeFocused();
  await expect(section(page, "지역 축제 현장")).toHaveCount(0);
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  await expect(dialog.getByLabel("섹션 이름", { exact: true })).toHaveValue(
    "지역 축제 현장",
  );
  await dialog.getByRole("button", { name: "섹션 만들기" }).click();
  await page
    .getByLabel("필요한 작업", { exact: true })
    .fill("행사 위치 지도와 인터뷰 자막 2개");
  await page
    .getByLabel("전달사항", { exact: true })
    .fill(
      "장소명은 정식 명칭을 사용합니다.\n첫 인터뷰는 김민서 조직위원장입니다.",
    );
  await section(page, "주요 소식").click();
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue("");
  await section(page, "지역 축제 현장").click();
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    "행사 위치 지도와 인터뷰 자막 2개",
  );
  await page.getByRole("button", { name: "내용 저장", exact: true }).click();
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "디자인 요청", exact: true })
    .getByRole("button", { name: "요청 보내기", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "내용 저장", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "선택 항목 위로", exact: true })
    .click();
  await expect(page.locator(".cue-work-section-row strong")).toHaveText([
    "지역 축제 현장",
    "주요 소식",
  ]);
  await page
    .getByRole("button", { name: "선택 항목 삭제", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(section(page, "지역 축제 현장")).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-work-sections.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "09.26 저녁",
  );
  await page.getByRole("link", { name: /관련 소통/ }).click();
  await page
    .getByRole("button", { name: "지역 축제 현장", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("지역 축제 현장");
  await page.getByRole("link", { name: "큐시트에서 보기" }).click();
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    "행사 위치 지도와 인터뷰 자막 2개",
  );
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("그래픽 담기·문구 미리보기/저장·소속 이동·게시본 왕복과 프로젝트 적용본 보존", async ({
  page,
}) => {
  await openCue(page, "cuesheets-0");
  await addSection(page, "새 인터뷰");
  const library = page.getByRole("region", { name: "그래픽 라이브러리" });
  await library.getByRole("button", { name: /담기$/ }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(2);
  await library.getByRole("button", { name: /담기$/ }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "담기", exact: true })
    .click();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("현장 인터뷰 · 김민서 위원장");
  await page
    .getByLabel("이미지·자료 이름", { exact: true })
    .fill("축제 현장 사진");
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("김민서 위원장");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await page
    .getByLabel("소속 섹션", { exact: true })
    .selectOption({ label: "주요 소식" });
  await page.getByRole("link", { name: "그래픽 원본 열기" }).click();
  await expect(page.getByLabel("미리볼 그래픽 게시본")).toHaveValue("1");
  await page
    .getByRole("link", { name: "큐시트로 돌아가기", exact: true })
    .click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "현장 인터뷰 · 김민서 위원장",
  );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-work-graphic.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await page.getByRole("button", { name: /송출 프로젝트 확인/ }).click();
  await page.getByRole("dialog").getByRole("link").first().click();
  await expect(page.locator(".project-preview-copy")).not.toContainText(
    "김민서 위원장",
  );
  await expect(page.locator("#playout-detail")).toContainText(
    "큐시트에 변경 사항이 있습니다",
  );
});

test("역할별 섹션/문구 권한과 공간별 입력, 보관·없는 경로 접근", async ({
  page,
}) => {
  await openCue(page);
  await page.getByLabel("필요한 작업", { exact: true }).fill("기자 작성 작업");
  await page.getByRole("button", { name: "내용 저장", exact: true }).click();
  await page
    .getByLabel("전달사항", { exact: true })
    .fill("제작자에게만 남은 초안");
  await person(page, "이지안");
  // Navigate through the app to retain its in-memory workspace state.
  await openMenuPage(page, "큐시트");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(
    page.getByRole("button", { name: "섹션 추가", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "선택 항목 상세" }),
  ).toContainText("기자 작성 작업");
  await expect(
    page.getByRole("region", { name: "선택 항목 상세" }),
  ).not.toContainText("제작자에게만 남은 초안");
  await page.locator(".cue-work-entry button").first().click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toBeEditable();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("디자이너가 입력한 문구");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "디자이너가 입력한 문구",
  );
  await person(page, "김하늘");
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "큐시트", exact: true })
    .click();
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(page.getByLabel("전달사항", { exact: true })).toHaveValue(
    "제작자에게만 남은 초안",
  );
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await page.locator('button[data-edit-id="cuesheets-1"]').click();
  await page.getByRole("menuitem", { name: "보관", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "보관하기" })
    .click();
  await page.getByLabel("보관 상태 필터").selectOption("archived");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(
    page.getByRole("button", { name: "섹션 추가", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "내용 저장", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "선택 항목 상세" }),
  ).toContainText("기자 작성 작업");
  await page.goto("/cuesheets/not-found/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "페이지를 찾을 수 없습니다",
  );
  await person(page, "정민준");
  await page.goto("/cuesheets/cuesheets-1/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "접근할 수 없는 페이지",
  );
});

test("반응형 작업 패널·모바일 추가 모달·키보드 선택·빈 큐시트 진입", async ({
  page,
}) => {
  await openCue(page);
  await section(page, "주요 소식").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("방송 문구", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "다음 입력", exact: true }),
  ).toHaveCount(0);
  const headlineInput = page.getByLabel("방송 문구", { exact: true });
  await headlineInput.focus();
  await expect(
    page.locator('.cue-field-cell[data-field-id="headline"]'),
  ).toHaveAttribute("data-active", "true");
  await expect(
    page.locator('.cue-field-cell[data-field-id="image"]'),
  ).toBeVisible();
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  }
  await page
    .getByRole("navigation", { name: "큐시트 작업 패널" })
    .getByRole("button", { name: "큐시트", exact: true })
    .click();
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "새 섹션", exact: true });
  await dialog
    .getByLabel("섹션 이름", { exact: true })
    .fill("휴대폰 취재 섹션");
  await expect(
    dialog.getByRole("button", { name: "섹션 만들기" }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "섹션 추가", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  await expect(dialog.getByLabel("섹션 이름", { exact: true })).toHaveValue(
    "휴대폰 취재 섹션",
  );
  await dialog.getByRole("button", { name: "섹션 만들기" }).click();
  await expect(
    page.getByRole("heading", { name: "섹션 상세", exact: true }),
  ).toBeFocused();
  await page
    .getByLabel("필요한 작업", { exact: true })
    .fill("휴대폰에서 전달한 그래픽 작업");
  await page.getByRole("button", { name: "내용 저장", exact: true }).click();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-work-mobile.png",
    fullPage: false,
  });
  await page
    .getByRole("button", { name: "선택 항목 삭제", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "섹션 삭제", exact: true })
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await expect(section(page, "휴대폰 취재 섹션")).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "큐시트 항목", exact: true }),
  ).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await switchWorkWorkspace(page, "새 작업공간");
  await page.getByRole("button", { name: "전체 메뉴 열기" }).click();
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "큐시트", exact: true })
    .click();
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await page.getByLabel("이름", { exact: true }).fill("빈 회차 작업");
  await page.getByRole("button", { name: "목록에 추가", exact: true }).click();
  await page.getByRole("button", { name: "빈 회차 작업", exact: true }).click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(
    page.getByRole("heading", { name: "등록된 섹션 없음" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "그래픽 라이브러리" }),
  ).toContainText("사용할 게시 그래픽이 없습니다");
  await addSection(page, "첫 기사");
  await page
    .getByLabel("전달사항", { exact: true })
    .fill("아직 디자인 없이 기사부터 준비합니다.");
  await page.getByRole("button", { name: "내용 저장", exact: true }).click();
});

test("섹션 변경은 게시본/프로젝트 적용본을 보존하고 복제 ID·권한·보관 경계를 지킨다", () => {
  const author = people.find((person) => person.roles.includes("production"));
  const designer = people.find(
    (person) => person.roles.length === 1 && person.roles.includes("design"),
  );
  if (!author || !designer) throw new Error("Missing fixture people");
  const base: Item = {
    id: "cue",
    title: "회차",
    program: "뉴스",
    owner: author.name,
    date: "어제",
    status: "작성 중",
    detail: "",
    variant: 0,
  };
  const data: ProgramData = {
    programs: [],
    themes: [],
    graphics: [],
    grids: [],
    htmlGraphics: [],
    projects: [],
    cues: [
      {
        ...base,
        programId: "program",
        theme: null,
        sections: [
          {
            id: "a",
            title: "첫 기사",
            author: author.name,
            task: "",
            notes: "",
          },
          {
            id: "b",
            title: "두 번째",
            author: author.name,
            task: "",
            notes: "",
          },
        ],
        workflow: {
          airDate: "미정",
          content: "작성 중",
          design: "대기",
          requests: [],
        },
        entries: [
          {
            id: "e1",
            sectionId: "a",
            slotId: "primary",
            ref: { graphicId: "graphic", revision: 1 },
            headline: "첫 문구",
            image: "사진",
          },
          {
            id: "e2",
            sectionId: "b",
            slotId: "primary",
            ref: { graphicId: "graphic", revision: 1 },
            headline: "둘째 문구",
            image: "사진",
          },
        ],
      },
    ],
  };
  const cue = data.cues[0];
  if (!cue) throw new Error("Missing cue");
  const project = {
    ...base,
    programId: "program",
    outlet: "1TV" as const,
    time: "미정",
    broadcastDate: "",
    resolution: "1920 × 1080",
    source: captureCue(cue),
    previewEntryId: "e1",
  };
  data.projects.push(project);
  const command = {
    type: "section" as const,
    id: "a",
    title: "기사 제목 수정",
    task: "지도 그래픽",
    notes: "지명 확인",
    requestId: "request",
  };
  expect(changeCue(data, cue.id, designer, command)).toBe(false);
  expect(changeCue(data, cue.id, author, command)).toBe(true);
  expect(projectSourceChanged(project, cue)).toBe(false);
  expect(cue.workflow.requests).toEqual([]); // Saving section notes does not send a request.
  expect(
    changeCue(data, cue.id, author, {
      type: "move-section",
      id: "b",
      offset: -1,
    }),
  ).toBe(true);
  expect(cue.entries.map((entry) => entry.id)).toEqual(["e2", "e1"]);
  expect(project.source.entries.map((entry) => entry.id)).toEqual(["e1", "e2"]);
  const copy = duplicateItem(
    data,
    "cuesheets",
    cue.id,
    { title: "복제", broadcastDate: "", cueTime: "", outlet: "1TV" },
    author,
  );
  const copied = data.cues.find((item) => item.id === copy?.id);
  expect(copied?.sections?.[1]?.task).toBe("지도 그래픽");
  expect(copied?.sections?.map((section) => section.id)).not.toEqual(
    cue.sections?.map((section) => section.id),
  );
  expect(copied?.entries[0]?.sectionId).toBe(copied?.sections?.[0]?.id);
  expect(copied?.workflow.requests).toEqual([]);
  expect(
    changeCue(data, cue.id, author, { type: "remove-section", id: "a" }),
  ).toBe(true);
  expect(cue.entries.map((entry) => entry.id)).toEqual(["e2"]);
  expect(cue.workflow.requests).toEqual([]);
  expect(cue.workflow.design).toBe("대기");
  expect(project.source.entries.map((entry) => entry.id)).toEqual(["e1", "e2"]);
  cue.archivedAt = "2026-09-27";
  expect(changeCue(data, cue.id, author, command)).toBe(false);
  expect(
    changeCue(data, cue.id, author, { type: "remove-section", id: "a" }),
  ).toBe(false);
});
