import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  type GraphicRenderRequest,
  staticEditorProperties,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import {
  staticEditorOverrideFixture,
  staticOverrideValues,
} from "../fixtures/static-editor-overrides";
import "../harness";

async function ready(page: Page, value: GraphicRenderRequest) {
  // Pass the actual JSON envelope: Playwright's object argument serializer
  // drops own __proto__ keys before the renderer sees them.
  await page.evaluate(
    (json) => window.sceneHarness.setGraphic(JSON.parse(json)),
    JSON.stringify(value),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  return page.evaluate(() => {
    const state = window.sceneHarness.states().renderer;
    if (state?.status !== "ready") throw Error("not ready");
    return state;
  });
}
const pixel = (page: Page, x: number, y: number) =>
  page.evaluate(
    ({ x, y }) => {
      const canvas = document.querySelector<HTMLCanvasElement>("#scene");
      return Array.from(
        canvas?.getContext("2d")?.getImageData(x, y, 1, 1).data ?? [],
      );
    },
    { x, y },
  );

for (const width of [1920, 3840]) {
  test(`all static correction types render and reset from the frozen source in native ${width}`, async ({
    page,
  }) => {
    const { request, source } = staticEditorOverrideFixture();
    source.document.elements = source.document.elements.filter((n) =>
      ["backdrop", "name", "photo"].includes(n.id),
    );
    source.document.groups = [];
    for (const node of source.document.elements) {
      delete node.groupId;
      if (node.id === "backdrop")
        Object.assign(node, { x: 100, y: 100, width: 500, height: 200 });
      if (node.id === "name")
        Object.assign(node, {
          x: 100,
          y: 450,
          width: 800,
          height: 300,
          fontWeight: 700,
        });
      if (node.id === "photo")
        Object.assign(node, {
          x: 1200,
          y: 200,
          width: 500,
          height: 600,
          opacity: 100,
        });
    }
    request.definition.base = compileStaticEditor(
      source,
      request.definition.base,
    );
    request.definition.editorExposedProperties =
      request.definition.editorExposedProperties?.filter((p) =>
        source.document.elements.some((n) => n.id === p.nodeId),
      );
    if (width === 1920) {
      const special = request.definition.editorExposedProperties?.find(
        (p) => p.id === "name.fontSize",
      );
      if (!special) throw Error("font size target");
      special.id = "__proto__";
    }
    request.output = {
      width,
      height: (width * 9) / 16,
      imageQuality: "allow-upscale",
    };
    const image = new PNG({ width: 2048, height: 2048 });
    for (let i = 0; i < image.data.length; i += 4)
      image.data.set([100, 150, 200, 255], i);
    const imageBytes = PNG.sync.write(image),
      photo = request.definition.base.assets[0];
    if (!photo) throw Error("photo");
    await page.route(`**${photo.url}`, (route) =>
      route.fulfill({ contentType: "image/png", body: imageBytes }),
    );
    for (const face of ["Regular", "Bold"]) {
      const bytes = await readFile(
        `apps/studio/public/fonts/GowunBatang-${face}.woff2`,
      );
      await page.route(`**/GowunBatang-${face}.woff2`, (route) =>
        route.fulfill({ contentType: "font/woff2", body: bytes }),
      );
    }
    await page.setViewportSize({ width, height: (width * 9) / 16 });
    await page.goto("/");
    await page.waitForFunction(
      () =>
        typeof window.sceneHarness?.configure === "function" &&
        typeof window.sceneHarness?.setGraphic === "function",
    );
    await page.evaluate(
      (width) =>
        window.sceneHarness.configure({
          viewport: { width, height: (width * 9) / 16 },
          dpr: 1,
        }),
      width,
    );
    const baseline = await ready(page, request);
    const scale = width / 1920;
    const photoPixel = () => pixel(page, 1450 * scale, 500 * scale);
    const baselinePhoto = await photoPixel();
    const frozen = structuredClone(request.definition);
    const overrides = new Map<
      string,
      (typeof staticOverrideValues)[keyof typeof staticOverrideValues]
    >();
    for (const key of staticEditorProperties) {
      const target = request.definition.editorExposedProperties?.find(
        (p) =>
          p.property === key &&
          (key === "fit" || key === "imageCrop" || key === "imageAdjust"
            ? p.nodeId === "photo"
            : p.nodeId === "backdrop" || p.nodeId === "name"),
      );
      if (!target) throw Error(`missing target ${key}`);
      overrides.set(target.id, staticOverrideValues[key]);
    }
    request.instance.editorOverrides = Object.fromEntries(overrides);
    request.instance.revision++;
    const corrected = await ready(page, request);
    expect(corrected.width).toBe(width);
    expect(corrected.height).toBe((width * 9) / 16);
    expect(corrected.instance?.key).not.toBe(baseline.instance?.key);
    expect(corrected.text.find((n) => n.id === "name")).toMatchObject({
      fontSize: 92,
      overflow: false,
    });
    const adjustedPhoto = await photoPixel();
    expect(adjustedPhoto).not.toEqual(baselinePhoto);
    expect(adjustedPhoto).toEqual([102, 143, 184, 255]);
    expect(await pixel(page, 1900 * scale, 1000 * scale)).toEqual([0, 0, 0, 0]);
    const rendered = await page.evaluate(
      () => window.sceneHarness.input().document,
    );
    expect(rendered.elements.find((n) => n.id === "name")).toMatchObject({
      font: { id: "gowun-400" },
      align: "right",
      appearance: {
        text: {
          trackingPercent: 18,
          leadingPercent: 166,
          mode: "wrap",
          minimum: 24,
          maxLines: 3,
        },
      },
    });
    expect(
      await page.evaluate(() => window.sceneHarness.graphic()?.definition),
    ).toEqual(frozen);
    await page.locator("#scene").screenshot({
      path: `.local/v2/static-editor-overrides/renderer-${width}.png`,
    });
    delete request.instance.editorOverrides;
    request.instance.revision++;
    const reset = await ready(page, request);
    expect(reset.key).toBe(baseline.key);
    expect(reset.instance?.key).not.toBe(corrected.instance?.key);
    expect(await photoPixel()).toEqual(baselinePhoto);
    expect(reset.text).toEqual(baseline.text);
    expect(
      await page.evaluate(() => window.sceneHarness.input().document),
    ).toEqual(frozen.base);
  });
}
