import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { buildPlayoutProjectSourceReview } from "@webcg/contracts";
import sharp from "sharp";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";
import { usageGuideFor } from "../src/connected/shell/usage-guides";

const captureImages = process.env.WEBCG_CAPTURE_GUIDES === "1";
const publicImages = fileURLToPath(
  new URL("../public/usage-guides/", import.meta.url),
);
async function capture(page: Page, id: string, view: string, info: TestInfo) {
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({
    path: info.outputPath(`${id}-${view}.png`),
  });
  if (captureImages && view !== "help-dialog") {
    await mkdir(`${publicImages}/${id}`, { recursive: true });
    await sharp(png)
      .webp({ quality: 85 })
      .toFile(`${publicImages}/${id}/${view}.webp`);
  }
}
async function help(page: Page, path: string, info: TestInfo) {
  const guide = usageGuideFor(path);
  if (!guide) throw Error(`Missing help: ${path}`);
  const trigger = page.getByRole("button", { name: "사용방법", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: guide.title, exact: true });
  await expect(dialog).toBeVisible();
  const topics = dialog
    .getByRole("list", { name: "사용 순서" })
    .getByRole("button");
  await expect(topics).toHaveCount(guide.steps.length);
  for (const [index, step] of guide.steps.entries()) {
    await topics.nth(index).click();
    await expect(dialog.locator("figcaption h3")).toHaveText(step.title);
    await expect(topics.nth(index)).toHaveAttribute("aria-current", "step");
    await expect(dialog.locator("figcaption")).toContainText(step.body);
    await expect
      .poll(() =>
        dialog
          .locator(".usage-guide-frame img")
          .evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
          ),
      )
      .toBe(true);
  }
  await topics.first().click();
  await dialog.press("ArrowRight");
  await expect(topics.nth(1)).toHaveAttribute("aria-current", "step");
  await dialog.press("ArrowLeft");
  await expect(topics.first()).toHaveAttribute("aria-current", "step");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect
    .poll(() =>
      dialog.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return {
          fits:
            bounds.x >= 0 &&
            bounds.y >= 0 &&
            bounds.right <= innerWidth + 1 &&
            bounds.bottom <= innerHeight + 1,
          maxHeight: getComputedStyle(el).maxHeight,
          height: bounds.height,
          top: bounds.y,
        };
      }),
    )
    .toMatchObject({ fits: true });
  await capture(page, guide.id, "help-dialog", info);
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  // Both overflowing instructions and the last topic remain keyboard reachable.
  await topics.last().click();
  const figure = dialog.locator(".usage-guide-figure");
  await figure.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await topics.first().click();
  await expect.poll(() => figure.evaluate((el) => el.scrollTop)).toBe(0);
  await dialog.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(topics.first()).toHaveAttribute("aria-current", "step");
  await topics.last().click();
  await dialog.getByRole("button", { name: "완료", exact: true }).click();
  await expect(trigger).toBeFocused();
}
async function designer(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
}
const referencePages = [
  { id: "graphic", path: "/graphics/graphics-0/edit/" },
  { id: "html", path: "/html-graphics/html-0/edit/" },
  { id: "grid", path: "/grids/grids-0/edit/" },
  { id: "cuesheet", path: "/cuesheets/cuesheets-1/" },
  { id: "program", path: "/programs/programs-0/" },
];
for (const item of referencePages)
  test(`${item.id}: 현재 편집 화면의 도움말·이미지·키보드와 복귀`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await designer(page);
    await page.goto(item.path);
    await expect(
      page.getByRole("button", { name: "사용방법", exact: true }),
    ).toBeVisible();
    if (item.id === "graphic") {
      await expect(page.locator(".ga-board > svg")).toHaveAttribute(
        "data-fonts-ready",
        "true",
      );
      await capture(page, item.id, "workspace", info);
      await page
        .getByRole("button", { name: "레이어 선택: 이름", exact: true })
        .click();
      await capture(page, item.id, "properties", info);
      await page
        .getByRole("button", { name: "시험 입력", exact: true })
        .click();
      await capture(page, item.id, "inputs", info);
      await page
        .getByRole("button", { name: "단계 추가", exact: true })
        .click();
      const motionDialog = page.getByRole("dialog", {
        name: "단계 추가",
        exact: true,
      });
      await motionDialog
        .getByRole("textbox", { name: "단계 이름", exact: true })
        .fill("인물 소개");
      await motionDialog
        .getByRole("button", { name: "단계 만들기", exact: true })
        .click();
      await capture(page, item.id, "motion", info);
      await page
        .getByRole("textbox", { name: "시험 이름", exact: true })
        .fill("도움말 왕복 확인");
    } else if (item.id === "html") {
      await expect(page.locator(".hg-runtime-layer iframe")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "등장", exact: true }),
      ).toBeEnabled();
      await page.getByRole("button", { name: "등장", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "등장", exact: true }),
      ).toBeEnabled();
      await capture(page, item.id, "workspace", info);
      await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
      await expect(page.locator(".cm-editor")).toBeVisible();
      await capture(page, item.id, "code", info);
      await page.getByRole("button", { name: "입력값", exact: true }).click();
      await capture(page, item.id, "inputs", info);
    } else if (item.id === "grid") {
      await expect(
        page.getByLabel("영역 이름", { exact: true }),
      ).toBeEditable();
      await capture(page, item.id, "workspace", info);
      await page
        .getByRole("button", { name: "영역 선택: 오른쪽 화면", exact: true })
        .click();
      await capture(page, item.id, "properties", info);
      await expect(page.locator(".grid-area-hint")).toHaveCount(0);
    } else if (item.id === "cuesheet") {
      await expect(
        page.getByRole("region", { name: "큐시트 구성", exact: true }),
      ).toBeVisible();
      await capture(page, item.id, "workspace", info);
      await page.locator(".cue-tree-graphic [data-cue-select]").first().click();
      await capture(page, item.id, "inputs", info);
    } else {
      await page
        .getByRole("navigation", { name: "프로그램 상세 메뉴" })
        .getByRole("link", { name: "개요", exact: true })
        .click();
      await capture(page, item.id, "overview", info);
      for (const [label, view] of [
        ["디자인 테마", "design"],
        ["큐시트", "cuesheets"],
        ["송출", "playout"],
      ] as const) {
        await page
          .getByRole("navigation", { name: "프로그램 상세 메뉴" })
          .getByRole("link", { name: new RegExp(label) })
          .click();
        await capture(page, item.id, view, info);
      }
    }
    await help(page, item.path, info);
    if (item.id === "graphic")
      await expect(
        page.getByRole("textbox", { name: "시험 이름", exact: true }),
      ).toHaveValue("도움말 왕복 확인");
    expect(errors).toEqual([]);
  });

for (const kind of ["whiteboard", "ai-cuesheet", "data-cuesheet"])
  test(`${kind}: 제품 도구 도움말과 입력 보존`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/help-tools-fixture/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/help-tools.tsx"></script></body></html>',
      }),
    );
    await page.goto(`/help-tools-fixture/?page=${kind}`);
    await expect(
      page.getByRole("button", { name: "사용방법", exact: true }),
    ).toBeVisible();
    await capture(page, kind, "workspace", info);
    if (kind === "whiteboard") {
      await page
        .getByRole("combobox", { name: "판서 보드", exact: true })
        .selectOption("10000000-0000-4000-8000-000000000001");
      await expect(
        page.getByRole("status", { name: "에디터 실시간 연결" }),
      ).toContainText("연결됨");
      await capture(page, kind, "canvas", info);
      await page
        .getByRole("textbox", { name: "판서 보드 이름", exact: true })
        .fill("도움말 입력 보존");
    } else if (kind === "ai-cuesheet") {
      await page
        .getByRole("textbox", { name: "방송 원고", exact: true })
        .fill("김민서 기자가 주간 경제 소식을 전합니다.");
      await capture(page, kind, "workspace", info);
    }
    await help(
      page,
      kind === "whiteboard" ? "/whiteboards" : `/tools/${kind}s`,
      info,
    );
    if (kind === "whiteboard")
      await expect(
        page.getByRole("textbox", { name: "판서 보드 이름", exact: true }),
      ).toHaveValue("도움말 입력 보존");
    if (kind === "ai-cuesheet")
      await expect(
        page.getByRole("textbox", { name: "방송 원고", exact: true }),
      ).toHaveValue("김민서 기자가 주간 경제 소식을 전합니다.");
    expect(errors).toEqual([]);
  });

test("playout: 현재 제품 작업대의 송출·변경 검토·HTML 도움말", async ({
  page,
}, info) => {
  const { project, publication } = htmlTransitionFixture();
  const sequence = project.sequences[0];
  if (!sequence) throw Error("Missing guide fixture sequence");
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
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    (value) => {
      window.playoutWorkspaceFixture = value;
    },
    { project, canEdit: true, eligible: true },
  );
  await page.route("**/workspace-api/**", (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    let value: unknown;
    if (path.includes("/thumbnails/"))
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found" } },
      });
    if (path.endsWith("/presence"))
      value = { serverNowMs: Date.now(), participants: [] };
    else if (path.endsWith("/playout-observations"))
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
    else if (path.includes("/html-publications/")) value = publication;
    else if (path.endsWith("/html-publications")) {
      const { document, ...summary } = publication;
      value = {
        items: [
          {
            ...summary,
            width: 1920,
            height: 1080,
            fieldCount: document.fields.length,
            stepCount: document.steps.length,
          },
        ],
        nextCursor: null,
      };
    } else if (path.endsWith(`/${project.id}`))
      value = { project, currentSourceRevision: project.source.revision };
    else if (["/history", "/whiteboards"].some((x) => path.endsWith(x)))
      value = { items: [], nextCursor: null };
    else
      throw Error(
        `Unexpected guide fixture API: ${route.request().method()} ${path}`,
      );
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
  await page.locator(".playout-block").first().click();
  await page
    .getByRole("spinbutton", { name: "미리보기 위치", exact: true })
    .fill(String(sequence.blocks[0]?.startGu ?? 1));
  await expect(page.locator(".playout-monitor.pvw iframe")).toBeAttached();
  await expect(
    page.frameLocator(".playout-monitor.pvw iframe").locator("h1"),
  ).toHaveText("HTML 자체 모션");
  await expect(
    page.frameLocator(".playout-monitor.pvw iframe").locator("h1"),
  ).toBeVisible();
  await capture(page, "playout", "workspace", info);
  for (const [name, view] of [
    ["변경 검토", "review"],
    ["HTML 제어", "html"],
  ] as const) {
    await page.getByRole("button", { name: "화면 구성", exact: true }).click();
    await page
      .getByRole("dialog", { name: "화면 구성", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await page.keyboard.press("Escape");
    await capture(page, "playout", view, info);
  }
  await help(page, `/playout/${project.id}`, info);
  expect(errors).toEqual([]);
});
