import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import { createHtmlStarterDocument } from "../src/features/html-editor/html-graphic-document";
import type { HtmlRuntimeClient } from "../src/features/html-editor/html-runtime";
import { debateShowcase } from "../src/features/html-editor/showcases/debate";
import { tennisShowcase } from "../src/features/html-editor/showcases/tennis";

test("기본 스코어보드·테니스·토론회의 모든 단계는 얼굴 영역과 화면 88% 이상을 투명하게 유지한다", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/overlay-pixel-fixture.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html style="background:transparent"><body style="margin:0;background:transparent"><div id="mount"></div></body></html>',
    }),
  );
  await page.goto("/overlay-pixel-fixture.html");
  const reports = [];
  for (const [kind, doc] of [
    ["starter", createHtmlStarterDocument()],
    ["tennis", tennisShowcase()],
    ["debate", debateShowcase()],
  ] as const) {
    await page.evaluate(async (doc) => {
      const runtimeModule = "/src/features/html-editor/html-runtime.ts";
      const { HtmlRuntimeClient, buildHtmlRuntime } = await import(
        runtimeModule
      );
      const holder = window as unknown as { overlayClient?: HtmlRuntimeClient };
      holder.overlayClient?.destroy();
      const mount = document.getElementById("mount");
      if (!mount) throw new Error("mount missing");
      mount.replaceChildren();
      const client = new HtmlRuntimeClient(await buildHtmlRuntime(doc));
      holder.overlayClient = client;
      client.frame.style.cssText +=
        ";position:absolute;left:0;top:0;border:0;background:transparent";
      await client.mount(mount, doc.values, {
        step: doc.steps[0]?.id ?? "",
        visible: false,
      });
    }, doc);
    for (const step of doc.steps) {
      await page.evaluate(
        async ({ step, ownMotion }) => {
          const holder = window as unknown as {
            overlayClient: HtmlRuntimeClient;
          };
          await holder.overlayClient.command(ownMotion ? "settle" : "goto", {
            step,
          });
        },
        { step: step.id, ownMotion: !!doc.playoutMotion },
      );
      const bytes = await page.screenshot({
        omitBackground: true,
        path: info.outputPath(`${kind}-${step.id}-transparent.png`),
      });
      const png = PNG.sync.read(bytes);
      let painted = 0,
        facePixels = 0;
      for (let y = 0; y < png.height; y++)
        for (let x = 0; x < png.width; x++) {
          const alpha = png.data[(y * png.width + x) * 4 + 3] ?? 0;
          if (alpha > 16) {
            painted++;
            if (y < 740) facePixels++;
          }
        }
      const coverage = painted / (png.width * png.height);
      expect(facePixels, `${kind}/${step.id} face zone`).toBe(0);
      expect(coverage, `${kind}/${step.id} occupied area`).toBeLessThan(0.12);
      expect(coverage).toBeGreaterThan(0.015);
      reports.push({ kind, step: step.id, coverage, facePixels });
    }
  }
  await info.attach("overlay-area-report", {
    body: JSON.stringify(reports, null, 2),
    contentType: "application/json",
  });
});

test("숨긴 프레임의 모션이 멈추는 브라우저에서도 첫 화면과 OUT 후 IN을 표시한다", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (window.parent !== window) {
      let shown = true;
      const paused = new Set<Animation>();
      const original = Element.prototype.animate;
      window.addEventListener("message", (event) => {
        if (
          event.source !== parent ||
          event.data?.event !== "test-preview-visible"
        )
          return;
        shown = event.data.visible === true;
        if (shown) {
          for (const animation of paused) animation.play();
          paused.clear();
        }
      });
      Element.prototype.animate = function (this: Element, frames, options) {
        const animation = original.call(this, frames, options);
        if (!shown) {
          animation.pause();
          paused.add(animation);
        }
        return animation;
      };
    } else {
      const notify = (frame: HTMLIFrameElement) => {
        if (frame.closest(".hg-showcase-dialog"))
          frame.contentWindow?.postMessage(
            {
              event: "test-preview-visible",
              visible: frame.style.visibility !== "hidden",
            },
            "*",
          );
      };
      window.addEventListener("message", (event) => {
        if (event.data?.event === "webcg-html-ready")
          for (const frame of document.querySelectorAll("iframe"))
            if (frame.contentWindow === event.source) notify(frame);
      });
      new MutationObserver((records) => {
        for (const record of records)
          if (record.target instanceof HTMLIFrameElement) notify(record.target);
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    }
  });
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await page
    .getByRole("button", { name: "예제 둘러보기", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "방송 그래픽 쇼케이스",
    exact: true,
  });
  await expect(dialog.locator(".hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
    { timeout: 15000 },
  );
  await expect(
    dialog.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCSS("visibility", "visible");
  await dialog.getByRole("button", { name: "퇴장", exact: true }).click();
  await expect(
    dialog.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCSS("visibility", "hidden");
  await dialog.getByRole("button", { name: "등장", exact: true }).click();
  await expect(
    dialog.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCSS("visibility", "visible");
  await expect(
    dialog.getByRole("button", { name: "다음", exact: true }),
  ).toBeEnabled({ timeout: 10000 });
});

test("실행 프레임 준비 실패를 흰 화면 대신 설명하고 다시 불러와 복구한다", async ({
  page,
}) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await page.evaluate(() => {
    let removed = false;
    new MutationObserver(() => {
      if (removed) return;
      const frame = document.querySelector(".hg-showcase-dialog iframe");
      if (frame) {
        removed = true;
        frame.remove();
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page
    .getByRole("button", { name: "예제 둘러보기", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "방송 그래픽 쇼케이스",
    exact: true,
  });
  await expect(
    dialog.getByText("그래픽을 준비하고 있습니다…", { exact: true }),
  ).toBeVisible();
  await expect(dialog.locator(".hg-runtime-placeholder-error")).toContainText(
    "그래픽을 표시하지 못했습니다.",
    { timeout: 15000 },
  );
  await dialog
    .getByRole("button", { name: "다시 불러오기", exact: true })
    .click();
  await expect(dialog.locator(".hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
    { timeout: 15000 },
  );
  await expect(
    dialog
      .locator('.hg-runtime-frame[data-active="true"]')
      .contentFrame()
      .locator(".player"),
  ).toBeVisible();
});

test("토론 타이머는 발언자만 표시하고 배경 전환·화자 전환에도 시간을 보존한다", async ({
  page,
}, info) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await page
    .getByRole("button", { name: "예제 둘러보기", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "방송 그래픽 쇼케이스",
    exact: true,
  });
  await dialog.getByRole("button", { name: /토론회 스피킹 클록/ }).click();
  const viewport = dialog.locator(".hg-viewport");
  await expect(viewport).toHaveAttribute("data-phase", "ready");
  const instance = await viewport.getAttribute("data-instance");
  const frame = dialog
    .locator('.hg-runtime-frame[data-active="true"]')
    .contentFrame();
  await expect(dialog.locator(".hg-preview-backdrop")).toBeVisible();
  await dialog
    .getByRole("group", { name: "타이머 배치 선택", exact: true })
    .getByRole("button", { name: "발언자만", exact: true })
    .click();
  await expect(frame.locator(".candidate-a")).toBeVisible();
  await expect(frame.locator(".candidate-b")).toBeHidden();
  await expect(frame.locator(".debate-lower-third")).toHaveCSS(
    "width",
    "760px",
  );
  await dialog
    .getByRole("button", { name: "타이머 진행 · 꺼짐", exact: true })
    .click();
  await expect(frame.locator(".clock-a")).toHaveText("01:59", {
    timeout: 5000,
  });
  await dialog
    .getByRole("button", { name: "타이머 진행 · 켜짐", exact: true })
    .click();
  const held = await frame.locator(".clock-a").textContent();
  await dialog
    .getByLabel("미리보기 배경", { exact: true })
    .selectOption("transparent");
  await expect(dialog.locator(".hg-preview-backdrop")).toHaveCount(0);
  await expect(viewport).toHaveAttribute("data-instance", instance ?? "");
  await expect(frame.locator(".clock-a")).toHaveText(held ?? "");
  await dialog
    .getByRole("group", { name: "발언권 선택", exact: true })
    .getByRole("button", { name: "B", exact: true })
    .click();
  await expect(frame.locator(".candidate-a")).toBeHidden();
  await expect(frame.locator(".candidate-b")).toBeVisible();
  expect(
    await frame
      .locator(".debate-lower-third")
      .evaluate((node) => node.getBoundingClientRect().left),
  ).toBeGreaterThan(960);
  await expect(frame.locator(".clock-b")).toHaveText("02:00");
  await dialog
    .getByLabel("미리보기 배경", { exact: true })
    .selectOption("program");
  await page.screenshot({ path: info.outputPath("debate-active-speaker.png") });
  await dialog
    .getByRole("group", { name: "타이머 배치 선택", exact: true })
    .getByRole("button", { name: "두 사람", exact: true })
    .click();
  await expect(frame.locator(".clock-a")).toHaveText(held ?? "");
  await dialog.getByRole("button", { name: /사용 시간/ }).click();
  await expect(frame.locator(".used-a")).toBeVisible();
  await expect(frame.locator(".used-a")).not.toHaveText("00:00");
  await expect(frame.locator(".used-b")).toHaveText("00:00");
  await expect(frame.locator(".clock-a")).toBeHidden();
  await expect(viewport).toHaveAttribute("data-instance", instance ?? "");
});
