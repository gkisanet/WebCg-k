import { expect, test } from "@playwright/test";
import "../harness";

test("standalone renderer rejects unknown schema, elements, invalid viewport and corrupt assets", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:4277");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  const original = await page.evaluate(() => window.sceneHarness.input());
  for (const mutation of ["schema", "element", "zero", "nan"] as const) {
    await page.evaluate(
      ({ original, mutation }) => {
        const input = structuredClone(original);
        if (mutation === "schema")
          Object.assign(input.document, { schemaVersion: 99 });
        if (mutation === "element")
          Object.assign(input.document.elements[0] ?? {}, { type: "unknown" });
        window.sceneHarness.configure({
          viewport: {
            width:
              mutation === "zero" ? 0 : mutation === "nan" ? Number.NaN : 960,
            height: 540,
          },
          dpr: 1,
        });
        window.sceneHarness.setInput(input);
      },
      { original, mutation },
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("error");
    await expect(page.locator("#status")).toBeVisible();
  }
  for (const resource of ["font", "image"] as const) {
    await page.route("**/corrupt", (route) =>
      route.fulfill({ status: 200, body: "invalid bytes" }),
    );
    await page.evaluate(
      ({ original, resource }) => {
        const input = structuredClone(original);
        for (const asset of resource === "font"
          ? input.document.fonts
          : input.document.assets)
          asset.url = "/corrupt";
        window.sceneHarness.configure({
          viewport: { width: 960, height: 540 },
        });
        window.sceneHarness.setInput(input);
      },
      { original, resource },
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("error");
    await page.unrouteAll();
  }
});
