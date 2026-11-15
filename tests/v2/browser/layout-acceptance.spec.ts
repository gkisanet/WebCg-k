import { expect, type Page, test } from "@playwright/test";
import {
  type GraphicRenderRequest,
  materializeGraphicInstance,
  walkElements,
} from "@webcg/contracts";
import type { ReadyFrame } from "@webcg/scene";
import {
  layoutAcceptanceFixture,
  layoutStressFixture,
} from "../fixtures/layout-acceptance";
import { group } from "../fixtures/nested";
import { compare, decode } from "./helpers";
import "../harness";

async function show(page: Page, request: GraphicRenderRequest, count: number) {
  const expected = materializeGraphicInstance(request);
  await page.evaluate(
    (request) => window.sceneHarness.setGraphic(request),
    request,
  );
  await expect
    .poll(() =>
      page.evaluate((expected) => {
        const states = Object.values(window.sceneHarness.states());
        const error = states.find((state) => state.status === "error");
        if (error?.status === "error") throw new Error(error.error);
        return states.filter(
          (state) =>
            state.status === "ready" &&
            state.key === expected.inputKey &&
            state.instance?.key === expected.instanceKey,
        ).length;
      }, expected),
    )
    .toBe(count);
  return page.evaluate(
    () => Object.values(window.sceneHarness.states()) as ReadyFrame[],
  );
}
const capture = (page: Page) =>
  page.evaluate(() => window.sceneHarness.capture("renderer"));

test("capacity count and depth overflow block previous captures and recover at the exact supported boundary", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:4277/?output=hd");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  for (const topology of ["wide", "deep"] as const) {
    const { input } = layoutStressFixture(topology);
    const { request } = layoutAcceptanceFixture();
    request.definition.id = `capacity-${topology}`;
    request.instance.definitionRef.id = request.definition.id;
    request.definition.base = input.document;
    request.data = input.data;
    const [valid] = await show(page, request, 1);
    expect(valid?.layout.stats.nodes).toBe(1000);
    const invalid = structuredClone(request);
    const parent = Array.from(
      walkElements(invalid.definition.base.elements),
    ).find(
      ({ node }) => node.type === "group" && node.children[0]?.id === "cell-0",
    )?.node;
    if (parent?.type !== "group" || !parent.children[0])
      throw new Error("capacity parent missing");
    if (topology === "wide")
      parent.children.push({ ...parent.children[0], id: "extra-cell" });
    else {
      const child = parent.children[0];
      parent.children.pop();
      parent.children[0] = group("too-deep", [{ ...child, layoutItem: null }]);
    }
    await page.evaluate(
      (request) => window.sceneHarness.setGraphic(request),
      invalid,
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("error");
    const error = await page.evaluate(
      () => window.sceneHarness.states().renderer,
    );
    expect(error?.status === "error" ? error.error : "").toContain(
      topology === "wide" ? "전체 노드는 1000개" : "노드 깊이는 16",
    );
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
    const [restored] = await show(page, request, 1);
    expect(restored?.layout).toEqual(valid?.layout);
    expect(restored?.buffers.livePixels).toBe(0);
  }
});

test("native HD/UHD automatic layouts keep document geometry and five-surface RGBA across cache and data changes", async ({
  page,
}) => {
  test.setTimeout(180000);
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const { request } = layoutAcceptanceFixture();
  const original = structuredClone(request.definition);
  const hd: ReadyFrame[] = [];
  const data = [
    { name: "홍길동", title: "방송 그래픽 개발 담당" },
    {
      name: "홍길동개발자",
      title: "한글 English 2026\n방송그래픽연구개발담당자",
    },
    { name: "", title: "" },
  ];
  for (const width of [1920, 3840]) {
    request.output = {
      width,
      height: (width * 9) / 16,
      imageQuality: "strict",
    };
    for (const [index, values] of data.entries()) {
      request.data = { revision: index + 1, values };
      await page.evaluate(
        (output) =>
          window.sceneHarness.configure({
            viewport: output,
            dpr: 1,
            guides: false,
            cache: true,
          }),
        request.output,
      );
      const states = await show(page, request, 5);
      const first = states[0];
      if (!first) throw new Error("ready missing");
      for (const state of states) {
        expect(state.layout).toEqual(first.layout);
        expect(state.geometry).toEqual(first.geometry);
        expect(state.images[0]?.variantId).toBe(width === 1920 ? "hd" : "uhd");
        expect(state.images[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(state.text.every((text) => !text.overflow)).toBe(true);
        expect(state.buffers.livePixels).toBe(0);
      }
      const photo = first.layout.nodes.find((node) => node.nodeId === "photo");
      expect(first.images[0]?.requiredPixels.width).toBeCloseTo(
        ((photo?.resolved.width ?? 0) * width) / 1920,
        8,
      );
      if (width === 1920) hd.push(first);
      else {
        expect(first.layout).toEqual(hd[index]?.layout);
        expect(first.geometry).toEqual(hd[index]?.geometry);
      }
      const cached = await compare(page);
      expect([cached.width, cached.height]).toEqual([
        width,
        request.output.height,
      ]);
      const repeated = await show(page, request, 5);
      expect(repeated.every((state) => state.cache.frameHit)).toBe(true);
      await page.evaluate(
        (output) =>
          window.sceneHarness.configure({
            viewport: output,
            dpr: 1,
            guides: false,
            cache: false,
          }),
        request.output,
      );
      const off = await show(page, request, 5);
      expect(
        off.every(
          (state) =>
            !state.cache.frameHit &&
            state.cache.entries === 0 &&
            state.cache.retainedPixels === 0,
        ),
      ).toBe(true);
      expect(off[0]?.layout).toEqual(first.layout);
      const uncached = await compare(page);
      expect(Buffer.compare(cached.data, uncached.data)).toBe(0);
      expect(
        await page.evaluate(() => window.sceneHarness.graphic()?.definition),
      ).toEqual(original);
    }
  }
});

test("independent native automatic-layout instances isolate overflow, recovery and disposal without Studio", async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  await context.route("http://127.0.0.1:4276/**", (route) => route.abort());
  const uhd = await context.newPage();
  await Promise.all([
    page.goto("http://127.0.0.1:4277/?output=hd"),
    uhd.goto("http://127.0.0.1:4277/?output=uhd"),
  ]);
  await Promise.all(
    [page, uhd].map((target) =>
      target.waitForFunction(() => Boolean(window.sceneHarness)),
    ),
  );
  const a = layoutAcceptanceFixture().request,
    b = structuredClone(a);
  b.instance.id = "layout-b";
  b.output = { width: 3840, height: 2160, imageQuality: "strict" };
  const [[hd], [firstUhd]] = await Promise.all([
    show(page, a, 1),
    show(uhd, b, 1),
  ]);
  expect(hd?.layout).toEqual(firstUhd?.layout);
  expect(hd?.geometry).toEqual(firstUhd?.geometry);
  expect(hd?.images[0]?.variantId).toBe("hd");
  expect(firstUhd?.images[0]?.variantId).toBe("uhd");
  const retained = await capture(page);
  expect([
    decode(retained.dataUrl).width,
    decode(retained.dataUrl).height,
  ]).toEqual([1920, 1080]);
  const uhdCapture = decode((await capture(uhd)).dataUrl);
  expect([uhdCapture.width, uhdCapture.height]).toEqual([3840, 2160]);
  b.data.revision++;
  b.data.values.name = "가".repeat(100);
  await uhd.evaluate((request) => window.sceneHarness.setGraphic(request), b);
  await expect
    .poll(() =>
      uhd.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(
    await uhd.evaluate(() => {
      const state = window.sceneHarness.states().renderer;
      return (
        state?.status === "error" &&
        state.diagnostics.some((item) => item.code === "layout_overflow")
      );
    }),
  ).toBe(true);
  expect(
    await uhd.evaluate(() => {
      try {
        window.sceneHarness.capture("renderer");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  expect(await capture(page)).toEqual(retained);
  b.data.revision++;
  b.data.values.name = "김방송그래픽";
  b.data.values.title = "독립 UHD\n송출 준비 비교";
  const [restored] = await show(uhd, b, 1);
  expect(
    restored?.text.find((text) => text.id === "title-text")?.lines,
  ).toHaveLength(2);
  expect(restored?.layout).not.toEqual(hd?.layout);
  expect(
    await uhd.evaluate(() => window.sceneHarness.graphic()?.definition),
  ).toEqual(a.definition);
  expect(await capture(page)).toEqual(retained);
  await uhd.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(
    await uhd.evaluate(() => window.sceneHarness.states().renderer?.status),
  ).toBe("disposed");
  expect(await capture(page)).toEqual(retained);
  expect((await show(page, a, 1))[0]?.cache.frameHit).toBe(true);
  await uhd.close();
});
