import { expect, type Page, test } from "@playwright/test";
import {
  type GraphicRenderRequest,
  materializeGraphicInstance,
} from "@webcg/contracts";
import type { ReadyFrame } from "@webcg/scene";
import { reuseGraphic } from "../fixtures/reuse";
import type { DisplayOptions } from "../harness";
import { compare, decode } from "./helpers";
import "../harness";

async function show(page: Page, request: GraphicRenderRequest, count: number) {
  const resolved = materializeGraphicInstance(request);
  await page.evaluate(
    (request) => window.sceneHarness.setGraphic(request),
    request,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (resolved) =>
          Object.values(window.sceneHarness.states()).filter(
            (state) =>
              state.status === "ready" &&
              state.key === resolved.inputKey &&
              state.instance?.key === resolved.instanceKey,
          ).length,
        resolved,
      ),
    )
    .toBe(count);
  return page.evaluate(
    () => Object.values(window.sceneHarness.states()) as ReadyFrame[],
  );
}
const capture = (page: Page) =>
  page.evaluate(() => window.sceneHarness.capture("renderer"));

test("five surfaces reuse instance effects across name/photo/variant/override changes with cache-off RGBA", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const options: DisplayOptions = {
    viewport: { width: 640, height: 360 },
    dpr: 1.25,
    guides: false,
  };
  await page.evaluate(
    (options) => window.sceneHarness.configure(options),
    options,
  );
  const request = reuseGraphic();
  const original = structuredClone(request.definition);
  await show(page, request, 5);
  const repeat = await show(page, request, 5);
  for (const state of repeat) {
    expect(state.cache.frameHit).toBe(true);
    expect(state.cache.effectExecutions).toBe(0);
  }
  for (const step of ["name", "photo", "variant", "zero", "restore"] as const) {
    if (step === "name") {
      request.data.revision++;
      request.data.values["title-field"] = "별도 인스턴스의 새로운 이름";
    }
    if (step === "photo") {
      request.data.revision++;
      request.data.values["photo-field"] = {
        type: "family",
        family: { id: "alternate-photo", revision: 1 },
      };
    }
    if (step === "variant") {
      request.instance.revision++;
      request.instance.variantId = "alternate";
    }
    if (step === "zero") {
      request.instance.revision++;
      request.instance.overrides.visibility = 0;
    }
    if (step === "restore") {
      request.instance.revision++;
      delete request.instance.overrides.visibility;
    }
    const on = await show(page, request, 5);
    if (step === "name")
      for (const state of on) {
        expect(state.cache.nodeHits).toContain("photo");
        expect(state.cache.effectExecutions).toBe(0);
      }
    if (step === "photo")
      for (const state of on) expect(state.cache.nodeMisses).toContain("photo");
    const cached = await compare(page);
    await page.evaluate(
      (options) => window.sceneHarness.configure({ ...options, cache: false }),
      options,
    );
    const off = await show(page, request, 5);
    const reference = await compare(page);
    expect(Buffer.compare(cached.data, reference.data)).toBe(0);
    for (let i = 0; i < on.length; i++) {
      expect(on[i]?.text).toEqual(off[i]?.text);
      expect(off[i]?.cache.retainedPixels).toBe(0);
    }
    await page.evaluate(
      (options) => window.sceneHarness.configure(options),
      options,
    );
    await show(page, request, 5);
  }
  expect(
    (await page.evaluate(() => window.sceneHarness.graphic()))?.definition,
  ).toEqual(original);
});

test("cached native HD/UHD instances isolate delayed success, failure, retry and disposal", async ({
  context,
  page,
}) => {
  test.setTimeout(120000);
  const uhd = await context.newPage();
  await context.route("http://127.0.0.1:4276/**", (route) => route.abort());
  await Promise.all([
    page.goto("http://127.0.0.1:4277/?output=hd"),
    uhd.goto("http://127.0.0.1:4277/?output=uhd"),
  ]);
  await Promise.all(
    [page, uhd].map((target) =>
      target.waitForFunction(() => Boolean(window.sceneHarness)),
    ),
  );
  const a = reuseGraphic(),
    b = structuredClone(a);
  b.instance.id = "instance-b";
  b.output = { width: 3840, height: 2160, imageQuality: "strict" };
  await Promise.all([show(page, a, 1), show(uhd, b, 1)]);
  for (const [target, request] of [
    [page, a],
    [uhd, b],
  ] as const) {
    const [state] = await show(target, request, 1);
    expect(state?.cache.frameHit).toBe(true);
    const png = decode((await capture(target)).dataUrl);
    expect([png.width, png.height]).toEqual([
      request.output.width,
      request.output.height,
    ]);
    const scale = request.output.width / 1920;
    const offset = (220 * scale * png.width + 260 * scale) * 4;
    expect([...png.data.subarray(offset, offset + 4)]).toEqual([
      240, 40, 20, 204,
    ]);
  }
  const retainedHD = await capture(page);
  for (const failure of [false, true]) {
    let started = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await uhd.route("**/alternate-uhd.png", async (route) => {
      started = true;
      await gate;
      if (failure) await route.fulfill({ status: 404, body: "missing" });
      else await route.continue();
    });
    b.data.revision++;
    b.data.values["photo-field"] = {
      type: "family",
      family: { id: "alternate-photo", revision: 1 },
    };
    await uhd.evaluate((request) => window.sceneHarness.setGraphic(request), b);
    await expect.poll(() => started).toBe(true);
    expect(
      await uhd.evaluate(() => window.sceneHarness.states().renderer?.status),
    ).toBe("loading");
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
    expect(await capture(page)).toEqual(retainedHD);
    // Supersede the delayed image with a new name and the original photo.
    delete b.data.values["photo-field"];
    b.data.values["title-field"] = `UHD 최신 입력 ${failure}`;
    b.data.revision++;
    await uhd.evaluate((request) => window.sceneHarness.setGraphic(request), b);
    release?.();
    const [latest] = await show(uhd, b, 1);
    expect(latest?.cache.frameHit).toBe(false);
    expect(await capture(page)).toEqual(retainedHD);
    await uhd.unrouteAll({ behavior: "wait" });
  }
  await uhd.route("**/alternate-uhd.png", (route) =>
    route.fulfill({ status: 404, body: "missing" }),
  );
  b.data.revision++;
  b.data.values["photo-field"] = {
    type: "family",
    family: { id: "alternate-photo", revision: 1 },
  };
  await uhd.evaluate((request) => window.sceneHarness.setGraphic(request), b);
  await expect
    .poll(() =>
      uhd.evaluate(() => window.sceneHarness.states().renderer?.status),
    )
    .toBe("error");
  expect(await capture(page)).toEqual(retainedHD);
  await uhd.unrouteAll();
  const [recovered] = await show(uhd, b, 1);
  expect(recovered?.cache.nodeHits).toEqual([]);
  const changed = decode((await capture(uhd)).dataUrl);
  const pixel = (440 * changed.width + 520) * 4;
  expect([...changed.data.subarray(pixel, pixel + 4)]).toEqual([
    40, 180, 220, 204,
  ]);
  await uhd.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(await capture(page)).toEqual(retainedHD);
  expect((await show(page, a, 1))[0]?.cache.frameHit).toBe(true);
  await uhd.close();
});
