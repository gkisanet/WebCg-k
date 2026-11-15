import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  type NativeMotionRenderInput,
  nativeMotionInputKey,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import { nativeMotionFixture } from "../fixtures/native-motion";
import "../harness";

function image(width: number) {
  const png = new PNG({ width, height: width / 2 });
  for (let i = 0; i < png.data.length; i += 4)
    png.data.set([20, 120, 180, 255], i);
  return PNG.sync.write(png);
}
async function open(page: Page, width: number) {
  await page.goto(`/?mode=development&output=${width === 3840 ? "uhd" : "hd"}`);
  await page.waitForFunction(() => !!window.sceneHarness?.prepareMotion);
}
async function prepare(page: Page, input: NativeMotionRenderInput) {
  return page.evaluate(
    (input) => window.sceneHarness.prepareMotion?.(input),
    input,
  );
}
async function pixel(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ x, y }) => {
      const context = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!context) throw Error("canvas missing");
      return [...context.getImageData(x, y, 1, 1).data];
    },
    { x, y },
  );
}
function family(input: NativeMotionRenderInput) {
  const small = input.input.document.assets[0];
  const photo = input.input.document.elements.find((n) => n.id === "photo");
  if (!small || photo?.type !== "image") throw Error("fixture missing");
  const large = { ...small, id: "motion-large", url: "/motion-large.png" };
  input.input.document.assets.push(large);
  input.input.document.assetFamilies = [
    {
      id: "motion-family",
      revision: 1,
      compositionId: "same-photo",
      canonicalWidth: 1024,
      canonicalHeight: 512,
      variants: [
        [small, 256],
        [large, 1024],
      ].map(([asset, width]) => {
        if (typeof asset !== "object" || typeof width !== "number")
          throw Error("fixture pair");
        return {
          id: `size-${width}`,
          asset: { id: asset.id, revision: asset.revision },
          pixelWidth: width,
          pixelHeight: width / 2,
          sha256: createHash("sha256").update(image(width)).digest("hex"),
          compositionId: "same-photo",
          orientation: "normalized" as const,
        };
      }),
    },
  ];
  photo.source = {
    type: "family",
    family: { id: "motion-family", revision: 1 },
  };
}

for (const width of [1920, 3840]) {
  test(`motion preparation ${width}: peak-resolution family, no tick fetches, fixed restore and CUT`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { input } = nativeMotionFixture(width);
    family(input);
    const requests: string[] = [];
    for (const [path, size] of [
      ["small", 256],
      ["large", 1024],
    ] as const)
      await page.route(`**/motion-${path}.png`, async (route) => {
        requests.push(path);
        await route.fulfill({ contentType: "image/png", body: image(size) });
      });
    await open(page, width);
    const prepared = await prepare(page, input);
    expect(prepared?.status).toBe("ready");
    if (prepared?.status !== "ready") throw Error(JSON.stringify(prepared));
    expect(prepared.key).toBe(nativeMotionInputKey(input));
    expect(prepared.images[0]).toMatchObject({
      variantId: "size-1024",
      requiredPixels: {
        width: (384 * width) / 1920,
        height: (192 * width) / 1920,
      },
      upscaled: false,
    });
    expect(requests).toEqual(["large"]);
    const sampled = await page.evaluate(() =>
      window.sceneHarness.playback?.("seek", { stepId: "intro", timeMs: 500 }),
    );
    expect(sampled?.frame.status).toBe("ready");
    expect(sampled?.sample.frame?.photo?.scale).toBe(3);
    expect(
      await pixel(page, (150 * width) / 1920, (120 * width) / 1920),
    ).toEqual([20, 120, 180, 255]);
    await page.evaluate(() =>
      window.sceneHarness.playback?.("play", { stepId: "intro" }),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => window.sceneHarness.playbackState?.()?.sample.snapshot.timeMs,
        ),
      )
      .toBeGreaterThan(120);
    const paused = await page.evaluate(() =>
      window.sceneHarness.playback?.("pause"),
    );
    expect(requests).toEqual(["large"]);
    expect((await prepare(page, input))?.status).toBe("ready");
    const restored = await page.evaluate(
      (snapshot) => window.sceneHarness.playback?.("restore", { snapshot }),
      paused?.sample.snapshot,
    );
    expect(restored?.sample).toEqual(paused?.sample);
    expect(restored?.frame.key).toBe(paused?.frame.key);
    const laterStart = { ...input, startStepId: "hold" };
    expect((await prepare(page, laterStart))?.status).toBe("ready");
    await expect(
      page.evaluate(
        (snapshot) => window.sceneHarness.playback?.("restore", { snapshot }),
        paused?.sample.snapshot,
      ),
    ).rejects.toThrow(/source_mismatch/);
    await page.evaluate(() => window.sceneHarness.playback?.("cut"));
    expect(
      (await pixel(page, (150 * width) / 1920, (120 * width) / 1920))[3],
    ).toBe(0);
    expect(errors).toEqual([]);
  });
}

test("motion preparation rejects an image that fits the still but cannot cover an intermediate scale peak", async ({
  page,
}) => {
  const { input } = nativeMotionFixture();
  await page.route("**/motion-small.png", (route) =>
    route.fulfill({ contentType: "image/png", body: image(256) }),
  );
  await open(page, 1920);
  await page.evaluate(
    (value) => window.sceneHarness.setInput(value),
    input.input,
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  const failed = await prepare(page, input);
  expect(failed?.status).toBe("error");
  if (failed?.status === "error")
    expect(failed.diagnostics[0]?.code).toBe("image_resolution_insufficient");
  expect(
    await page.evaluate(() => window.sceneHarness.playbackState?.()),
  ).toBeNull();
  expect((await pixel(page, 150, 120))[3]).toBe(0);
  // An explicit authoring upscale policy remains visibly diagnostic.
  input.input.output.imageQuality = "allow-upscale";
  const warned = await prepare(page, input);
  expect(warned?.status).toBe("ready");
  if (warned?.status === "ready")
    expect(
      warned.diagnostics.some(
        (d) => d.code === "image_resolution_insufficient",
      ),
    ).toBe(true);
});

test("a caller edit during preparation cannot change the prepared program or its identity", async ({
  page,
}) => {
  const { input } = nativeMotionFixture();
  await page.route("**/motion-small.png", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await route.fulfill({ contentType: "image/png", body: image(1024) });
  });
  await open(page, 1920);
  const state = await page.evaluate(async (value) => {
    const pending = window.sceneHarness.prepareMotion?.(value);
    const track = value.program.motion.steps[0]?.tracks[0];
    if (!track?.keyframes?.scale?.[0]) throw Error("fixture missing");
    track.keyframes.scale[0].value = 4;
    return pending;
  }, input);
  expect(state?.key).toBe(nativeMotionInputKey(input));
  const sampled = await page.evaluate(() =>
    window.sceneHarness.playback?.("seek", { stepId: "intro", timeMs: 500 }),
  );
  expect(sampled?.sample.frame?.photo?.scale).toBe(3);
});

test("failed fetch clears the staged player; explicit retry can prepare again", async ({
  page,
}) => {
  const { input } = nativeMotionFixture();
  let fail = true;
  await page.route("**/motion-small.png", (route) =>
    fail
      ? route.fulfill({ status: 503, body: "unavailable" })
      : route.fulfill({ contentType: "image/png", body: image(1024) }),
  );
  await open(page, 1920);
  expect((await prepare(page, input))?.status).toBe("error");
  expect(
    await page.evaluate(() => window.sceneHarness.playbackState?.()),
  ).toBeNull();
  fail = false;
  expect((await prepare(page, input))?.status).toBe("ready");
  expect(
    (
      await page.evaluate(() =>
        window.sceneHarness.playback?.("seek", {
          stepId: "intro",
          timeMs: 500,
        }),
      )
    )?.frame.status,
  ).toBe("ready");
});
