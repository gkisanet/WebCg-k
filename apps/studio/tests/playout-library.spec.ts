import { expect, type Page, test } from "@playwright/test";
import {
  buildPlayoutProjectSourceReview,
  deletePlayoutBlocks,
  type HtmlPublicationSummary,
  insertPlayoutUrgentEntry,
  isCuesheetHtml,
  type PlayoutUrgentPreviewRequest,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

async function openLibrary(
  page: Page,
  programId: string | null = "program-a",
  canEdit = true,
) {
  const { project, publication, block } = htmlTransitionFixture();
  let savedProject = project;
  project.programId = programId;
  const sequence = project.sequences[0];
  if (!sequence) throw Error("Missing library fixture sequence");
  const review = buildPlayoutProjectSourceReview(
    project,
    {
      workspaceId: project.workspaceId,
      cuesheetId: project.source.cuesheetId,
      revision: project.source.revision,
      items: project.source.items,
    },
    sequence.id,
  );
  const { document, ...metadata } = publication;
  const items: HtmlPublicationSummary[] = Array.from(
    { length: 15 },
    (_, i) => ({
      ...metadata,
      id: i === 0 ? publication.id : `library-${i}`,
      title:
        i === 0
          ? "모션 검증"
          : `경기 스코어보드 ${i} · 방송 그래픽 이름이 긴 게시본`,
      programId: i % 3 === 0 ? null : i % 3 === 1 ? "program-a" : "program-b",
      width: 1920,
      height: 1080,
      fieldCount: document.fields.length,
      stepCount: document.steps.length,
    }),
  );
  const errors: string[] = [];
  const writes: string[] = [];
  const searches: URLSearchParams[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(
    (value) => {
      window.playoutWorkspaceFixture = value;
    },
    { project, canEdit, eligible: true },
  );
  await page.route("**/workspace-api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path.endsWith("/presence"))
      return route.fulfill({
        json: { serverNowMs: Date.now(), participants: [] },
      });
    if (request.method() !== "GET") {
      writes.push(path);
      if (path.endsWith("/commands")) {
        const body = request.postDataJSON();
        expect(body.expectedRevision).toBe(savedProject.revision);
        expect(body.edit.kind).toBe("blocks.delete");
        savedProject = {
          ...savedProject,
          revision: savedProject.revision + 1,
          sequences: savedProject.sequences.map((sequence) =>
            sequence.id === body.edit.sequenceId
              ? deletePlayoutBlocks(sequence, body.edit.blockIds)
              : sequence,
          ),
        };
        return route.fulfill({ json: { project: savedProject } });
      }
      if (path.endsWith("/urgent-preview") || path.endsWith("/urgent-add")) {
        const body = request.postDataJSON() as PlayoutUrgentPreviewRequest;
        if (
          body.source.kind !== "html-publication" ||
          !isCuesheetHtml(block.usage)
        )
          throw Error("Expected HTML card request");
        const publicationId = body.source.definitionRef.id;
        const summary = items.find((item) => item.id === publicationId);
        if (!summary) throw Error("Missing library publication");
        const material = {
          usage: {
            ...block.usage,
            ref: body.source.definitionRef,
            title: summary.title,
          },
          steps: block.steps,
          sourceItemId: null,
          sourceItemRevision: null,
          sourceSectionId: null,
          sourceOrigin: {
            kind: "publication" as const,
            workspaceId: project.workspaceId,
            definitionRef: body.source.definitionRef,
          },
        };
        let serial = 0;
        const result = insertPlayoutUrgentEntry(
          savedProject,
          { ...body, material },
          () => `loaded-${++serial}`,
        );
        if (path.endsWith("/urgent-preview"))
          return route.fulfill({
            json: {
              expectedRevision: body.expectedRevision,
              sequenceId: body.sequenceId,
              title: summary.title,
              usage: material.usage,
              steps: material.steps,
              sourceOrigin: material.sourceOrigin,
              proposal: result.proposal,
              reviewToken: "a".repeat(64),
            },
          });
        savedProject = result.project;
        return route.fulfill({ json: { project: savedProject } });
      }
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable" } },
      });
    }
    let value: unknown;
    if (path.includes("/thumbnails/"))
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found" } },
      });
    if (path.endsWith("/playout-observations"))
      value = {
        workspaceId: project.workspaceId,
        outlet: project.outlet,
        serverNowMs: Date.now(),
        items: [],
        nextCursor: null,
      };
    else if (path.endsWith("/source-review"))
      value = {
        review,
        token: "a".repeat(64),
        output: {
          blockIds: [],
          confirmed: false,
          serverNowMs: Date.now(),
          lastConfirmedAtMs: null,
        },
      };
    else if (path.endsWith("/sessions"))
      value = { sessions: [], serverNowMs: Date.now() };
    else if (path.endsWith("/controllers")) value = { controllers: [] };
    else if (path.includes("/html-publications/")) {
      const id = decodeURIComponent(path.split("/")[3] ?? "");
      value = {
        ...publication,
        id,
        title: items.find((item) => item.id === id)?.title ?? publication.title,
      };
    } else if (path.endsWith(`/${project.id}`))
      value = {
        project: savedProject,
        currentSourceRevision: project.source.revision,
      };
    else if (path.endsWith("/html-publications")) {
      searches.push(url.searchParams);
      const scope = url.searchParams.get("programScope");
      const query = url.searchParams.get("q") ?? "";
      const filtered = items.filter(
        (item) =>
          item.title.includes(query) &&
          (scope === "all" ||
            item.programId === null ||
            (scope === "program" && item.programId === programId)),
      );
      const start = Number(url.searchParams.get("after") ?? 0);
      value = {
        items: filtered.slice(start, start + 12),
        nextCursor: filtered.length > start + 12 ? String(start + 12) : null,
      };
    } else if (
      ["/history", "/whiteboards", "/publications", "/html-card-states"].some(
        (suffix) => path.endsWith(suffix),
      )
    )
      value = { items: [], nextCursor: null };
    else throw Error(`Unexpected library request: ${request.method()} ${path}`);
    return route.fulfill({ json: value });
  });
  await page.route("**/playout-workspace-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-workspace.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-workspace-fixture/");
  await expect(page.locator(".playout-timeline")).toBeVisible();
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "HTML 제어", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const library = page.locator(".html-cards-library");
  await expect(library.getByRole("article").first()).toBeVisible();
  return { library, errors, searches, writes, project: () => savedProject };
}

test("removing a timeline card only hides the panel entry, survives reload and can be restored from the library", async ({
  page,
}) => {
  const state = await openLibrary(page);
  const original = structuredClone(state.project());
  await expect(page.locator("button.playout-save-state")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^송출 작업 기록 열기/ }),
  ).toHaveCount(1);
  const cards = page.locator(".html-graphic-card");
  await cards.getByRole("button", { name: /패널에서 제거$/ }).click();
  await expect(cards).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".html-cards-library")).toBeVisible();
  await expect(cards).toHaveCount(0);
  await page
    .getByRole("button", { name: "모션 검증 불러오기", exact: true })
    .click();
  await expect(cards).toHaveCount(1);
  expect(state.project()).toEqual(original);
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("removing a loaded manual card persists, preserves its publication and allows loading it again", async ({
  page,
}) => {
  const state = await openLibrary(page);
  const item = state.library
    .getByRole("article")
    .filter({ hasText: "경기 스코어보드 1 ·" });
  await item.getByRole("button", { name: /불러오기$/ }).click();
  const manual = page.locator('.html-graphic-card[data-html-card="loaded-1"]');
  await expect(manual).toBeVisible();
  await manual.getByRole("button", { name: /접기$/ }).click();
  await manual.getByRole("button", { name: /패널에서 제거$/ }).click();
  await expect(manual).toHaveCount(0);
  expect(state.project().sequences[0]?.blocks).toHaveLength(1);
  await page.reload();
  await expect(manual).toHaveCount(0);
  await expect(item.getByRole("button", { name: /불러오기$/ })).toBeEnabled();
  await item.getByRole("button", { name: /불러오기$/ }).click();
  await expect(manual).toBeVisible();
  expect(state.writes.map((path) => path.split("/").at(-1))).toEqual([
    "urgent-preview",
    "urgent-add",
    "commands",
    "urgent-preview",
    "urgent-add",
  ]);
  expect(state.errors).toEqual([]);
});

test("search, scope and pagination agree; empty search restores focus on reset", async ({
  page,
}) => {
  const { library, searches, writes, errors } = await openLibrary(page);
  const scope = library.getByRole("combobox", { name: "HTML 프로그램 범위" });
  const search = library.getByRole("textbox", { name: "HTML 그래픽 검색" });
  await expect(scope).toHaveValue("program");
  await expect(library.getByRole("article")).toHaveCount(10);
  await scope.selectOption("all");
  await expect(library.locator("header p")).toHaveText(
    "모든 프로그램 · 게시본",
  );
  await expect(library.getByRole("article")).toHaveCount(12);
  await library.getByRole("button", { name: "다음", exact: true }).click();
  await expect(library.getByRole("article")).toHaveCount(3);
  await expect(library.getByText("2쪽", { exact: true })).toBeVisible();
  await search.fill("없는 방송 그래픽");
  await search.press("Enter");
  await expect(
    library.getByText("검색 결과가 없습니다.", { exact: true }),
  ).toBeVisible();
  await expect(library.getByText("1쪽", { exact: true })).toBeVisible();
  expect(searches.at(-1)?.get("q")).toBe("없는 방송 그래픽");
  expect(searches.at(-1)?.has("after")).toBe(false);
  await library
    .getByRole("button", { name: "검색 초기화", exact: true })
    .click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(library.getByRole("article")).toHaveCount(12);
  await scope.selectOption("common");
  await expect(library.locator("header p")).toHaveText("공용 HTML · 게시본");
  await expect(library.getByRole("article")).toHaveCount(5);
  await search.fill("모션");
  await library.getByRole("button", { name: "검색", exact: true }).click();
  await expect(library.getByRole("article")).toHaveCount(1);
  await library.getByRole("button", { name: "검색어 지우기" }).click();
  await expect(library.getByRole("article")).toHaveCount(5);
  await expect(search).toBeFocused();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("loaded publications focus the existing card without adding or sending output", async ({
  page,
}) => {
  const { library, writes, errors } = await openLibrary(page);
  const loaded = library.getByRole("article").filter({ hasText: "모션 검증" });
  await expect(loaded.getByText("불러옴", { exact: true })).toBeVisible();
  const card = page.locator(".html-graphic-card").first();
  await loaded.getByRole("button", { name: "모션 검증 카드로 이동" }).click();
  await expect(card).toBeFocused();
  await expect(page.locator(".html-graphic-card")).toHaveCount(1);
  await page
    .getByRole("button", { name: "그래픽 라이브러리", exact: true })
    .click();
  await expect(library).toBeHidden();
  await page
    .getByRole("button", { name: "그래픽 라이브러리", exact: true })
    .click();
  await expect(loaded).toBeVisible();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("loading a publication adds one manual card and then offers navigation to it", async ({
  page,
}) => {
  const { library, writes, errors } = await openLibrary(page);
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/urgent-add", async (route) => {
    await pending;
    await route.fallback();
  });
  const saving = page.waitForRequest("**/urgent-add");
  const item = library
    .getByRole("article")
    .filter({ hasText: "경기 스코어보드 1 ·" });
  await item.getByRole("button", { name: /불러오기$/ }).click();
  await saving;
  await expect(
    item.getByRole("button", { name: /불러오는 중/ }),
  ).toBeDisabled();
  finish();
  await expect(page.locator(".html-graphic-card")).toHaveCount(2);
  await expect(
    item.getByRole("button", { name: /카드로 이동$/ }),
  ).toBeEnabled();
  await expect(item.getByText("불러옴", { exact: true })).toBeVisible();
  await item.getByRole("button", { name: /카드로 이동$/ }).click();
  await expect(
    page.locator('.html-graphic-card[data-html-card="loaded-1"]'),
  ).toBeFocused();
  expect(writes.map((path) => path.split("/").at(-1))).toEqual([
    "urgent-preview",
    "urgent-add",
  ]);
  expect(errors).toEqual([]);
});

test("read-only users can search and focus existing cards while loading stays unavailable", async ({
  page,
}) => {
  const { library, writes, errors } = await openLibrary(
    page,
    "program-a",
    false,
  );
  await expect(
    library.getByText("그래픽을 불러올 권한이 없습니다."),
  ).toBeVisible();
  await expect(
    library.getByRole("button", { name: /불러오기$/ }).first(),
  ).toBeDisabled();
  await expect(
    library.getByRole("textbox", { name: "HTML 그래픽 검색" }),
  ).toBeEnabled();
  await library.getByRole("button", { name: "모션 검증 카드로 이동" }).click();
  await expect(page.locator(".html-graphic-card").first()).toBeFocused();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("a narrow dock keeps search, results and card actions reachable", async ({
  page,
}) => {
  const { library, writes, errors } = await openLibrary(page);
  await page.getByRole("button", { name: "HTML 제어 패널 메뉴" }).click();
  await page
    .getByRole("menuitem", { name: "오른쪽 위로 이동", exact: true })
    .click();
  await expect(
    library.getByRole("textbox", { name: "HTML 그래픽 검색" }),
  ).toBeVisible();
  await library.getByRole("button", { name: "모션 검증 카드로 이동" }).click();
  await expect(page.locator(".html-graphic-card").first()).toBeFocused();
  expect(
    await library.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/playout-library/after-narrow.png",
  });
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("list failures preserve search and scope for explicit retry", async ({
  page,
}) => {
  const { library, errors } = await openLibrary(page, null);
  const search = library.getByRole("textbox", { name: "HTML 그래픽 검색" });
  await expect(library.getByRole("combobox")).toHaveValue("common");
  await library.getByRole("combobox").selectOption("all");
  await search.fill("스코어보드");
  await search.press("Enter");
  await expect(library.getByRole("article")).toHaveCount(12);
  const endpoint = "**/workspace-api/html-publications?**";
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 503, json: { error: { code: "unavailable" } } }),
  );
  await library.getByRole("button", { name: "게시본 새로고침" }).click();
  await expect(library.getByRole("alert")).toBeVisible();
  await expect(search).toHaveValue("스코어보드");
  await expect(library.getByRole("combobox")).toHaveValue("all");
  await page.unroute(endpoint);
  await library.getByRole("button", { name: "목록 다시 확인" }).click();
  await expect(library.getByRole("article")).toHaveCount(12);
  expect(errors).toEqual([]);
});

test("loading identifies the publication and failure restores the load action", async ({
  page,
}) => {
  const { library, writes, errors } = await openLibrary(page);
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const previews: unknown[] = [];
  await page.route("**/urgent-preview", async (route) => {
    previews.push(route.request().postDataJSON());
    await pending;
    await route.fulfill({
      status: 409,
      json: { error: { code: "playout_urgent_review_stale" } },
    });
  });
  const item = library
    .getByRole("article")
    .filter({ hasText: "경기 스코어보드 1 ·" });
  await item.getByRole("button", { name: /불러오기$/ }).click();
  await expect(
    item.getByRole("button", { name: /불러오는 중/ }),
  ).toBeDisabled();
  expect(previews).toHaveLength(1);
  expect(previews[0]).toMatchObject({
    source: {
      kind: "html-publication",
      definitionRef: { id: "library-1", revision: 1 },
    },
    placement: { schedulingMode: "manual" },
  });
  finish();
  await expect(item.getByRole("button", { name: /불러오기$/ })).toBeEnabled();
  await expect(page.locator(".html-cards-toolbar [role=status]")).toBeVisible();
  await expect(page.locator(".html-graphic-card")).toHaveCount(1);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("desktop controls stay aligned and visible while results scroll", async ({
  page,
}) => {
  const { library, errors } = await openLibrary(page);
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const row = library.locator(".urgent-library-search-row");
    await expect(row).toBeVisible();
    const searchBox = await row.locator(".search-field").boundingBox();
    const buttonBox = await row
      .getByRole("button", { name: "검색", exact: true })
      .boundingBox();
    const selectBox = await library.getByRole("combobox").boundingBox();
    expect(searchBox).not.toBeNull();
    expect(buttonBox?.height).toBe(searchBox?.height);
    expect(selectBox?.height).toBe(searchBox?.height);
    expect(buttonBox?.y).toBe(searchBox?.y);
    const results = library.locator(".urgent-library-results");
    await results.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    expect((await row.locator(".search-field").boundingBox())?.y).toBe(
      searchBox?.y,
    );
    await expect(library.getByRole("navigation")).toBeInViewport();
    expect(
      await library.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(
      await results.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await results.evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.screenshot({
      path: `../../.local/v2/playout-library/after-${width}.png`,
    });
  }
  expect(errors).toEqual([]);
});

test("a short desktop still exposes search, load actions and pagination", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { library, errors } = await openLibrary(page);
  const result = library.getByRole("article").first();
  await result.scrollIntoViewIfNeeded();
  await expect(result).toBeInViewport({ ratio: 0.99 });
  await library.getByRole("navigation").scrollIntoViewIfNeeded();
  await expect(library.getByRole("navigation")).toBeInViewport();
  await library.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(
    library.getByRole("textbox", { name: "HTML 그래픽 검색" }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/playout-library/after-1280-720.png",
  });
  expect(errors).toEqual([]);
});

test("the shared library also aligns search and scope in the urgent-add dialog", async ({
  page,
}) => {
  const { errors, writes } = await openLibrary(page);
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "송출", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "그래픽 긴급 추가", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "긴급 그래픽 추가",
    exact: true,
  });
  await dialog
    .getByRole("combobox", { name: "그래픽 형식", exact: true })
    .selectOption("html");
  const library = dialog.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await library
    .getByRole("textbox", { name: "긴급 추가 그래픽 검색" })
    .fill("모션");
  await library.getByRole("button", { name: "검색", exact: true }).click();
  await expect(library.getByRole("article")).toHaveCount(1);
  await expect(
    library.getByRole("button", { name: "모션 검증 긴급 추가 미리보기" }),
  ).toBeEnabled();
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/playout-library/after-dialog.png",
  });
  await dialog.press("Escape");
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
