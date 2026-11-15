import { expect, type Page, test } from "@playwright/test";

async function fixture(page: Page, query = "") {
  const writes: Array<{ path: string; body: unknown }> = [],
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/preferences-api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      writes.push({ path, body: request.postDataJSON() });
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict" } },
      });
    }
    if (path.includes("/ai/"))
      return route.fulfill({
        json: {
          enabled: true,
          defaultModelId: "workspace-model",
          models: [
            {
              id: "workspace-model",
              label: "공간 기본 모델",
              configured: true,
            },
            { id: "personal-model", label: "개인 선택 모델", configured: true },
            {
              id: "unavailable-model",
              label: "미연결 모델",
              configured: false,
            },
          ],
        },
      });
    if (path.endsWith("/cuesheets"))
      return route.fulfill({
        json: {
          items: [
            {
              id: "fixture-cue",
              title: "검증 큐시트",
              revision: 1,
              programId: "fixture-program",
            },
          ],
          nextCursor: null,
        },
      });
    if (path.endsWith("/playout-projects"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    throw Error(`Unexpected preferences request ${path}`);
  });
  await page.route("**/work-preferences-fixture/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/work-preferences.tsx"></script></body></html>',
    }),
  );
  await page.goto(`/work-preferences-fixture/${query}`);
  await expect(
    page.getByRole("navigation", { name: "개인설정 분류" }),
  ).toBeVisible();
  return { writes, errors };
}
test("project creation can reload a conflicting cuesheet without losing the entered title", async ({
  page,
}) => {
  const state = await fixture(page);
  await page
    .getByRole("button", { name: "프로젝트 생성 검사", exact: true })
    .click();
  await page.getByRole("button", { name: "새 프로젝트", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "큐시트에서 프로젝트 만들기",
  });
  await dialog
    .getByLabel("프로젝트명", { exact: true })
    .fill("다시 준비할 방송");
  await dialog
    .getByLabel("프로젝트 원본 큐시트", { exact: true })
    .selectOption("fixture-cue");
  await dialog
    .getByLabel("프로젝트 송출매체", { exact: true })
    .selectOption("2TV");
  const create = dialog.getByRole("button", {
    name: "프로젝트 만들기",
    exact: true,
  });
  await create.click();
  await expect(dialog.getByRole("alert")).toContainText("최신본");
  await page.route("**/preferences-api/cuesheets?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "fixture-cue",
            title: "검증 큐시트",
            revision: 2,
            programId: "fixture-program",
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await dialog
    .getByRole("button", { name: "큐시트 다시 확인", exact: true })
    .click();
  await expect(dialog).toContainText("r2을 고정합니다.");
  await expect(dialog.getByLabel("프로젝트명", { exact: true })).toHaveValue(
    "다시 준비할 방송",
  );
  await expect(
    dialog.getByLabel("프로젝트 송출매체", { exact: true }),
  ).toHaveValue("2TV");
  await expect(
    dialog.getByLabel("프로젝트 원본 큐시트", { exact: true }),
  ).toHaveValue("fixture-cue");
  await create.click();
  await expect.poll(() => state.writes.length).toBe(2);
  expect(state.writes[0]?.body).toMatchObject({
    cuesheet: { expectedRevision: 1 },
  });
  expect(state.writes[1]?.body).toMatchObject({
    title: "다시 준비할 방송",
    outlet: "2TV",
    cuesheet: { expectedRevision: 2 },
  });
  expect(state.errors).toEqual([]);
});

test("pending and uncertain creation block a new project and retry the original request", async ({
  page,
}) => {
  await fixture(page);
  const requests: Array<{ key: string; body: unknown }> = [];
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/preferences-api/playout-projects", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    requests.push({
      key: route.request().headers()["idempotency-key"] ?? "",
      body: route.request().postDataJSON(),
    });
    if (requests.length === 1) await held;
    await route.abort("failed");
  });
  await page
    .getByRole("button", { name: "프로젝트 생성 검사", exact: true })
    .click();
  const opener = page.getByRole("button", {
    name: "새 프로젝트",
    exact: true,
    includeHidden: true,
  });
  await opener.click();
  const dialog = page.getByRole("dialog", {
    name: "큐시트에서 프로젝트 만들기",
  });
  await dialog
    .getByLabel("프로젝트명", { exact: true })
    .fill("결과 확인 중인 방송");
  await dialog
    .getByLabel("프로젝트 원본 큐시트", { exact: true })
    .selectOption("fixture-cue");
  const create = dialog.getByRole("button", {
    name: "프로젝트 만들기",
    exact: true,
  });
  try {
    await create.click();
    await expect.poll(() => requests.length).toBe(1);
    await expect(create).toBeDisabled();
    await expect(opener).toBeDisabled();
    await expect(
      dialog.getByLabel("프로젝트명", { exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    release?.();
  }
  await expect(
    dialog.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  await expect(create).toBeDisabled();
  await expect(opener).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "큐시트 다시 확인", exact: true }),
  ).toHaveCount(0);
  await create.evaluate((button) => (button as HTMLButtonElement).click());
  expect(requests).toHaveLength(1);
  await dialog
    .getByRole("button", { name: "동일 요청 재시도", exact: true })
    .click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[0]?.key).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
});
