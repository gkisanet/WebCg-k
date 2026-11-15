import { expect, type Page, test } from "@playwright/test";
import {
  inputKey,
  type RenderInput,
  type SceneElement,
} from "@webcg/contracts";
import { group, nestedFixture } from "../fixtures/nested";
import { fixture, legacyFixture } from "../fixtures/scene";
import { compare, decode } from "./helpers";
import "../harness";

function rect(
  id: string,
  x = 0,
  y = 0,
  width = 80,
  height = 40,
  fill = "#ff0000",
): SceneElement {
  return {
    type: "rect",
    layoutItem: null,
    id,
    x,
    y,
    width,
    height,
    fill,
    rotationDeg: 0,
    origin: { x: 0, y: 0 },
    clip: null,
    opacity: 1,
    blendMode: "normal",
    mask: null,
    effects: [],
  };
}
async function readyKey(page: Page, key: string, count = 5) {
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          Object.values(window.sceneHarness.states()).filter(
            (s) => s.status === "ready" && s.key === key,
          ).length,
        key,
      ),
    )
    .toBe(count);
}
async function setScene(page: Page, input: RenderInput, count = 5) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await readyKey(page, inputKey(input), count);
}
function probeFixture() {
  const input = fixture();
  input.document.id = "clip-probes";
  input.document.background = "#00000000";
  input.document.elements = [
    group("clipped", [rect("marker", 60, 20)], {
      x: 300,
      y: 200,
      rotationDeg: 90,
      clip: { type: "rect", x: 0, y: 0, width: 100, height: 80 },
    }),
    rect("sibling", 250, 310, 20, 20, "#00ff00"),
    group(
      "intersected",
      [
        group("inner", [rect("inner-marker")], {
          x: 60,
          y: 20,
          clip: { type: "rect", x: 0, y: 0, width: 20, height: 40 },
        }),
      ],
      {
        x: 600,
        y: 200,
        rotationDeg: 90,
        clip: { type: "rect", x: 0, y: 0, width: 100, height: 80 },
      },
    ),
    group(
      "diagonal",
      [rect("diagonal-marker", -200, -200, 500, 500, "#0000ff")],
      {
        x: 900,
        y: 200,
        rotationDeg: 45,
        clip: { type: "rect", x: 0, y: 0, width: 100, height: 100 },
      },
    ),
  ];
  return input;
}
function pixel(png: ReturnType<typeof decode>, x: number, y: number) {
  const offset = (y * png.width + x) * 4;
  return Array.from(png.data.subarray(offset, offset + 4));
}
function probes(png: ReturnType<typeof decode>, scale = 1) {
  for (const [x, y, color] of [
    [260, 280, [255, 0, 0, 255]],
    [260, 300, [0, 0, 0, 0]],
    [260, 320, [0, 255, 0, 255]],
    [560, 270, [255, 0, 0, 255]],
    [560, 290, [0, 0, 0, 0]],
    [900, 250, [0, 0, 255, 255]],
    [960, 210, [0, 0, 0, 0]],
  ] as const)
    expect(pixel(png, x * scale, y * scale)).toEqual(color);
}
for (const [width, height] of [
  [1366, 768],
  [2560, 1440],
  [1000, 1000],
] as const)
  for (const dpr of [1, 1.25, 2]) {
    test(`nested surfaces ${width}x${height} @${dpr}`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: dpr,
      });
      const page = await context.newPage();
      await page.goto("/");
      await page.waitForFunction(() => Boolean(window.sceneHarness));
      await page.evaluate(() =>
        window.sceneHarness.configure({
          viewport: { width: 960, height: 540 },
          dpr: 1,
          guides: false,
        }),
      );
      await page.evaluate(
        ({ width, height }) =>
          window.sceneHarness.configure({
            viewport: { width, height },
            guides: false,
          }),
        { width, height },
      );
      const input = nestedFixture();
      await setScene(page, input);
      await compare(page);
      const state = await page.evaluate(
        () => window.sceneHarness.states().editor,
      );
      expect(state?.status).toBe("ready");
      if (state?.status === "ready") {
        expect(state.geometry.find((n) => n.id === "title")?.parentId).toBe(
          "title-container",
        );
        expect(
          state.text.find((n) => n.id === "subtitle")?.lines.map((l) => l.text),
        ).toEqual([
          "같은 문서, 같은 위치",
          "Broadcast Graphics · 한글과 English 2026",
        ]);
        expect(state.text.find((n) => n.id === "title")?.lines[0]?.x).toBe(0);
      }
      await context.close();
    });
  }
test("rotated clip intersections and siblings match independent RGBA probes, then restore without leaked state", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 1920, height: 1080 },
      dpr: 1,
      guides: false,
    }),
  );
  const input = probeFixture();
  await setScene(page, input);
  probes(await compare(page));
  const first = input.document.elements[0];
  if (!first) throw new Error("missing");
  first.clip = null;
  input.document.revision++;
  await setScene(page, input);
  expect(pixel(await compare(page), 260, 300)).toEqual([255, 0, 0, 255]);
  input.document.elements.reverse();
  input.document.revision++;
  await setScene(page, input);
  expect(pixel(await compare(page), 260, 320)).toEqual([255, 0, 0, 255]);
  first.clip = { type: "rect", x: 500, y: 500, width: 10, height: 10 };
  input.document.revision++;
  await setScene(page, input);
  expect(pixel(await compare(page), 260, 280)).toEqual([0, 0, 0, 0]);
});
test("nested native HD/UHD draw text, image and clipped probes independently without Studio", async ({
  page,
}, info) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.route("http://127.0.0.1:4276/**", (route) => route.abort());
  for (const mode of ["hd", "uhd"] as const) {
    const size =
      mode === "hd"
        ? { width: 1920, height: 1080 }
        : { width: 3840, height: 2160 };
    const input = nestedFixture();
    input.output = { ...input.output, ...size };
    await page.goto(`http://127.0.0.1:4277/?output=${mode}&fixture=nested`);
    await page.waitForFunction(() => Boolean(window.sceneHarness));
    await readyKey(page, inputKey(input), 1);
    const capture = await page.evaluate(() =>
      window.sceneHarness.capture("renderer"),
    );
    const png = decode(capture.dataUrl);
    expect([png.width, png.height]).toEqual([size.width, size.height]);
    await info.attach(`nested-native-${mode}`, {
      body: Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
      contentType: "image/png",
    });
    const probe = probeFixture();
    probe.output = { ...probe.output, ...size };
    await setScene(page, probe, 1);
    probes(
      decode(
        (await page.evaluate(() => window.sceneHarness.capture("renderer")))
          .dataUrl,
      ),
      size.width / 1920,
    );
  }
  expect(
    requests.every((url) => url.startsWith("http://127.0.0.1:4277/")),
  ).toBe(true);
});
test("v1 normalization and schema 3 have identical pixels, including local text layout", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
  const input = fixture();
  await readyKey(page, inputKey(input));
  const before = await compare(page);
  const old = legacyFixture();
  await page.evaluate((value) => window.sceneHarness.setInput(value), old);
  await readyKey(page, inputKey(old));
  const after = await compare(page);
  expect(Buffer.compare(before.data, after.data)).toBe(0);
});
