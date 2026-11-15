import { expect, test } from "@playwright/test";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

test("shows IN frames, warms the next HTML plane and preserves OUT and unchanged planes", async ({
  page,
}) => {
  const fixture = htmlTransitionFixture({
    in: { kind: "fade", durationMs: 900 },
    out: { kind: "fade", durationMs: 900 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(
    (data) => {
      window.playoutPreviewData = data;
    },
    { block: fixture.block, publication: fixture.publication },
  );
  await page.route("**/playout-preview-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-preview.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-preview-fixture/");
  const direct = page.locator("[data-direct-preview] iframe");
  await expect
    .poll(
      () =>
        direct
          .evaluate((frame) => {
            const opacity = Number(getComputedStyle(frame).opacity);
            let visible = true;
            for (
              let node: Element | null = frame;
              node;
              node = node.parentElement
            )
              visible &&=
                getComputedStyle(node).visibility !== "hidden" &&
                Number(getComputedStyle(node).opacity) > 0;
            return opacity > 0 && opacity < 0.95 && visible;
          })
          .catch(() => false),
      { intervals: [16], timeout: 10000 },
    )
    .toBe(true);
  const first = page.locator(`[data-pvw-plane="${fixture.block.id}"] iframe`);
  const next = page.locator('[data-pvw-plane="next-plane"] iframe');
  await expect(first).toBeVisible();
  await expect(next).toHaveCount(1);
  await first.evaluate((frame) => {
    frame.dataset.identity = "original";
  });
  await next.evaluate((frame) => {
    frame.dataset.identity = "warmed";
  });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "추가 그래픽", exact: true }).click();
  await expect(first).toHaveAttribute("data-identity", "original");
  await expect(next).toHaveAttribute("data-identity", "warmed");
  await expect(next).toBeVisible();
  await page.waitForTimeout(1000);
  await first.evaluate((frame) => {
    const samples: number[] = [];
    const animate = frame.animate.bind(frame);
    frame.animate = (...args) => {
      const animation = animate(...args);
      const effect = animation.effect;
      if (
        effect instanceof KeyframeEffect &&
        effect.getKeyframes().at(-1)?.opacity === "0"
      ) {
        void animation.finished.then(() => {
          samples.push(Number(getComputedStyle(frame).opacity));
          frame.setAttribute("data-out-opacity", JSON.stringify(samples));
        });
        const cancel = animation.cancel.bind(animation);
        animation.cancel = () => {
          cancel();
          samples.push(Number(getComputedStyle(frame).opacity));
          frame.setAttribute("data-out-opacity", JSON.stringify(samples));
        };
      }
      return animation;
    };
  });
  const retained = await first.elementHandle();
  if (!retained) throw Error("Missing HTML plane");
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect
    .poll(
      () =>
        first
          .evaluate((frame) => Number(getComputedStyle(frame).opacity))
          .catch(() => -1),
      { intervals: [16] },
    )
    .toBeLessThan(0.95);
  await expect(first).toHaveCount(0, { timeout: 7000 });
  const samples = await retained.evaluate(
    (frame) =>
      JSON.parse(frame.getAttribute("data-out-opacity") || "[]") as number[],
  );
  expect(samples.length).toBeGreaterThanOrEqual(2);
  expect(samples.every((opacity) => opacity <= 0.001)).toBe(true);
  await expect(next).toHaveAttribute("data-identity", "warmed");
  await expect(
    page.getByText("다음 그래픽 준비 중", { exact: false }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "빈 위치", exact: true }).click();
  await expect(next).toBeVisible();
  await expect(next).toHaveCount(0, { timeout: 7000 });
  await expect(
    page.getByText("이 위치에 그래픽이 없습니다.", { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  await page.screenshot({
    path: "../../.local/v2/playout-workflow/pvw-empty.png",
  });
});
