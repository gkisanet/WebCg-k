import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  type RenderInput,
  RUNTIME_VERSION,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import { ungroupGraphicSelection } from "../../../apps/studio/src/features/graphic-editor/graphic-groups";
import { staticEditorFixture } from "../fixtures/static-editor";
import "../harness";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("group renderer fixture reference");
  return value;
}

function groupedFixture(opaque = false) {
  const { draft, source } = staticEditorFixture();
  const rect = required(
    source.document.elements.find((n) => n.type === "rect"),
  );
  const name = required(source.document.elements.find((n) => n.id === "name"));
  const image = required(
    source.document.elements.find((n) => n.type === "image"),
  );
  const asset = required(draft.scene.assets[0]);
  asset.url = "/group-photo.png";
  source.document.fields = [];
  source.document.elements = [
    {
      ...rect,
      id: "color",
      groupId: "inner",
      fieldId: undefined,
      x: 0,
      y: 0,
      width: 240,
      height: 120,
      rotation: 0,
      opacity: 100,
      hidden: false,
      locked: false,
      radius: 0,
      color: "#2c9a66",
      fill: null,
      stroke: null,
      shadow: null,
    },
    {
      ...name,
      id: "label",
      groupId: "outer",
      fieldId: undefined,
      x: 320,
      y: 220,
      width: 360,
      height: 100,
      text: "안전한 방송",
      fontSize: 48,
      bold: false,
      fontWeight: 400,
      letterSpacing: 0,
      lineHeight: 125,
      align: "left",
      textFit: "none",
      minFontSize: 24,
      maxLines: 2,
      rotation: 0,
      opacity: 100,
      hidden: false,
      locked: false,
      color: "#ffffff",
      fill: null,
      stroke: null,
      shadow: null,
      textFormatting: null,
    },
    {
      ...image,
      id: "photo",
      groupId: "outer",
      fieldId: undefined,
      x: 600,
      y: 0,
      width: 120,
      height: 80,
      rotation: 0,
      opacity: 100,
      hidden: false,
      locked: false,
      source: asset.url,
      fit: "cover",
      imageCrop: null,
      imageAdjust: null,
      fill: null,
      stroke: null,
      shadow: null,
    },
  ];
  source.document.groups = [
    {
      id: "outer",
      name: "송출 묶음",
      frame: {
        x: 400,
        y: 300,
        width: 960,
        height: 480,
        baseX: 0,
        baseY: 0,
        baseWidth: 800,
        baseHeight: 400,
        rotation: 30,
        opacity: opaque ? 100 : 80,
        origin: { x: 0.5, y: 0.5 },
      },
    },
    {
      id: "inner",
      name: "하위 그래픽",
      groupId: "outer",
      frame: {
        x: 80,
        y: 60,
        width: 360,
        height: 120,
        baseX: 0,
        baseY: 0,
        baseWidth: 240,
        baseHeight: 120,
        rotation: -15,
        opacity: opaque ? 100 : 50,
        origin: { x: 0.5, y: 0.5 },
      },
    },
  ];
  return {
    source: staticEditorSourceSchema.parse(source),
    catalog: draft.scene,
  };
}

type Fixture = ReturnType<typeof groupedFixture>;
function input(fixture: Fixture, width: number): RenderInput {
  fixture.catalog.revision++;
  return {
    document: compileStaticEditor(fixture.source, fixture.catalog),
    data: { revision: 1, values: {} },
    output: { width, height: (width * 9) / 16, imageQuality: "strict" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
}

function photoBytes(width: number, height: number) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4)
    png.data.set([100, 150, 200, 255], i);
  return PNG.sync.write(png);
}

async function openRenderer(page: Page, width: number, photoSize = 768) {
  await page.route("**/group-photo.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: photoBytes(photoSize, (photoSize * 2) / 3),
    }),
  );
  for (const face of ["Regular", "Bold"]) {
    const bytes = await readFile(`apps/studio/public/fonts/SUIT-${face}.woff2`);
    await page.route(`**/SUIT-${face}.woff2`, (route) =>
      route.fulfill({ contentType: "font/woff2", body: bytes }),
    );
  }
  await page.setViewportSize({ width, height: (width * 9) / 16 });
  await page.goto("/");
  await page.waitForFunction(
    () =>
      typeof window.sceneHarness?.configure === "function" &&
      typeof window.sceneHarness?.setInput === "function",
  );
  await page.evaluate(
    (width) =>
      window.sceneHarness.configure({
        viewport: { width, height: (width * 9) / 16 },
        dpr: 1,
      }),
    width,
  );
}

async function ready(page: Page, value: RenderInput) {
  await page.evaluate((next) => window.sceneHarness.setInput(next), value);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.sceneHarness.states().renderer;
        return state?.status === "ready" ? state.revision : null;
      }),
    )
    .toBe(value.document.revision);
  return page.evaluate(() => {
    const state = window.sceneHarness.states().renderer;
    if (state?.status !== "ready") throw Error("group frame not ready");
    return state;
  });
}

const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(
    ({ x, y }) => {
      const context = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!context) throw Error("renderer canvas");
      return Array.from(
        context.getImageData(Math.round(x), Math.round(y), 1, 1).data,
      );
    },
    { x, y },
  );

// Independent frame math: outer scale 1.2 around its displayed center (880,540).
// The inner rectangle's center is (260,120) in the outer coordinate system.
function outerPoint(x: number, y: number) {
  const cosine = Math.sqrt(3) / 2;
  return {
    x: 880 + 1.2 * (cosine * (x - 400) - 0.5 * (y - 200)),
    y: 540 + 1.2 * (0.5 * (x - 400) + cosine * (y - 200)),
  };
}
const colorCenter = outerPoint(260, 120),
  photoCenter = outerPoint(660, 40);

function expectRgba(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(4);
  actual.forEach((channel, index) => {
    expect(Math.abs(channel - required(expected[index]))).toBeLessThanOrEqual(
      2,
    );
  });
}

for (const width of [1920, 3840]) {
  test(`compiled nested scale/rotation/alpha and inherited hiding render in native ${width}`, async ({
    page,
  }) => {
    const fixture = groupedFixture(),
      before = structuredClone(fixture.source),
      scale = width / 1920;
    await openRenderer(page, width);
    const baseline = await ready(page, input(fixture, width));
    expect(fixture.source).toEqual(before);
    expect(baseline).toMatchObject({ width, height: (width * 9) / 16 });
    expect(await page.locator("#scene").getAttribute("width")).toBe(`${width}`);
    const photo = required(baseline.images.find((n) => n.nodeId === "photo"));
    expect(photo).toMatchObject({
      actualPixels: { width: 768, height: 512 },
      upscaled: false,
    });
    expect(photo.requiredPixels.width).toBeCloseTo(144 * scale, 8);
    expect(photo.requiredPixels.height).toBeCloseTo(96 * scale, 8);
    expect(baseline.text.find((n) => n.id === "label")).toMatchObject({
      fontSize: 48,
      overflow: false,
      lines: [{ text: "안전한 방송" }],
    });
    expectRgba(
      await pixel(page, colorCenter.x * scale, colorCenter.y * scale),
      [44, 154, 102, 102],
    );
    expectRgba(
      await pixel(page, photoCenter.x * scale, photoCenter.y * scale),
      [100, 150, 200, 204],
    );
    expect(await pixel(page, 50 * scale, 50 * scale)).toEqual([0, 0, 0, 0]);
    expect(await pixel(page, 1900 * scale, 1000 * scale)).toEqual([0, 0, 0, 0]);
    required(
      fixture.source.document.groups.find((g) => g.id === "inner"),
    ).hidden = true;
    await ready(page, input(fixture, width));
    expect(
      await pixel(page, colorCenter.x * scale, colorCenter.y * scale),
    ).toEqual([0, 0, 0, 0]);
    expectRgba(
      await pixel(page, photoCenter.x * scale, photoCenter.y * scale),
      [100, 150, 200, 204],
    );
    required(
      fixture.source.document.groups.find((g) => g.id === "outer"),
    ).hidden = true;
    await ready(page, input(fixture, width));
    expect(
      await pixel(page, photoCenter.x * scale, photoCenter.y * scale),
    ).toEqual([0, 0, 0, 0]);
    fixture.source = before;
    await ready(page, input(fixture, width));
    await page.locator("#scene").screenshot({
      path: `.local/v2/group-snap/renderer-${width}.png`,
      omitBackground: true,
    });
  });
}

test("explicit ungrouping bakes nested affine transforms and retains geometry, text, photo and opaque pixels", async ({
  page,
}) => {
  // Opaque groups isolate geometry preservation from the intentional opacity
  // distribution of explicit ungrouping; overlapping partial alpha is not equal.
  const fixture = groupedFixture(true),
    before = structuredClone(fixture.source);
  await openRenderer(page, 1920);
  const baseline = await ready(page, input(fixture, 1920));
  const baselinePixels = await Promise.all([
    pixel(page, colorCenter.x, colorCenter.y),
    pixel(page, photoCenter.x, photoCenter.y),
    pixel(page, 50, 50),
  ]);
  let document = ungroupGraphicSelection(fixture.source.document, ["outer"]);
  document = ungroupGraphicSelection(document, ["inner"]);
  fixture.source = staticEditorSourceSchema.parse({
    ...fixture.source,
    document,
  });
  expect(fixture.source.document.groups).toEqual([]);
  expect(fixture.source.document.elements.every((n) => n.parentTransform)).toBe(
    true,
  );
  const after = await ready(page, input(fixture, 1920));
  for (const id of ["color", "label", "photo"]) {
    const previous = required(baseline.geometry.find((n) => n.id === id)),
      next = required(after.geometry.find((n) => n.id === id));
    next.world.forEach((value, index) => {
      expect(value).toBeCloseTo(required(previous.world[index]), 8);
    });
    next.corners.forEach((point, index) => {
      expect(point.x).toBeCloseTo(required(previous.corners[index]).x, 8);
      expect(point.y).toBeCloseTo(required(previous.corners[index]).y, 8);
    });
  }
  expect(await pixel(page, colorCenter.x, colorCenter.y)).toEqual(
    baselinePixels[0],
  );
  expect(await pixel(page, photoCenter.x, photoCenter.y)).toEqual(
    baselinePixels[1],
  );
  expect(await pixel(page, 50, 50)).toEqual(baselinePixels[2]);
  expect(after.text).toEqual(baseline.text);
  expect(after.images).toHaveLength(baseline.images.length);
  for (const previous of baseline.images) {
    const next = required(
        after.images.find((n) => n.nodeId === previous.nodeId),
      ),
      { requiredPixels, ...stable } = previous;
    expect(next).toMatchObject(stable);
    expect(next.requiredPixels.width).toBeCloseTo(requiredPixels.width, 8);
    expect(next.requiredPixels.height).toBeCloseTo(requiredPixels.height, 8);
  }
  for (const old of before.document.elements) {
    const { groupId: _groupId, ...raw } = old;
    expect(
      required(fixture.source.document.elements.find((n) => n.id === old.id)),
    ).toMatchObject(raw);
  }
  await page.locator("#scene").screenshot({
    path: ".local/v2/group-snap/renderer-ungroup.png",
    omitBackground: true,
  });
});

test("strict UHD readiness rejects decoded photo pixels below transformed demand and recovers with an adequate revision", async ({
  page,
}) => {
  const fixture = groupedFixture();
  await openRenderer(page, 3840, 24);
  await page.evaluate(
    (value) => window.sceneHarness.setInput(value),
    input(fixture, 3840),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  const failure = await page.evaluate(
    () => window.sceneHarness.states().renderer,
  );
  expect(failure).toMatchObject({
    status: "error",
    diagnostics: [{ code: "image_resolution_insufficient", nodeId: "photo" }],
  });
  const asset = required(fixture.catalog.assets[0]);
  asset.url = "/group-photo-ready.png";
  asset.revision++;
  required(
    fixture.source.document.elements.find((n) => n.id === "photo"),
  ).source = asset.url;
  await page.route("**/group-photo-ready.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: photoBytes(768, 512),
    }),
  );
  const recovered = await ready(page, input(fixture, 3840));
  const photo = required(recovered.images.find((n) => n.nodeId === "photo"));
  expect(photo).toMatchObject({
    asset: { id: asset.id, revision: asset.revision },
    actualPixels: { width: 768, height: 512 },
    upscaled: false,
  });
  expect(photo.requiredPixels.width).toBeCloseTo(288, 8);
  expect(photo.requiredPixels.height).toBeCloseTo(192, 8);
  expect(recovered.diagnostics).toEqual([]);
  expectRgba(
    await pixel(page, photoCenter.x * 2, photoCenter.y * 2),
    [100, 150, 200, 204],
  );
  expect(await pixel(page, 100, 100)).toEqual([0, 0, 0, 0]);
});
