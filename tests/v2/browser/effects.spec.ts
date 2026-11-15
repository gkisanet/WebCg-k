import { expect, type Page, test } from "@playwright/test";
import { findElement, inputKey, type RenderInput } from "@webcg/contracts";
import { compositeFixture, rect } from "../fixtures/compositing";
import { effectsFixture } from "../fixtures/effects";
import { mediaFixture } from "../fixtures/media";
import { group } from "../fixtures/nested";
import { compare, decode } from "./helpers";
import "../harness";

async function open(page: Page, standalone = false) {
  await page.goto(standalone ? "http://127.0.0.1:4277" : "/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 640, height: 360 },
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
}
function pixel(png: ReturnType<typeof decode>, x: number, y: number) {
  const offset = (Math.floor(y) * png.width + Math.floor(x)) * 4;
  return [...png.data.subarray(offset, offset + 4)];
}
function rgba(
  png: ReturnType<typeof decode>,
  x: number,
  y: number,
  expected: number[],
) {
  const actual = pixel(png, x, y);
  for (const [i, value] of expected.entries())
    expect(
      Math.abs((actual[i] ?? -1000) - value),
      `${x},${y} channel ${i}: ${actual}`,
    ).toBeLessThanOrEqual(1);
}
function alpha(png: ReturnType<typeof decode>, x: number, y: number) {
  return (pixel(png, x, y)[3] ?? 0) / 255;
}

for (const dpr of [1, 1.25, 2])
  test(`mask and ordered effects agree across five surfaces @${dpr}`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(
      (dpr) =>
        window.sceneHarness.configure({
          viewport: { width: 640, height: 360 },
          dpr,
          guides: false,
        }),
      dpr,
    );
    const input = effectsFixture();
    await show(page, input);
    const png = await compare(page);
    rgba(png, 40 * dpr, 60 * dpr, [255, 0, 0, 255]);
    rgba(png, 100 * dpr, 60 * dpr, [0, 255, 0, 255]);
    rgba(png, 170 * dpr, 60 * dpr, [255, 0, 0, 64]);
    rgba(png, 250 * dpr, 60 * dpr, [255, 0, 0, 64]); // White and black mask RGB have the same alpha.
    rgba(png, 270 * dpr, 60 * dpr, [0, 0, 0, 0]);
    rgba(png, 350 * dpr, 60 * dpr, [0, 0, 255, 255]);
    rgba(png, 535 * dpr, 60 * dpr, [255, 0, 0, 255]);
    rgba(png, 85 * dpr, 180 * dpr, [255, 0, 0, 255]);
    rgba(png, 135 * dpr, 180 * dpr, [0, 0, 255, 255]);
    const states = await page.evaluate(() =>
      Object.values(window.sceneHarness.states()),
    );
    for (const state of states)
      if (state.status === "ready") {
        expect(state.buffers.livePixels).toBe(0);
        expect(state.buffers.peakPixels).toBeLessThanOrEqual(
          state.buffers.plannedPeakPixels,
        );
        expect(state.images.find((i) => i.nodeId === "alpha")?.usage).toBe(
          "mask",
        );
      }
  });

test("feather is linear on all edges, follows nested rotation, and preserves mask geometry for hit testing", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  input.document.elements = [
    group(
      "outer",
      [
        rect("feather", 0, 0, 100, 80, "#ff0000", {
          mask: {
            type: "rect",
            x: 0,
            y: 0,
            width: 100,
            height: 80,
            feather: 10,
          },
        }),
      ],
      { x: 300.5, y: 100.5, rotationDeg: 90 },
    ),
  ];
  await show(page, input);
  const png = await compare(page);
  rgba(png, 260, 105, [255, 0, 0, 128]);
  rgba(png, 260, 110, [255, 0, 0, 255]);
  rgba(png, 260, 195, [255, 0, 0, 128]);
  rgba(png, 225, 150, [255, 0, 0, 128]);
  rgba(png, 295, 150, [255, 0, 0, 128]);
  rgba(png, 260, 99, [0, 0, 0, 0]);
  expect(
    await page.evaluate(() => window.sceneHarness.input().document),
  ).toEqual(input.document);
});

test("Gaussian blur follows half-plane CDF, increasing sigma and repeated blur spread without dark RGB", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  const node = rect("edge", 0, 0, 300.5, 220, "#ffffff", {
    effects: [{ id: "gaussian", type: "blur", enabled: true, sigma: 4 }],
  });
  input.document.elements = [node];
  await show(page, input);
  const first = await compare(page);
  for (const [x, expected] of [
    [296, 0.8413],
    [300, 0.5],
    [304, 0.1587],
  ])
    expect(
      Math.abs(alpha(first, x ?? 0, 100) - (expected ?? 0)),
    ).toBeLessThanOrEqual(0.04);
  for (const x of [296, 300, 304])
    expect(pixel(first, x, 100).slice(0, 3)).toEqual([255, 255, 255]);
  node.effects.push({ id: "second", type: "blur", enabled: true, sigma: 4 });
  await show(page, input);
  const twice = await compare(page);
  expect(alpha(twice, 307, 100)).toBeGreaterThan(alpha(first, 307, 100));
  node.effects = [{ id: "larger", type: "blur", enabled: true, sigma: 8 }];
  await show(page, input);
  expect(alpha(await compare(page), 312, 100)).toBeGreaterThan(
    alpha(first, 312, 100),
  );
});

test("mask precedes shadow, own clip follows effects, and parent blur can spread a child clip", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  const node = rect("masked-shadow", 20, 20, 100, 80, "#ffffff", {
    mask: { type: "rect", x: 0, y: 0, width: 50, height: 80, feather: 0 },
    effects: [
      {
        id: "shadow",
        type: "dropShadow",
        enabled: true,
        sigma: 0,
        offsetX: 20,
        offsetY: 0,
        color: "#ff0000",
      },
    ],
  });
  input.document.elements = [node];
  await show(page, input);
  rgba(await compare(page), 85, 60, [255, 0, 0, 255]);
  node.clip = { type: "rect", x: 0, y: 0, width: 50, height: 80 };
  await show(page, input);
  rgba(await compare(page), 85, 60, [0, 0, 0, 0]);
  input.document.elements = [
    group("parent", [node], {
      effects: [{ id: "parent-blur", type: "blur", enabled: true, sigma: 5 }],
    }),
  ];
  await show(page, input);
  expect(alpha(await compare(page), 74, 60)).toBeGreaterThan(0);
});

test("shadow array consumes previous shadow alpha, preserves zero offsets, and order changes output", async ({
  page,
}) => {
  await open(page);
  const input = effectsFixture();
  const node = findElement(input.document.elements, "ordered");
  if (!node) throw new Error("fixture missing");
  input.document.elements = [node];
  await show(page, input);
  const first = await compare(page);
  rgba(first, 135, 180, [0, 0, 255, 255]);
  node.effects.reverse();
  await show(page, input);
  const reordered = await compare(page);
  rgba(reordered, 85, 180, [0, 0, 255, 255]);
  rgba(reordered, 135, 180, [255, 0, 0, 255]);
  node.effects = [
    {
      id: "zero",
      type: "dropShadow",
      enabled: true,
      sigma: 0,
      offsetX: 0,
      offsetY: 0,
      color: "#ff0000",
    },
  ];
  await show(page, input);
  const zero = await compare(page);
  rgba(zero, 25, 180, [255, 255, 255, 255]);
  rgba(zero, 65, 180, [0, 0, 0, 0]);
});

test("native HD/UHD filters use direct backing pixels and keep blur sigma in document units", async ({
  page,
}, testInfo) => {
  await open(page, true);
  const input = effectsFixture();
  for (const scale of [3, 6]) {
    input.output.width = 640 * scale;
    input.output.height = 360 * scale;
    await page.evaluate(
      (output) => window.sceneHarness.configure({ viewport: output, dpr: 1 }),
      input.output,
    );
    await show(page, input, 1);
    const capture = await page.evaluate(() =>
      window.sceneHarness.capture("renderer"),
    );
    const png = decode(capture.dataUrl);
    expect([png.width, png.height]).toEqual([640 * scale, 360 * scale]);
    rgba(png, 170 * scale, 60 * scale, [255, 0, 0, 64]);
    rgba(png, 535 * scale, 60 * scale, [255, 0, 0, 255]);
    expect(Math.abs(alpha(png, 296 * scale, 60 * scale) - 0.1587)).toBeLessThan(
      0.04,
    );
    await testInfo.attach(`effects-native-${png.width}.png`, {
      body: Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
      contentType: "image/png",
    });
  }
});

test("mask families select independently of content crop and reuse verified files", async ({
  page,
}) => {
  await open(page);
  const { input, node } = mediaFixture();
  node.mask = {
    type: "alpha-image",
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    source: node.source,
  };
  input.output.width = 3840;
  input.output.height = 2160;
  await show(page, input);
  const states = await page.evaluate(() =>
    Object.values(window.sceneHarness.states()),
  );
  for (const state of states)
    if (state.status === "ready") {
      expect(state.images.map((i) => [i.usage, i.variantId])).toEqual([
        ["content", "uhd"],
        ["mask", "uhd"],
      ]);
      expect(state.bitmapPixels).toBe(3840 * 2160);
      expect(state.images[1]?.sourceRect).toEqual({
        x: 0,
        y: 0,
        width: 3840,
        height: 2160,
      });
    }
});

test("mask asset failure blocks zero-opacity content and capture, then retries", async ({
  page,
}) => {
  await open(page);
  const input = effectsFixture();
  const node = findElement(input.document.elements, "alpha");
  if (!node) throw new Error("fixture missing");
  input.document.elements = [node];
  node.opacity = 0;
  await page.route("**/alpha-mask.png", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) => s.status === "error" && s.error.includes("mask.source"),
          ).length,
      ),
    )
    .toBe(5);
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
  await page.unrouteAll();
  node.opacity = 1;
  await show(page, input);
  rgba(await compare(page), 170, 60, [255, 0, 0, 64]);
});

test("filter scratch memory is preflighted before allocating a huge blur", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  input.document.elements = [
    rect("large", 0, 0, 4000, 4000, "#ffffff", {
      effects: [{ id: "blur", type: "blur", enabled: true, sigma: 4 }],
    }),
  ];
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) =>
              s.status === "error" &&
              s.error.includes("render_budget_exceeded"),
          ).length,
      ),
    )
    .toBe(5);
  await show(page, effectsFixture());
});

for (const lateFailure of [false, true])
  test(`mask replacement ignores delayed ${lateFailure ? "failure" : "success"} and releases obsolete bitmap ownership`, async ({
    page,
  }) => {
    await open(page);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested = 0,
      settled = 0;
    await page.route("**/delayed-mask.png", async (route) => {
      requested++;
      await gate;
      await route.fulfill(
        lateFailure
          ? { status: 404 }
          : {
              path: "tests/v2/fixtures/assets/alpha-mask.png",
              contentType: "image/png",
            },
      );
      settled++;
    });
    const input = effectsFixture();
    const asset = input.document.assets[0],
      node = findElement(input.document.elements, "alpha");
    if (!asset || !node) throw new Error("fixture missing");
    asset.url = "/delayed-mask.png";
    input.document.elements = [node];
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
    node.mask = {
      type: "rect",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      feather: 10,
    };
    node.effects = [{ id: "new-blur", type: "blur", enabled: true, sigma: 4 }];
    input.output.width = 1280;
    input.output.height = 720;
    input.data.revision++;
    await show(page, input);
    const before = await page.evaluate(() =>
      window.sceneHarness.capture("thumbnail"),
    );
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
        expect(state.images).toHaveLength(0);
        expect(state.bitmapPixels).toBe(0);
        expect(state.buffers.livePixels).toBe(0);
      }
  });

test("rotated Gaussian shadow follows local offset and retains its color on transparent edges", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  input.document.elements = [
    rect("rotated", 300, 20, 100, 80, "#ffffff", {
      rotationDeg: 90,
      effects: [
        {
          id: "shadow",
          type: "dropShadow",
          enabled: true,
          sigma: 4,
          offsetX: 10,
          offsetY: 0,
          color: "#ff0000",
        },
      ],
    }),
  ];
  await show(page, input);
  const png = await compare(page);
  expect(Math.abs(alpha(png, 260, 134) - 0.1587)).toBeLessThan(0.04);
  expect(pixel(png, 260, 134).slice(0, 3)).toEqual([255, 0, 0]);
  rgba(png, 260, 80, [255, 255, 255, 255]);
});

declare global {
  interface Window {
    effectAudit: { fail: boolean; canvases: HTMLCanvasElement[] };
  }
}
test("filter readback failure releases canvases and reservations; repeated frames recover without retained work buffers", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.effectAudit = { fail: false, canvases: [] };
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof get>
    ) {
      if (!this.isConnected && !window.effectAudit.canvases.includes(this))
        window.effectAudit.canvases.push(this);
      return Reflect.apply(get, this, args);
    } as typeof get;
    const read = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (
      ...args: Parameters<typeof read>
    ) {
      if (window.effectAudit.fail && this.canvas.width > 2)
        throw new Error("Injected readback failure");
      return Reflect.apply(read, this, args);
    };
  });
  await open(page);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 640, height: 360 },
      dpr: 1,
      guides: false,
      cache: false,
    }),
  );
  const input = effectsFixture();
  await show(page, input);
  const before = await compare(page);
  for (const frame of page.frames())
    await frame.evaluate(() => {
      window.effectAudit.fail = true;
    });
  input.document.revision++;
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) =>
              s.status === "error" &&
              s.error.includes("render_budget_exceeded"),
          ).length,
      ),
    )
    .toBe(5);
  for (const frame of page.frames()) {
    expect(
      await frame.evaluate(
        () =>
          window.effectAudit.canvases.filter(
            (c) => !c.isConnected && c.width * c.height > 0,
          ).length,
      ),
    ).toBe(0);
    await frame.evaluate(() => {
      window.effectAudit.fail = false;
    });
  }
  for (let i = 0; i < 10; i++) {
    input.document.revision++;
    await show(page, input);
    for (const frame of page.frames())
      expect(
        await frame.evaluate(
          () =>
            window.effectAudit.canvases.filter(
              (c) => !c.isConnected && c.width * c.height > 0,
            ).length,
        ),
      ).toBe(0);
  }
  expect(Buffer.compare((await compare(page)).data, before.data)).toBe(0);
});

test("ignored alpha compositing fails its execution probe instead of presenting unmasked content", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      CanvasRenderingContext2D.prototype,
      "globalCompositeOperation",
    );
    if (!descriptor?.set) throw new Error("missing Canvas descriptor");
    Object.defineProperty(
      CanvasRenderingContext2D.prototype,
      "globalCompositeOperation",
      {
        ...descriptor,
        set(value) {
          descriptor.set?.call(
            this,
            value === "destination-in" ? "source-over" : value,
          );
        },
      },
    );
  });
  await open(page);
  await page.evaluate(
    (input) => window.sceneHarness.setInput(input),
    effectsFixture(),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) =>
              s.status === "error" && s.error.includes("unsupported_effect"),
          ).length,
      ),
    )
    .toBe(5);
  const input = compositeFixture();
  input.document.elements = [rect("plain", 0, 0, 100, 100, "#00ff00")];
  await show(page, input);
  rgba(await compare(page), 50, 50, [0, 255, 0, 255]);
});
