import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createGraphicDocument,
  graphicImages,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  adjustUsage,
  applyUsageSession,
  changedUsages,
  createUsageSession,
  inputValue,
  resetUsage,
  setUsageInput,
  usageBase,
  usageDocument,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import {
  applyTheme,
  captureCue,
  type ProgramData,
  themeIssues,
} from "../src/features/program/program-data";
import { people } from "../src/model";
import { openMenuPage } from "./workspace-navigation";

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Missing test fixture");
  return value;
}
const producer = present(people.find((p) => p.id === "producer"));
const designer = present(
  people.find((p) => p.roles.length === 1 && p.roles.includes("design")),
);
const operator = present(people.find((p) => p.roles.includes("playout")));
function fixture() {
  const item = {
    title: "인물 소개",
    program: "뉴스",
    status: "초안",
    owner: "김하늘",
    date: "오늘",
    variant: 0,
    detail: "예시",
  };
  const document = createGraphicDocument("person");
  const ref = { graphicId: "g", revision: 1 };
  const bindings = { primary: { ...ref, revision: 2 } };
  const data: ProgramData = {
    programs: [
      {
        ...item,
        id: "p",
        slots: [{ id: "primary", name: "인물" }],
        defaultTheme: null,
      },
    ],
    graphics: [
      {
        ...item,
        id: "g",
        programId: "p",
        document: structuredClone(document),
        publications: [1, 2].map((revision) => ({
          revision,
          variant: revision - 1,
          fields: ["headline", "job", "image"],
          document: createGraphicDocument("person", revision - 1),
        })),
      },
    ],
    themes: [
      {
        id: "t",
        name: "새 테마",
        programId: "p",
        bindings,
        publications: [{ revision: 1, bindings }],
      },
    ],
    cues: [
      {
        ...item,
        id: "c",
        programId: "p",
        theme: null,
        sections: [
          { id: "s", title: "인터뷰", author: "김하늘", task: "", notes: "" },
        ],
        workflow: {
          airDate: "미정",
          content: "작성 중",
          design: "대기",
          requests: [],
        },
        entries: ["김민서", "박지은"].map((headline, i) => ({
          id: `e${i}`,
          slotId: "primary",
          sectionId: "s",
          ref: { ...ref },
          headline,
          image: "사진",
          imageSource: present(graphicImages[i]).source,
          inputs: { job: i ? "기자" : "교수" },
        })),
      },
    ],
    grids: [],
    htmlGraphics: [],
    projects: [],
  };
  return { data, cue: present(data.cues[0]), base: document };
}

test("같은 원본 두 항목의 입력·보정과 송출 적용본은 독립적이며 변경 항목만 합친다", () => {
  const { data, cue, base } = fixture();
  const documents = [
    base,
    ...data.graphics.flatMap((graphic) => [
      ...(graphic.document ? [graphic.document] : []),
      ...graphic.publications.flatMap((publication) =>
        publication.document ? [publication.document] : [],
      ),
    ]),
  ];
  for (const document of documents) {
    const node = document.elements.find((n) => n.id === "name");
    if (node) node.exposed = [...(node.exposed ?? []), "x"];
  }
  const snapshot = captureCue(cue),
    original = structuredClone(data.graphics);
  const session = createUsageSession(cue, "e0");
  session.drafts[0] = adjustUsage(
    base,
    present(session.drafts[0]),
    patchElements(usageDocument(data, present(session.drafts[0])), ["name"], {
      x: 210,
    }),
    designer,
  );
  // Another untouched item changed after this editing session opened.
  present(cue.entries[1]).headline = "다른 화면의 최신 입력";
  const result = applyUsageSession(data, cue, session, designer);
  expect(result[0]?.adjustments).toEqual({ name: { x: 210 } });
  expect(result[1]).toBe(cue.entries[1]);
  expect(result[1]?.headline).toBe("다른 화면의 최신 입력");
  expect(result[0]?.modifiedBy).toBe(designer.name);
  expect(result[1]?.modifiedAt).toBeUndefined();
  expect(snapshot.entries[0]?.adjustments).toBeUndefined();
  expect(snapshot.entries[1]?.headline).toBe("박지은");
  expect(data.graphics).toEqual(original);
  expect(cue.entries[0]?.adjustments).toBeUndefined();
  const rendered = usageDocument(data, present(result[0]));
  expect(rendered.elements.find((n) => n.id === "name")?.text).toBe("김민서");
  expect(rendered.elements.find((n) => n.id === "job")?.text).toBe("교수");
  expect(rendered.elements.find((n) => n.id === "photo")?.source).toBe(
    graphicImages[0]?.source,
  );
});

test("내용 담당자와 디자이너는 공개 보정과 방송 입력만 바꾸고 구조는 유지한다", () => {
  const { data, cue, base } = fixture();
  const entry = present(cue.entries[0]),
    doc = usageDocument(data, entry);
  expect(
    adjustUsage(
      base,
      entry,
      patchElements(doc, ["name"], { fontSize: 100 }),
      producer,
    ).adjustments,
  ).toEqual({ name: { fontSize: 100 } });
  expect(() =>
    adjustUsage(
      base,
      entry,
      patchElements(doc, ["name"], { x: 200 }),
      producer,
    ),
  ).toThrow(/권한/);
  expect(() =>
    adjustUsage(
      base,
      entry,
      { ...doc, elements: doc.elements.slice(1) },
      designer,
    ),
  ).toThrow(/구조/);
  const session = createUsageSession(cue, entry.id);
  present(session.drafts[0]).headline = "디자이너 방송 입력";
  expect(applyUsageSession(data, cue, session, designer)[0]?.headline).toBe(
    "디자이너 방송 입력",
  );
  expect(() => applyUsageSession(data, cue, session, operator)).toThrow(/권한/);
  expect(() =>
    applyUsageSession(data, { ...cue, archivedAt: "오늘" }, session, producer),
  ).toThrow(/권한/);
  expect(() =>
    validateUsage(base, { ...entry, inputs: { unexpected: "누락" } }),
  ).toThrow(/입력/);
  expect(() =>
    validateUsage(base, { ...entry, imageSource: "https://invalid/image.png" }),
  ).toThrow(/사진/);
});

test("두 항목 일괄 적용은 항목 변경·순서·테마 충돌과 참조 위조를 전체 차단한다", () => {
  for (const kind of ["item", "order", "theme", "ref"]) {
    const { data, cue } = fixture();
    const session = createUsageSession(cue, "e0");
    session.drafts.forEach((e) => {
      e.headline += " 수정";
    });
    if (kind === "item") present(cue.entries[1]).headline = "다른 사람의 변경";
    if (kind === "order") cue.entries.reverse();
    if (kind === "theme") cue.theme = { themeId: "t", revision: 1 };
    if (kind === "ref") present(session.drafts[1]).ref.revision = 2;
    const current = structuredClone(cue);
    expect(() => applyUsageSession(data, cue, session, producer)).toThrow();
    expect(cue).toEqual(current);
    expect(changedUsages(session)).toHaveLength(2);
  }
});

test("디자인 초기화는 고정 게시본을 사용하고 이름·직함·사진을 유지한다", () => {
  const { data, cue, base } = fixture();
  const entry = {
    ...present(cue.entries[0]),
    adjustments: { name: { x: 210, fontSize: 90 } },
  };
  present(data.graphics[0]).document = patchElements(base, ["name"], {
    x: 999,
  });
  const reset = resetUsage(usageBase(data, entry), entry, designer);
  expect(reset.adjustments).toEqual({ name: { x: 210 } });
  expect(reset.headline).toBe(entry.headline);
  expect(reset.inputs).toEqual(entry.inputs);
  expect(reset.imageSource).toBe(entry.imageSource);
  expect(
    usageDocument(data, reset).elements.find((n) => n.id === "name")?.x,
  ).toBe(210);
  expect(resetUsage(base, entry, producer).adjustments).toEqual({
    name: { x: 210 },
  });
  const field = present(base.fields?.find((f) => f.id === "job"));
  expect(inputValue(base, setUsageInput(reset, field, "앵커"), field)).toBe(
    "앵커",
  );
});

test("테마 전환은 기존 보정 처리 선택과 입력 호환성을 확인하고 원본을 보존한다", () => {
  const { data, cue } = fixture();
  present(cue.entries[0]).adjustments = { name: { x: 240 } };
  const theme = present(data.themes[0]),
    ref = { themeId: theme.id, revision: 1 };
  expect(themeIssues(data, theme, theme.bindings, cue).join()).toContain(
    "선택",
  );
  expect(applyTheme(data, cue.id, ref)).toBe(false);
  const inputs = structuredClone(
    cue.entries.map((e) => [e.headline, e.inputs, e.imageSource]),
  );
  expect(applyTheme(data, cue.id, ref, "keep")).toBe(true);
  expect(present(cue.entries[0]).adjustments).toEqual({ name: { x: 240 } });
  expect(applyTheme(data, cue.id, ref, "reset")).toBe(true);
  expect(present(cue.entries[0]).adjustments).toEqual({});
  expect(cue.entries.map((e) => [e.headline, e.inputs, e.imageSource])).toEqual(
    inputs,
  );
  present(cue.entries[0]).ref.revision = 1;
  present(present(present(data.graphics[0]).publications[1]).document).fields =
    [{ id: "headline", label: "이름", type: "text" }];
  expect(
    themeIssues(data, theme, theme.bindings, cue, "reset").join(),
  ).toContain("입력");
});

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "이번만 편집", exact: true });
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const entry = (page: Page) => page.locator(".cue-work-entry [data-cue-select]");
async function open(page: Page) {
  await page.goto("/cuesheets/cuesheets-1/");
  await entry(page).first().click();
  await button(page, "이번만 편집").click();
  await expect(dialog(page)).toBeVisible();
}
async function switchPerson(page: Page, name: string) {
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
  await openMenuPage(page, "큐시트");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await entry(page).first().click();
}

test("제작 입력·허용 속성·중첩 이미지 모달, 초안 보관·적용·큐시트 undo", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  const modal = dialog(page);
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("박지은");
  await modal.getByRole("textbox", { name: "방송 직함" }).fill("현장 기자");
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(
    modal.getByRole("spinbutton", { name: "X", exact: true }),
  ).toBeDisabled();
  const size = modal.getByRole("spinbutton", {
    name: "글자 크기",
    exact: true,
  });
  await size.fill("90");
  await size.press("Enter");
  await modal.getByRole("button", { name: "사진 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(modal).toBeVisible();
  await expect(
    modal.getByRole("button", { name: "사진 선택", exact: true }),
  ).toBeFocused();
  await page.mouse.click(5, 150);
  await expect(modal).toHaveCount(0);
  await expect(button(page, "이번만 편집")).toBeFocused();
  await expect(page.getByLabel("방송 문구", { exact: true })).not.toHaveValue(
    "박지은",
  );
  await button(page, "이번만 편집").click();
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "박지은",
  );
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(size).toHaveValue("90");
  await modal
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "박지은",
  );
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("현장 기자");
  await expect(page.locator(".cue-item-modified").first()).toContainText(
    "이번만 수정",
  );
  await button(page, "되돌리기").click();
  await expect(page.getByLabel("방송 문구", { exact: true })).not.toHaveValue(
    "박지은",
  );
  await button(page, "다시 실행").click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "박지은",
  );
  expect(errors).toEqual([]);
});

test("같은 원본 복제 항목들의 다른 방송 입력을 함께 적용하고 한 번에 되돌린다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  await entry(page).first().click();
  await button(page, "선택 항목 복제").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "복제하기", exact: true })
    .click();
  await entry(page).first().click();
  await button(page, "이번만 편집").click();
  const modal = dialog(page);
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("김민서");
  await modal.getByRole("textbox", { name: "방송 직함" }).fill("교수");
  await modal.getByRole("button", { name: /^편집 항목 2:/ }).click();
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("박지은");
  await modal.getByRole("textbox", { name: "방송 직함" }).fill("기자");
  await modal.getByRole("button", { name: "사진 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  await picker.getByRole("button", { name: /풍경 일러스트 예시/ }).click();
  await picker
    .getByRole("button", { name: "이미지 적용", exact: true })
    .click();
  await modal
    .getByRole("button", { name: "변경한 2개 적용", exact: true })
    .click();
  await expect(modal).toHaveCount(0);
  await entry(page).nth(1).click();
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("박지은");
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("기자");
  await expect(page.locator(".cue-work-preview image")).toHaveAttribute(
    "href",
    present(graphicImages[1]).source,
  );
  await entry(page).first().click();
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("김민서");
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).toContainText("교수");
  await expect(page.locator(".cue-work-preview image")).toHaveAttribute(
    "href",
    present(graphicImages[0]).source,
  );
  await button(page, "되돌리기").click();
  await expect(
    page.locator(".cue-work-preview svg.graphic-artwork"),
  ).not.toContainText("박지은");
  await expect(page.locator(".cue-item-modified")).toHaveCount(0);
});

test("이번만 편집의 부분 서식은 방송 문구와 함께 적용하고 되돌릴 수 있다", async ({
  page,
}) => {
  await open(page);
  const modal = dialog(page);
  await modal
    .getByRole("textbox", { name: "방송 이름" })
    .fill("이번 항목 이름");
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await button(modal, "부분 서식").click();
  const format = page.getByRole("dialog", {
    name: "부분 문자 서식",
    exact: true,
  });
  await expect(
    format.getByRole("textbox", { name: "서식 편집 문구" }),
  ).toHaveValue("이번 항목 이름");
  await button(format, "전체 글자 선택").click();
  await format.getByLabel("부분 글자 색", { exact: true }).fill("#ff0000");
  await button(format, "밑줄").click();
  await button(format, "적용").click();
  await button(modal, "이번 항목에 적용").click();
  const runs = page.locator(
    '.cue-work-preview [data-text-id="name"] [data-text-run]',
  );
  await expect(runs.first()).toHaveAttribute("fill", "#ff0000");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "이번 항목 이름",
  );
  await button(page, "되돌리기").click();
  await expect(runs).toHaveCount(0);
  await button(page, "다시 실행").click();
  await expect(runs.first()).toHaveAttribute("fill", "#ff0000");
});

test("디자이너도 공개 크기만 보정하고 이력·초기화·입력을 보존한다", async ({
  page,
}) => {
  await open(page);
  const modal = dialog(page);
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("박지은");
  await modal.getByRole("textbox", { name: "방송 직함" }).fill("취재 기자");
  await modal
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await switchPerson(page, "이지안");
  await button(page, "이번만 편집").click();
  await expect(
    modal.getByRole("textbox", { name: "방송 이름" }),
  ).toBeEditable();
  await expect(
    modal.getByRole("button", { name: "사진 선택", exact: true }),
  ).toBeEnabled();
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const x = modal.getByRole("spinbutton", { name: "X", exact: true });
  await expect(x).toBeDisabled();
  const size = modal.getByRole("spinbutton", {
    name: "글자 크기",
    exact: true,
  });
  const fixedSize = await size.inputValue();
  await size.fill("90");
  await size.press("Enter");
  await size.fill("95");
  await size.press("Enter");
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await page.keyboard.press("ArrowRight");
  await expect(x).toHaveValue("164");
  await page.keyboard.press("Delete");
  await expect(
    modal.getByRole("button", { name: "요소 선택: 이름", exact: true }),
  ).toHaveCount(1);
  await modal
    .getByRole("button", { name: "이번 편집 되돌리기", exact: true })
    .click();
  await expect(size).toHaveValue("90");
  await modal
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await button(page, "이번만 편집").click();
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(size).toHaveValue("90");
  await modal
    .getByRole("button", { name: "디자인 초기화", exact: true })
    .click();
  await expect(size).toHaveValue(fixedSize);
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "박지은",
  );
  await expect(modal.getByRole("textbox", { name: "방송 직함" })).toHaveValue(
    "취재 기자",
  );
  await modal
    .getByRole("button", { name: "이번 편집 되돌리기", exact: true })
    .click();
  await expect(size).toHaveValue("90");
});

test("디자인 보정이 있는 큐시트의 테마 변경은 처리 방법을 선택해야 적용된다", async ({
  page,
}) => {
  await open(page);
  const modal = dialog(page);
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const size = modal.getByRole("spinbutton", {
    name: "글자 크기",
    exact: true,
  });
  await size.fill("90");
  await size.press("Enter");
  await modal
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await button(page, "테마 변경").click();
  const theme = page.getByRole("dialog", {
    name: "큐시트 디자인 테마 변경",
    exact: true,
  });
  await theme
    .getByLabel("적용할 디자인 테마")
    .selectOption({ label: "창사 기념 · v1" });
  await expect(
    theme.getByRole("button", { name: "이 큐시트에 적용", exact: true }),
  ).toBeDisabled();
  await expect(theme.getByRole("alert")).toContainText("유지할지 초기화할지");
  await theme.getByLabel("기존 디자인 보정 처리").selectOption("reset");
  await theme
    .getByRole("button", { name: "이 큐시트에 적용", exact: true })
    .click();
  await button(page, "이번만 편집").click();
  await modal
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(size).toHaveValue("116");
});

test("이번만 편집은 여섯 화면 폭에서 선택·입력과 캔버스 비율을 유지한다", async ({
  page,
}) => {
  await open(page);
  const modal = dialog(page);
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("김민서");
  await modal.getByRole("textbox", { name: "방송 직함" }).fill("현장 기자");
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: width < 680 ? 844 : 1000 });
    await expect(modal).toBeVisible();
    if (width <= 1000) {
      await modal
        .getByRole("button", { name: "항목·레이어", exact: true })
        .click();
      await modal
        .getByRole("button", { name: "레이어 선택: 이름", exact: true })
        .click();
      await modal.getByRole("button", { name: "속성", exact: true }).click();
      await expect(
        modal.getByRole("spinbutton", { name: "글자 크기", exact: true }),
      ).toHaveValue("116");
      await modal
        .getByRole("button", { name: "캔버스·입력", exact: true })
        .click();
    }
    await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
      "김민서",
    );
    await expect
      .poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      .toBe(true);
    await expect
      .poll(async () => (await modal.boundingBox())?.width ?? Infinity)
      .toBeLessThanOrEqual(width);
    const bounds = await modal.boundingBox(),
      footer = await modal.locator("footer").boundingBox();
    expect(present(bounds).width).toBeLessThanOrEqual(width);
    expect(present(footer).y + present(footer).height).toBeLessThanOrEqual(
      width < 680 ? 844 : 1000,
    );
    const board = await modal.locator(".ga-board").boundingBox();
    expect(present(board).width / present(board).height).toBeCloseTo(
      1920 / 1080,
      1,
    );
    if ([1440, 390].includes(width))
      await page.screenshot({
        path: `../../.local/v2/cue-item-validation/item-${width}.png`,
      });
  }
});

test("원본의 입력 연결과 시험 입력은 분리되고 게시본에는 연결만 저장된다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await button(page, "레이어 선택: 직함").click();
  await button(page, "큐시트 입력 관리").click();
  await page
    .getByRole("menuitem", { name: "새 입력 만들기", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "큐시트 입력 만들기",
    exact: true,
  });
  await modal.getByLabel("입력 이름").fill("소속 부서");
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(button(page, "큐시트 입력 관리")).toBeFocused();
  const rightPanel = page.getByRole("navigation", { name: "오른쪽 패널" });
  await button(rightPanel, "시험 입력").click();
  await expect(
    page.getByRole("textbox", { name: "시험 소속 부서", exact: true }),
  ).toHaveCount(0);
  await button(rightPanel, "속성").click();
  await button(page, "큐시트 입력 관리").click();
  await page
    .getByRole("menuitem", { name: "새 입력 만들기", exact: true })
    .click();
  await modal.getByLabel("입력 이름").fill("소속 부서");
  await modal.getByRole("button", { name: "입력 연결", exact: true }).click();
  await button(rightPanel, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill("시험 이름입니다");
  await page
    .getByRole("textbox", { name: "시험 소속 부서", exact: true })
    .fill("보도국");
  await expect(page.locator(".ga-board > svg")).toContainText("보도국");
  await expect(page.locator(".ga-board > svg")).toContainText(
    "시험 이름입니다",
  );
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = present(
    await preview.locator("option").last().getAttribute("value"),
  );
  await preview.selectOption(revision);
  await expect(page.locator(".ga-board > svg")).toContainText("김민서");
  await expect(page.locator(".ga-board > svg")).not.toContainText(
    "시험 이름입니다",
  );
  await expect(
    page.getByRole("textbox", { name: "시험 소속 부서", exact: true }),
  ).toBeVisible();
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "요소 선택: 이름").dblclick();
  await expect(
    page.getByRole("textbox", { name: "캔버스 문구 편집" }),
  ).toHaveCount(0);
});

test("큐시트 미저장 입력에서 이어 편집한 초안은 재열기·충돌·폐기 과정에서 보호된다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  await entry(page).first().click();
  await page.getByLabel("방송 문구", { exact: true }).fill("큐시트 입력 중");
  await button(page, "이번만 편집").click();
  const modal = dialog(page);
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "큐시트 입력 중",
  );
  await modal
    .getByRole("textbox", { name: "방송 이름" })
    .fill("편집창에서 변경");
  await modal.getByRole("button", { name: "닫기", exact: true }).click();
  await button(page, "이번만 편집").click();
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "편집창에서 변경",
  );
  await modal.getByRole("button", { name: "닫기", exact: true }).click();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("밖에서 저장한 최신 값");
  await button(page, "입력 저장").click();
  await button(page, "이번만 편집").click();
  await expect(modal.getByRole("alert")).toContainText(
    "다른 화면에서 항목이 수정",
  );
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "편집창에서 변경",
  );
  await expect(
    modal.getByRole("button", { name: "이번 항목에 적용", exact: true }),
  ).toBeDisabled();
  await modal
    .getByRole("button", { name: "초안 버리고 다시 시작", exact: true })
    .click();
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "밖에서 저장한 최신 값",
  );
  await modal.getByRole("textbox", { name: "방송 이름" }).fill("버릴 초안");
  await modal.getByRole("button", { name: "초안 버리기", exact: true }).click();
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    "밖에서 저장한 최신 값",
  );
  await expect(
    modal.getByRole("button", { name: "이번 항목에 적용", exact: true }),
  ).toBeDisabled();
});
