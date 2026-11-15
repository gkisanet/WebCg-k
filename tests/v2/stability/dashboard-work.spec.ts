import { expect, test } from "@playwright/test";
import { designTaskSummarySchema } from "@webcg/contracts";
import { actor, workspace } from "./fixtures";

test("내 작업은 전체 자료에서 유형을 필터하고 한 줄 정렬·상세 복귀·빈 목록을 유지한다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const cues = Array.from({ length: 8 }, (_, index) => ({
    id: `work-cue-${index}`,
    title: `방송 큐시트 ${index} ${"긴 제목 ".repeat(8)}`,
    revision: 1,
    airDate: "2099-10-19",
    airTime: "18:30",
    programId: "work-program",
    assigneeActorId: actor,
    itemCount: 0,
    updatedAt: "2026-10-19T00:00:00Z",
  }));
  const tasks = Array.from({ length: 3 }, (_, index) =>
    designTaskSummarySchema.parse({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      cuesheetId: `request-cue-${index}`,
      sectionId: null,
      entryId: null,
      title: `디자인 요청 ${index}`,
      body: "요청 본문은 상세에서 확인합니다.",
      author: { id: "requester", label: "박서윤 PD" },
      assignee: { id: actor, label: "디자이너" },
      due: index === 0 ? "2099-10-19T06:00:00Z" : null,
      status: "requested",
      revision: 1,
      createdAt: "2026-10-19T00:00:00Z",
      updatedAt: "2026-10-19T00:00:00Z",
      sequence: String(index + 1),
      cuesheetTitle: "저녁 뉴스",
      targetMissing: false,
      read: true,
      canStart: true,
      canComment: true,
      canCancel: false,
      canReview: false,
    }),
  );
  let empty = false;
  await page.route("**/api/v2/**", async (route) => {
    const url = new URL(route.request().url());
    let body: unknown = { items: [], nextCursor: null };
    if (url.pathname === "/api/v2/session")
      body = {
        actorId: actor,
        workspaces: [
          {
            id: workspace,
            name: "대시보드 검증 공간",
            jobRole: "producer",
            capabilities: [
              "draft.read",
              "draft.edit",
              "cuesheet.edit",
              "playout.edit",
              "asset.use",
            ],
          },
        ],
        nextCursor: null,
      };
    else if (url.pathname.endsWith("/communication/tasks"))
      body = {
        workspaceId: workspace,
        actorId: actor,
        items: empty ? [] : tasks,
        nextCursor: null,
        canDesign: true,
      };
    else if (url.pathname.endsWith("/communication/news/summary"))
      body = {
        workspaceId: workspace,
        actorId: actor,
        items: [],
        nextCursor: null,
      };
    else if (url.pathname.endsWith("/communication/unread"))
      body = { unread: 0, designUnread: 0, sourceUnread: 0 };
    else if (url.pathname.endsWith("/programs"))
      body = {
        items: [{ id: "work-program", title: "저녁 뉴스" }],
        nextCursor: null,
      };
    else if (url.pathname.endsWith("/cuesheets"))
      body = { items: empty ? [] : cues, nextCursor: null };
    else if (/\/cuesheets\/work-cue-\d+\/preparation$/.test(url.pathname)) {
      const cue = cues.find((cue) =>
        url.pathname.endsWith(`/${cue.id}/preparation`),
      );
      body = {
        workspaceId: workspace,
        actorId: actor,
        cue: { ...cue, schemaVersion: 1, workspaceId: workspace },
        items: [],
        stamp: "a".repeat(64),
        canUseAssets: true,
        tasks: [],
      };
    } else if (url.pathname.endsWith("/playout-observations"))
      body = {
        workspaceId: workspace,
        outlet: url.searchParams.get("outlet"),
        serverNowMs: Date.now(),
        items: [],
        nextCursor: null,
      };
    await route.fulfill({ json: body });
  });
  await page.goto(`/dashboard/?workspace=${workspace}`);
  await page.waitForFunction(() => !!window.stabilityHarness);
  await page.evaluate(() => window.stabilityHarness.emit());
  const work = page.getByRole("region", { name: "내 작업", exact: true });
  const rows = work.locator(".home-work-row");
  await expect(rows).toHaveCount(6);
  await expect(work.getByRole("button", { name: /전체.*11/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(rows.first()).toContainText("요청 박서윤 PD");
  await expect(rows.first()).toContainText("마감");
  await expect(rows.nth(1)).toContainText("일정 미정");
  await expect(work.getByRole("alert")).toHaveCount(0);
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const layout = await rows.evaluateAll((rows) =>
      rows.map((row) => {
        const bounds = row.getBoundingClientRect();
        const children = Array.from(row.children).map((node) =>
          node.getBoundingClientRect(),
        );
        return {
          height: bounds.height,
          centers: children.map((r) => r.top + r.height / 2),
          inside: children.every(
            (r) => r.left >= bounds.left - 1 && r.right <= bounds.right + 1,
          ),
        };
      }),
    );
    expect(
      layout.every(
        (r) =>
          r.height <= 60 &&
          r.inside &&
          Math.max(...r.centers) - Math.min(...r.centers) < 2,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/v2/dashboard-structured/work-${width}.png`,
      fullPage: true,
    });
  }
  const cueFilter = work.getByRole("button", { name: /큐시트.*8/ });
  await cueFilter.focus();
  await page.keyboard.press("Enter");
  await expect(cueFilter).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(5)).toContainText("방송 큐시트 5");
  await expect(work).toContainText("6개 표시 · 전체 8개");
  await page.evaluate(async () => {
    await window.stabilityHarness.navigate("/all-pages/", {
      workspace: "stability-workspace",
    });
    await window.stabilityHarness.navigate("/dashboard/", {
      workspace: "stability-workspace",
      item: "cuesheets:work-cue-5",
    });
  });
  await expect(work.getByRole("button", { name: /큐시트.*8/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(rows.nth(5)).toBeFocused();
  await work.getByRole("button", { name: /디자인 요청.*3/ }).click();
  await expect(rows).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  empty = true;
  await page.evaluate(async () => {
    await window.stabilityHarness.navigate("/all-pages/", {
      workspace: "stability-workspace",
    });
    await window.stabilityHarness.navigate("/dashboard/", {
      workspace: "stability-workspace",
    });
  });
  await expect(work).toContainText("현재 맡은 작업이 없습니다");
  await expect(work.getByRole("button", { name: /전체.*0/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(errors).toEqual([]);
});
