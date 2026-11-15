import { expect, type Page, test } from "@playwright/test";
import { parseGraphicBundle } from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";
import { nativeMotionSessionFixture } from "../../../tests/v2/fixtures/native-motion-session";

async function openLibrary(page: Page, readonly = false) {
  const { publication, block } = htmlTransitionFixture();
  const native = nativeMotionSessionFixture().publication;
  const original = {
    sourceDraftAccessible: false,
    graphicId: native.definition.id,
    revision: 1,
    metadata: { ...native.metadata, title: "원본 자막" },
    sourceDraft: { id: "source", revision: 1 },
    createdAt: publication.createdAt,
    fieldCount: 1,
    width: 1920,
    height: 1080,
  };
  const bundle = parseGraphicBundle({
    schemaVersion: 1,
    id: "bundle",
    workspaceId: publication.workspaceId,
    title: "현장 연결 묶음",
    programId: "program",
    designRef: null,
    slotKeys: {},
    revision: 1,
    createdAt: publication.createdAt,
    items: [block.usage],
  });
  const { document, ...summary } = publication;
  const items = Array.from({ length: 16 }, (_, index) => ({
    ...summary,
    id: `html-${index}`,
    title: `현장 그래픽 ${index + 1} · 제목이 긴 방송 그래픽`,
    programId: index % 2 ? "other-program" : "program",
    width: 1920,
    height: 1080,
    fieldCount: document.fields.length,
    stepCount: document.steps.length,
  }));
  const requests: URLSearchParams[] = [];
  const writes: string[] = [];
  const errors: string[] = [];
  const state = { failHtml: false, failBundles: false, emptyBundles: false };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(
    (fixture) => {
      window.cuesheetLibraryFixture = fixture;
    },
    {
      readonly,
      record: {
        cuesheet: {
          schemaVersion: 1 as const,
          workspaceId: publication.workspaceId,
          id: "cue",
          title: "큐시트 UI 검증",
          revision: 1,
          programId: "program",
          airDate: null,
        },
        items: [],
      },
    },
  );
  await page.route("**/library-api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") writes.push(url.pathname);
    if (url.pathname.includes("/thumbnails/"))
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found" } },
      });
    if (url.pathname.endsWith("/html-publications")) {
      requests.push(url.searchParams);
      if (state.failHtml)
        return route.fulfill({
          status: 503,
          json: { error: { code: "unavailable" } },
        });
      return route.fulfill({
        json: {
          items: items.filter(
            (item) =>
              item.title.includes(url.searchParams.get("q") ?? "") &&
              (!url.searchParams.has("programId") ||
                item.programId === url.searchParams.get("programId")),
          ),
          nextCursor: null,
        },
      });
    }
    if (url.pathname.endsWith("/publications"))
      return route.fulfill({
        json: {
          items: original.metadata.title.includes(
            url.searchParams.get("q") ?? "",
          )
            ? [original]
            : [],
          nextCursor: null,
        },
      });
    if (url.pathname.endsWith("/bundles"))
      return route.fulfill(
        state.failBundles
          ? { status: 503, json: { error: { code: "unavailable" } } }
          : {
              json: {
                items: state.emptyBundles ? [] : [bundle],
                nextCursor: null,
              },
            },
      );
    if (
      url.pathname.endsWith(`/html-publications/${publication.id}/revisions/1`)
    )
      return route.fulfill({ json: publication });
    throw Error(`Unexpected library fixture request: ${url.pathname}`);
  });
  await page.route("**/cuesheet-library-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/cuesheet-library.tsx"></script></body></html>',
    }),
  );
  await page.goto("/cuesheet-library-fixture/");
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await expect(library.locator("article")).toHaveCount(9);
  return { library, requests, writes, errors, state, original };
}

test("검색·범위·형식·페이지 이동과 초기화가 미저장 입력을 보존한다", async ({
  page,
}) => {
  const { library, requests, writes, errors } = await openLibrary(page);
  const search = library.getByRole("textbox", { name: "큐시트 그래픽 검색" });
  await page
    .getByRole("textbox", { name: "미저장 문구" })
    .fill("아직 저장하지 않은 제목");
  await library.getByLabel("라이브러리 검색 범위").selectOption("all");
  await expect(library.locator("article")).toHaveCount(12);
  await library.getByRole("button", { name: "다음", exact: true }).click();
  await expect(library.locator("article")).toHaveCount(5);
  await library.getByLabel("그래픽 형식").selectOption("html");
  await expect(library.getByRole("navigation")).toContainText("1/2쪽 · 16개");
  await search.fill("  현장 그래픽 2  ");
  await search.press("Enter");
  await expect(library.locator("article")).toHaveCount(1);
  expect(requests.at(-1)?.get("q")).toBe("현장 그래픽 2");
  expect(requests.at(-1)?.has("programId")).toBe(false);
  await library.getByRole("button", { name: "검색어 지우기" }).click();
  await expect(search).toBeFocused();
  await expect(library.locator("article")).toHaveCount(12);
  await search.fill("존재하지 않는 그래픽");
  await library
    .getByRole("button", { name: "그래픽 검색", exact: true })
    .click();
  await expect(library.getByRole("status")).toContainText(
    "검색 결과가 없습니다",
  );
  await library.getByRole("button", { name: "검색 초기화" }).click();
  await expect(search).toBeFocused();
  await expect(library.locator("article")).toHaveCount(12);
  await library.getByLabel("그래픽 형식").selectOption("scene");
  await expect(library.locator("article")).toHaveCount(1);
  await expect(library.locator("article")).toContainText("원본 자막");
  await expect(page.getByRole("textbox", { name: "미저장 문구" })).toHaveValue(
    "아직 저장하지 않은 제목",
  );
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("목록 오류를 재시도해도 검색 조건과 섹션을 유지한다", async ({ page }) => {
  const { library, state, errors } = await openLibrary(page);
  await library.getByLabel("그래픽 형식").selectOption("html");
  await expect(library.locator("article")).toHaveCount(8);
  state.failHtml = true;
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .fill("현장");
  await library
    .getByRole("button", { name: "그래픽 검색", exact: true })
    .click();
  await expect(library.getByRole("alert")).toBeVisible();
  await expect(
    library.getByRole("button", { name: "다음", exact: true }),
  ).toBeDisabled();
  state.failHtml = false;
  await library.getByRole("button", { name: "목록 다시 확인" }).click();
  await expect(library.locator("article")).toHaveCount(8);
  await expect(library.getByRole("alert")).toHaveCount(0);
  await expect(library.getByLabel("그래픽 형식")).toHaveValue("html");
  await expect(library.getByLabel("라이브러리 검색 범위")).toHaveValue(
    "program",
  );
  await expect(
    library.getByRole("textbox", { name: "큐시트 그래픽 검색" }),
  ).toHaveValue("현장");
  expect(errors).toEqual([]);
});

test("원본·HTML 선택과 대상 섹션에 따른 담기 권한을 유지한다", async ({
  page,
}) => {
  const { library, original, writes, errors } = await openLibrary(page);
  await library
    .getByRole("button", { name: "원본 자막 미리보기·담기" })
    .click();
  await expect(page.getByLabel("미리보기 선택")).toHaveText(
    `원본:${original.graphicId}@1`,
  );
  await library
    .getByRole("button", { name: /현장 그래픽 1 ·.*미리보기·담기/ })
    .click();
  await expect(page.getByLabel("미리보기 선택")).toHaveText("HTML:html-0@1");
  await page.getByLabel("대상 섹션 선택").uncheck();
  await expect(
    library.getByRole("button", { name: "원본 자막 미리보기·담기" }),
  ).toBeDisabled();
  await expect(library.locator(".cue-library-target")).toContainText(
    "섹션을 선택",
  );
  await page.getByLabel("대상 섹션 선택").check();
  await expect(
    library.getByRole("button", { name: "원본 자막 미리보기·담기" }),
  ).toBeEnabled();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("읽기 전용에서도 검색하고 묶음을 확인할 수 있다", async ({ page }) => {
  const { library, writes, errors } = await openLibrary(page, true);
  await expect(
    library.getByRole("button", { name: "원본 자막 미리보기·담기" }),
  ).toBeDisabled();
  await library.getByLabel("그래픽 형식").selectOption("html");
  await expect(library.locator("article")).toHaveCount(8);
  await library.getByRole("tab", { name: "묶음", exact: true }).click();
  await expect(
    library.getByRole("button", { name: "묶음 담기", exact: true }),
  ).toBeDisabled();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("묶음 검색의 빈 결과·초기화·오류 재시도·담기 취소", async ({ page }) => {
  const { library, state, writes, errors } = await openLibrary(page);
  await library.getByRole("tab", { name: "묶음", exact: true }).click();
  await expect(library.locator("article")).toHaveCount(1);
  for (const control of [
    library.getByRole("button", { name: "게시본 새로고침" }),
    library.getByLabel("현장 연결 묶음 게시 버전"),
    library.getByRole("button", { name: "묶음 담기", exact: true }),
  ]) {
    await expect
      .poll(() => control.evaluate((el) => el.getBoundingClientRect().height))
      .toBe(32);
  }
  await page.screenshot({
    path: "../../.local/v2/cuesheet-library/bundles.png",
    animations: "disabled",
  });
  const search = library.getByRole("textbox", {
    name: "묶음 검색",
    exact: true,
  });
  await search.fill("없는 묶음");
  await expect(library.getByRole("status")).toContainText(
    "검색 결과가 없습니다",
  );
  await library.getByRole("button", { name: "검색 초기화" }).click();
  await expect(search).toBeFocused();
  await expect(library.locator("article")).toHaveCount(1);
  state.failBundles = true;
  await library.getByRole("button", { name: "게시본 새로고침" }).click();
  await expect(library.getByRole("alert")).toBeVisible();
  state.failBundles = false;
  await library.getByRole("button", { name: "다시 시도", exact: true }).click();
  await expect(library.locator("article")).toHaveCount(1);
  await expect(library.getByRole("alert")).toHaveCount(0);
  await library.getByRole("button", { name: "묶음 담기", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "큐시트에 묶음 담기",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  state.emptyBundles = true;
  await library.getByRole("button", { name: "게시본 새로고침" }).click();
  await expect(library.getByRole("status")).toContainText(
    "저장한 묶음이 없습니다",
  );
  await expect(page.getByRole("textbox", { name: "미저장 문구" })).toHaveValue(
    "편집 중인 방송 문구",
  );
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

for (const layout of [
  {
    width: 1280,
    height: 720,
    panel: "Home",
    mode: "light",
    scale: "1.15",
    name: "narrow",
  },
  {
    width: 1440,
    height: 900,
    panel: "",
    mode: "light",
    scale: "1.15",
    name: "after",
  },
  {
    width: 1440,
    height: 900,
    panel: "",
    mode: "dark",
    scale: "1.25",
    name: "dark",
  },
  {
    width: 1920,
    height: 1080,
    panel: "End",
    mode: "light",
    scale: "1.15",
    name: "wide",
  },
]) {
  test(`패널 정렬·목록 스크롤·페이지 접근: ${layout.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    const { library, errors } = await openLibrary(page);
    await page.evaluate(({ mode, scale }) => {
      document.documentElement.classList.toggle("dark", mode === "dark");
      document.documentElement.style.setProperty("--ui-font-scale", scale);
    }, layout);
    if (layout.panel)
      await page
        .getByRole("separator", { name: "라이브러리 너비" })
        .press(layout.panel);
    const boxes = await library.evaluate((el) => {
      const list = el.querySelector<HTMLElement>(".cue-work-library-items");
      const controls = Array.from(
        el.querySelectorAll<HTMLElement>(
          ".cue-library-controls select, .cue-library-search-row > button, .cue-library-search-row .search-field",
        ),
      );
      const panel = el.getBoundingClientRect();
      const pages = el.querySelector("nav")?.getBoundingClientRect();
      return {
        fits: el.scrollWidth <= el.clientWidth + 1,
        listFits: !!list && list.scrollWidth <= list.clientWidth + 1,
        listHeight: list?.clientHeight ?? 0,
        controls: controls.map((control) => {
          const box = control.getBoundingClientRect();
          return {
            height: box.height,
            fits: box.x >= panel.x && box.right <= panel.right,
          };
        }),
        actions: Array.from(
          el.querySelectorAll<HTMLElement>(
            ".cue-library-card-action button, [role='tab']",
          ),
        ).map((button) => {
          const box = button.getBoundingClientRect();
          return {
            label: button.getAttribute("aria-label") ?? button.textContent,
            width: button.clientWidth,
            scrollWidth: button.scrollWidth,
            fits:
              button.scrollWidth <= button.clientWidth + 1 &&
              box.x >= panel.x &&
              box.right <= panel.right,
          };
        }),
        pagesVisible:
          !!pages && pages.bottom <= innerHeight && pages.top >= panel.top,
      };
    });
    expect(boxes.fits, JSON.stringify(boxes)).toBe(true);
    expect(boxes.listFits).toBe(true);
    expect(boxes.listHeight).toBeGreaterThan(100);
    expect(boxes.pagesVisible).toBe(true);
    for (const action of boxes.actions)
      expect(action.fits, JSON.stringify(action)).toBe(true);
    for (const control of boxes.controls) {
      expect(control.height).toBe(32);
      expect(control.fits).toBe(true);
    }
    await page.screenshot({
      path: `../../.local/v2/cuesheet-library/${layout.name}.png`,
      animations: "disabled",
    });
    expect(errors).toEqual([]);
  });
}
