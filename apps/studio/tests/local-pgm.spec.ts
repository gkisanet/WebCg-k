import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

test("local PGM animates before any output response, retains ambiguous output, and recovers from rejection", async ({
  page,
}) => {
  const f = htmlTransitionFixture({
    in: { kind: "fade", durationMs: 600 },
    out: { kind: "fade", durationMs: 600 },
  });
  const { blockId: _blockId, ...request } = f.request;
  const payload = {
    candidate: buildPlayoutOutputCandidate(
      f.project,
      { ...request, positionGu: f.block.startGu },
      f.materials,
    ),
    assets: [],
  };
  const preparation = {
    ...f.preparation,
    ...payload,
    digest: createHash("sha256")
      .update(playoutOutputPreparationPayload(payload))
      .digest("hex"),
  };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    (data) => {
      window.localPgmData = data;
    },
    { blank: f.blank, snapshot: f.snapshot, preparation },
  );
  await page.route("**/local-pgm-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/local-pgm.tsx"></script></body></html>',
    }),
  );
  await page.goto("/local-pgm-fixture/");
  await expect(page.locator(".playout-local-pgm")).toHaveAttribute(
    "data-status",
    "ready",
  );
  await page.getByRole("button", { name: "준비", exact: true }).click();
  const realm = page.locator(".playout-local-pgm iframe");
  await expect(realm).toHaveCount(1);
  await realm.evaluate((node) => {
    node.dataset.preparedRealm = "same";
  });
  await expect
    .poll(() =>
      realm.evaluate((node) => {
        let p: Element | null = node;
        while (p) {
          if (
            getComputedStyle(p).visibility === "hidden" ||
            Number(getComputedStyle(p).opacity) === 0
          )
            return true;
          p = p.parentElement;
        }
        return false;
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "TAKE", exact: true }).click();
  await expect(realm).toHaveAttribute("data-prepared-realm", "same");
  await expect(page.locator(".playout-local-pgm")).toHaveAttribute(
    "data-local-pgm",
    "pending",
  );
  await expect(page.locator(".playout-local-pgm iframe")).toHaveCount(1);
  await expect
    .poll(
      () =>
        page.locator(".playout-local-pgm iframe").evaluate((node) => {
          let opacity = 1;
          for (let p: Element | null = node; p; p = p.parentElement)
            opacity *= Number(getComputedStyle(p).opacity);
          return opacity > 0 && opacity < 1;
        }),
      { intervals: [16] },
    )
    .toBe(true);
  await page.getByRole("button", { name: "응답 유실", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("출력 미확인");
  await expect(page.locator(".playout-local-pgm iframe")).toHaveCount(1);
  await page.getByRole("button", { name: "거절", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator(".playout-local-pgm [data-output-layer]")
        .evaluateAll((nodes) =>
          nodes.every((node) => Number(getComputedStyle(node).opacity) === 0),
        ),
    )
    .toBe(true);
  expect(errors).toEqual([]);
});
