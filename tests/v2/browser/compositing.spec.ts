import { expect, type Page, test } from "@playwright/test";
import { inputKey, type RenderInput } from "@webcg/contracts";
import { compositeFixture, rect } from "../fixtures/compositing";
import { group } from "../fixtures/nested";
import { fixture } from "../fixtures/scene";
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
function rgba(
  png: ReturnType<typeof decode>,
  x: number,
  y: number,
  expected: number[],
) {
  const offset = (Math.floor(y) * png.width + Math.floor(x)) * 4;
  for (const [channel, value] of expected.entries())
    expect(
      Math.abs((png.data[offset + channel] ?? -1000) - value),
    ).toBeLessThanOrEqual(1);
}
function probes(png: ReturnType<typeof decode>, scale = 1) {
  for (const [x, y, color] of [
    [40, 40, [255, 0, 0, 128]],
    [90, 40, [0, 0, 255, 128]],
    [160, 40, [0, 0, 255, 128]],
    [240, 40, [255, 0, 0, 64]],
    [300, 40, [0, 0, 255, 64]],
    [480, 40, [0, 255, 0, 255]],
    [50, 180, [102, 26, 51, 255]],
    [150, 180, [230, 140, 255, 255]],
    [250, 180, [128, 64, 255, 255]],
    [350, 180, [102, 26, 51, 255]],
    [450, 180, [230, 140, 255, 255]],
  ] as const)
    rgba(png, x * scale, y * scale, [...color]);
}

for (const dpr of [1, 1.25, 2])
  test(`group opacity, nested alpha and isolated blend match independent pixels on five surfaces @${dpr}`, async ({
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
    await show(page, compositeFixture());
    probes(await compare(page), dpr);
    const states = await page.evaluate(() =>
      Object.values(window.sceneHarness.states()),
    );
    for (const state of states)
      if (state.status === "ready") {
        expect(state.buffers.livePixels).toBe(0);
        expect(state.buffers.peakPixels).toBe(state.buffers.plannedPeakPixels);
        expect(
          state.compositing.find((n) => n.id === "half")?.contentBounds?.width,
        ).toBe(150);
        expect(state.geometry.find((n) => n.id === "half")?.box.width).toBe(10);
      }
  });

test("partial-alpha multiply/screen use transparent source-over math", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  for (const mode of ["multiply", "screen"] as const) {
    input.document.elements = [
      group("parent", [
        rect("blue", 0, 0, 100, 100, "#0000ff80"),
        rect("red", 0, 0, 100, 100, "#ff000080", { blendMode: mode }),
      ]),
    ];
    await show(page, input);
    rgba(
      await compare(page),
      50,
      50,
      mode === "multiply" ? [85, 0, 85, 192] : [170, 0, 170, 192],
    );
  }
});

test("rotated isolation applies owning and ancestor clips once, preserves overflow and restores sibling state", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  input.document.elements = [
    group(
      "parent",
      [
        group(
          "rotated",
          [
            rect("red", 0, 0, 100, 60, "#ff0000"),
            rect("blue", 50, 0, 100, 60, "#0000ff"),
          ],
          {
            x: 300,
            y: 100,
            width: 1,
            height: 1,
            rotationDeg: 90,
            opacity: 0.5,
            clip: { type: "rect", x: 20, y: 10, width: 100, height: 40 },
          },
        ),
      ],
      { clip: { type: "rect", x: 0, y: 0, width: 640, height: 200 } },
    ),
    rect("sibling", 350, 100, 50, 50, "#00ff00"),
  ];
  await show(page, input);
  const png = await compare(page);
  rgba(png, 270, 130, [255, 0, 0, 128]);
  rgba(png, 270, 180, [0, 0, 255, 128]);
  for (const [x, y] of [
    [270, 110],
    [270, 210],
    [245, 180],
    [270, 230],
  ])
    rgba(png, x ?? 0, y ?? 0, [0, 0, 0, 0]);
  rgba(png, 370, 120, [0, 255, 0, 255]);
  input.document.elements = [rect("recovery", 0, 0, 640, 360, "#ffffff")];
  await show(page, input);
  rgba(await compare(page), 270, 130, [255, 255, 255, 255]);
});

test("native HD/UHD compositing renders directly with independent alpha/color probes", async ({
  page,
}, testInfo) => {
  await open(page, true);
  const input = compositeFixture();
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
    expect([capture.width, capture.height]).toEqual([
      input.output.width,
      input.output.height,
    ]);
    probes(decode(capture.dataUrl), scale);
    await testInfo.attach(`composite-native-${capture.width}.png`, {
      body: Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
      contentType: "image/png",
    });
  }
});

test("over-budget isolation blocks readiness and capture before assets, then recovers", async ({
  page,
}) => {
  await open(page);
  const baseline = compositeFixture();
  await show(page, baseline);
  const before = await compare(page);
  const input = fixture();
  for (const asset of input.document.assets) asset.url = "/must-not-fetch.png";
  input.document.elements.push(
    group(
      "outer",
      [
        group("inner", [rect("large", 0, 0, 18000, 18000, "#ff0000")], {
          opacity: 0.5,
        }),
      ],
      { opacity: 0.5 },
    ),
  );
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("must-not-fetch")) requests.push(r.url());
  });
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) =>
              s.status === "error" &&
              s.diagnostics.some(
                (d) =>
                  d.code === "render_budget_exceeded" &&
                  d.path.includes("elements"),
              ),
          ).length,
      ),
    )
    .toBe(5);
  expect(requests).toEqual([]);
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
  await show(page, baseline);
  expect(Buffer.compare((await compare(page)).data, before.data)).toBe(0);
});

test("opacity zero still prepares required assets and retains geometry", async ({
  page,
}) => {
  await open(page);
  const input = fixture();
  input.document.elements = [
    group("hidden", input.document.elements, { opacity: 0 }),
  ];
  for (const asset of input.document.assets) asset.url = "/hidden-image.png";
  await page.route("**/hidden-image.png", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (s) => s.status === "error",
          ).length,
      ),
    )
    .toBe(5);
  await page.unrouteAll();
  for (const asset of input.document.assets) asset.url = "/pattern-1.png";
  await show(page, input);
  const states = await page.evaluate(() =>
    Object.values(window.sceneHarness.states()),
  );
  for (const state of states)
    if (state.status === "ready") {
      expect(state.geometry.some((n) => n.id === "pattern")).toBe(true);
      expect(state.images).toHaveLength(1);
      expect(state.buffers.livePixels).toBe(0);
    }
});

test("a silently ignored blend operation fails the pixel probe and capture", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      CanvasRenderingContext2D.prototype,
      "globalCompositeOperation",
    );
    if (!descriptor?.set || !descriptor.get)
      throw new Error("Canvas descriptor missing");
    Object.defineProperty(
      CanvasRenderingContext2D.prototype,
      "globalCompositeOperation",
      {
        ...descriptor,
        set(value) {
          descriptor.set?.call(
            this,
            value === "multiply" || value === "screen" ? "source-over" : value,
          );
        },
      },
    );
  });
  await open(page);
  await page.evaluate(
    (input) => window.sceneHarness.setInput(input),
    compositeFixture(),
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
  const input = compositeFixture();
  input.document.elements = [rect("plain", 0, 0, 100, 100, "#00ff00")];
  await show(page, input);
  rgba(await compare(page), 50, 50, [0, 255, 0, 255]);
});

declare global {
  interface Window {
    bufferAudit: { canvases: HTMLCanvasElement[]; fail: boolean };
  }
}
test("managed canvases release after repeated frames and injected allocation failure, then recover", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.bufferAudit = { canvases: [], fail: false };
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof original>
    ) {
      if (!this.isConnected && !window.bufferAudit.canvases.includes(this))
        window.bufferAudit.canvases.push(this);
      if (
        window.bufferAudit.fail &&
        !this.isConnected &&
        this.width > 2 &&
        this.height > 2
      )
        return null;
      return Reflect.apply(original, this, args);
    } as typeof original;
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
  const input = compositeFixture();
  for (let i = 0; i < 10; i++) {
    input.document.revision++;
    await show(page, input);
    for (const frame of page.frames())
      expect(
        await frame.evaluate(
          () =>
            window.bufferAudit.canvases.filter(
              (c) => !c.isConnected && c.width * c.height > 0,
            ).length,
        ),
      ).toBe(0);
  }
  const before = await compare(page);
  for (const frame of page.frames())
    await frame.evaluate(() => {
      window.bufferAudit.fail = true;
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
              s.diagnostics.some((d) => d.code === "render_budget_exceeded"),
          ).length,
      ),
    )
    .toBe(5);
  for (const frame of page.frames()) {
    expect(
      await frame.evaluate(
        () =>
          window.bufferAudit.canvases.filter(
            (c) => !c.isConnected && c.width * c.height > 0,
          ).length,
      ),
    ).toBe(0);
    await frame.evaluate(() => {
      window.bufferAudit.fail = false;
    });
  }
  await show(page, input);
  expect(Buffer.compare((await compare(page)).data, before.data)).toBe(0);
});

test("explicit group clip covers the completed overlap once at fractional edges", async ({
  page,
}) => {
  await open(page);
  const input = compositeFixture();
  for (const opacity of [1, 0.5]) {
    input.document.elements = [
      group(
        "clipped",
        [
          rect("red", 0, 0, 100, 100, "#ff0000"),
          rect("blue", 0, 0, 100, 100, "#0000ff"),
        ],
        {
          opacity,
          clip: { type: "rect", x: 0.5, y: 0, width: 99, height: 100 },
        },
      ),
    ];
    await show(page, input);
    const png = await compare(page);
    rgba(png, 0, 50, [0, 0, 255, opacity === 1 ? 128 : 64]);
    rgba(png, 50, 50, [0, 0, 255, opacity === 1 ? 255 : 128]);
  }
});
