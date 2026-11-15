import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { inputKey, type RenderInput } from "@webcg/contracts";
import { mediaFixture } from "../fixtures/media";
import { compare, decode } from "./helpers";
import "../harness";

async function open(page: Page, standalone = false) {
  await page.goto(standalone ? "http://127.0.0.1:4277" : "/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
}
async function show(page: Page, input: RenderInput, count = 5) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          Object.values(window.sceneHarness.states()).filter(
            (s) => s.status === "ready" && s.key === key,
          ).length,
        inputKey(input),
      ),
    )
    .toBe(count);
  return page.evaluate(() => Object.values(window.sceneHarness.states()));
}
async function fail(page: Page, input: RenderInput, code: string, count = 5) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        (code) =>
          Object.values(window.sceneHarness.states()).filter(
            (s) =>
              s.status === "error" &&
              s.diagnostics.some((d) => d.code === code),
          ).length,
        code,
      ),
    )
    .toBe(count);
  expect(
    await page.evaluate(() => {
      try {
        window.sceneHarness.capture("editor");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
}
function pixel(png: ReturnType<typeof decode>, x: number, y: number) {
  return [
    ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
  ];
}

test("cropped family pixels and receipt match all surfaces; output selects HD/UHD independently of camera and DPR", async ({
  page,
}) => {
  await open(page);
  const { input } = mediaFixture();
  const requests: string[] = [];
  page.on("request", (r) => {
    if (/media-(hd|uhd)\.png/.test(r.url())) requests.push(r.url());
  });
  const states = await show(page, input);
  for (const state of states)
    if (state.status === "ready") {
      expect(state.images[0]).toMatchObject({
        variantId: "hd",
        actualPixels: { width: 1920, height: 1080 },
        sourceRect: { x: 480, y: 270, width: 960, height: 540 },
        destinationRect: { x: 0, y: 0, width: 960, height: 540 },
        requiredPixels: { width: 960, height: 540 },
        upscaled: false,
      });
      expect(state.diagnostics).toEqual([]);
    }
  expect(requests.some((url) => url.includes("media-uhd"))).toBe(false);
  const png = await compare(page);
  expect(pixel(png, 100, 50)).toEqual([240, 40, 20, 255]);
  expect(pixel(png, 400, 50)).toEqual([20, 200, 60, 255]);
  expect(pixel(png, 100, 200)).toEqual([30, 70, 240, 255]);
  expect(pixel(png, 400, 200)).toEqual([240, 200, 30, 255]);
  expect(pixel(png, 600, 100)).toEqual([0, 0, 0, 255]);
  input.output.width = 3840;
  input.output.height = 2160;
  await show(page, input);
  await compare(page);
  const before = await page.evaluate(() => window.sceneHarness.states().editor);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 700, height: 700 },
      dpr: 2,
      camera: { zoom: 1.25, panX: 20, panY: -10 },
    }),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) => s.status === "ready",
          ).length,
      ),
    )
    .toBe(5);
  const after = await page.evaluate(() => window.sceneHarness.states().editor);
  expect(before?.status).toBe("ready");
  expect(after?.status).toBe("ready");
  if (before?.status === "ready" && after?.status === "ready") {
    expect(after.images).toEqual(before.images);
    expect(after.images[0]?.variantId).toBe("uhd");
  }
});

for (const fit of ["contain", "cover", "stretch"] as const)
  test(`independent crop/fit pixel probes: ${fit}`, async ({ page }) => {
    await open(page);
    const { input, node } = mediaFixture();
    input.document.width = 600;
    input.document.height = 600;
    input.output.width = 600;
    input.output.height = 600;
    node.width = 400;
    node.height = 400;
    node.fit = fit;
    node.crop = { x: 0, y: 0, width: 0.5, height: 1 }; // left half: red above blue, no green/yellow
    await page.evaluate(() =>
      window.sceneHarness.configure({ viewport: { width: 600, height: 600 } }),
    );
    await show(page, input);
    const png = await compare(page);
    expect(pixel(png, 200, 100)).toEqual([240, 40, 20, 255]);
    expect(pixel(png, 200, 300)).toEqual([30, 70, 240, 255]);
    expect(pixel(png, 5, 100)).toEqual(
      fit === "contain" ? [0, 0, 0, 255] : [240, 40, 20, 255],
    );
    expect(pixel(png, 410, 100)).toEqual([0, 0, 0, 255]);
    expect(
      await page.evaluate(() => window.sceneHarness.input().document),
    ).toEqual(input.document);
  });

test("native HD/UHD render selected source pixels directly and attach captures", async ({
  page,
}, testInfo) => {
  await open(page, true);
  const { input } = mediaFixture();
  for (const scale of [1, 2]) {
    input.output.width = 1920 * scale;
    input.output.height = 1080 * scale;
    await page.evaluate(
      (output) =>
        window.sceneHarness.configure({
          viewport: { width: output.width, height: output.height },
          dpr: 1,
        }),
      input.output,
    );
    const states = await show(page, input, 1);
    const capture = await page.evaluate(() =>
      window.sceneHarness.capture("renderer"),
    );
    expect([capture.width, capture.height]).toEqual([
      1920 * scale,
      1080 * scale,
    ]);
    const png = decode(capture.dataUrl);
    expect(pixel(png, 100 * scale, 100 * scale)).toEqual([240, 40, 20, 255]);
    expect(pixel(png, 800 * scale, 400 * scale)).toEqual([240, 200, 30, 255]);
    expect(
      states[0]?.status === "ready" && states[0].images[0]?.variantId,
    ).toBe(scale === 1 ? "hd" : "uhd");
    await testInfo.attach(`crop-native-${scale}.png`, {
      body: Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
      contentType: "image/png",
    });
  }
});

test("strict shortages block capture; explicit upscale reports demand for family and direct assets", async ({
  page,
}) => {
  await open(page);
  const { input, family, node } = mediaFixture();
  family.variants = family.variants.slice(0, 1);
  input.output.width = 3840;
  input.output.height = 2160;
  await fail(page, input, "image_resolution_insufficient");
  input.output.imageQuality = "allow-upscale";
  for (const source of [
    { type: "family", family: { id: "photo", revision: 1 } },
    { type: "asset", asset: { id: "hd", revision: 1 } },
  ] as const) {
    node.source = source;
    const states = await show(page, input);
    for (const state of states)
      if (state.status === "ready") {
        expect(state.images[0]).toMatchObject({
          upscaled: true,
          requiredPixels: { width: 1920, height: 1080 },
          sourceRect: { width: 960, height: 540 },
        });
        expect(state.diagnostics[0]).toMatchObject({
          code: "image_resolution_insufficient",
          nodeId: node.id,
        });
        expect(state.images[0]?.sha256 === undefined).toBe(
          source.type === "asset",
        );
      }
    input.output.imageQuality = "strict";
    await fail(page, input, "image_resolution_insufficient");
    input.output.imageQuality = "allow-upscale";
  }
});

for (const kind of ["hash", "dimensions", "decode", "404"] as const)
  test(`selected family ${kind} failure never falls back and retries same input`, async ({
    page,
  }) => {
    await open(page);
    const { input, family } = mediaFixture();
    const variant = family.variants[0];
    if (!variant) throw new Error("missing variant");
    const codes = {
      hash: "image_hash_mismatch",
      dimensions: "image_dimensions_mismatch",
      decode: "image_decode_failed",
      "404": "image_fetch_failed",
    };
    if (kind === "dimensions") {
      variant.pixelWidth = 1600;
      variant.pixelHeight = 900;
      input.output.imageQuality = "allow-upscale";
      family.variants = [variant];
    }
    if (kind === "decode")
      variant.sha256 = createHash("sha256").update("broken").digest("hex");
    const goodHash = variant.sha256;
    if (kind === "hash") variant.sha256 = "0".repeat(64);
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("media-uhd")) requests.push(r.url());
    });
    if (kind === "decode" || kind === "404")
      await page.route("**/media-hd.png", (route) =>
        route.fulfill({ status: kind === "404" ? 404 : 200, body: "broken" }),
      );
    await fail(page, input, codes[kind]);
    expect(requests).toEqual([]);
    await page.unrouteAll();
    if (kind === "hash") variant.sha256 = goodHash;
    if (kind === "dimensions") {
      variant.pixelWidth = 1920;
      variant.pixelHeight = 1080;
    }
    if (kind === "decode")
      variant.sha256 = mediaFixture().family.variants[0]?.sha256 ?? "";
    await show(page, input);
    await compare(page);
  });

test("image data replaces authored source without downloads or crop mutation", async ({
  page,
}) => {
  await open(page);
  const { input, node } = mediaFixture();
  node.source = { type: "asset", asset: { id: "unused", revision: 1 } };
  node.fieldId = "photo";
  input.document.assets.push({
    id: "unused",
    revision: 1,
    url: "/must-not-fetch.png",
  });
  input.document.fields.push({
    type: "image",
    id: "photo",
    label: "사진",
    required: true,
  });
  input.data.values.photo = {
    type: "family",
    family: { id: "photo", revision: 1 },
  };
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("must-not-fetch")) requests.push(r.url());
  });
  await show(page, input);
  input.data.revision++;
  input.data.values.photo = {
    type: "asset",
    asset: { id: "uhd", revision: 1 },
  };
  await show(page, input);
  await compare(page);
  expect(requests).toEqual([]);
  expect(
    await page.evaluate(() => window.sceneHarness.input().document),
  ).toEqual(input.document);
});

test("known individual and active bitmap budgets reject before selected requests", async ({
  page,
}) => {
  await open(page);
  for (const count of [1, 3]) {
    const { input, family, node } = mediaFixture();
    family.canonicalWidth = 1;
    family.canonicalHeight = 1;
    const variant = family.variants[0];
    if (!variant) throw new Error("missing variant");
    variant.pixelWidth = count === 1 ? 5000 : 4096;
    variant.pixelHeight = variant.pixelWidth;
    family.variants = [variant];
    input.document.elements = [];
    input.document.assetFamilies = [];
    input.document.assets = [];
    for (let i = 0; i < count; i++) {
      input.document.assets.push({
        id: `large-${i}`,
        revision: 1,
        url: `/large-${i}.png`,
      });
      input.document.assetFamilies.push({
        ...family,
        id: `family-${i}`,
        variants: [{ ...variant, asset: { id: `large-${i}`, revision: 1 } }],
      });
      input.document.elements.push({
        ...node,
        id: `node-${i}`,
        source: { type: "family", family: { id: `family-${i}`, revision: 1 } },
      });
    }
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/large-")) requests.push(r.url());
    });
    await fail(page, input, "image_budget_exceeded");
    expect(requests).toEqual([]);
  }
});

for (const lateFailure of [false, true])
  test(`crop/data/output changes supersede delayed family ${lateFailure ? "failure" : "success"}`, async ({
    page,
  }) => {
    await open(page);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested = 0,
      settled = 0;
    await page.route("**/media-delayed.png", async (route) => {
      requested++;
      await gate;
      await route.fulfill(
        lateFailure
          ? { status: 404 }
          : {
              path: "tests/v2/fixtures/assets/media-hd.png",
              contentType: "image/png",
            },
      );
      settled++;
    });
    const { input, node } = mediaFixture();
    const hd = input.document.assets[0];
    if (!hd) throw new Error("missing asset");
    hd.url = "/media-delayed.png";
    await page.evaluate((input) => window.sceneHarness.setInput(input), input);
    await expect.poll(() => requested).toBe(5);
    expect(
      await page.evaluate(() => {
        try {
          window.sceneHarness.capture("thumbnail");
          return false;
        } catch {
          return true;
        }
      }),
    ).toBe(true);
    node.crop = { x: 0, y: 0.5, width: 0.5, height: 0.5 };
    node.fieldId = "replacement";
    input.document.fields.push({
      type: "image",
      id: "replacement",
      label: "사진",
      required: true,
    });
    input.data.values.replacement = {
      type: "asset",
      asset: { id: "uhd", revision: 1 },
    };
    input.data.revision++;
    input.output.width = 3840;
    input.output.height = 2160;
    await show(page, input);
    const before = await page.evaluate(() =>
      window.sceneHarness.capture("thumbnail"),
    );
    const png = await compare(page);
    expect(pixel(png, 100, 100)).toEqual([30, 70, 240, 255]);
    release();
    await expect.poll(() => settled).toBe(5);
    await page.waitForLoadState("networkidle");
    expect(
      await page.evaluate(() => window.sceneHarness.capture("thumbnail")),
    ).toEqual(before);
    const states = await page.evaluate(() =>
      Object.values(window.sceneHarness.states()),
    );
    for (const state of states)
      if (state.status === "ready") {
        expect(state.images[0]?.asset.id).toBe("uhd");
        expect(state.bitmapPixels).toBe(3840 * 2160);
      }
  });
