import { expect, type Page, test } from "@playwright/test";

async function setup(page: Page, query = "") {
  const requests: string[] = [];
  const cues = Array.from({ length: 25 }, (_, i) => ({
    schemaVersion: 1,
    workspaceId: "preparation-space",
    id: `cue-${String(i).padStart(2, "0")}`,
    revision: 1,
    title: `큐시트 ${String(i).padStart(2, "0")}`,
    programId: null,
    airDate: null,
  }));
  await page.route("**/preparation-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const cue = cues.find((c) =>
      path.endsWith(`/cuesheets/${c.id}/preparation`),
    );
    if (cue)
      return route.fulfill({
        json: {
          workspaceId: cue.workspaceId,
          actorId: "preparation-editor",
          stamp: "a".repeat(64),
          canUseAssets: false,
          cue,
          items: [],
          tasks: [],
        },
      });
    if (path.endsWith("/cuesheets"))
      return route.fulfill({ json: { items: cues, nextCursor: null } });
    throw Error(`Unexpected fixture request: ${path}`);
  });
  await page.route("**/cuesheets/?*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/cuesheet-preparation.tsx"></script></body></html>',
        })
      : route.fallback(),
  );
  await page.goto(`/cuesheets/?fixture=preparation${query}`);
  return {
    requests,
    preparations: () => requests.filter((p) => p.endsWith("/preparation")),
  };
}

test("only mounted page rows are prepared, page changes abort their own work, and status sorting covers the matching set", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const f = await setup(page);
  const table = page.getByRole("table", { name: "큐시트 목록" });
  await expect(table.getByText("그래픽 없음", { exact: true })).toHaveCount(10);
  expect(f.preparations()).toHaveLength(20); // initial receipt + final stamp verification per visible cue
  expect(new Set(f.preparations().map((p) => p.split("/").at(-2))).size).toBe(
    10,
  );
  await page
    .getByRole("button", { name: "큐시트 다음 페이지", exact: true })
    .click();
  await expect(
    table.getByRole("link", { name: "큐시트 10", exact: true }),
  ).toBeVisible();
  await expect(table.getByText("그래픽 없음", { exact: true })).toHaveCount(10);
  expect(f.preparations()).toHaveLength(40);
  const old = await page.evaluate(() =>
    window.preparationHarness.requests.filter((r) =>
      /cue-0\d\/preparation$/.test(r.id),
    ),
  );
  expect(old.every((r) => r.aborted)).toBe(true);
  await page
    .getByRole("button", { name: "그래픽 준비 정렬", exact: true })
    .click();
  await expect
    .poll(() => new Set(f.preparations().map((p) => p.split("/").at(-2))).size)
    .toBe(25);
  await expect(table.getByText("그래픽 없음", { exact: true })).toHaveCount(10);
  await page.getByRole("button", { name: "큐시트 정렬", exact: true }).click();
  await expect(
    table.getByRole("link", { name: "큐시트 00", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "큐시트 다음 페이지", exact: true })
    .click();
  await expect(
    table.getByRole("link", { name: "큐시트 10", exact: true }),
  ).toBeVisible();
  await expect(table.getByText("그래픽 없음", { exact: true })).toHaveCount(10);
  await page.getByLabel("큐시트 검색", { exact: true }).fill("24");
  await expect(
    table.getByRole("link", { name: "큐시트 24", exact: true }),
  ).toBeVisible();
  await expect(table.getByText("그래픽 없음", { exact: true })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("an equivalent draft object does not restart preparation; changed drafts and authority still invalidate it", async ({
  page,
}) => {
  const f = await setup(page, "&probe=1");
  await expect(page.locator("output")).toHaveText("그래픽 없음 · 0");
  expect(f.preparations()).toHaveLength(2);
  await page
    .getByRole("button", { name: "동일 문서 다시 렌더 0", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "동일 문서 다시 렌더 1", exact: true }),
  ).toBeVisible();
  expect(f.preparations()).toHaveLength(2);
  await page.getByRole("button", { name: "문서 수정", exact: true }).click();
  await expect(page.locator("output")).toHaveText("최신 저장본 확인 필요 · 0");
  expect(f.preparations()).toHaveLength(3);
  await page.getByRole("button", { name: "권한 회수", exact: true }).click();
  await expect(page.locator("output")).toHaveCount(0);
});
