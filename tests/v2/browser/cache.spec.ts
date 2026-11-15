import { expect, type Page, test } from "@playwright/test";
import { findElement, inputKey, type RenderInput } from "@webcg/contracts";
import type { ReadyFrame } from "@webcg/scene";
import { acceptanceFixture } from "../fixtures/acceptance";
import { compositeFixture, rect } from "../fixtures/compositing";
import { graphicPair } from "../fixtures/graphics";
import { reuseInput } from "../fixtures/reuse";
import type { DisplayOptions } from "../harness";
import { decode } from "./helpers";
import "../harness";

const display = { viewport: { width: 640, height: 360 }, dpr: 1 };
async function show(
  page: Page,
  input: RenderInput,
  options: DisplayOptions = display,
) {
  await page.evaluate(
    ({ input, options }) => {
      window.sceneHarness.configure(options);
      window.sceneHarness.setInput(input);
    },
    { input, options },
  );
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const state = window.sceneHarness.states().renderer;
        if (state?.status === "error") throw new Error(state.error);
        return state?.status === "ready" && state.key === key;
      }, inputKey(input)),
    )
    .toBe(true);
  return page.evaluate(() => ({
    state: window.sceneHarness.states().renderer as ReadyFrame,
    capture: window.sceneHarness.capture("renderer"),
  }));
}
async function repeat(page: Page) {
  await page.evaluate(() =>
    window.sceneHarness.setInput(window.sceneHarness.input()),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  return page.evaluate(
    () => window.sceneHarness.states().renderer as ReadyFrame,
  );
}
function identical(a: string, b: string) {
  const left = decode(a),
    right = decode(b);
  expect([right.width, right.height]).toEqual([left.width, left.height]);
  expect(Buffer.compare(left.data, right.data)).toBe(0);
}
test.beforeEach(async ({ page }) => {
  await page.goto("http://127.0.0.1:4277");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
});

test("identical frames reuse pixels; a changed independent name reuses photo effects with exact cache-off RGBA", async ({
  page,
}) => {
  const input = acceptanceFixture();
  const first = await show(page, input);
  expect(first.state.cache.effectExecutions).toBeGreaterThan(0);
  const same = await repeat(page);
  expect(same.cache.frameHit).toBe(true);
  expect(same.cache.effectExecutions).toBe(0);
  input.data.revision++;
  input.data.values["title-field"] = "이름만 변경 · 한글";
  const changed = await show(page, input);
  expect(changed.state.cache.frameHit).toBe(false);
  expect(changed.state.cache.nodeHits).toContain("photo");
  expect(changed.state.cache.effectExecutions).toBe(0);
  const off = await show(page, input, { ...display, cache: false });
  expect(off.state.cache.nodeHits).toEqual([]);
  expect(off.state.cache.retainedPixels).toBe(0);
  expect(off.state.cache.effectExecutions).toBeGreaterThan(0);
  identical(changed.capture.dataUrl, off.capture.dataUrl);
  expect(changed.state.text).toEqual(off.state.text);
});

test("native UHD repeated name changes preserve photo and independent effect caches", async ({
  page,
}) => {
  const input = acceptanceFixture();
  input.output = { width: 3840, height: 2160, imageQuality: "strict" };
  const options = { viewport: input.output, dpr: 1 };
  await show(page, input, options);
  let last: Awaited<ReturnType<typeof show>> | undefined;
  for (let i = 1; i <= 4; i++) {
    input.data.revision++;
    input.data.values["title-field"] = `독립 이름 변경 ${i}`;
    last = await show(page, input, options);
    expect(last.state.cache.nodeHits).toContain("photo");
    expect(last.state.cache.effectExecutions).toBe(0);
    expect(last.state.cache.evictions).toBe(0);
  }
  const off = await show(page, input, { ...options, cache: false });
  if (!last) throw new Error("name frames missing");
  identical(last.capture.dataUrl, off.capture.dataUrl);
  expect(last.state.text).toEqual(off.state.text);
});

test("native UHD repeated photo replacement preserves unrelated effect results", async ({
  page,
}) => {
  const input = reuseInput();
  input.output = { width: 3840, height: 2160, imageQuality: "strict" };
  const options = { viewport: input.output, dpr: 1 };
  await show(page, input, options);
  let last: Awaited<ReturnType<typeof show>> | undefined;
  for (let i = 1; i <= 4; i++) {
    input.data.revision++;
    input.data.values["photo-field"] = {
      type: "family",
      family: { id: i % 2 ? "alternate-photo" : "photo", revision: 1 },
    };
    last = await show(page, input, options);
    expect(last.state.cache.nodeMisses).toContain("photo");
    expect(
      last.state.cache.effectExecutions,
      JSON.stringify(last.state.cache),
    ).toBe(2);
  }
  const off = await show(page, input, { ...options, cache: false });
  if (!last) throw new Error("photo frames missing");
  identical(last.capture.dataUrl, off.capture.dataUrl);
});

test("crop, effect, geometry, font and selected-image changes invalidate dependent nodes without revision trust", async ({
  page,
}) => {
  const input = acceptanceFixture();
  await show(page, input);
  const photo = findElement(input.document.elements, "photo");
  const title = findElement(input.document.elements, "title");
  if (photo?.type !== "image" || title?.type !== "text")
    throw new Error("fixture");
  const mutations = [
    () => {
      photo.crop = { x: 0.1, y: 0, width: 0.8, height: 1 };
    },
    () => {
      photo.effects[0] = {
        id: "soften",
        type: "blur",
        enabled: true,
        sigma: 2,
      };
    },
    () => {
      photo.width -= 20;
    },
    () => {
      photo.x += 0.5;
    },
    () => {
      input.data.values["photo-field"] = {
        type: "asset",
        asset: { id: "alpha-mask", revision: 1 },
      };
      input.output.imageQuality = "allow-upscale";
    },
  ];
  for (const mutate of mutations) {
    mutate();
    const on = await show(page, input);
    expect(on.state.cache.nodeMisses).toContain("photo");
    const off = await show(page, input, { ...display, cache: false });
    identical(on.capture.dataUrl, off.capture.dataUrl);
    await show(page, input);
  }
  title.fontSize += 4;
  const text = await show(page, input);
  expect(text.state.cache.nodeHits).toContain("photo");
  const off = await show(page, input, { ...display, cache: false });
  identical(text.capture.dataUrl, off.capture.dataUrl);
  expect(text.state.text).toEqual(off.state.text);
});

test("cached buffers apply the current backdrop, own clip, opacity and blend after reuse", async ({
  page,
}) => {
  const input = acceptanceFixture();
  await show(page, input);
  const photo = findElement(input.document.elements, "photo");
  if (!photo) throw new Error("fixture");
  for (const blendMode of ["multiply", "screen"] as const) {
    input.document.background =
      blendMode === "multiply" ? "#cc6633" : "#8040ff";
    photo.blendMode = blendMode;
    photo.opacity = 0.6;
    photo.clip = { type: "rect", x: 4.5, y: 10.5, width: 700.5, height: 400.5 };
    const on = await show(page, input);
    expect(on.state.cache.nodeHits).toContain("photo");
    const off = await show(page, input, { ...display, cache: false });
    identical(on.capture.dataUrl, off.capture.dataUrl);
    await show(page, input);
  }
});

test("native HD/UHD, fractional DPR and camera changes miss old buffers and preserve RGBA", async ({
  page,
}) => {
  test.setTimeout(90000);
  const input = acceptanceFixture();
  await show(page, input);
  for (const options of [
    { ...display, dpr: 1.25 },
    { ...display, camera: { zoom: 1.1, panX: 3.5, panY: -2.5 } },
    { viewport: { width: 1920, height: 1080 }, dpr: 1 },
    { viewport: { width: 3840, height: 2160 }, dpr: 1 },
  ]) {
    input.output = { ...options.viewport, imageQuality: "strict" };
    const on = await show(page, input, options);
    expect(on.state.cache.nodeMisses).toContain("photo");
    expect(on.state.cache.managedPeakPixels).toBeLessThanOrEqual(67_108_864);
    const frame = await repeat(page);
    expect(frame.cache.frameHit).toBe(true);
    const off = await show(page, input, { ...options, cache: false });
    identical(on.capture.dataUrl, off.capture.dataUrl);
  }
});

test("external canvas edits, same-size reset, context loss and forced asset preparation cannot authenticate stale frames", async ({
  page,
}) => {
  const input = acceptanceFixture();
  const baseline = await show(page, input);
  for (const mutation of ["draw", "resize", "context"] as const) {
    await page.evaluate((mutation) => {
      const canvas = document.querySelector<HTMLCanvasElement>("#scene");
      if (!canvas) throw new Error("canvas");
      if (mutation === "draw")
        canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      if (mutation === "resize")
        canvas.setAttribute("width", String(canvas.width));
      if (mutation === "context")
        canvas.dispatchEvent(new Event("contextlost"));
    }, mutation);
    const state = await repeat(page);
    expect(state.cache.frameHit).toBe(false);
    identical(
      baseline.capture.dataUrl,
      await page.evaluate(
        () => window.sceneHarness.capture("renderer").dataUrl,
      ),
    );
  }
  const forced = await show(page, input, { ...display, forcePrepare: true });
  expect(forced.state.cache.frameHit).toBe(false);
  expect(forced.state.cache.nodeHits).toEqual([]);
  identical(baseline.capture.dataUrl, forced.capture.dataUrl);
  // Match the actual selected URL rather than depending on the fixture filename.
  const selected = input.document.assets.find(
    (asset) =>
      asset.id ===
      forced.state.images.find((image) => image.nodeId === "photo")?.asset.id,
  );
  if (!selected) throw new Error("selected asset");
  await page.route(`**${selected.url}`, (route) =>
    route.fulfill({ status: 404, body: "missing" }),
  );
  await page.evaluate(() =>
    window.sceneHarness.setInput(window.sceneHarness.input()),
  );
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
  await page.unrouteAll();
  const recovered = await show(page, input);
  expect(recovered.state.cache.nodeHits).toEqual([]);
  identical(baseline.capture.dataUrl, recovered.capture.dataUrl);
  // A transparent frame can retain the same digest after a reset. The queued
  // mutation observer must still invalidate a request made in that same task.
  const blank = compositeFixture();
  blank.document.elements = [rect("blank", 0, 0, 1, 1, "#00000000")];
  await show(page, blank);
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>("#scene");
    if (!canvas) throw new Error("canvas");
    canvas.setAttribute("width", String(canvas.width));
    window.sceneHarness.setInput(window.sceneHarness.input());
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  expect(
    await page.evaluate(
      () =>
        (window.sceneHarness.states().renderer as ReadyFrame).cache.frameHit,
    ),
  ).toBe(false);
});

test("frame reuse updates instance provenance and rejects the previous instance capture", async ({
  page,
}) => {
  const [a, b] = graphicPair();
  if (!a || !b) throw new Error("fixture pair");
  b.data = structuredClone(a.data);
  b.instance.overrides = structuredClone(a.instance.overrides);
  b.instance.variantId = a.instance.variantId;
  await page.evaluate(
    (options) => window.sceneHarness.configure(options),
    display,
  );
  const receipts: ReadyFrame[] = [];
  for (const input of [a, b]) {
    await page.evaluate(
      (input) => window.sceneHarness.setGraphic(input),
      input,
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.sceneHarness.states().renderer?.status),
      )
      .toBe("ready");
    receipts.push(
      await page.evaluate(
        () => window.sceneHarness.states().renderer as ReadyFrame,
      ),
    );
  }
  expect(receipts[1]?.key).toBe(receipts[0]?.key);
  expect(receipts[1]?.cache.frameHit).toBe(true);
  expect(receipts[1]?.instance?.key).not.toBe(receipts[0]?.instance?.key);
  expect(
    await page.evaluate((key) => {
      try {
        window.sceneHarness.capture("renderer", key);
        return false;
      } catch {
        return true;
      }
    }, receipts[0]?.instance?.key),
  ).toBe(true);
});

declare global {
  interface Window {
    cacheAudit: {
      canvases: HTMLCanvasElement[];
      hold: boolean;
      release?: () => void;
    };
  }
}
async function audit(page: Page) {
  await page.addInitScript(() => {
    window.cacheAudit = { canvases: [], hold: false };
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof get>
    ) {
      if (!this.isConnected && !window.cacheAudit.canvases.includes(this))
        window.cacheAudit.canvases.push(this);
      return Reflect.apply(get, this, args);
    } as typeof get;
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = async (...args: Parameters<typeof digest>) => {
      const result = await digest(...args);
      if (window.cacheAudit.hold && args[1].byteLength === 640 * 360 * 4) {
        window.cacheAudit.hold = false;
        await new Promise<void>((resolve) => {
          window.cacheAudit.release = resolve;
        });
      }
      return result;
    };
  });
  await page.reload();
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
}
const owned = (page: Page) =>
  page.evaluate(() =>
    window.cacheAudit.canvases.reduce(
      (sum, canvas) => sum + canvas.width * canvas.height,
      0,
    ),
  );

test("real retained canvases obey entry/pixel limits, eviction, error and disposal", async ({
  page,
}) => {
  await audit(page);
  const input = compositeFixture();
  input.document.elements = Array.from({ length: 40 }, (_, i) =>
    rect(`cached-${i}`, i * 8, 0, 20, 20, "#cc6633", { opacity: 0.5 }),
  );
  const first = await show(page, input);
  expect(first.state.cache.entries).toBe(32);
  expect(await owned(page)).toBe(first.state.cache.retainedPixels);
  input.document.revision++;
  const second = await show(page, input);
  expect(second.state.cache.evictions).toBeGreaterThan(0);
  expect(second.state.cache.entries).toBe(32);
  expect(await owned(page)).toBe(second.state.cache.retainedPixels);
  // Each canvas fits; only two fit together, forcing actual pixel-budget eviction.
  input.document.width = 1920;
  input.document.height = 1080;
  input.document.elements = Array.from({ length: 4 }, (_, i) =>
    rect(`large-${i}`, 0, 0, 1450, 1000, "#cc6633", { opacity: 0.5 }),
  );
  const native = {
    viewport: { width: 1920, height: 1080 },
    dpr: 1,
  };
  const large = await show(page, input, native);
  expect(large.state.cache.retainedPixels).toBeLessThanOrEqual(4_194_304);
  expect(large.state.cache.entries).toBeLessThanOrEqual(32);
  // Failed admission now preserves small entries too. Count the actual large
  // canvases, then force a second generation to evict committed large results.
  expect(
    await page.evaluate(
      () =>
        window.cacheAudit.canvases.filter(
          (canvas) => canvas.width * canvas.height >= 1450 * 1000,
        ).length,
    ),
  ).toBe(2);
  expect(await owned(page)).toBe(large.state.cache.retainedPixels);
  expect(large.state.buffers.livePixels).toBe(0);
  input.document.revision++;
  const evicted = await show(page, input, native);
  expect(evicted.state.cache.evictions).toBeGreaterThan(0);
  expect(evicted.state.cache.entries).toBe(2);
  expect(evicted.state.cache.retainedPixels).toBeLessThanOrEqual(4_194_304);
  expect(await owned(page)).toBe(evicted.state.cache.retainedPixels);
  await page.evaluate(() => window.sceneHarness.setInput({ invalid: true }));
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(await owned(page)).toBe(0);
  await show(page, input);
  expect(await owned(page)).toBeGreaterThan(0);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(await owned(page)).toBe(0);
});

test("a cancelled generation releases provisional node results before the replacement frame and cannot publish them", async ({
  page,
}) => {
  await audit(page);
  const input = acceptanceFixture();
  await page.evaluate(
    ({ input, options }) => {
      window.sceneHarness.configure(options);
      window.cacheAudit.hold = true;
      window.sceneHarness.setInput(input);
    },
    { input, options: display },
  );
  await expect
    .poll(() => page.evaluate(() => !!window.cacheAudit.release))
    .toBe(true);
  expect(await owned(page)).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => window.sceneHarness.states().renderer?.status),
  ).toBe("loading");
  input.data.revision++;
  input.data.values["title-field"] = "취소 이후의 새 요청";
  const released = await page.evaluate((input) => {
    window.sceneHarness.setInput(input);
    const pixels = window.cacheAudit.canvases.reduce(
      (sum, canvas) => sum + canvas.width * canvas.height,
      0,
    );
    window.cacheAudit.release?.();
    return pixels;
  }, input);
  expect(released).toBe(0);
  await expect
    .poll(() =>
      page.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("ready");
  const latest = await page.evaluate(() => ({
    state: window.sceneHarness.states().renderer as ReadyFrame,
    capture: window.sceneHarness.capture("renderer"),
  }));
  expect(latest.state.key).toBe(inputKey(input));
  expect(latest.state.cache.nodeHits).toEqual([]);
  expect(await owned(page)).toBe(latest.state.cache.retainedPixels);
  const off = await show(page, input, { ...display, cache: false });
  identical(latest.capture.dataUrl, off.capture.dataUrl);
  expect(await owned(page)).toBe(0);
});
