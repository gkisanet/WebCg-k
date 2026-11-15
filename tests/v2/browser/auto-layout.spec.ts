import { expect, type Page, test } from "@playwright/test";
import { inputKey, type RenderInput, walkElements } from "@webcg/contracts";
import type { ReadyFrame } from "@webcg/scene";
import {
  autoLayoutFixture,
  layoutAxis,
  layoutImageFixture,
} from "../fixtures/auto-layout";
import { compare, decode } from "./helpers";
import "../harness";

async function open(page: Page, standalone = true) {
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
async function show(page: Page, input: RenderInput, count = 1) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const states = Object.values(window.sceneHarness.states());
        const error = states.find((state) => state.status === "error");
        if (error?.status === "error") throw new Error(error.error);
        return states.filter(
          (state) => state.status === "ready" && state.key === key,
        ).length;
      }, inputKey(input)),
    )
    .toBe(count);
  return page.evaluate(
    () =>
      Object.values(window.sceneHarness.states()).find(
        (state) => state.status === "ready",
      ) as ReadyFrame,
  );
}
async function capture(page: Page) {
  return page.evaluate(() => window.sceneHarness.capture("renderer").dataUrl);
}
function equalPixels(a: string, b: string) {
  expect([decode(a).width, decode(a).height]).toEqual([
    decode(b).width,
    decode(b).height,
  ]);
  expect(Buffer.compare(decode(a).data, decode(b).data)).toBe(0);
}
async function failure(page: Page, input: RenderInput, code: string) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  const state = await page.evaluate(
    () => window.sceneHarness.states().renderer,
  );
  if (state?.status !== "error") throw new Error("error receipt missing");
  expect(state.diagnostics.some((entry) => entry.code === code)).toBe(true);
  expect(
    await page.evaluate(() => {
      try {
        window.sceneHarness.capture("renderer");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  return state;
}

test("actual font metrics position two background cards identically on all five surfaces", async ({
  page,
}) => {
  await open(page, false);
  const { input } = autoLayoutFixture();
  const original = structuredClone(input);
  const state = await show(page, input, 5);
  const expectedNameWidth = await page.evaluate((name) => {
    const face = Array.from(document.fonts).find(
      (face) => face.status === "loaded",
    );
    if (!face) throw new Error("actual font missing");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("measurement context missing");
      context.font = `normal 400 40px "${face.family}"`;
      context.fontKerning = "normal";
      context.letterSpacing = "0px";
      return context.measureText(name).width + 24;
    } finally {
      canvas.width = canvas.height = 0;
    }
  }, String(input.data.values.name));
  const name = state.layout.nodes.find((node) => node.nodeId === "name-card");
  const title = state.layout.nodes.find((node) => node.nodeId === "title-card");
  expect(name?.resolved.width).toBeCloseTo(expectedNameWidth, 8);
  expect(title?.resolved.x).toBeCloseTo(expectedNameWidth + 16, 8);
  expect(title?.resolved.width).toBeCloseTo(900 - expectedNameWidth - 16, 8);
  for (const receipt of state.layout.nodes.filter((node) => node.lines)) {
    const painted = state.text.find((node) => node.id === receipt.nodeId);
    expect(painted?.overflow).toBe(false);
    expect(painted?.lines.map(({ text, width }) => ({ text, width }))).toEqual(
      receipt.lines,
    );
  }
  await compare(page);
  expect(await page.evaluate(() => window.sceneHarness.input())).toEqual(
    original,
  );
  input.data.revision++;
  input.data.values.name = "홍길동개발자";
  input.data.values.title = "방송그래픽데이터바인딩자동배치검증담당자".repeat(
    2,
  );
  const changed = await show(page, input, 5);
  expect(
    changed.layout.nodes.find((node) => node.nodeId === "title-card")?.resolved
      .x,
  ).toBeGreaterThan(title?.resolved.x ?? 0);
  expect(
    changed.text.find((node) => node.id === "title-text")?.lines,
  ).toHaveLength(2);
  await compare(page);
  expect(input.document).toEqual(original.document);
});

test("solved image size selects the required variant and invalidates effect caches", async ({
  page,
}) => {
  await open(page);
  const { input, row } = layoutImageFixture();
  row.effects = [
    {
      id: "shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 2,
      offsetX: 2,
      offsetY: 2,
      color: "#00000080",
    },
  ];
  const first = await show(page, input);
  expect(first.images[0]?.variantId).toBe("uhd");
  input.data.revision++;
  input.data.values.name = "가나다라마바사";
  const changed = await show(page, input);
  expect(changed.images[0]?.variantId).toBe("hd");
  const photo = changed.layout.nodes.find((node) => node.nodeId === "photo");
  expect(changed.images[0]?.requiredPixels.width).toBeCloseTo(
    photo?.resolved.width ?? 0,
    8,
  );
  expect(changed.geometry.find((node) => node.id === "photo")?.box.width).toBe(
    photo?.resolved.width,
  );
  expect(changed.cache.nodeMisses).toContain("row");
  const cached = await capture(page);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      cache: false,
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
  const off = await show(page, input);
  equalPixels(cached, await capture(page));
  expect(off.layout).toEqual(changed.layout);
  const hdGeometry = off.layout;
  input.output = { ...input.output, width: 3840, height: 2160 };
  const uhd = await show(page, input);
  expect(uhd.layout).toEqual(hdGeometry);
  expect(uhd.images[0]?.variantId).toBe("uhd");
});

for (const kind of ["width", "lines", "cycle", "space"] as const) {
  test(`layout ${kind} failure blocks capture and recovers without authored mutation`, async ({
    page,
  }) => {
    await open(page);
    const { input, name, title, row } = autoLayoutFixture();
    await show(page, input);
    const good = structuredClone(input);
    if (kind === "width") input.data.values.name = "가".repeat(30);
    if (kind === "lines") input.data.values.title = "가".repeat(100);
    if (kind === "cycle" && name.layoutItem)
      name.layoutItem.width = layoutAxis("fill");
    if (kind === "space") row.width = 300;
    const expected = structuredClone(input);
    const error = await failure(
      page,
      input,
      kind === "cycle" ? "layout_cycle" : "layout_overflow",
    );
    const diagnostic = error.diagnostics[0];
    expect(diagnostic?.nodeId).toBeTruthy();
    expect(diagnostic?.path).toMatch(/^elements\.0/);
    if (kind !== "cycle")
      expect(diagnostic?.required).toBeGreaterThan(
        diagnostic?.available ?? Infinity,
      );
    expect(await page.evaluate(() => window.sceneHarness.input())).toEqual(
      expected,
    );
    const restored = await show(page, good);
    expect(restored.text.find((node) => node.id === title.id)?.overflow).toBe(
      false,
    );
  });
}

test("empty background participates in effect and mask bounds with independent pixels", async ({
  page,
}) => {
  await open(page);
  const { input, row } = autoLayoutFixture();
  row.children = [];
  row.x = row.y = 0;
  row.width = row.height = 80;
  row.background = "#ff0000";
  row.opacity = 0.5;
  row.mask = { type: "rect", x: 0, y: 0, width: 40, height: 80, feather: 0 };
  row.effects = [
    {
      id: "shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 0,
      offsetX: 20,
      offsetY: 0,
      color: "#00ff00",
    },
  ];
  row.clip = { type: "rect", x: 0, y: 0, width: 50, height: 80 };
  const result = await show(page, input);
  expect(
    result.compositing.find((node) => node.id === "row")?.buffer,
  ).toBeTruthy();
  const png = decode(await capture(page));
  const pixel = (x: number, y: number) => [
    ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
  ];
  expect(pixel(5, 5)).toEqual([128, 0, 0, 255]);
  expect(pixel(22, 5)).toEqual([0, 128, 0, 255]);
  expect(pixel(28, 5)).toEqual([0, 0, 0, 255]);
  const before = await capture(page);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      cache: false,
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
  await show(page, input);
  equalPixels(before, await capture(page));
});

test("missing required font fails before layout-dependent image requests, then retries", async ({
  page,
}) => {
  await open(page);
  const { input } = layoutImageFixture();
  const font = input.document.fonts[0];
  if (!font) throw new Error("font fixture missing");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/media-(hd|uhd)\.png/.test(request.url())) requests.push(request.url());
  });
  font.url = "/layout-font-failure.woff2";
  await page.route("**/layout-font-failure.woff2", (route) =>
    route.fulfill({ status: 404, body: "missing" }),
  );
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(requests).toEqual([]);
  font.url = "/SUIT-Regular.woff2";
  expect((await show(page, input)).images[0]?.variantId).toBe("uhd");
});

test("late font completion cannot replace the current measured generation", async ({
  page,
}) => {
  await open(page);
  const { input } = autoLayoutFixture();
  const old = structuredClone(input);
  const font = old.document.fonts[0];
  if (!font) throw new Error("font fixture missing");
  font.url = "/SUIT-Regular.woff2?old-layout";
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route("**/*old-layout", async (route) => {
    started = true;
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.evaluate((input) => window.sceneHarness.setInput(input), old);
    await expect.poll(() => started).toBe(true);
    input.data.values.name = "새 이름";
    input.data.revision++;
    const current = await show(page, input);
    const before = await capture(page);
    release();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Array.from(document.fonts).filter(
              (face) => face.status === "loaded",
            ).length,
        ),
      )
      .toBeGreaterThanOrEqual(2);
    expect(
      await page.evaluate(() => window.sceneHarness.states().renderer),
    ).toEqual(current);
    equalPixels(before, await capture(page));
  } finally {
    release();
  }
});

test("font revision changes remeasure geometry and instances preserve their authored definition", async ({
  page,
}) => {
  await open(page);
  const { input } = autoLayoutFixture();
  const first = await show(page, input);
  const font = input.document.fonts[0];
  if (!font) throw new Error("font fixture missing");
  font.revision++;
  for (const { node } of walkElements(input.document.elements))
    if (node.type === "text") {
      node.font.revision = font.revision;
      if (node.fieldId === "name") {
        node.fontSize = 50;
        node.lineHeight = 56;
        node.letterSpacing = 1.5;
      }
    }
  const changed = await show(page, input);
  expect(
    changed.layout.nodes.find((node) => node.nodeId === "name-card")?.resolved
      .width,
  ).toBeGreaterThan(
    first.layout.nodes.find((node) => node.nodeId === "name-card")?.resolved
      .width ?? 0,
  );
  const request = {
    definition: {
      schemaVersion: 1,
      id: "layout-definition",
      revision: 1,
      base: input.document,
      variants: [],
      exposedProperties: [],
    },
    instance: {
      id: "a",
      revision: 1,
      definitionRef: { id: "layout-definition", revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: input.data,
    output: input.output,
    runtimeVersion: input.runtimeVersion,
    timeMs: input.timeMs,
  };
  await page.evaluate(
    (request) => window.sceneHarness.setGraphic(request),
    request,
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.sceneHarness.states().renderer;
        return state?.status === "ready"
          ? state.instance?.provenance.instanceId
          : null;
      }),
    )
    .toBe("a");
  const authored = await page.evaluate(
    () => window.sceneHarness.graphic()?.definition.base,
  );
  expect(authored).toEqual(input.document);
});

test("empty values and explicit newlines use real metrics; missing required data blocks readiness", async ({
  page,
}) => {
  await open(page);
  const { input } = autoLayoutFixture();
  for (const value of ["", "한글\r\nEnglish", "\n"]) {
    input.data.revision++;
    input.data.values.title = value;
    const ready = await show(page, input);
    expect(
      ready.text
        .find((node) => node.id === "title-text")
        ?.lines.map((line) => line.text),
    ).toEqual(value.replace(/\r\n?/g, "\n").split("\n"));
  }
  delete input.data.values.name;
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(
    await page.evaluate(() => {
      try {
        window.sceneHarness.capture("renderer");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  input.data.values.name = "복구";
  await show(page, input);
});

test("image quality is checked against solved width and layout measurement canvases are released", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    const measured: HTMLCanvasElement[] = [];
    Object.assign(window, { layoutMeasuredCanvases: measured });
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof original>
    ) {
      if (this.width === 1 && this.height === 1) measured.push(this);
      return Reflect.apply(original, this, args);
    } as typeof original;
  });
  const { input } = layoutImageFixture();
  const family = input.document.assetFamilies[0];
  if (!family) throw new Error("family missing");
  family.variants = family.variants.filter((variant) => variant.id === "hd");
  await failure(page, input, "image_resolution_insufficient");
  input.data.values.name = "가나다라마바사";
  await show(page, input);
  input.data.values.name = "가".repeat(30);
  await failure(page, input, "layout_overflow");
  const released = await page.evaluate(() => {
    const canvases = (
      window as unknown as { layoutMeasuredCanvases: HTMLCanvasElement[] }
    ).layoutMeasuredCanvases;
    return {
      count: canvases.length,
      released: canvases.every(
        (canvas) => canvas.width === 0 && canvas.height === 0,
      ),
    };
  });
  expect(released.count).toBeGreaterThanOrEqual(3);
  expect(released.released).toBe(true);
});

test("a changed layout supersedes a delayed image selected for the previous width", async ({
  page,
}) => {
  await open(page);
  const { input } = layoutImageFixture();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  let finished = false;
  await page.route("**/media-uhd.png", async (route) => {
    const response = await route.fetch();
    started = true;
    await gate;
    try {
      await route.fulfill({ response });
    } catch {
      /* Superseded request may already be aborted. */
    }
    finished = true;
  });
  try {
    await page.evaluate((input) => window.sceneHarness.setInput(input), input);
    await expect.poll(() => started).toBe(true);
    input.data.values.name = "가나다라마바사";
    input.data.revision++;
    const current = await show(page, input);
    expect(current.images[0]?.variantId).toBe("hd");
    const before = await capture(page);
    release();
    await expect.poll(() => finished).toBe(true);
    expect(
      await page.evaluate(() => window.sceneHarness.states().renderer),
    ).toEqual(current);
    equalPixels(before, await capture(page));
  } finally {
    release();
  }
});

test("a font removed while images load cannot publish fallback text and can be restored", async ({
  page,
}) => {
  await open(page);
  const { input } = layoutImageFixture();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route("**/media-uhd.png", async (route) => {
    const response = await route.fetch();
    started = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.evaluate((input) => window.sceneHarness.setInput(input), input);
    await expect.poll(() => started).toBe(true);
    await page.evaluate(() => {
      for (const face of document.fonts) document.fonts.delete(face);
    });
    release();
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("error");
    expect(
      await page.evaluate(() => {
        try {
          window.sceneHarness.capture("renderer");
          return false;
        } catch {
          return true;
        }
      }),
    ).toBe(true);
    await page.unroute("**/media-uhd.png");
    expect((await show(page, input)).text.every((text) => !text.overflow)).toBe(
      true,
    );
  } finally {
    release();
  }
});
