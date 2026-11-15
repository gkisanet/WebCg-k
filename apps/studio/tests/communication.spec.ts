import { expect, type Page, test } from "@playwright/test";
import {
  changeCommunication,
  contentChanged,
  resultEntries,
  reviewStamp,
  taskNeedsReview,
} from "../src/features/communication/communication-model";
import {
  createGraphicDocument,
  graphicImages,
} from "../src/features/graphic-editor/graphic-document";
import {
  createUsageSession,
  resumeUsageDesign,
} from "../src/features/graphic-editor/graphic-usage";
import type { ProgramData } from "../src/features/program/program-data";
import { people } from "../src/model";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function communication(page: Page) {
  await page.getByRole("link", { name: "알림 열기", exact: true }).click();
}
async function tab(page: Page, name: string) {
  await page
    .getByRole("tablist", { name: "소통 메뉴" })
    .getByRole("tab", { name: new RegExp(`^${name}`) })
    .click();
}
async function request(
  page: Page,
  body = "이름 글자를 조금 더 크게 해 주세요.",
) {
  await page.goto("/cuesheets/cuesheets-1/");
  await page.locator(".cue-work-entry button").first().click();
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await dialog.getByLabel("요청 내용").fill(body);
  await dialog.getByText("담당자·마감 지정").click();
  await dialog.getByLabel("담당자", { exact: true }).selectOption("designer");
  await dialog
    .getByRole("button", { name: "요청 보내기", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "관련 디자인 요청" }),
  ).toContainText(body);
}
test("통합 소식의 공지 게시·고정·읽음 분리, 초안 보존, 역할·공간 경계와 모바일", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/communication/?tab=announcements");
  const navigation = page.getByRole("tablist", { name: "소통 메뉴" });
  await expect(navigation.getByRole("tab")).toHaveCount(2);
  await expect(navigation.getByRole("tab", { name: /^소식/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const pinned = page.getByRole("region", { name: "고정 공지" });
  const newsTable = page.getByRole("table", { name: "소식 목록" });
  await expect(pinned.locator("button")).toHaveCount(2);
  await expect(newsTable).toContainText("디자인팀 작업 일정 안내");
  await expect(newsTable).toContainText("폰트 이용 정보 확인 예정");
  await expect(newsTable).not.toContainText("방송 전 그래픽 확인 절차 안내");
  const pinBounds = await pinned.boundingBox();
  const tableBounds = await newsTable.boundingBox();
  expect(
    pinBounds && tableBounds && pinBounds.y + pinBounds.height <= tableBounds.y,
  ).toBe(true);
  await page.getByRole("button", { name: "모두 읽음", exact: true }).click();
  await expect(pinned.locator("button")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "모두 읽음", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "새 공지", exact: true }).click();
  let form = page.getByRole("dialog", { name: "새 공지", exact: true });
  await expect(form.getByLabel("게시판 상단에 고정")).toBeChecked();
  await form.getByLabel("공지 제목").fill("추석 특집 디자인 사용 안내");
  await form
    .getByLabel("공지 내용")
    .fill("특집 큐시트는 새 테마를 확인한 뒤 적용해 주세요.");
  await form.getByLabel("공지 대상").selectOption({ label: "이브닝 뉴스" });
  await form.getByLabel("게시판 상단에 고정").check();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "새 공지", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "새 공지", exact: true }).click();
  form = page.getByRole("dialog", { name: "새 공지", exact: true });
  await expect(form.getByLabel("공지 제목")).toHaveValue(
    "추석 특집 디자인 사용 안내",
  );
  await form.getByRole("button", { name: "공지 게시", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "공지", exact: true }),
  ).toContainText("이브닝 뉴스");
  await page.keyboard.press("Escape");
  await expect(pinned.locator("button")).toHaveCount(3);
  await person(page, "최도현");
  await communication(page);
  await tab(page, "소식");
  await expect(
    page.getByRole("button", { name: "새 공지", exact: true }),
  ).toHaveCount(0);
  const noticeButton = pinned.getByRole("button", {
    name: /추석 특집 디자인 사용 안내/,
  });
  await expect(noticeButton).toContainText("새 글");
  await noticeButton.click();
  await expect(
    page.getByRole("button", { name: "고정 해제", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(noticeButton).not.toContainText("새 글");
  await expect(noticeButton).toBeFocused();
  await person(page, "김하늘");
  await communication(page);
  await tab(page, "소식");
  await noticeButton.click();
  await page.getByRole("button", { name: "고정 해제", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(pinned.locator("button")).toHaveCount(2);
  await expect(page.getByRole("table", { name: "소식 목록" })).toContainText(
    "추석 특집 디자인 사용 안내",
  );
  await page
    .getByRole("button", { name: "추석 특집 디자인 사용 안내", exact: true })
    .click();
  await page.getByRole("button", { name: "상단에 고정", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(newsTable).not.toContainText("추석 특집 디자인 사용 안내");
  await page.screenshot({
    path: "../../.local/v2/communication-unified-validation/news-1440.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pinned).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/communication-unified-validation/news-390.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page
    .getByRole("menuitem", { name: "새 작업공간", exact: true })
    .click();
  await communication(page);
  await tab(page, "소식");
  await expect(page.getByRole("region", { name: "고정 공지" })).toHaveCount(0);
  await expect(
    page.getByText("추석 특집 디자인 사용 안내", { exact: true }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("큐시트 요청→담당 작업→디자인 결과 제출→읽음 후 할 일 유지→최신 문구 적용", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/api\/|\/v1\//.test(r.url())) api.push(r.url());
  });
  await request(page);
  const beforeText = await page
    .getByLabel("방송 문구", { exact: true })
    .inputValue();
  await person(page, "이지안");
  await communication(page);
  await tab(page, "내 할 일");
  await page.locator("button[data-resource-id]").first().click();
  let detail = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await detail.getByRole("button", { name: "맡아서 시작" }).click();
  await detail.getByRole("button", { name: "결과 편집·제출" }).click();
  const editor = page.getByRole("dialog", {
    name: "디자인 결과 편집",
    exact: true,
  });
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(editor.getByLabel("X", { exact: true })).toBeDisabled();
  const size = editor.getByLabel("글자 크기", { exact: true });
  await size.fill("104");
  await size.press("Tab");
  await editor.getByRole("button", { name: "확인 요청", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(detail).toContainText("현재 방송 내용으로 결과 확인");
  await page.keyboard.press("Escape");
  await person(page, "김하늘");
  await communication(page);
  await page.getByRole("button", { name: "모두 읽음" }).click();
  await tab(page, "내 할 일");
  await expect(page.getByRole("table", { name: "할 일 목록" })).toContainText(
    "확인 요청",
  );
  await page.locator("button[data-resource-id]").first().click();
  detail = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await detail.getByRole("link", { name: "큐시트에서 보기" }).click();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("새로 확정된 출연자 이름");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await page
    .getByRole("region", { name: "관련 디자인 요청" })
    .getByRole("button", { name: /이름 글자를 조금 더/ })
    .click();
  detail = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await expect(detail).toContainText("새로 확정된 출연자 이름");
  await expect(
    detail.getByRole("button", { name: "큐시트에 적용", exact: true }),
  ).toBeDisabled();
  await detail
    .getByLabel("요청 이후 바뀐 문구·사진으로 결과를 확인했습니다.")
    .check();
  await detail
    .getByRole("button", { name: "큐시트에 적용", exact: true })
    .click();
  await expect(detail).toContainText("큐시트에 반영되었습니다");
  await page.screenshot({
    path: "../../.local/v2/communication-validation/request-applied.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "새로 확정된 출연자 이름",
  );
  expect(beforeText).not.toBe("새로 확정된 출연자 이름");
  await expect(
    page.getByRole("region", { name: "관련 디자인 요청" }),
  ).toContainText("반영 완료");
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("방송 직전 변경한 이름");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "관련 디자인 요청" }),
  ).toContainText("재확인 필요");
  await communication(page);
  await tab(page, "내 할 일");
  await expect(page.getByRole("table", { name: "할 일 목록" })).toContainText(
    "재확인 필요",
  );
  await page.locator("button[data-resource-id]").first().click();
  await page
    .getByRole("button", { name: "변경된 항목 확인 완료", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("큐시트에 반영되었습니다");
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("섹션 메모·요청 초안·팀 대기·빈 결과와 취소 기록을 구분한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  await page.getByRole("button", { name: "섹션 추가", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("섹션 이름", { exact: true })
    .fill("신규 그래픽 필요");
  await page.getByRole("button", { name: "섹션 만들기", exact: true }).click();
  await page
    .getByLabel("필요한 작업", { exact: true })
    .fill("투표율 그래픽을 만들어 주세요.");
  await expect(page.locator(".comm-task-link")).toHaveCount(0);
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  let modal = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await expect(modal.getByLabel("요청 내용")).toHaveValue(
    "투표율 그래픽을 만들어 주세요.",
  );
  await modal
    .getByLabel("요청 내용")
    .fill("투표율 그래픽 2개를 만들어 주세요.");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  modal = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await expect(modal.getByLabel("요청 내용")).toHaveValue(
    "투표율 그래픽 2개를 만들어 주세요.",
  );
  await modal.getByRole("button", { name: "요청 보내기", exact: true }).click();
  await expect(page.locator(".cue-readiness")).toContainText("디자인 작업 1건");
  await person(page, "이지안");
  await communication(page);
  await tab(page, "내 할 일");
  await page.getByRole("button", { name: "팀 대기", exact: true }).click();
  await page
    .getByRole("button", { name: "신규 그래픽 필요", exact: true })
    .click();
  await page.getByRole("button", { name: "맡아서 시작", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("그래픽을 담은 뒤 결과를 제출");
  await expect(
    page.getByRole("button", { name: "확인 요청", exact: true }),
  ).toHaveCount(0);
  await page
    .getByLabel("댓글", { exact: true })
    .fill("방송에 사용할 수치를 알려 주세요.");
  await page.getByRole("button", { name: "댓글 보내기", exact: true }).click();
  await page.keyboard.press("Escape");
  await person(page, "김하늘");
  await communication(page);
  await tab(page, "내 할 일");
  await page.getByRole("button", { name: "요청한 일", exact: true }).click();
  await page
    .getByRole("button", { name: "신규 그래픽 필요", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("방송에 사용할 수치를 알려 주세요.");
  await page.getByText("요청 관리", { exact: true }).click();
  await page.getByRole("button", { name: "요청 취소", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("취소됨");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "완료", exact: true }).click();
  await expect(page.getByRole("table", { name: "할 일 목록" })).toContainText(
    "취소됨",
  );
});

test("통합 소식의 공지 검색·대상 필터·정렬·페이지 크기와 고정 상한", async ({
  page,
}) => {
  await page.goto("/communication/?tab=news");
  for (let i = 0; i < 12; i++) {
    await page.getByRole("button", { name: "새 공지", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "새 공지", exact: true });
    await modal
      .getByLabel("공지 제목")
      .fill(`제작 안내 ${String(i).padStart(2, "0")}`);
    await modal.getByLabel("공지 내용").fill("방송 준비 안내입니다.");
    await modal.getByLabel("게시판 상단에 고정").setChecked(i === 0);
    await modal.getByRole("button", { name: "공지 게시" }).click();
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /11–/ }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "알림·소통 검색" })
    .fill("제작 안내 11");
  await expect(
    page.getByRole("table", { name: "소식 목록" }).getByRole("row"),
  ).toHaveCount(2);
  await page.getByRole("button", { name: "제작 안내 11", exact: true }).click();
  await page.getByRole("button", { name: "상단에 고정" }).click();
  await expect(page.getByRole("alert")).toContainText("3개까지");
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "알림·소통 검색" }).fill("");
  await page.getByRole("button", { name: "제목 정렬" }).click();
  await page.getByLabel("페이지당 항목 수").selectOption("20");
  await expect(
    page.getByRole("table", { name: "소식 목록" }).getByRole("row"),
  ).toHaveCount(14);
});

function fixture(): ProgramData {
  const item = {
    id: "g",
    title: "그래픽",
    program: "뉴스",
    owner: "이지안",
    status: "게시됨",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const entry = {
    id: "e",
    slotId: "s",
    ref: { graphicId: "g", revision: 1 },
    headline: "이전 문구",
    image: "",
    sectionId: "section",
  };
  return {
    programs: [],
    themes: [],
    graphics: [
      {
        ...item,
        programId: "p",
        publications: [
          {
            revision: 1,
            variant: 0,
            fields: ["headline"],
            document: createGraphicDocument("person", 0),
          },
        ],
      },
    ],
    grids: [],
    htmlGraphics: [],
    cues: [
      {
        ...item,
        id: "c",
        programId: "p",
        owner: "김하늘",
        theme: null,
        sections: [
          {
            id: "section",
            title: "인터뷰",
            author: "김하늘",
            task: "",
            notes: "",
          },
        ],
        workflow: {
          airDate: "미정",
          content: "준비 완료",
          design: "완료",
          requests: [],
        },
        entries: [entry],
      },
    ],
    projects: [
      {
        ...item,
        id: "project",
        programId: "p",
        source: {
          cueId: "c",
          cueTitle: "큐시트",
          theme: null,
          entries: [structuredClone(entry)],
        },
        previewEntryId: "e",
        outlet: "1TV",
        broadcastDate: "",
        time: "미정",
        resolution: "1920 × 1080",
      },
    ],
  };
}
test("결과 적용은 문구·프로젝트 적용본을 보존하고 충돌·권한·재확인을 구분한다", () => {
  const data = fixture(),
    producer = people[0],
    designer = people.find((p) => p.id === "designer") as typeof producer;
  const command = (
    who: typeof producer,
    input: Parameters<typeof changeCommunication>[3],
    id: string,
  ) =>
    changeCommunication(data, "empty", who, input, id, "2026-09-27T03:00:00Z");
  command(
    producer,
    {
      type: "request",
      cueId: "c",
      entryId: "e",
      body: "배치를 수정해 주세요",
      assigneeId: "designer",
      due: "",
    },
    "t",
  );
  command(designer, { type: "start", targetId: "t", revision: 1 }, "start");
  const cue = data.cues[0];
  if (!cue) throw new Error("fixture");
  const baseline = structuredClone(cue.entries),
    draft = structuredClone(baseline);
  const node = data.graphics[0]?.publications[0]?.document?.elements.find(
    (e) => e.type === "text",
  );
  if (!node || !draft[0] || !cue.entries[0]) throw new Error("fixture");
  draft[0].adjustments = { [node.id]: { x: 250 } };
  command(
    designer,
    {
      type: "submit",
      targetId: "t",
      revision: 2,
      result: {
        cueId: "c",
        sectionId: "section",
        theme: null,
        baseline,
        drafts: draft,
      },
    },
    "submit",
  );
  const task = data.communication?.tasks[0];
  if (!task) throw new Error("fixture");
  expect(cue.entries[0].adjustments).toBeUndefined();
  const oldStamp = reviewStamp(cue, task);
  cue.entries[0].headline = "最新 변경 문구";
  expect(contentChanged(cue, task)).toBe(true);
  expect(() =>
    command(
      producer,
      { type: "apply", targetId: "t", revision: 3, stamp: oldStamp },
      "bad",
    ),
  ).toThrow("최신 미리보기");
  expect(() =>
    command(
      designer,
      {
        type: "apply",
        targetId: "t",
        revision: 3,
        stamp: reviewStamp(cue, task),
      },
      "denied",
    ),
  ).toThrow("적용할 수 없습니다");
  command(
    producer,
    {
      type: "apply",
      targetId: "t",
      revision: 3,
      stamp: reviewStamp(cue, task),
    },
    "apply",
  );
  expect(cue.entries[0].headline).toBe("最新 변경 문구");
  expect(cue.entries[0].adjustments?.[node.id]?.x).toBe(250);
  expect(data.projects[0]?.source?.entries[0]?.headline).toBe("이전 문구");
  expect(data.projects[0]?.source?.entries[0]?.adjustments).toBeUndefined();
  cue.entries[0].headline = "다시 변경";
  expect(taskNeedsReview(cue, task)).toBe(true);
  expect(task.status).toBe("반영 완료");
});

test("제출안 재개는 최신 문구·사진과 디자인을 합치고 원래 충돌 기준을 보존한다", () => {
  const data = fixture();
  const cue = data.cues[0];
  if (!cue?.entries[0]) throw new Error("fixture");
  const result = createUsageSession(cue, "e");
  const draft = result.drafts[0];
  if (!draft) throw new Error("fixture");
  draft.adjustments = { name: { x: 240 } };
  const original = structuredClone(result);
  cue.entries[0].headline = "최신 이름";
  cue.entries[0].image = "새 사진";
  cue.entries[0].imageSource = graphicImages[0]?.source;
  cue.entries[0].inputs = { job: "최신 직함" };
  const resumed = resumeUsageDesign(cue, result);
  expect(resumed.drafts[0]).toMatchObject({
    headline: "최신 이름",
    image: "새 사진",
    imageSource: graphicImages[0]?.source,
    inputs: { job: "최신 직함" },
    adjustments: { name: { x: 240 } },
  });
  expect(resumed.baseline).toEqual(original.baseline);
  expect(result).toEqual(original);
  expect(resultEntries(data, cue, resumed)[0]?.headline).toBe("최신 이름");
  expect(data.projects[0]?.source?.entries[0]?.headline).toBe("이전 문구");
  cue.entries[0].adjustments = { name: { x: 300 } };
  expect(() =>
    resultEntries(data, cue, resumeUsageDesign(cue, result)),
  ).toThrow("디자인 또는 소속");
});
