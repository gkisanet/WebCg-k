import { expect, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  formatEditorTextRange,
  type RenderInput,
  RUNTIME_VERSION,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import { compositeFixture, rect } from "../fixtures/compositing";
import { fixture } from "../fixtures/scene";
import { staticEditorFixture } from "../fixtures/static-editor";
import "../harness";

function input() {
  const value = compositeFixture();
  value.document.schemaVersion = 6;
  value.document.elements = [];
  return value;
}

test("compiled solid alpha multiplies element opacity and retains transparent output", async ({
  page,
}) => {
  const { draft, source } = staticEditorFixture();
  const node = source.document.elements.find((n) => n.id === "backdrop");
  if (!node) throw Error("backdrop fixture");
  source.document.elements = [
    {
      ...node,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      color: "#ff000080",
      opacity: 50,
    },
  ];
  source.document.groups = [];
  source.document.fields = [];
  source.document.background = "#00000000";
  const value: RenderInput = {
    document: compileStaticEditor(source, draft.scene),
    data: { revision: 1, values: {} },
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
  await render(page, value);
  expect(await pixel(page, 20, 20)).toEqual([255, 0, 0, 64]);
  const solid = source.document.elements[0];
  if (!solid) throw Error("solid fixture");
  solid.color = "#ff000000";
  source.document.background = "#0000ff40";
  value.document = compileStaticEditor(source, draft.scene);
  value.data.revision++;
  await page.evaluate((next) => window.sceneHarness.setInput(next), value);
  await expect.poll(() => pixel(page, 20, 20)).toEqual([0, 0, 255, 64]);
});

test("a compiled editor document renders saved paint/photo/type and explicit shared-field updates", async ({
  page,
}) => {
  const { draft, source } = staticEditorFixture();
  const name = source.document.elements.find((n) => n.id === "name");
  if (!name) throw new Error("name fixture required");
  source.document.elements.push({
    ...structuredClone(name),
    id: "repeat-name",
    y: 760,
    text: "별도 제작 기본값",
  });
  const value: RenderInput = {
    document: compileStaticEditor(source, draft.scene),
    data: { revision: 1, values: {} },
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
  await render(page, value);
  const text = () =>
    page.evaluate(() => {
      const state = window.sceneHarness.states().renderer;
      return state?.status === "ready"
        ? Object.fromEntries(
            state.text.map((node) => [
              node.id,
              node.lines.map((line) => line.text).join(""),
            ]),
          )
        : null;
    });
  expect(await text()).toMatchObject({
    name: "김민서",
    "repeat-name": "별도 제작 기본값",
  });
  expect(await pixel(page, 5, 5)).toEqual([234, 232, 223, 255]);
  value.data = { revision: 2, values: { headline: "속보" } };
  await page.evaluate((next) => window.sceneHarness.setInput(next), value);
  await expect
    .poll(text)
    .toMatchObject({ name: "속보", "repeat-name": "속보" });
  expect(source.document.elements.at(-1)?.text).toBe("별도 제작 기본값");
  await page.locator("#scene").screenshot({
    path: ".local/v2/static-editor-connection/compiled-source-renderer.png",
  });
});
for (const width of [1920, 3840]) {
  test(`partial font, color, underline and highlight retain fitted geometry in native ${width} output`, async ({
    page,
  }) => {
    const { draft, source } = staticEditorFixture();
    const original = source.document.elements.find((n) => n.id === "name");
    if (!original) throw Error("name");
    const text = "방송 그래픽 👩‍👧 안내";
    const node = {
      ...original,
      fieldId: undefined,
      groupId: undefined,
      text,
      x: 80,
      y: 80,
      width: 650,
      height: 260,
      fontSize: 140,
      minFontSize: 28,
      lineHeight: 125,
      letterSpacing: 6,
      fill: null,
      stroke: null,
      shadow: null,
      textFit: "shrink" as const,
      textFormatting: formatEditorTextRange(text, null, 0, 2, {
        font: { family: "suit", weight: 400 },
        color: "#ff0000",
        underline: true,
        highlight: "#ffe58a",
      }),
    };
    source.document.elements = [node];
    source.document.groups = [];
    source.document.fields = [];
    const before = JSON.stringify(source);
    const value: RenderInput = {
      document: compileStaticEditor(source, draft.scene),
      data: { revision: 1, values: {} },
      output: {
        width,
        height: (width * 9) / 16,
        imageQuality: "allow-upscale",
      },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    await render(page, value);
    await page.evaluate(
      (width) =>
        window.sceneHarness.configure({
          viewport: { width, height: (width * 9) / 16 },
          dpr: 1,
        }),
      width,
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("ready");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.querySelector<HTMLCanvasElement>("#scene")?.width,
        ),
      )
      .toBe(width);
    const result = await page.evaluate(() => {
      const state = window.sceneHarness.states().renderer;
      if (state?.status !== "ready") throw Error("not ready");
      const context = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!context) throw Error("canvas");
      const data = context.getImageData(
        0,
        0,
        context.canvas.width,
        context.canvas.height,
      ).data;
      let red = 0,
        yellow = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (
          (data[i] ?? 0) > 230 &&
          (data[i + 1] ?? 255) < 30 &&
          (data[i + 2] ?? 255) < 30 &&
          data[i + 3] === 255
        )
          red++;
        if (
          data[i] === 255 &&
          data[i + 1] === 229 &&
          data[i + 2] === 138 &&
          data[i + 3] === 255
        )
          yellow++;
      }
      return { node: state.text[0], red, yellow, width: context.canvas.width };
    });
    expect(result.width).toBe(width);
    expect(result.red).toBeGreaterThan(40);
    expect(result.yellow).toBeGreaterThan(100);
    expect(result.node).toMatchObject({
      overflow: false,
      shrunk: true,
      lines: [
        {
          text,
          runs: [
            {
              text: "방송",
              style: {
                color: "#ff0000",
                underline: true,
                highlight: "#ffe58a",
              },
            },
            { text: " 그래픽 👩‍👧 안내" },
          ],
        },
      ],
    });
    expect(result.node?.fontSize).toBeLessThan(140);
    expect(await pixel(page, 3, 3)).toEqual([0, 0, 0, 0]);
    expect(JSON.stringify(source)).toBe(before);
    await page.locator("#scene").screenshot({
      path: `.local/v2/static-editor-connection/partial-renderer-${width}.png`,
    });
  });
}
async function render(page: Page, value: RenderInput) {
  await page.goto("/");
  // The development entry installs the harness after its module import resolves.
  await page.waitForFunction(
    () =>
      typeof window.sceneHarness?.configure === "function" &&
      typeof window.sceneHarness?.setInput === "function",
  );
  await page.evaluate((value) => {
    window.sceneHarness.configure({
      viewport: { width: 640, height: 360 },
      dpr: 1,
    });
    window.sceneHarness.setInput(value);
  }, value);
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
}
async function pixel(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ x, y }) => {
      const context = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!context) throw new Error("no renderer");
      return [...context.getImageData(x, y, 1, 1).data];
    },
    { x, y },
  );
}

for (const type of ["linear", "radial"] as const) {
  test(`${type} gradient agrees with the reviewed normalized SVG on a wide shape`, async ({
    page,
  }) => {
    const value = input();
    value.document.elements = [
      rect("gradient", 20, 20, 500, 180, "#ffffff", {
        appearance: {
          gradient: {
            type,
            start: { x: 0.2, y: 0.3 },
            end: { x: 0.9, y: 0.8 },
            stops: [
              { offset: 0, color: "#ff0000", opacity: 1 },
              { offset: 0.5, color: "#00ff00", opacity: 0.5 },
              { offset: 1, color: "#0000ff", opacity: 1 },
            ],
          },
        },
      }),
    ];
    await render(page, value);
    const comparison = await page.evaluate(async (type) => {
      const common =
        'id="paint" gradientUnits="userSpaceOnUse" gradientTransform="scale(500 180)"';
      const gradient =
        type === "linear"
          ? `<linearGradient ${common} x1="0.2" y1="0.3" x2="0.9" y2="0.8">`
          : `<radialGradient ${common} cx="0.2" cy="0.3" r="${Math.hypot(0.7, 0.5)}">`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><g transform="translate(20 20)"><defs>${gradient}<stop offset="0%" stop-color="#ff0000"/><stop offset="50%" stop-color="#00ff00" stop-opacity="0.5"/><stop offset="100%" stop-color="#0000ff"/></${type}Gradient></defs><rect width="500" height="180" fill="url(#paint)"/></g></svg>`;
      const image = new Image();
      image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      await image.decode();
      const reference = document.createElement("canvas");
      reference.width = 640;
      reference.height = 360;
      const expected = reference.getContext("2d");
      const actual = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!expected || !actual) throw new Error("canvas unavailable");
      expected.drawImage(image, 0, 0);
      const a = actual.getImageData(22, 22, 496, 176).data,
        b = expected.getImageData(22, 22, 496, 176).data;
      let maximum = 0,
        bad = 0;
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
        maximum = Math.max(maximum, delta);
        if (delta > 3) bad++;
      }
      return { maximum, bad };
    }, type);
    expect(comparison.bad, JSON.stringify(comparison)).toBe(0);
    await page.screenshot({
      path: `.local/v2/static-editor-foundation/renderer-${type}.png`,
    });
  });
}

test("rounded stroke, compound hole and opacity retain ink outside the selection box", async ({
  page,
}) => {
  const value = input();
  value.document.elements = [
    rect("round", 30, 40, 120, 80, "#ff0000", {
      opacity: 0.5,
      appearance: {
        radius: 20,
        stroke: { color: "#00ff00", opacity: 1, width: 10 },
      },
    }),
    rect("compound", 200, 40, 120, 80, "#0000ff", {
      appearance: {
        rings: [
          [
            [0, 0],
            [120, 0],
            [120, 80],
            [0, 80],
          ],
          [
            [20, 20],
            [100, 20],
            [100, 60],
            [20, 60],
          ],
        ],
      },
    }),
  ];
  await render(page, value);
  expect(await pixel(page, 80, 37)).toEqual([0, 255, 0, 128]);
  expect(await pixel(page, 80, 70)).toEqual([255, 0, 0, 128]);
  expect((await pixel(page, 30, 40))[3]).toBe(0);
  expect(await pixel(page, 210, 50)).toEqual([0, 0, 255, 255]);
  expect((await pixel(page, 230, 70))[3]).toBe(0);
  const state = await page.evaluate(
    () => window.sceneHarness.states().renderer,
  );
  expect(state?.status).toBe("ready");
  if (state?.status === "ready")
    expect(state.buffers.peakPixels).toBeLessThanOrEqual(
      state.buffers.plannedPeakPixels,
    );
});

test("image correction affects prepared output, preserves alpha and invalidates the frame cache", async ({
  page,
}) => {
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 100;
    png.data[i + 1] = 150;
    png.data[i + 2] = 200;
    png.data[i + 3] = 255;
  }
  await page.route("**/adjust.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PNG.sync.write(png) }),
  );
  const value = input();
  value.document.assets = [{ id: "photo", revision: 1, url: "/adjust.png" }];
  const { fill: _fill, ...geometry } = rect("photo", 20, 20, 16, 16, "#000000");
  value.document.elements = [
    {
      ...geometry,
      type: "image",
      source: { type: "asset", asset: { id: "photo", revision: 1 } },
      fieldId: null,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      fit: "contain",
      appearance: {
        imageAdjust: { brightness: 0, contrast: 0, saturation: -100 },
      },
    },
  ];
  await render(page, value);
  expect(await pixel(page, 25, 25)).toEqual([143, 143, 143, 255]);
  const node = value.document.elements[0];
  if (node?.type !== "image") throw new Error("fixture");
  node.appearance = {
    imageAdjust: { brightness: 0, contrast: 0, saturation: 0 },
  };
  await page.evaluate((value) => window.sceneHarness.setInput(value), value);
  await expect.poll(() => pixel(page, 25, 25)).toEqual([100, 150, 200, 255]);
});

for (const width of [1920, 3840]) {
  test(`native ${width} output retains gradient and transparent background`, async ({
    page,
  }) => {
    const value = input();
    value.output = { width, height: (width * 9) / 16, imageQuality: "strict" };
    value.document.elements = [
      rect("native", 100, 50, 200, 100, "#ffffff", {
        appearance: {
          gradient: {
            type: "linear",
            start: { x: 0, y: 0 },
            end: { x: 1, y: 0 },
            stops: [
              { offset: 0, color: "#ff0000", opacity: 1 },
              { offset: 1, color: "#0000ff", opacity: 1 },
            ],
          },
        },
      }),
    ];
    await render(page, value);
    await page.evaluate(
      (width) =>
        window.sceneHarness.configure({
          viewport: { width, height: (width * 9) / 16 },
          dpr: 1,
        }),
      width,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => document.querySelector<HTMLCanvasElement>("#scene")?.width,
        ),
      )
      .toBe(width);
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("ready");
    const middle = await pixel(page, (width * 200) / 640, (width * 100) / 640);
    expect(middle[0]).toBeGreaterThanOrEqual(126);
    expect(middle[0]).toBeLessThanOrEqual(129);
    expect(middle[2]).toBeGreaterThanOrEqual(126);
    expect(middle[2]).toBeLessThanOrEqual(129);
    expect(middle[3]).toBe(255);
    expect((await pixel(page, 0, 0))[3]).toBe(0);
  });
}

for (const width of [1920, 3840]) {
  test(`native ${width} empty photos are transparent, share one bitmap and retain strict checks for real photos`, async ({
    page,
  }) => {
    let emptyRequests = 0,
      photoRequests = 0;
    await page.route("**/empty-placeholder.png", async (route) => {
      emptyRequests++;
      await route.abort();
    });
    const photo = new PNG({ width: 1024, height: 1024 });
    for (let i = 0; i < photo.data.length; i += 4) {
      photo.data[i + 2] = 255;
      photo.data[i + 3] = 255;
    }
    await page.route("**/normal-photo.png", async (route) => {
      photoRequests++;
      await route.fulfill({
        contentType: "image/png",
        body: PNG.sync.write(photo),
      });
    });
    const small = new PNG({ width: 1, height: 1 });
    small.data.set([255, 0, 0, 255]);
    await page.route("**/small-photo.png", (route) =>
      route.fulfill({ contentType: "image/png", body: PNG.sync.write(small) }),
    );
    const value = input();
    const empty = { id: "empty", revision: 1 };
    const source = { type: "asset" as const, asset: empty };
    value.document.assets = [
      { ...empty, url: "/empty-placeholder.png" },
      { id: "normal", revision: 1, url: "/normal-photo.png" },
      { id: "small", revision: 1, url: "/small-photo.png" },
    ];
    const { fill: _fill, ...geometry } = rect(
      "photo",
      20,
      20,
      120,
      100,
      "#000000",
    );
    const node = {
      ...geometry,
      type: "image" as const,
      source,
      fieldId: "photo",
      crop: { x: 0, y: 0, width: 1, height: 1 },
      fit: "stretch" as const,
      appearance: {
        emptyImage: empty,
        imageAdjust: { brightness: 25, contrast: 0, saturation: 0 },
      },
    };
    value.document.elements = [
      node,
      { ...structuredClone(node), id: "second-photo", x: 200 },
    ];
    value.document.fields = [
      {
        id: "photo",
        label: "사진",
        type: "image",
        required: false,
        default: source,
      },
    ];
    value.output = { width, height: (width * 9) / 16, imageQuality: "strict" };
    await render(page, value);
    await page.evaluate(
      (width) =>
        window.sceneHarness.configure({
          viewport: { width, height: (width * 9) / 16 },
          dpr: 1,
        }),
      width,
    );
    const ready = async () => {
      await expect
        .poll(() =>
          page.evaluate(() => window.sceneHarness.states().renderer?.status),
        )
        .toBe("ready");
      const state = await page.evaluate(
        () => window.sceneHarness.states().renderer,
      );
      if (state?.status !== "ready") throw Error("ready frame required");
      return state;
    };
    const first = await ready();
    expect(first.width).toBe(width);
    expect(first.bitmapPixels).toBe(1);
    expect(first.images).toHaveLength(2);
    for (const receipt of first.images)
      expect(receipt).toMatchObject({
        empty: true,
        actualPixels: { width: 1, height: 1 },
        requiredPixels: { width: 0, height: 0 },
        upscaled: false,
      });
    expect(first.diagnostics).toEqual([]);
    const x = (width * 30) / 640,
      y = (width * 30) / 640;
    expect(await pixel(page, x, y)).toEqual([0, 0, 0, 0]);
    expect(emptyRequests).toBe(0);
    value.data = {
      revision: 2,
      values: {
        photo: { type: "asset", asset: { id: "normal", revision: 1 } },
      },
    };
    await page.evaluate((next) => window.sceneHarness.setInput(next), value);
    const normal = await ready();
    expect(normal.bitmapPixels).toBe(1024 * 1024);
    expect(
      normal.images.every((r) => r.empty === undefined && !r.upscaled),
    ).toBe(true);
    expect(await pixel(page, x, y)).toEqual([0, 0, 255, 255]);
    expect(photoRequests).toBe(1);
    value.data = { revision: 3, values: { photo: source } };
    await page.evaluate((next) => window.sceneHarness.setInput(next), value);
    expect((await ready()).bitmapPixels).toBe(1);
    expect(await pixel(page, x, y)).toEqual([0, 0, 0, 0]);
    value.data = {
      revision: 4,
      values: { photo: { type: "asset", asset: { id: "small", revision: 1 } } },
    };
    await page.evaluate((next) => window.sceneHarness.setInput(next), value);
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("error");
    const rejected = await page.evaluate(
      () => window.sceneHarness.states().renderer,
    );
    expect(
      rejected?.status === "error" &&
        rejected.diagnostics.some(
          (d) => d.code === "image_resolution_insufficient",
        ),
    ).toBe(true);
    value.data = { revision: 5, values: { photo: source } };
    await page.evaluate((next) => window.sceneHarness.setInput(next), value);
    expect((await ready()).bitmapPixels).toBe(1);
    await page.evaluate(() =>
      window.sceneHarness.configure({ forcePrepare: true }),
    );
    expect((await ready()).bitmapPixels).toBe(1);
    expect(emptyRequests).toBe(0);
    await page.locator("#scene").screenshot({
      path: `.local/v2/static-asset-readiness/empty-renderer-${width}.png`,
      omitBackground: true,
    });
  });
}

test("legacy schema 5 and scene/0.7.0 render without rewriting the input", async ({
  page,
}) => {
  const value = compositeFixture();
  value.runtimeVersion = "scene/0.7.0";
  await render(page, value);
  expect(
    await page.evaluate(() => ({
      version: window.sceneHarness.input().document.schemaVersion,
      runtime: window.sceneHarness.input().runtimeVersion,
    })),
  ).toEqual({ version: 5, runtime: "scene/0.7.0" });
  expect(await pixel(page, 460, 30)).toEqual([0, 255, 0, 255]);
});

for (const mode of ["shrink", "wrap"] as const) {
  test(`static ${mode} preserves percent typography, source text and nominal font size`, async ({
    page,
  }) => {
    const source = fixture();
    const node = source.document.elements.find((node) => node.type === "text");
    if (node?.type !== "text") throw new Error("text fixture");
    const value = input();
    value.document.fonts = source.document.fonts;
    value.document.elements = [
      {
        ...node,
        id: "fitted",
        x: 20,
        y: 20,
        width: 320,
        height: 110,
        fontSize: 72,
        lineHeight: 90,
        fieldId: "line",
        text: "제작 기본 문구",
        letterSpacing: 0,
        textFormatting: null,
        layoutText: null,
        wrap: "none",
        verticalAlign: "top",
        align: "left",
        appearance: {
          text: {
            mode,
            minimum: 18,
            maxLines: 2,
            trackingPercent: 12,
            leadingPercent: 150,
          },
        },
      },
    ];
    value.document.fields = [
      {
        id: "line",
        label: "방송 문구",
        type: "string",
        required: false,
        default: "제작 기본 문구",
      },
    ];
    value.data.values = { line: "대한민국 기상 특보 긴급 안내입니다" };
    await render(page, value);
    const first = await page.evaluate(
      () => window.sceneHarness.states().renderer,
    );
    expect(first?.status).toBe("ready");
    if (first?.status !== "ready") throw new Error("not ready");
    const layout = first.text.find((text) => text.id === "fitted");
    expect(layout?.fontSize).toBeLessThan(72);
    expect(layout?.fontSize).toBeGreaterThanOrEqual(18);
    expect(layout?.shrunk).toBe(true);
    expect(layout?.overflow).toBe(false);
    expect(layout?.lines.length).toBeLessThanOrEqual(mode === "shrink" ? 1 : 2);
    expect(layout?.lines[0]?.y).toBeGreaterThanOrEqual(layout?.fontSize ?? 0);
    value.data.values.line = "속보";
    value.data.revision++;
    await page.evaluate((value) => window.sceneHarness.setInput(value), value);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.sceneHarness.states().renderer;
          return state?.status === "ready"
            ? state.text.find((node) => node.id === "fitted")?.fontSize
            : null;
        }),
      )
      .toBe(72);
    expect(
      await page.evaluate(() => {
        const node = window.sceneHarness.input().document.elements[0];
        return node?.type === "text"
          ? {
              text: node.text,
              fontSize: node.fontSize,
              appearance: node.appearance,
            }
          : null;
      }),
    ).toEqual({
      text: "제작 기본 문구",
      fontSize: 72,
      appearance:
        value.document.elements[0]?.type === "text"
          ? value.document.elements[0].appearance
          : undefined,
    });
  });
}
