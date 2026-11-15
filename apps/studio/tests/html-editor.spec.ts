import { expect, type Page, test } from "@playwright/test";
import { createGrid } from "../src/features/grid/grid-model";
import {
  commitHtmlSession,
  createHtmlDocument,
  type HtmlGraphic,
  htmlLayout,
  htmlTargets,
  layoutIssue,
  mockHtmlChange,
  newHtmlSession,
  personExample,
} from "../src/features/html-editor/html-graphic-document";
import { switchWorkWorkspace } from "./workspace-navigation";

async function switchPerson(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
// H1/H2 exercise deterministic demo responses regardless of local API keys.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: { token: "demo-fixture", models: [], enabled: false },
    }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
});

async function editor(page: Page) {
  await page.goto("/dashboard/");
  await switchPerson(page, "이지안");
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.getByRole("region", { name: "HTML 그래픽 제작 작업대" }),
  ).toBeVisible();
}
async function request(page: Page, text: string, status = "applied") {
  await page.getByRole("textbox", { name: "AI 수정 요청" }).fill(text);
  await page.getByRole("button", { name: "예시 생성", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    status,
  );
}
const gridButton = (page: Page) =>
  page.getByRole("button", { name: "제작 영역 선택", exact: true });

test("제작 영역은 원본을 보존하고 HD/UHD의 같은 경계를 계산하며 비직사각 조합을 거절한다", () => {
  for (const [width, height] of [
    [1920, 1080],
    [3840, 2160],
    [1080, 1920],
  ]) {
    const grid = createGrid("lower", width, height);
    const layout = htmlLayout(grid, ["caption"], {
      id: "g",
      title: "하단",
      saved: grid,
    });
    const [target] = htmlTargets(layout);
    expect(target?.y).toBe(Math.round((height ?? 0) * 0.78));
    expect((target?.y ?? 0) + (target?.height ?? 0)).toBe(height);
    layout.grid.safe = 12;
    expect(grid.safe).toBe(5);
  }
  const four = createGrid("four", 1919, 1079);
  expect(layoutIssue(htmlLayout(four, ["a", "b"]))).toBeNull();
  for (const ids of [["a", "d"], ["a", "b", "c"], ["missing"], []])
    expect(layoutIssue(htmlLayout(four, ids))).not.toBeNull();
  const separate = htmlTargets(htmlLayout(four, ["a", "d"], null, "separate"));
  expect(separate).toHaveLength(2);
  expect(separate.reduce((sum, t) => sum + t.width * t.height, 0)).toBeLessThan(
    1919 * 1079,
  );
});

test("색상·단계 수정은 기존 입력과 영역을 보존하며 문서 이력이 함께 복원된다", () => {
  const doc = personExample(
    createHtmlDocument(htmlLayout(createGrid("lower"), ["caption"])),
  );
  doc.values.personName = "직접 입력한 이름";
  const result = mockHtmlChange(doc, "더 밝게", "all");
  expect(result.doc?.values).toEqual(doc.values);
  expect(result.doc?.layout).toEqual(doc.layout);
  const steps = mockHtmlChange(result.doc ?? doc, "경력 단계 추가", "all");
  expect(steps.doc?.steps.map((s) => s.id)).toEqual(["intro", "career"]);
  expect(steps.doc?.fields.slice(0, 3)).toEqual(doc.fields);
  const graphic: HtmlGraphic = {
    id: "h",
    title: "인물",
    program: "뉴스",
    owner: "디자인",
    date: "오늘",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document: doc,
  };
  const session = commitHtmlSession(
    newHtmlSession(graphic),
    { ...(steps.doc ?? doc), layout: htmlLayout() },
    "영역 교체",
  );
  expect(session.history[0]?.doc).toEqual(doc);
  expect(session.history[1]?.doc.layout.sourceTitle).toBe("전체 화면");
});

test("저장된 그리드를 가져와 제작하고 여러 턴·수동 입력·단계·되돌림·새로고침을 이어간다", async ({
  page,
}) => {
  await editor(page);
  await page.goto("/grids/grids-0/edit/");
  await page.getByRole("button", { name: "기본 분할", exact: true }).click();
  const preset = page.getByRole("dialog", { name: "기본 분할 선택" });
  await preset.getByRole("button", { name: /하단 자막/ }).click();
  await preset.getByRole("button", { name: "분할 적용", exact: true }).click();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await page
    .getByRole("link", { name: "HTML 그래픽", exact: true })
    .first()
    .click();
  await page.locator('[data-resource-id="html-0"]').first().click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "HTML 에디터 열기" })
    .click();
  await gridButton(page).click();
  const layout = page.getByRole("dialog", { name: "제작 영역", exact: true });
  await layout.getByLabel("그리드", { exact: true }).selectOption("grids-0");
  await layout
    .getByRole("button", { name: "제작 영역 선택: 자료 화면", exact: true })
    .click();
  await layout
    .getByRole("button", { name: "제작 영역 선택: 하단 자막", exact: true })
    .click();
  await layout
    .getByRole("button", { name: "제작 영역 적용", exact: true })
    .click();
  await expect(gridButton(page)).toContainText("1920×238");
  await request(page, "인물 소개 만들어줘");
  await page.getByLabel("이름", { exact: true }).fill("박지은");
  await page.getByLabel("이름", { exact: true }).press("Enter");
  await request(page, "구도는 유지하고 더 밝게");
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue("박지은");
  await expect(
    page
      .frameLocator('.hg-runtime-frame[data-active="true"]')
      .getByRole("heading", { name: "박지은" }),
  ).toBeVisible();
  await request(page, "두 번째 단계에 경력 추가");
  await page.getByRole("button", { name: "단계", exact: true }).click();
  await page.getByRole("button", { name: "02 경력", exact: true }).click();
  await expect(
    page
      .frameLocator('.hg-runtime-frame[data-active="true"]')
      .getByRole("heading", { name: "주요 경력" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "02 경력", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "02 경력", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  const url = page.url();
  await page.reload();
  await expect(page.locator(".hg-turn")).toHaveCount(3);
  await expect(gridButton(page)).toContainText("1920×238");
  await page.getByRole("button", { name: "입력값", exact: true }).click();
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue("박지은");
  await page
    .getByRole("link", { name: "HTML 그래픽 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "HTML 에디터 열기" })
    .click();
  await expect(page).toHaveURL(url);
  await expect(page.locator(".hg-turn")).toHaveCount(3);
});

test("영역 선택 취소·다중 영역·전체 화면 전환과 비교 복원은 필드와 함께 동작한다", async ({
  page,
}) => {
  await editor(page);
  await request(page, "인물 소개 만들어줘");
  await gridButton(page).click();
  const dialog = page.getByRole("dialog", { name: "제작 영역", exact: true });
  await dialog.getByLabel("그리드", { exact: true }).selectOption("grids-1");
  await dialog
    .getByRole("button", { name: "제작 영역 선택: 영역 4", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "제작 영역 적용" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(gridButton(page)).toBeFocused();
  await expect(gridButton(page)).toContainText("전체 화면");
  await gridButton(page).click();
  await dialog.getByLabel("그리드", { exact: true }).selectOption("grids-1");
  await dialog
    .getByRole("button", { name: "제작 영역 선택: 영역 4", exact: true })
    .click();
  await dialog.getByLabel("사용 방식").selectOption("separate");
  await dialog.getByRole("button", { name: "제작 영역 적용" }).click();
  await expect(
    page
      .frameLocator('.hg-runtime-frame[data-active="true"]')
      .locator("div[data-target]"),
  ).toHaveCount(2);
  await expect(gridButton(page)).toContainText("2개 영역");
  await page.getByRole("button", { name: "이전과 비교" }).click();
  const compare = page.getByRole("dialog", { name: "시안 비교" });
  await compare.getByRole("button", { name: "이 시안에서 이어가기" }).click();
  await expect(gridButton(page)).toContainText("전체 화면");
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue("김민서");
  await expect(
    page.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCount(1);
});

test("생성 취소·지원하지 않는 예시 요청·진행 중 입력 변경은 정상 작업본을 보존한다", async ({
  page,
}) => {
  await editor(page);
  await request(page, "인물 소개 만들어줘");
  const input = page.getByRole("textbox", { name: "AI 수정 요청" });
  await input.fill("더 밝게");
  await page.getByRole("button", { name: "예시 생성", exact: true }).click();
  await page.getByRole("button", { name: "생성 취소" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "cancelled",
  );
  await expect(input).toHaveValue("더 밝게");
  await request(page, "지도 위에 실시간 위성 영상을 올려줘", "failed");
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue("김민서");
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await input.fill("더 밝게");
  await page.getByRole("button", { name: "예시 생성", exact: true }).click();
  await page.getByLabel("이름", { exact: true }).fill("늦은 응답 보호");
  await page.getByLabel("이름", { exact: true }).press("Enter");
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "stale",
  );
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue(
    "늦은 응답 보호",
  );
});

test("새 HTML 모달 취소 입력·목록 검색 복귀·권한과 작업공간별 초안은 분리된다", async ({
  page,
}) => {
  await editor(page);
  await page
    .getByRole("link", { name: "HTML 그래픽 목록으로 돌아가기" })
    .click();
  await page
    .getByRole("button", { name: "새 HTML 그래픽", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "새 HTML 그래픽",
    exact: true,
  });
  await dialog
    .getByLabel("HTML 그래픽 이름", { exact: true })
    .fill("새 인물 인터뷰");
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await page
    .getByRole("button", { name: "새 HTML 그래픽", exact: true })
    .click();
  await expect(
    dialog.getByLabel("HTML 그래픽 이름", { exact: true }),
  ).toHaveValue("새 인물 인터뷰");
  await dialog
    .getByRole("button", { name: "HTML 그래픽 만들기", exact: true })
    .click();
  await request(page, "인물 소개 만들어줘");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page
    .getByRole("textbox", { name: "AI 수정 요청" })
    .fill("아직 보내지 않은 요청");
  const editorUrl = page.url();
  await switchPerson(page, "정민준");
  await page.goto(editorUrl);
  await expect(page.locator(".hg-save-state")).toHaveText("읽기 전용");
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("이름", { exact: true })).toBeDisabled();
  await expect(page.locator(".hg-turn")).toHaveCount(0);
  await switchPerson(page, "이지안");
  await page.goto(editorUrl);
  await expect(page.getByRole("textbox", { name: "AI 수정 요청" })).toHaveValue(
    "아직 보내지 않은 요청",
  );
  await switchWorkWorkspace(page, "새 작업공간");
  await page.goto("/html-graphics/");
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await page
    .getByRole("button", { name: "새 HTML 그래픽", exact: true })
    .click();
  await dialog
    .getByLabel("HTML 그래픽 이름", { exact: true })
    .fill("빈 공간의 HTML");
  await dialog
    .getByRole("button", { name: "HTML 그래픽 만들기", exact: true })
    .click();
  await page
    .getByRole("button", { name: "제작 영역 선택", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "저장된 그리드 없음 · 전체 화면 사용 가능",
  );
});

test("여섯 화면 폭에서 대화·미리보기·코드·모달과 키보드 조작을 유지한다", async ({
  page,
}, testInfo) => {
  await editor(page);
  await request(page, "인물 소개 만들어줘");
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width <= 1000)
      await page
        .getByRole("button", { name: "미리보기·입력", exact: true })
        .click();
    await expect(
      page.getByRole("region", { name: "미리보기와 도구", exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      window.scrollTo(0, 0);
    });
    await page.screenshot({
      path: testInfo.outputPath(`html-editor-${width}.png`),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    await gridButton(page).click();
    const dialog = page.getByRole("dialog", { name: "제작 영역", exact: true });
    await expect(
      dialog.getByRole("button", { name: "제작 영역 적용" }),
    ).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(gridButton(page)).toBeFocused();
    if (width <= 1000)
      await page
        .getByRole("button", { name: "대화·코드", exact: true })
        .click();
    await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "HTML 코드 보기", exact: true }),
    ).toContainText('data-field="personName"');
    await page.getByRole("tab", { name: "AI 대화", exact: true }).click();
  }
  const input = page.getByRole("textbox", { name: "AI 수정 요청" });
  await input.fill("한글 조합 중");
  await input.dispatchEvent("keydown", {
    key: "Enter",
    ctrlKey: true,
    isComposing: true,
  });
  await expect(page.locator(".hg-turn")).toHaveCount(1);
});

test("저장된 HTML의 script·외부 요청·이벤트·중첩 frame을 실행 영역에 삽입하지 않는다", async ({
  page,
}) => {
  await editor(page);
  await page.evaluate(() => {
    const key = "webcg-html-catalog-v1:news";
    const catalog = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    catalog[0].document.html =
      '<script>parent.HTML_ESCAPED=true</script><iframe src="https://invalid.example/frame"></iframe><img onerror="parent.HTML_ESCAPED=true"><h1 data-field="headline">OK</h1>';
    sessionStorage.setItem(key, JSON.stringify(catalog));
    sessionStorage.removeItem("webcg-html-session-v1:news:designer:html-0");
    localStorage.removeItem("webcg-html-session-v1:news:designer:html-0");
  });
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("invalid.example")) requests.push(r.url());
  });
  await page.reload();
  const frame = page.frameLocator('.hg-runtime-frame[data-active="true"]');
  await expect(frame.locator("h1")).toBeVisible();
  await expect(
    frame.locator("div[data-target]").locator("script, iframe, [onerror]"),
  ).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => Object.hasOwn(window, "HTML_ESCAPED"))).toBe(
    false,
  );
});
