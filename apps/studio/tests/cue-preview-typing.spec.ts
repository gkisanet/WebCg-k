import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { findElement, prepareGraphicPublication } from "@webcg/contracts";
import { authoringFixture } from "../../../tests/v2/fixtures/authoring";

async function setup(
  page: Page,
  {
    failPhoto = false,
    requiredText = false,
    nextPhotoGate,
    mixed = false,
  }: {
    failPhoto?: boolean;
    requiredText?: boolean;
    nextPhotoGate?: Promise<void>;
    mixed?: boolean;
  } = {},
) {
  const base = "/api/v2/workspaces/workspace-a";
  const { draft, usage } = authoringFixture();
  draft.scene.assets = [
    {
      id: "fixed-photo",
      revision: 1,
      url: `${base}/assets/fixed-photo/revisions/1/content`,
    },
  ];
  draft.scene.assetFamilies = [];
  for (const font of draft.scene.fonts)
    font.url = `${base}/assets/${font.id}/revisions/${font.revision}/content`;
  const photo = findElement(draft.scene.elements, "photo");
  if (photo?.type !== "image") throw Error("Missing photo");
  photo.source = { type: "asset", asset: { id: "fixed-photo", revision: 1 } };
  const field = draft.scene.fields.find((f) => f.type === "image");
  if (!field) throw Error("Missing photo field");
  field.default = photo.source;
  const title = draft.scene.fields.find((f) => f.id === "title-field");
  if (!title) throw Error("Missing title field");
  title.required = requiredText;
  if (requiredText) Reflect.deleteProperty(title, "default");
  const publication = prepareGraphicPublication(draft, 1, 1);
  usage.data.values = {
    "title-field": "원본 문구",
    "photo-field": { type: "asset", asset: { id: "data-photo", revision: 1 } },
  };
  await page.addInitScript(
    (value) => {
      window.cuePreviewData = value;
      const events: { kind: "overlay" | "loading"; at: number }[] = [];
      Object.assign(window, { previewFeedbackEvents: events });
      new MutationObserver(() => {
        for (const [selector, kind] of [
          [".playout-monitor-message", "overlay"],
          [".preview-loading, .preview-loading-inline", "loading"],
        ] as const) {
          if (document.querySelector(selector))
            events.push({ kind, at: performance.now() });
        }
      }).observe(document, { childList: true, subtree: true });
    },
    { publication, usage },
  );
  const image = await readFile("../../tests/v2/fixtures/assets/media-hd.png");
  const font = await readFile(
    "../../tests/v2/fixtures/assets/SUIT-Regular.woff2",
  );
  const requests: string[] = [],
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(
    "**/api/v2/workspaces/workspace-a/assets/**",
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      requests.push(path);
      const id = path.split("/assets/")[1]?.split("/")[0];
      if (id === "next-photo") {
        await (nextPhotoGate ??
          new Promise((resolve) => setTimeout(resolve, 150)));
        if (failPhoto) {
          await route.fulfill({
            status: 403,
            json: { error: { code: "forbidden" } },
          });
          return;
        }
      }
      if (path.endsWith("/content")) {
        await route.fulfill({
          contentType: id?.includes("suit") ? "font/woff2" : "image/png",
          body: id?.includes("suit") ? font : image,
        });
      } else {
        await route.fulfill({
          json: {
            id,
            revision: 1,
            kind: "image",
            workspaceId: "workspace-a",
            descriptor: { id, revision: 1, url: `${path}/content` },
          },
        });
      }
    },
  );
  await page.route(/\/cue-preview-fixture\/(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/cue-preview.tsx"></script></body></html>',
    }),
  );
  await page.goto(`/cue-preview-fixture/${mixed ? "?mixed" : ""}`);
  const preview = page.locator(
    ".cue-graphic-preview-screen > .playout-preview",
  );
  await expect(preview).toHaveAttribute("data-status", "ready");
  return { preview, requests, errors };
}

test("문구를 천천히 연속 수정해도 준비된 사진과 미리보기를 유지한다", async ({
  page,
}, info) => {
  const { preview, requests, errors } = await setup(page);
  const baseline = [...requests];
  const before = await preview
    .locator("canvas")
    .evaluate((el) => (el as HTMLCanvasElement).toDataURL());
  await page.evaluate(() => {
    const stats = { blankFrames: 0, active: true };
    Object.assign(window, { cueTypingProbe: stats });
    const tick = () => {
      if (!stats.active) return;
      const canvas = document.querySelector<HTMLCanvasElement>(
        ".cue-graphic-preview-screen canvas",
      );
      if (
        !canvas?.width ||
        getComputedStyle(canvas).visibility === "hidden" ||
        document.querySelector(
          ".cue-graphic-preview-screen .playout-monitor-message",
        )
      )
        stats.blankFrames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const text = page.getByRole("textbox", { name: "방송 문구", exact: true });
  await text.fill("");
  await text.pressSequentially("수정 문구입니다", { delay: 220 });
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect
    .poll(() =>
      preview
        .locator("canvas")
        .evaluate((el) => (el as HTMLCanvasElement).toDataURL()),
    )
    .not.toBe(before);
  const stats = await page.evaluate(() => {
    const stats = (
      window as unknown as {
        cueTypingProbe: { blankFrames: number; active: boolean };
      }
    ).cueTypingProbe;
    stats.active = false;
    return stats;
  });
  expect(stats.blankFrames).toBe(0);
  expect(requests).toEqual(baseline);
  const expected = await page.evaluate(() => window.expectedCuePreview());
  await expect
    .poll(() =>
      preview
        .locator("canvas")
        .evaluate((el) => (el as HTMLCanvasElement).toDataURL()),
    )
    .toBe(expected);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("cue-typing.png") });
});

test("사진 변경과 준비 실패는 이전 미리보기를 즉시 숨긴다", async ({
  page,
}) => {
  const { preview, errors } = await setup(page, { failPhoto: true });
  await page.getByRole("button", { name: "사진 변경", exact: true }).click();
  await expect(preview).toHaveAttribute("data-status", "waiting");
  await expect(preview.locator("canvas")).toHaveCSS("visibility", "hidden");
  await expect(
    preview.getByText(/항목 사진을 불러오지 못했습니다/),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("혼합 미리보기는 준비 상태를 오류로 표시하지 않고 하단 로딩만 지연 표시한다", async ({
  page,
}) => {
  let release = () => {};
  const nextPhotoGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { preview, errors } = await setup(page, { mixed: true, nextPhotoGate });
  await page.getByRole("button", { name: "사진 변경", exact: true }).click();
  await expect(preview).toHaveAttribute("data-status", "waiting");
  const loading = page.locator(".preview-loading-inline");
  await expect(loading).toBeVisible();
  await expect(loading).toHaveCount(1);
  expect((await feedbackEvents(page)).some((e) => e.kind === "overlay")).toBe(
    false,
  );
  await expect(preview.locator(".preview-loading")).toHaveCount(0);
  release();
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect(loading).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("필수 문구가 비거나 사진 권한이 없어지면 이전 프레임을 숨긴다", async ({
  page,
}) => {
  const { preview, errors } = await setup(page, { requiredText: true });
  const text = page.getByRole("textbox", { name: "방송 문구", exact: true });
  await text.fill("");
  await expect(preview.getByText(/필수 입력이 비어/)).toBeVisible();
  await expect(preview.locator("canvas")).toHaveCSS("visibility", "hidden");
  await text.fill("복원한 문구");
  await expect(preview).toHaveAttribute("data-status", "ready");
  await page
    .getByRole("button", { name: "사진 권한 해제", exact: true })
    .click();
  await expect(preview.locator("canvas")).toHaveCSS("visibility", "hidden");
  expect(errors).toEqual([]);
});

async function feedbackEvents(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          previewFeedbackEvents: { kind: "overlay" | "loading"; at: number }[];
        }
      ).previewFeedbackEvents,
  );
}

test("짧은 준비에는 준비 화면과 로딩 문구를 한 번도 표시하지 않는다", async ({
  page,
}) => {
  const { preview, errors } = await setup(page);
  expect((await feedbackEvents(page)).some((e) => e.kind === "overlay")).toBe(
    false,
  );
  await page.evaluate(() => {
    (
      window as unknown as { previewFeedbackEvents: unknown[] }
    ).previewFeedbackEvents.length = 0;
  });
  await page.getByRole("button", { name: "사진 변경", exact: true }).click();
  await expect(preview).toHaveAttribute("data-status", "waiting");
  await expect(preview).toHaveAttribute("data-status", "ready");
  expect(await feedbackEvents(page)).toEqual([]);
  await expect(page.getByText(/준비하고 있습니다|자료를 준비/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("오래 걸릴 때만 1초 뒤 화면 아래에 로딩을 표시하고 확대 화면도 동일하게 처리한다", async ({
  page,
}, info) => {
  let release = () => {};
  const nextPhotoGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { preview, errors } = await setup(page, { nextPhotoGate });
  const started = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: "사진 변경", exact: true }).click();
  await expect(preview).toHaveAttribute("data-status", "waiting");
  await expect(page.locator(".playout-monitor-message")).toHaveCount(0);
  const loading = page.locator(
    ".cue-graphic-preview-tools .preview-loading-inline",
  );
  await expect(loading).toBeVisible();
  const firstLoading = (await feedbackEvents(page)).find(
    (e) => e.kind === "loading" && e.at >= started,
  );
  expect(firstLoading).toBeDefined();
  expect((firstLoading?.at ?? 0) - started).toBeGreaterThanOrEqual(1000);
  const screen = await preview.boundingBox();
  const footer = await loading.boundingBox();
  expect(footer?.y).toBeGreaterThanOrEqual(
    (screen?.y ?? 0) + (screen?.height ?? 0),
  );
  await page
    .getByRole("button", { name: "미리보기 확대", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const expandedLoading = dialog.locator(".preview-loading-inline");
  await expect(expandedLoading).toBeVisible();
  const expandedScreen = await dialog
    .locator(".cue-graphic-preview-expanded-screen")
    .boundingBox();
  const expandedFooter = await expandedLoading.boundingBox();
  expect(expandedFooter?.y).toBeGreaterThanOrEqual(
    (expandedScreen?.y ?? 0) + (expandedScreen?.height ?? 0),
  );
  await expect(page.locator(".playout-monitor-message")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("delayed-loading.png") });
  release();
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect(dialog.locator(".playout-preview")).toHaveAttribute(
    "data-status",
    "ready",
  );
  await expect(page.locator(".preview-loading-inline")).toHaveCount(0);
  expect(errors).toEqual([]);
});
