import { type APIRequestContext, expect, test } from "@playwright/test";

async function expectCompiled(request: APIRequestContext, path: string) {
  const module = await request.get(path);
  expect(module.ok()).toBe(true);
  const runtimeImport = (await module.text()).match(
    /\bimport\s+[^;\n]+from\s+["'][^"']*react(?:\/|_)compiler-runtime[^"']*["']/,
  )?.[0];
  expect(runtimeImport).toBeDefined();
  await test.info().attach("compiler-runtime-import", {
    body: runtimeImport ?? "",
    contentType: "text/plain",
  });
}

test("compiled cue order updates selection, immutable titles and locale", async ({
  page,
  request,
}) => {
  await expectCompiled(
    request,
    "/src/connected/cuesheet/CuesheetStructure.tsx",
  );
  await page.goto("/tests/fixtures/react-compiler-pilot.html?view=structure");
  const orders = page.locator(".connected-cue-order");
  await expect(orders).toHaveCount(2);
  await expect(orders.first().locator("li")).toHaveText([
    "섹션 뉴스 섹션",
    "그래픽 부모 그래픽",
    "하위 1층 하위 그래픽",
    "그래픽 다른 그래픽",
  ]);
  await expect(orders.last().locator("li")).toHaveText([
    "섹션 뉴스 섹션",
    "그래픽 다른 그래픽",
    "그래픽 부모 그래픽",
    "하위 1층 하위 그래픽",
  ]);
  await expect(orders.first().locator('li[data-selected="true"]')).toHaveText(
    "그래픽 부모 그래픽",
  );
  await page.getByRole("button", { name: "Select other" }).click();
  await expect(orders.first().locator('li[data-selected="true"]')).toHaveText(
    "그래픽 다른 그래픽",
  );
  await page.getByRole("button", { name: "Update title" }).click();
  await expect(orders.first()).toContainText("수정된 하위 그래픽");
  await expect(orders.last()).toContainText("수정된 하위 그래픽");
  await page.getByRole("button", { name: "Switch to English" }).click();
  await expect(orders.first().locator("li").first()).toHaveText(
    "Section 뉴스 섹션",
  );
  await expect(orders.first()).toContainText(
    "Lower 1 layer 수정된 하위 그래픽",
  );
});

test("compiled playout history preserves filtering, locale, refresh and empty updates", async ({
  page,
  request,
}) => {
  await expectCompiled(request, "/src/features/playout/PlayoutActivity.tsx");
  await page.goto("/tests/fixtures/react-compiler-pilot.html");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("검토 담당자");
  await expect(rows.last()).toContainText("제목 입력");
  const search = page.getByRole("textbox", { name: "송출 작업 기록 검색" });
  await search.fill("부모 그래픽");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("프로젝트 문구 수정");
  await search.fill("");
  await expect(rows).toHaveCount(2);
  await page
    .getByRole("button", { name: "송출 작업 기록 새로고침", exact: true })
    .click();
  await expect(page.getByRole("status", { name: "refresh count" })).toHaveText(
    "1",
  );
  await page.getByRole("button", { name: "Switch to English" }).click();
  await expect(
    page.getByRole("region", { name: "Playout activity", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Search playout operation records" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear history" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveText("There are no items to display.");
  await expect(page.locator(".collection-pagination")).toHaveCount(0);
});
