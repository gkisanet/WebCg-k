import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  type RenderInput,
  RUNTIME_VERSION,
} from "@webcg/contracts";
import { newGraphicElement } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  createGraphicFlow,
  rightFade,
} from "../../../apps/studio/src/features/graphic-editor/graphic-production";
import { staticEditorFixture } from "../fixtures/static-editor";
import "../harness";

async function open(page: Page) {
  for (const face of ["Regular", "Bold"]) {
    const bytes = await readFile(`apps/studio/public/fonts/SUIT-${face}.woff2`);
    await page.route(`**/SUIT-${face}.woff2`, (route) =>
      route.fulfill({ contentType: "font/woff2", body: bytes }),
    );
  }
  await page.goto("/");
  await page.waitForFunction(() => !!window.sceneHarness?.setInput);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 1920, height: 1080 },
      dpr: 1,
    }),
  );
}
async function ready(page: Page, input: RenderInput) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.sceneHarness.states().renderer;
        return s?.status === "ready" ? s.dataRevision : s;
      }),
    )
    .toBe(input.data.revision);
  return page.evaluate(() => {
    const s = window.sceneHarness.states().renderer;
    if (s?.status !== "ready") throw Error("not ready");
    return s;
  });
}
function fixture() {
  const { source, draft } = staticEditorFixture();
  source.document = {
    width: 1920,
    height: 1080,
    background: "#00000000",
    groups: [],
    fields: [],
    elements: [],
  };
  const text = {
    ...newGraphicElement("text"),
    fontFamily: "suit",
    fontWeight: 700,
    fontSize: 80,
    letterSpacing: 0,
    x: 100,
    y: 100,
    width: 1500,
    height: 150,
    text: "뉴스 그래픽 테스트",
    color: "#ffffff",
  };
  const input = (): RenderInput => ({
    document: compileStaticEditor(source, draft.scene),
    data: { revision: 1, values: {} },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
  });
  return { source, draft, text, input };
}

test("actual output preserves text height under horizontal fitting and a 240px alpha fade under resizing", async ({
  page,
}, info) => {
  const f = fixture();
  f.source.document.elements = [
    { ...f.text, id: "normal" },
    {
      ...f.text,
      id: "fit",
      y: 350,
      width: 350,
      textFit: "scale-x",
      minFontSize: 16,
    },
    {
      ...newGraphicElement("rect"),
      id: "fade",
      x: 100,
      y: 700,
      width: 800,
      height: 100,
      color: "#ffffff",
      fill: rightFade("#ffffff", 240),
    },
  ];
  f.source.document.authoring = {
    reference: {
      name: "editor-only",
      source: "data:image/png;base64,reference-only",
      opacity: 100,
      visible: true,
    },
    guideId: "editor-only",
  };
  await open(page);
  await ready(page, f.input());
  const pixels = await page.evaluate(() => {
    const ctx = document
      .querySelector<HTMLCanvasElement>("#scene")
      ?.getContext("2d");
    if (!ctx) throw Error("canvas");
    const bounds = (y: number) => {
      const d = ctx.getImageData(100, y, 1600, 150).data;
      let left = 1600,
        right = 0,
        top = 150,
        bottom = 0;
      for (let yy = 0; yy < 150; yy++)
        for (let x = 0; x < 1600; x++)
          if ((d[(yy * 1600 + x) * 4 + 3] ?? 0) > 100) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, yy);
            bottom = Math.max(bottom, yy);
          }
      return { width: right - left + 1, height: bottom - top + 1 };
    };
    return {
      normal: bounds(100),
      fit: bounds(350),
      alpha: [660, 780, 899, 900].map(
        (x) => ctx.getImageData(x, 730, 1, 1).data[3],
      ),
      outside: Array.from(ctx.getImageData(0, 0, 1, 1).data),
    };
  });
  expect(pixels.fit.width).toBeLessThanOrEqual(351);
  expect(pixels.normal.width).toBeGreaterThan(pixels.fit.width);
  expect(
    Math.abs(pixels.normal.height - pixels.fit.height),
  ).toBeLessThanOrEqual(1);
  // The first pixel straddles the gradient boundary and may interpolate by one alpha level.
  expect(pixels.alpha[0]).toBeGreaterThanOrEqual(254);
  expect(pixels.alpha[1]).toBeGreaterThan(120);
  expect(pixels.alpha[1]).toBeLessThan(135);
  expect(pixels.alpha[2]).toBeLessThan(3);
  expect(pixels.alpha[3]).toBe(0);
  expect(pixels.outside).toEqual([0, 0, 0, 0]);
  const fade = f.source.document.elements[2];
  if (!fade) throw Error("missing fade");
  fade.width = 1000;
  await ready(page, { ...f.input(), data: { revision: 2, values: {} } });
  const middle = await page.evaluate(
    () =>
      document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d")
        ?.getImageData(980, 730, 1, 1).data[3],
  );
  expect(middle).toBeGreaterThan(120);
  expect(middle).toBeLessThan(135);
  await page.screenshot({ path: info.outputPath("native-fit-and-fade.png") });
});

test("actual bound text moves its following sibling and retains a shared font baseline", async ({
  page,
}, info) => {
  const f = fixture();
  f.source.document.elements = [
    {
      ...f.text,
      id: "name",
      fieldId: "name",
      fontSize: 72,
      text: "김좌현",
      width: 400,
    },
    {
      ...f.text,
      id: "role",
      fieldId: "role",
      fontSize: 38,
      text: "한국수자원공사",
      x: 600,
      width: 600,
    },
  ];
  f.source.document.fields = [
    { id: "name", label: "이름", type: "text" },
    { id: "role", label: "소속", type: "text" },
  ];
  const flow = createGraphicFlow(f.source.document, ["name", "role"]);
  f.source.document = flow.document;
  await open(page);
  const first = await ready(page, f.input());
  const second = await ready(page, {
    ...f.input(),
    data: { revision: 2, values: { name: "대청호 환경 담당 취재팀" } },
  });
  const a = first.layout.nodes.find((n) => n.nodeId === "role")?.resolved,
    b = second.layout.nodes.find((n) => n.nodeId === "role")?.resolved;
  expect(a).toBeDefined();
  expect(b?.x).toBeGreaterThan((a?.x ?? 0) + 150);
  const metrics = await page.evaluate(() => {
    const canvas = document.createElement("canvas"),
      context = canvas.getContext("2d"),
      family = Array.from(document.fonts).find(
        (f) => f.weight === "700",
      )?.family;
    if (!context || !family) throw Error("font");
    return [72, 38].map((size) => {
      context.font = `700 ${size}px ${family}`;
      const m = context.measureText("한글");
      return Math.max(
        size,
        m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent,
      );
    });
  });
  const name = second.layout.nodes.find((n) => n.nodeId === "name")?.resolved;
  expect(
    Math.abs(
      (name?.y ?? 0) + (metrics[0] ?? 0) - (b?.y ?? 0) - (metrics[1] ?? 0),
    ),
  ).toBeLessThan(0.1);
  await page.screenshot({ path: info.outputPath("native-bound-row.png") });
});
