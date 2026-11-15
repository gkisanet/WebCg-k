import { expect, type Page, test } from "@playwright/test";
import { changeCue } from "../src/features/cuesheet/cue-work";
import {
  captureCue,
  type ProgramData,
} from "../src/features/program/program-data";
import { people } from "../src/model";
import { closeWorkSettings, openWorkSettings } from "./work-settings";
import { openMenuPage, switchWorkWorkspace } from "./workspace-navigation";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => button(page, `섹션 ${name}`);
const entry = (page: Page) =>
  page.locator(".cue-work-entry [data-cue-select]").first();
const imageFile = {
  name: "취재사진.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0ioAAAAASUVORK5CYII=",
    "base64",
  ),
};
async function open(page: Page) {
  await page.goto("/cuesheets/cuesheets-1/");
  await expect(section(page, "주요 소식")).toBeVisible();
}
async function backToWork(page: Page) {
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
}

async function findCuePage(page: Page) {
  await openMenuPage(page, "큐시트");
  await backToWork(page);
}

test("사용자·작업공간별 편집 이력 격리와 다른 사람의 편집 보호", async ({
  page,
}) => {
  await open(page);
  await page
    .getByLabel("필요한 작업", { exact: true })
    .fill("제작자가 저장한 요청");
  await button(page, "내용 저장").click();
  await switchWorkWorkspace(page, "문화 제작팀");
  await findCuePage(page);
  await expect(button(page, "되돌리기")).toBeDisabled();
  await expect(page.getByLabel("필요한 작업", { exact: true })).not.toHaveValue(
    "제작자가 저장한 요청",
  );
  await switchWorkWorkspace(page, "보도 제작팀");
  await findCuePage(page);
  await expect(button(page, "되돌리기")).toBeEnabled();
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await findCuePage(page);
  await expect(button(page, "되돌리기")).toBeDisabled();
  await expect(button(page, "선택 항목 복제")).toHaveCount(0);
  await entry(page).click();
  await expect(button(page, "이미지 선택")).toHaveCount(0);
  await button(page, "선택 항목 복제").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "복제하기" })
    .click();
  const count = await page.locator(".cue-work-entry").count();
  await expect(button(page, "되돌리기")).toBeEnabled();
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /김하늘/ }).click();
  await findCuePage(page);
  await expect(button(page, "되돌리기")).toBeDisabled();
  await expect(page.getByText(/다른 화면에서 큐시트가 변경되어/)).toBeVisible();
  await expect(page.locator(".cue-work-entry")).toHaveCount(count);
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    "제작자가 저장한 요청",
  );
});

test("섹션 복제 모달 취소·확정, 그래픽 포함 복제와 undo/redo", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("필요한 작업", { exact: true }).fill("지역 지도 제작");
  await page.getByLabel("전달사항", { exact: true }).fill("새 지명 확인");
  await button(page, "내용 저장").click();
  const originalIds = await page
    .locator(".cue-work-entry [data-cue-select]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-cue-select")),
    );
  await button(page, "선택 항목 복제").click();
  const dialog = page.getByRole("dialog", { name: "섹션 복제", exact: true });
  await dialog.getByLabel("복제할 섹션 이름").fill("지역 소식");
  await page.mouse.click(5, 150);
  await expect(dialog).toHaveCount(0);
  await expect(button(page, "선택 항목 복제")).toBeFocused();
  await expect(section(page, "지역 소식")).toHaveCount(0);
  await button(page, "선택 항목 복제").click();
  await expect(dialog.getByLabel("복제할 섹션 이름")).toHaveValue("지역 소식");
  await dialog.getByRole("button", { name: "복제하기" }).click();
  await expect(page.getByLabel("섹션 이름", { exact: true })).toHaveValue(
    "지역 소식",
  );
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    "지역 지도 제작",
  );
  await expect(
    page.getByRole("heading", { name: "섹션 상세", exact: true }),
  ).toBeFocused();
  const ids = await page
    .locator(".cue-work-entry [data-cue-select]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-cue-select")),
    );
  expect(ids).toHaveLength(originalIds.length * 2);
  expect(new Set(ids).size).toBe(ids.length);
  await button(page, "되돌리기").click();
  await expect(section(page, "지역 소식")).toHaveCount(0);
  await expect(page.locator(".cue-work-entry [data-cue-select]")).toHaveCount(
    originalIds.length,
  );
  await button(page, "다시 실행").click();
  await expect(section(page, "지역 소식")).toBeVisible();
  await entry(page).click();
  await button(page, "선택 항목 복제").click();
  const graphicDialog = page.getByRole("dialog", {
    name: "그래픽 복제",
    exact: true,
  });
  await graphicDialog
    .getByLabel("복사할 섹션")
    .selectOption({ label: "지역 소식" });
  await graphicDialog.getByRole("button", { name: "복제하기" }).click();
  await expect(page.getByLabel("소속 섹션")).toHaveValue(
    (await section(page, "지역 소식").getAttribute("data-cue-select")) ?? "",
  );
  await expect(page.locator(".cue-work-entry [data-cue-select]")).toHaveCount(
    ids.length + 1,
  );
});

test("저장 이력의 단축키, 입력창·IME 보호, 경로 왕복과 새 편집의 redo 초기화", async ({
  page,
}) => {
  await open(page);
  const task = page.getByLabel("필요한 작업", { exact: true });
  await task.fill("첫 번째 저장");
  await button(page, "내용 저장").click();
  await task.fill("두 번째 저장");
  await button(page, "내용 저장").click();
  await task.focus();
  await page.keyboard.press("Control+z");
  await expect(button(page, "다시 실행")).toBeDisabled();
  await button(page, "변경 취소").click();
  await section(page, "주요 소식").focus();
  await section(page, "주요 소식").dispatchEvent("keydown", {
    key: "z",
    ctrlKey: true,
    isComposing: true,
  });
  await expect(button(page, "다시 실행")).toBeDisabled();
  await page.keyboard.press("Control+z");
  await expect(task).toHaveValue("첫 번째 저장");
  await page.keyboard.press("Control+Shift+z");
  await expect(task).toHaveValue("두 번째 저장");
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await backToWork(page);
  await expect(button(page, "되돌리기")).toBeEnabled();
  await button(page, "되돌리기").click();
  await expect(task).toHaveValue("첫 번째 저장");
  await task.fill("새 분기 저장");
  await button(page, "내용 저장").click();
  await expect(button(page, "다시 실행")).toBeDisabled();
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await page.locator('button[data-edit-id="cuesheets-1"]').click();
  await page
    .getByRole("menuitem", { name: "기본 정보 수정", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("회차명", { exact: true })
    .fill("목록에서 수정한 회차");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await backToWork(page);
  await expect(button(page, "되돌리기")).toBeDisabled();
  await expect(page.getByText(/다른 화면에서 큐시트가 변경되어/)).toBeVisible();
  await task.fill("다시 기록 시작");
  await button(page, "내용 저장").click();
  await button(page, "되돌리기").click();
  await expect(task).toHaveValue("새 분기 저장");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "목록에서 수정한 회차",
  );
});

test("끌어서 섹션 순서와 그래픽 소속 변경·키보드 이동·삭제 복구", async ({
  page,
}) => {
  await open(page);
  await button(page, "섹션 추가").click();
  await page
    .getByRole("dialog")
    .getByLabel("섹션 이름", { exact: true })
    .fill("빈 기사");
  await button(page, "섹션 만들기").click();
  const target = page
    .locator(".cue-work-section-row")
    .filter({ has: section(page, "주요 소식") });
  await button(page, "빈 기사 순서 끌기").dragTo(target, {
    targetPosition: { x: 90, y: 4 },
  });
  await expect(page.locator(".cue-work-section-row strong")).toHaveText([
    "빈 기사",
    "주요 소식",
  ]);
  const moving = await entry(page).getAttribute("data-cue-select");
  const firstHandle = page.locator(".cue-work-entry .cue-drag-handle").first();
  await firstHandle.dragTo(
    page
      .locator(".cue-work-section-row")
      .filter({ has: section(page, "빈 기사") }),
  );
  await expect(
    page
      .locator('li[role="treeitem"]')
      .filter({ has: section(page, "빈 기사") })
      .locator(`[data-cue-select="${moving}"]`),
  ).toBeVisible();
  await button(page, "되돌리기").click();
  await expect(
    page
      .locator('li[role="treeitem"]')
      .filter({ has: section(page, "주요 소식") })
      .locator(`[data-cue-select="${moving}"]`),
  ).toBeVisible();
  await section(page, "빈 기사").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.locator(".cue-work-section-row strong")).toHaveText([
    "주요 소식",
    "빈 기사",
  ]);
  await section(page, "주요 소식").click();
  const count = await page.locator(".cue-work-entry").count();
  await button(page, "선택 항목 삭제").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(count);
  await expect(section(page, "주요 소식")).toBeVisible();
});

test("이미지 선택 모달 취소·오류·적용·확대·저장/복구와 프로젝트 적용본 보존", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/cuesheets/cuesheets-0/");
  await entry(page).click();
  const preview = page.locator(
    '.cue-work-preview image[href^="data:image/png;base64,"]',
  );
  const chooseImage = page.getByRole("button", {
    name: /^이미지 (선택|바꾸기)$/,
  });
  await chooseImage.click();
  const dialog = page.getByRole("dialog", { name: "방송 이미지 선택" });
  await dialog.getByLabel("이미지 파일").setInputFiles(imageFile);
  await expect(
    dialog.getByRole("img", { name: "선택한 방송 이미지" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chooseImage).toBeFocused();
  await expect(preview).toHaveCount(0);
  await chooseImage.click();
  await dialog.getByLabel("이미지 파일").setInputFiles({
    name: "손상.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(dialog.getByRole("alert")).toContainText("열 수 없습니다");
  await expect(
    dialog.getByRole("button", { name: "이미지 적용" }),
  ).toBeDisabled();
  await dialog.getByLabel("이미지 파일").setInputFiles(imageFile);
  await dialog.getByRole("button", { name: "이미지 적용" }).click();
  await expect(preview).toBeVisible();
  await expect(
    page.getByLabel("이미지·자료 이름", { exact: true }),
  ).toHaveValue(imageFile.name);
  await button(page, "입력 저장").click();
  await button(page, "미리보기 확대").click();
  const expanded = page.getByRole("dialog", { name: "방송 그래픽 미리보기" });
  await expect(
    expanded.locator('image[href^="data:image/png;base64,"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "미리보기 확대")).toBeFocused();
  await button(page, "이미지 제거").click();
  await button(page, "변경 취소").click();
  await expect(preview).toBeVisible();
  await button(page, "되돌리기").click();
  await expect(preview).toHaveCount(0);
  await button(page, "다시 실행").click();
  await expect(preview).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-editing-image.png",
    fullPage: false,
  });
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await page.getByRole("button", { name: /송출 프로젝트 확인/ }).click();
  await page.getByRole("dialog").getByRole("link").first().click();
  await expect(
    page.locator('#playout-detail image[href^="data:image/png;base64,"]'),
  ).toHaveCount(0);
  await expect(page.locator("#playout-detail")).toContainText(
    "큐시트에 변경 사항이 있습니다",
  );
  expect(errors).toEqual([]);
});

test("패널 접기·포인터/키보드 폭 조절·왕복 보존·반응형과 배치 초기화", async ({
  page,
}) => {
  await open(page);
  const notes = page.getByLabel("전달사항", { exact: true });
  await notes.fill("패널을 바꿔도 유지되는 초안");
  const lib = page.getByRole("region", { name: "그래픽 라이브러리" });
  const tree = page.getByRole("region", { name: "큐시트 구성", exact: true });
  const initial = await tree.boundingBox();
  await openWorkSettings(page);
  await page
    .getByRole("checkbox", { name: "라이브러리 표시", exact: true })
    .click();
  await closeWorkSettings(page);
  await expect(lib).toBeHidden();
  expect((await tree.boundingBox())?.width).toBeGreaterThan(
    initial?.width ?? 0,
  );
  await openWorkSettings(page);
  await page
    .getByRole("checkbox", { name: "상세 패널 표시", exact: true })
    .click();
  await closeWorkSettings(page);
  await expect(notes).toBeHidden();
  await section(page, "주요 소식").click();
  await expect(notes).toHaveValue("패널을 바꿔도 유지되는 초안");
  await openWorkSettings(page);
  await page
    .getByRole("checkbox", { name: "라이브러리 표시", exact: true })
    .click();
  await closeWorkSettings(page);
  const separator = page.getByRole("separator", { name: "라이브러리 너비" });
  const before = await lib.boundingBox();
  await separator.focus();
  await page.keyboard.press("ArrowRight");
  expect((await lib.boundingBox())?.width).toBe((before?.width ?? 0) + 16);
  const position = await separator.boundingBox();
  if (!position) throw new Error("Missing separator");
  await page.mouse.move(position.x + 4, position.y + 80);
  await page.mouse.down();
  await page.mouse.move(position.x + 44, position.y + 80, { steps: 5 });
  await page.mouse.up();
  const resized = (await lib.boundingBox())?.width;
  expect(resized).toBe((before?.width ?? 0) + 56);
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await backToWork(page);
  expect((await lib.boundingBox())?.width).toBe(resized);
  await expect(notes).toHaveValue("패널을 바꿔도 유지되는 초안");
  for (const width of [2560, 1440, 1280, 1001, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    if (width === 390) {
      const detailTab = page
        .getByRole("navigation", { name: "큐시트 작업 패널" })
        .getByRole("button", { name: "상세", exact: true });
      await detailTab.click();
      await expect(detailTab).toHaveAttribute("aria-pressed", "true");
      await expect(notes).toBeVisible();
      await expect(tree).toBeHidden();
    }
    if ([1440, 390].includes(width))
      await page.screenshot({
        path: `../../.local/v2/navigation-preview/cue-editing-panels-${width}.png`,
        animations: "disabled",
        fullPage: false,
      });
  }
  await expect(notes).toHaveValue("패널을 바꿔도 유지되는 초안");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openWorkSettings(page);
  await button(page, "패널 배치 초기화").click();
  await closeWorkSettings(page);
  expect((await lib.boundingBox())?.width).toBe(before?.width);
});

test("명령 경계: 복제 ID·게시본·이미지 보존, 소속 순서와 권한/보관 검사", () => {
  const author = people.find((person) => person.roles.includes("production"));
  const designer = people.find(
    (person) => person.roles.length === 1 && person.roles.includes("design"),
  );
  if (!author || !designer) throw new Error("Missing people");
  const data: ProgramData = {
    programs: [],
    themes: [],
    graphics: [],
    grids: [],
    htmlGraphics: [],
    projects: [],
    cues: [
      {
        id: "cue",
        title: "회차",
        program: "뉴스",
        programId: "program",
        owner: author.name,
        date: "어제",
        status: "작성 중",
        detail: "",
        variant: 0,
        theme: null,
        workflow: {
          airDate: "미정",
          content: "작성 중",
          design: "대기",
          requests: [],
        },
        sections: [
          {
            id: "a",
            title: "첫 기사",
            task: "지도",
            notes: "지명",
            author: author.name,
          },
          {
            id: "b",
            title: "두 번째",
            task: "",
            notes: "",
            author: author.name,
          },
        ],
        entries: [
          {
            id: "e1",
            sectionId: "a",
            slotId: "primary",
            ref: { graphicId: "graphic", revision: 1 },
            headline: "첫 문구",
            image: "사진",
            imageSource: `data:image/png;base64,${imageFile.buffer.toString("base64")}`,
          },
          {
            id: "e2",
            sectionId: "b",
            slotId: "primary",
            ref: { graphicId: "graphic", revision: 1 },
            headline: "둘째",
            image: "",
          },
        ],
      },
    ],
  };
  const cue = data.cues[0];
  if (!cue) throw new Error("Missing cue");
  const snapshot = captureCue(cue);
  const duplicate = {
    type: "duplicate-section" as const,
    id: "a",
    copyId: "c",
    title: "복제",
    entryIds: { e1: "e3" },
    requestId: "r",
  };
  expect(changeCue(data, cue.id, designer, duplicate)).toBe(false);
  expect(
    changeCue(data, cue.id, author, { ...duplicate, entryIds: { e1: "e1" } }),
  ).toBe(false);
  expect(changeCue(data, cue.id, author, duplicate)).toBe(true);
  expect(cue.entries.find((item) => item.id === "e3")).toEqual({
    ...snapshot.entries[0],
    id: "e3",
    sectionId: "c",
  });
  expect(cue.workflow.requests).toEqual([]); // Copies carry notes, not live requests.
  expect(
    changeCue(data, cue.id, designer, {
      type: "duplicate-entry",
      id: "e1",
      copyId: "e4",
      sectionId: "b",
    }),
  ).toBe(true);
  expect(
    cue.entries.filter((item) => item.sectionId === "b").map((item) => item.id),
  ).toEqual(["e2", "e4"]);
  expect(
    changeCue(data, cue.id, designer, {
      type: "reorder",
      id: "b",
      targetId: "a",
      placement: "before",
    }),
  ).toBe(false);
  expect(
    changeCue(data, cue.id, author, {
      type: "reorder",
      id: "b",
      targetId: "a",
      placement: "before",
    }),
  ).toBe(true);
  expect(cue.entries.map((item) => item.id)).toEqual(["e2", "e4", "e1", "e3"]);
  expect(
    changeCue(data, cue.id, designer, {
      type: "reorder",
      id: "e3",
      targetId: "e2",
      placement: "before",
    }),
  ).toBe(true);
  expect(cue.entries[0]?.sectionId).toBe("b");
  const unchanged = structuredClone(cue);
  expect(
    changeCue(data, cue.id, author, {
      type: "reorder",
      id: "e4",
      targetId: "b",
      placement: "inside",
    }),
  ).toBe(false);
  expect(cue).toEqual(unchanged);
  expect(
    changeCue(data, cue.id, author, {
      type: "reorder",
      id: "a",
      targetId: "a",
      placement: "after",
    }),
  ).toBe(false);
  expect(
    changeCue(data, cue.id, author, {
      type: "entry",
      id: "e1",
      headline: "문구",
      image: "파일",
      imageSource: "javascript:alert(1)",
    }),
  ).toBe(false);
  expect(snapshot.entries.map((item) => item.id)).toEqual(["e1", "e2"]);
  expect(snapshot.entries[0]?.headline).toBe("첫 문구");
  cue.archivedAt = "2026-09-27";
  expect(
    changeCue(data, cue.id, author, {
      type: "duplicate-entry",
      id: "e1",
      copyId: "new",
      sectionId: "b",
    }),
  ).toBe(false);
});
