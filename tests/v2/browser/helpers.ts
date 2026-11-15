import { expect, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import "../harness";
export async function ready(page: Page, revision = 1) {
  await expect
    .poll(() =>
      page.evaluate(
        (revision) =>
          Object.values(window.sceneHarness.states()).filter(
            (state) => state.status === "ready" && state.revision === revision,
          ).length,
        revision,
      ),
    )
    .toBe(5);
  const states = await page.evaluate(() => window.sceneHarness.states());
  const keys = Object.values(states).map((state) => state.key);
  expect(new Set(keys).size).toBe(1);
  for (const state of Object.values(states)) {
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.revision).toBe(revision);
  }
}
export function decode(dataUrl: string) {
  return PNG.sync.read(Buffer.from(dataUrl.split(",")[1] ?? "", "base64"));
}
export async function compare(page: Page) {
  const images = await page.evaluate(() =>
    ["editor", "thumbnail", "pvw", "pgm"].map((id) =>
      window.sceneHarness.capture(id),
    ),
  );
  const renderer = page
    .frames()
    .find((frame) => frame.url().startsWith("http://127.0.0.1:4277"));
  if (!renderer) throw new Error("renderer frame missing");
  images.push(
    await renderer.evaluate(() => window.sceneHarness.capture("renderer")),
  );
  const first = images[0];
  if (!first) throw new Error("capture missing");
  const expected = decode(first.dataUrl);
  for (const actual of images.slice(1)) {
    expect(actual.key).toBe(first.key);
    const png = decode(actual.dataUrl);
    expect([png.width, png.height]).toEqual([expected.width, expected.height]);
    // Same process, browser, OS, viewport and font: require zero differing channels.
    expect(Buffer.compare(png.data, expected.data)).toBe(0);
  }
  return expected;
}
