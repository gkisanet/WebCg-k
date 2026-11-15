import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { type RenderInput, RUNTIME_VERSION } from "@webcg/contracts";
import { autoBoxFixture } from "../fixtures/auto-box";
import "../harness";

async function open(page: Page) {
  for (const face of ["Regular", "Bold"]) {
    const bytes = await readFile(`apps/studio/public/fonts/SUIT-${face}.woff2`);
    await page.route(`**/SUIT-${face}.woff2`, (route) =>
      route.fulfill({ contentType: "font/woff2", body: bytes }),
    );
  }
  await page.goto("/");
  await page.waitForFunction(
    () => typeof window.sceneHarness?.setInput === "function",
  );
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
    if (s?.status !== "ready") throw Error("auto box not ready");
    return s;
  });
}

test("data binding resizes actual output, wraps, preserves anchor and rejects overflow", async ({
  page,
}) => {
  const f = autoBoxFixture(),
    group = f.source.document.groups[0];
  if (!group?.autoBox) throw Error("auto box rule");
  group.autoBox = {
    ...group.autoBox,
    maxWidth: 300,
    anchor: { x: 1, y: 0 },
    minFontSize: 12,
    maxLines: 5,
  };
  const input: RenderInput = {
    document: f.scene(),
    data: { revision: 1, values: { headline: "방송" } },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
    output: { width: 1920, height: 1080, imageQuality: "strict" },
  };
  const original = structuredClone(input.document);
  await open(page);
  const short = await ready(page, input);
  const shortBox = short.layout.nodes.find(
    (n) => n.nodeId === group.id,
  )?.resolved;
  expect(shortBox?.width).toBeGreaterThan(32);
  const long = await ready(page, {
    ...input,
    data: {
      revision: 2,
      values: {
        headline: "방송 그래픽 자동 상자는 문구 길이에 맞춰 늘어납니다",
      },
    },
  });
  const longBox = long.layout.nodes.find(
    (n) => n.nodeId === group.id,
  )?.resolved;
  expect(longBox?.width).toBe(300);
  expect(longBox?.height).toBeGreaterThan(required(shortBox).height);
  const a = short.geometry.find(
      (n) => n.id === required(group.autoBox).backgroundId,
    ),
    b = long.geometry.find(
      (n) => n.id === required(group.autoBox).backgroundId,
    );
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  expect(Math.max(...required(a).corners.map((p) => p.x))).toBeCloseTo(
    Math.max(...required(b).corners.map((p) => p.x)),
    5,
  );
  const pixel = await page.evaluate(
    ({ x, y }) => {
      const context = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!context) throw Error("canvas");
      return Array.from(
        context.getImageData(Math.round(x), Math.round(y), 1, 1).data,
      );
    },
    {
      x: required(b).world[4] + required(b).box.width - 4,
      y: required(b).world[5] + 4,
    },
  );
  expect(pixel).toEqual([28, 105, 87, 255]);

  expect(input.document).toEqual(original);
  const again = await ready(page, {
    ...input,
    data: { revision: 3, values: { headline: "방송" } },
  });
  expect(
    again.layout.nodes.find((n) => n.nodeId === group.id)?.resolved,
  ).toEqual(shortBox);
  group.autoBox = { ...group.autoBox, textFit: "none", maxWidth: 50 };
  await page.evaluate((input) => window.sceneHarness.setInput(input), {
    ...input,
    document: f.scene(),
    data: { revision: 4, values: { headline: "허용 크기를 넘는 방송 문구" } },
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("Missing test fixture");
  return value;
}
