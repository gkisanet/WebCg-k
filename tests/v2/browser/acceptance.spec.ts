import { expect, type Page, test } from "@playwright/test";
import { inputKey, type RenderInput } from "@webcg/contracts";
import { acceptanceFixture } from "../fixtures/acceptance";
import { compare, decode } from "./helpers";
import "../harness";

async function show(page: Page, input: RenderInput, count = 5) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(
      () =>
        page.evaluate(
          (key) =>
            Object.values(window.sceneHarness.states()).filter(
              (state) => state.status === "ready" && state.key === key,
            ).length,
          inputKey(input),
        ),
      { timeout: 45000 },
    )
    .toBe(count);
}
function probe(
  png: ReturnType<typeof decode>,
  x: number,
  y: number,
  expected: number[],
) {
  const offset = (Math.floor(y) * png.width + Math.floor(x)) * 4;
  for (const [channel, value] of expected.entries())
    expect(
      Math.abs((png.data[offset + channel] ?? -1000) - value),
      `${x},${y},${channel}`,
    ).toBeLessThanOrEqual(1);
}
function probes(png: ReturnType<typeof decode>, scale: number) {
  // Independent document coordinates, colors and alpha, away from filtered edges.
  probe(png, 260 * scale, 220 * scale, [240, 40, 20, 204]);
  probe(png, 1160 * scale, 180 * scale, [255, 0, 0, 255]);
  probe(png, 1290 * scale, 180 * scale, [255, 0, 0, 64]);
  probe(png, 1655 * scale, 180 * scale, [255, 0, 0, 255]);
  probe(png, 1250 * scale, 650 * scale, [102, 26, 51, 255]);
  probe(png, 1370 * scale, 650 * scale, [230, 140, 255, 255]);
  probe(png, 1660 * scale, 830 * scale, [255, 0, 0, 128]);
  probe(png, 1660 * scale, 890 * scale, [0, 0, 0, 0]);
}

for (const [width, height] of [
  [1366, 768],
  [2560, 1440],
  [1000, 1000],
] as const) {
  for (const dpr of [1, 1.25, 2]) {
    test(`joint media/effects acceptance across five surfaces ${width}x${height} @${dpr}`, async ({
      page,
    }) => {
      test.setTimeout(120000);
      await page.goto("/");
      await page.waitForFunction(() => Boolean(window.sceneHarness));
      await page.evaluate(
        ({ width, height, dpr }) =>
          window.sceneHarness.configure({
            viewport: { width, height },
            dpr,
            guides: false,
          }),
        { width, height, dpr },
      );
      const input = acceptanceFixture();
      await show(page, input);
      const png = await compare(page);
      expect([png.width, png.height]).toEqual([
        Math.round(width * dpr),
        Math.round(height * dpr),
      ]);
      const states = await page.evaluate(() =>
        Object.values(window.sceneHarness.states()),
      );
      for (const state of states) {
        expect(state.status).toBe("ready");
        if (state.status !== "ready") throw new Error("frame missing");
        expect(
          state.images.find((image) => image.nodeId === "photo")?.variantId,
        ).toBe("hd");
        expect(
          state.fields.find((field) => field.id === "title-field")?.source,
        ).toBe("data");
        expect(state.diagnostics).toEqual([]);
        expect(state.buffers.livePixels).toBe(0);
        expect(state.buffers.peakPixels).toBeLessThanOrEqual(
          state.buffers.plannedPeakPixels,
        );
        expect(state.timings.totalMs).toBeCloseTo(
          state.timings.prepareMs + state.timings.drawMs,
          5,
        );
      }
      expect(
        (await page.evaluate(() => window.sceneHarness.input())).document,
      ).toEqual(input.document);
    });
  }
}

test("independent native HD/UHD prepare concurrently with Studio blocked and keep failures isolated", async ({
  context,
  page,
}, info) => {
  test.setTimeout(120000);
  const uhd = await context.newPage();
  await context.route("http://127.0.0.1:4276/**", (route) => route.abort());
  const requests: string[] = [];
  context.on("request", (request) => requests.push(request.url()));
  const inputs = [acceptanceFixture(), acceptanceFixture()];
  const hdInput = inputs[0],
    uhdInput = inputs[1];
  if (!hdInput || !uhdInput) throw new Error("input missing");
  uhdInput.output = { width: 3840, height: 2160, imageQuality: "strict" };
  const original = structuredClone(hdInput.document);
  await Promise.all([
    page.goto("http://127.0.0.1:4277/?output=hd"),
    uhd.goto("http://127.0.0.1:4277/?output=uhd"),
  ]);
  await Promise.all(
    [page, uhd].map((target) =>
      target.waitForFunction(() => Boolean(window.sceneHarness)),
    ),
  );
  await Promise.all([show(page, hdInput, 1), show(uhd, uhdInput, 1)]);
  for (const [target, input, variant] of [
    [page, hdInput, "hd"],
    [uhd, uhdInput, "uhd"],
  ] as const) {
    const capture = await target.evaluate(() =>
      window.sceneHarness.capture("renderer"),
    );
    const png = decode(capture.dataUrl);
    expect([png.width, png.height]).toEqual([
      input.output.width,
      input.output.height,
    ]);
    probes(png, input.output.width / 1920);
    const state = await target.evaluate(
      () => window.sceneHarness.states().renderer,
    );
    expect(
      state?.status === "ready" &&
        state.images.find((image) => image.nodeId === "photo")?.variantId,
    ).toBe(variant);
    expect(
      (await target.evaluate(() => window.sceneHarness.input())).document,
    ).toEqual(original);
    await info.attach(`joint-native-${variant}.png`, {
      body: Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
      contentType: "image/png",
    });
  }
  const before = await page.evaluate(() =>
    window.sceneHarness.capture("renderer"),
  );
  uhdInput.data.values["photo-field"] = {
    type: "asset",
    asset: { id: "hd", revision: 1 },
  };
  uhdInput.data.revision++;
  await uhd.evaluate((input) => window.sceneHarness.setInput(input), uhdInput);
  await expect
    .poll(() =>
      uhd.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(
    await page.evaluate(() => window.sceneHarness.capture("renderer")),
  ).toEqual(before);
  expect(
    await uhd.evaluate(() => {
      try {
        window.sceneHarness.capture("renderer");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  delete uhdInput.data.values["photo-field"];
  uhdInput.data.values["title-field"] = "UHD 데이터만 교체";
  uhdInput.data.revision++;
  await show(uhd, uhdInput, 1);
  expect(
    await page.evaluate(() => window.sceneHarness.capture("renderer")),
  ).toEqual(before);
  expect(
    (await uhd.evaluate(() => window.sceneHarness.input())).document,
  ).toEqual(original);
  expect(
    requests.every((url) => url.startsWith("http://127.0.0.1:4277/")),
  ).toBe(true);
  await uhd.close();
});
