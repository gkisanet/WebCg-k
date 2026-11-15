import { readFile, writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  canonicalJson,
  compileStaticEditor,
  cutMotionFrame,
  initialMotionFrame,
  inputKey,
  type MotionFrame,
  type RenderInput,
  RUNTIME_VERSION,
  restPose,
  sampleMotionOut,
  sampleMotionStep,
  sceneMotionFrameKey,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import { staticEditorFixture } from "../fixtures/static-editor";
import "../harness";

for (const width of [1920, 3840]) {
  test(`native motion clock ${width}: real RAF, exact pause/OUT/background, terminal CUT and restored snapshot`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { source, input } = fixture(width);
    input.document.background = "#0000ff";
    if (!source.document.motion) throw Error("motion fixture");
    source.document.motion.out = {
      preset: "fade",
      easing: "linear",
      durationMs: 1000,
    };
    const key = inputKey(input);
    await open(page, width);
    await ready(page, input);
    await page.evaluate(
      ({ source, key }) => {
        window.sceneHarness.setMotion?.(source.document, key);
        window.sceneHarness.playback?.("play", { stepId: "intro" });
      },
      { source, key },
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.sceneHarness.playbackState?.()?.sample.snapshot.timeMs ?? 0,
        ),
      )
      .toBeGreaterThan(150);
    const paused = await page.evaluate(() =>
      window.sceneHarness.playback?.("pause"),
    );
    expect(paused?.frame.status).toBe("ready");
    await page.waitForTimeout(120);
    expect(
      await page.evaluate(
        () => window.sceneHarness.playbackState?.()?.sample.snapshot,
      ),
    ).toEqual(paused?.sample.snapshot);
    await page.evaluate(() =>
      window.sceneHarness.playback?.("seek", { stepId: "intro", timeMs: 900 }),
    );
    const next = await page.evaluate(() =>
      window.sceneHarness.playback?.("next"),
    );
    expect(next?.sample.snapshot.stepId).toBe("detail");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.sceneHarness.playbackState?.()?.sample.snapshot.playing,
        ),
      )
      .toBe(false);
    const held = await page.evaluate(() =>
      window.sceneHarness.playbackState?.(),
    );
    await page.waitForTimeout(80);
    expect(
      await page.evaluate(
        () => window.sceneHarness.playbackState?.()?.sample.snapshot,
      ),
    ).toEqual(held?.sample.snapshot);
    await page.evaluate(() => window.sceneHarness.playback?.("out"));
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.sceneHarness.playbackState?.()?.sample.snapshot.timeMs ?? 0,
        ),
      )
      .toBeGreaterThan(100);
    const out = await page.evaluate(() =>
      window.sceneHarness.playback?.("pause"),
    );
    if (!out) throw Error("missing output");
    expect(out.sample.snapshot.mode).toBe("out");
    const scale = width / 1920;
    expect(
      Math.abs(
        ((await pixel(page, 1700 * scale, 900 * scale))[3] ?? -1) -
          Math.round(out.sample.background.opacity * 255),
      ),
    ).toBeLessThanOrEqual(1);
    // Recreate the renderer/controller clock around the same prepared fixed input.
    await page.evaluate(
      ({ source, key, snapshot }) => {
        window.sceneHarness.setMotion?.(source.document, key);
        window.sceneHarness.playback?.("restore", { snapshot });
      },
      { source, key, snapshot: out.sample.snapshot },
    );
    expect(
      await page.evaluate(() => window.sceneHarness.playbackState?.()?.sample),
    ).toEqual(out.sample);
    expect((await pixel(page, 1700 * scale, 900 * scale))[3]).toBe(
      Math.round(out.sample.background.opacity * 255),
    );
    await expect(
      page.evaluate(() =>
        window.sceneHarness.playback?.("restore", {
          snapshot: {
            ...window.sceneHarness.playbackState?.()?.sample.snapshot,
            sourceKey: "stale-r2",
          },
        }),
      ),
    ).rejects.toThrow(/source_mismatch/);
    expect(
      await page.evaluate(() => window.sceneHarness.playbackState?.()?.sample),
    ).toEqual(out.sample);
    await page.evaluate(() => {
      window.sceneHarness.playback?.("resume");
      window.sceneHarness.playback?.("cut");
    });
    await page.waitForTimeout(150);
    expect((await pixel(page, 1700 * scale, 900 * scale))[3]).toBe(0);
    expect((await pixel(page, 440 * scale, 180 * scale))[3]).toBe(0);
    expect(
      (await page.evaluate(() => window.sceneHarness.playback?.("next")))
        ?.sample.snapshot.mode,
    ).toBe("cut");
    expect(await page.evaluate(() => window.sceneHarness.input())).toEqual(
      input,
    );
    expect(errors).toEqual([]);
  });
}

test("empty isolated group backgrounds follow OUT/CUT and never reuse another background pose's cached pixels", async ({
  page,
}) => {
  const { input } = fixture();
  const group = input.document.elements[0];
  if (group?.type !== "group") throw Error("group fixture");
  input.document.elements = [
    {
      ...group,
      id: "backdrop",
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      opacity: 0.5,
      background: "#00ff00",
      children: [],
    },
  ];
  await open(page, 1920);
  await ready(page, input);
  await page.evaluate(() => {
    window.sceneHarness.setMotion?.(
      {
        elements: [],
        motion: {
          steps: [{ id: "hold", name: "배경 유지", tracks: [] }],
          out: { preset: "fade", easing: "linear", durationMs: 400 },
        },
      },
      "backdrop-r1",
    );
    window.sceneHarness.playback?.("next");
    window.sceneHarness.playback?.("out");
    window.sceneHarness.playback?.("pause");
  });
  const saved = await page.evaluate(
    () => window.sceneHarness.playbackState?.()?.sample.snapshot,
  );
  if (!saved) throw Error("missing snapshot");
  for (const timeMs of [200, 100, 200]) {
    await page.evaluate(
      ({ saved, timeMs }) =>
        window.sceneHarness.playback?.("restore", {
          snapshot: { ...saved, timeMs, playing: false },
        }),
      { saved, timeMs },
    );
    expect(
      Math.abs(
        ((await pixel(page, 150, 150))[3] ?? -1) -
          Math.round(127.5 * (1 - timeMs / 400)),
      ),
    ).toBeLessThanOrEqual(1);
  }
  await page.evaluate(() => {
    window.sceneHarness.setMotion?.(
      {
        elements: [],
        motion: {
          steps: [{ id: "hold", name: "배경 유지", tracks: [] }],
          out: { preset: "left", easing: "linear", durationMs: 400 },
        },
      },
      "backdrop-slide-r1",
    );
    window.sceneHarness.playback?.("next");
    window.sceneHarness.playback?.("out");
    window.sceneHarness.playback?.("pause");
    const snapshot = window.sceneHarness.playbackState?.()?.sample.snapshot;
    window.sceneHarness.playback?.("restore", {
      snapshot: { ...snapshot, timeMs: 200, playing: false },
    });
  });
  // OUT ink extends beyond the authored group box; its isolated buffer must follow it.
  expect(
    Math.abs(((await pixel(page, 70, 150))[3] ?? -1) - 64),
  ).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.sceneHarness.playback?.("cut"));
  expect((await pixel(page, 70, 150))[3]).toBe(0);
  expect((await pixel(page, 150, 150))[3]).toBe(0);
});

function fixture(width = 1920, media = false) {
  const f = staticEditorFixture();
  const rect = f.source.document.elements.find((n) => n.type === "rect");
  const text = f.source.document.elements.find((n) => n.id === "name");
  const photo = f.source.document.elements.find((n) => n.type === "image");
  if (!rect || !text || !photo || !f.draft.scene.assets[0])
    throw Error("motion fixture");
  const clean = {
    fieldId: undefined,
    groupId: undefined,
    rotation: 0,
    opacity: 100,
    hidden: false,
    locked: false,
    fill: null,
    stroke: null,
    shadow: null,
  };
  f.source.document.background = "#00000000";
  f.source.document.fields = [];
  f.source.document.elements = [
    {
      ...rect,
      ...clean,
      id: "moving",
      name: "움직임",
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      color: "#ff0000",
      radius: 0,
      groupId: "inner",
    },
    ...(media
      ? [
          {
            ...text,
            ...clean,
            id: "label",
            name: "문구",
            x: 1000,
            y: 100,
            width: 500,
            height: 120,
            text: "같은 방송 문구",
            fontSize: 48,
            fontFamily: "suit",
            fontWeight: 400,
            bold: false,
            letterSpacing: 0,
            lineHeight: 125,
            textFormatting: null,
            textFit: "none" as const,
          },
          {
            ...photo,
            ...clean,
            id: "photo",
            name: "사진",
            x: 600,
            y: 100,
            width: 128,
            height: 64,
            source: "/motion-photo.png",
            imageCrop: { x: 0, y: 0, width: 1, height: 1 },
            imageAdjust: { brightness: 0, contrast: 0, saturation: 0 },
          },
        ]
      : []),
  ];
  f.source.document.groups = [
    {
      id: "outer",
      name: "상위",
      frame: {
        x: 30,
        y: 40,
        width: 1920,
        height: 1080,
        baseX: 0,
        baseY: 0,
        baseWidth: 1920,
        baseHeight: 1080,
        rotation: 0,
        opacity: 50,
        origin: { x: 0, y: 0 },
      },
    },
    {
      id: "inner",
      name: "하위",
      groupId: "outer",
      frame: {
        x: 10,
        y: 20,
        width: 1920,
        height: 1080,
        baseX: 0,
        baseY: 0,
        baseWidth: 1920,
        baseHeight: 1080,
        rotation: 0,
        opacity: 80,
        origin: { x: 0, y: 0 },
      },
    },
  ];
  const to = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  f.source.document.motion = {
    steps: [
      {
        id: "intro",
        name: "소개",
        tracks: [
          {
            id: "enter",
            nodeId: "moving",
            kind: "enter",
            preset: "fade",
            easing: "linear",
            delayMs: 100,
            durationMs: 800,
            to,
          },
        ],
      },
      {
        id: "detail",
        name: "상세",
        tracks: [
          {
            id: "move",
            nodeId: "moving",
            kind: "change",
            preset: "fade",
            easing: "linear",
            delayMs: 0,
            durationMs: 400,
            to: { x: 240, y: -30, scale: 1.2, rotation: 20, opacity: 0.7 },
          },
        ],
      },
    ],
    out: { preset: "left", easing: "linear", durationMs: 400 },
  };
  f.draft.scene.assets[0].url = "/motion-photo.png";
  const source = staticEditorSourceSchema.parse(f.source);
  const input: RenderInput = {
    document: compileStaticEditor(source, f.draft.scene),
    data: { revision: 1, values: {} },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
    output: { width, height: (width * 9) / 16, imageQuality: "strict" },
  };
  return { source, input };
}
async function open(page: Page, width: number) {
  await page.goto("/");
  await page.waitForFunction(
    () => typeof window.sceneHarness?.motion === "function",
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
async function ready(page: Page, input: RenderInput) {
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() => page.evaluate(() => window.sceneHarness.states().renderer?.key))
    .toBe(inputKey(input));
}
async function paint(page: Page, frame: MotionFrame) {
  return page.evaluate((frame) => {
    const fn = window.sceneHarness.motion;
    if (!fn) throw Error("motion harness");
    return fn(frame);
  }, frame);
}
async function pixel(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ x, y }) => {
      const c = document
        .querySelector<HTMLCanvasElement>("#scene")
        ?.getContext("2d");
      if (!c) throw Error("canvas");
      return Array.from(c.getImageData(x, y, 1, 1).data);
    },
    { x, y },
  );
}

for (const width of [1920, 3840])
  test(`native ${width} 단계/중첩 그룹 보간·OUT/CUT·정확한 캡처와 원본 보존`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { source, input } = fixture(width);
    const before = canonicalJson(input);
    const scale = width / 1920;
    await open(page, width);
    await ready(page, input);
    const initial = initialMotionFrame(source.document);
    expect((await paint(page, initial)).status).toBe("ready");
    expect((await pixel(page, 150 * scale, 180 * scale))[3]).toBe(0);
    const half = sampleMotionStep(source.document, "intro", 500);
    const result = await paint(page, half);
    expect(result.status).toBe("ready");
    expect(result.key).toBe(sceneMotionFrameKey(inputKey(input), half));
    expect((await pixel(page, 150 * scale, 180 * scale))[3]).toBeCloseTo(51, 0);
    const moved = sampleMotionStep(source.document, "detail", 200);
    expect((await paint(page, moved)).status).toBe("ready");
    expect((await pixel(page, 360 * scale, 195 * scale))[3]).toBeCloseTo(87, 0);
    expect((await pixel(page, 145 * scale, 165 * scale))[3]).toBe(0);
    const capture = await page.evaluate(
      (key) => {
        const fn = window.sceneHarness.captureMotion;
        if (!fn) throw Error("capture harness");
        return fn(key);
      },
      sceneMotionFrameKey(inputKey(input), moved),
    );
    const png = PNG.sync.read(
      Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
    );
    expect([png.width, png.height]).toEqual([width, (width * 9) / 16]);
    await writeFile(
      info.outputPath(`motion-${width}.png`),
      Buffer.from(capture.dataUrl.split(",")[1] ?? "", "base64"),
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
    const out = sampleMotionOut(
      moved,
      source.document.motion?.out ?? {
        preset: "left",
        easing: "linear",
        durationMs: 400,
      },
      200,
    );
    expect((await paint(page, out)).status).toBe("ready");
    expect((await pixel(page, 300 * scale, 195 * scale))[3]).toBeCloseTo(43, 0);
    expect((await paint(page, cutMotionFrame(moved))).status).toBe("ready");
    expect((await pixel(page, 360 * scale, 195 * scale))[3]).toBe(0);
    // Repeated samples/cut don't alter the prepared source or accumulate transforms.
    expect((await paint(page, moved)).status).toBe("ready");
    expect((await pixel(page, 360 * scale, 195 * scale))[3]).toBeCloseTo(87, 0);
    expect(await page.evaluate(() => window.sceneHarness.input())).toEqual(
      input,
    );
    expect(canonicalJson(input)).toBe(before);
    expect(errors).toEqual([]);
  });

for (const width of [1920, 3840]) {
  test(`native keyframes ${width}: curved property channels, inherited end and restored frame`, async ({
    page,
  }) => {
    const { source, input } = fixture(width);
    const motion = source.document.motion;
    const track = motion?.steps[1]?.tracks[0];
    if (!motion || !track) throw Error("motion fixture");
    track.durationMs = 1000;
    track.to = { x: 100, y: 0, scale: 1, rotation: 0, opacity: 1 };
    track.keyframes = {
      x: [
        {
          id: "mid",
          at: 0.5,
          value: 300,
          curve: { x1: 0, y1: 0, x2: 0, y2: 1 },
        },
        { id: "end", at: 1, value: 100 },
      ],
      opacity: [{ id: "dim", at: 0.5, value: 0.5 }],
    };
    motion.steps.push({ id: "hold", name: "유지", tracks: [] });
    staticEditorSourceSchema.parse(source);
    const key = inputKey(input),
      scale = width / 1920;
    await open(page, width);
    await ready(page, input);
    await page.evaluate(
      ({ source, key }) =>
        window.sceneHarness.setMotion?.(source.document, key),
      { source, key },
    );
    const half = await page.evaluate(() =>
      window.sceneHarness.playback?.("seek", { stepId: "detail", timeMs: 500 }),
    );
    if (!half) throw Error("missing motion frame");
    expect(half.sample.frame?.moving).toMatchObject({ x: 300, opacity: 0.5 });
    expect((await pixel(page, 450 * scale, 180 * scale))[3]).toBeCloseTo(51, 0);
    expect((await pixel(page, 150 * scale, 180 * scale))[3]).toBe(0);
    const curved = await page.evaluate(() =>
      window.sceneHarness.playback?.("seek", { stepId: "detail", timeMs: 750 }),
    );
    if (!curved) throw Error("missing curved frame");
    expect(curved.sample.frame?.moving?.x).toBeCloseTo(
      300 - 200 * (3 * Math.cbrt(0.5) ** 2 - 1),
      6,
    );
    // Nested group alpha is quantized at each offscreen composite.
    expect(
      Math.abs(
        ((await pixel(page, 290 * scale, 180 * scale))[3] ?? -1) -
          255 * 0.5 * 0.8 * 0.75,
      ),
    ).toBeLessThanOrEqual(1);
    const held = await page.evaluate(() =>
      window.sceneHarness.playback?.("seek", { stepId: "hold", timeMs: 0 }),
    );
    expect(held?.sample.frame?.moving).toMatchObject({ x: 100, opacity: 1 });
    await page.evaluate(
      ({ source, key, snapshot }) => {
        window.sceneHarness.setMotion?.(source.document, key);
        window.sceneHarness.playback?.("restore", { snapshot });
      },
      { source, key, snapshot: half.sample.snapshot },
    );
    expect(
      await page.evaluate(() => window.sceneHarness.playbackState?.()?.sample),
    ).toEqual(half.sample);
    expect((await pixel(page, 450 * scale, 180 * scale))[3]).toBeCloseTo(51, 0);
    expect(await page.evaluate(() => window.sceneHarness.input())).toEqual(
      input,
    );
  });
}

test("prepared photos/fonts reuse across motion ticks; strict enlargement fails and explicit upscale warns", async ({
  page,
}) => {
  const requests: string[] = [];
  const png = new PNG({ width: 256, height: 128 });
  for (let i = 0; i < png.data.length; i += 4)
    png.data.set([20, 120, 180, 255], i);
  const bytes = PNG.sync.write(png);
  await page.route("**/motion-photo.png", async (route) => {
    requests.push("photo");
    await route.fulfill({ contentType: "image/png", body: bytes });
  });
  for (const face of ["Regular", "Bold"]) {
    const font = await readFile(`apps/studio/public/fonts/SUIT-${face}.woff2`);
    await page.route(`**/SUIT-${face}.woff2`, async (route) => {
      requests.push(`font-${face}`);
      await route.fulfill({ contentType: "font/woff2", body: font });
    });
  }
  const { source, input } = fixture(1920, true);
  await open(page, 1920);
  await ready(page, input);
  const count = requests.length;
  expect(count).toBeGreaterThan(1);
  const frame = sampleMotionStep(source.document, "detail", 400);
  frame.photo = { ...restPose, scale: 1.5 };
  for (let i = 0; i < 16; i++) {
    const state = await paint(page, {
      ...frame,
      moving: { ...(frame.moving ?? restPose), x: i * 10 },
    });
    expect(state.status).toBe("ready");
  }
  expect(requests).toHaveLength(count);
  expect(await pixel(page, 664, 132)).toEqual([20, 120, 180, 255]);
  const bad = { ...frame, photo: { ...restPose, scale: 4 } };
  const error = await paint(page, bad);
  expect(error.status).toBe("error");
  if (error.status === "error")
    expect(error.diagnostics[0]?.code).toBe("image_resolution_insufficient");
  expect((await pixel(page, 664, 132))[3]).toBe(0);
  const allowed = {
    ...input,
    output: { ...input.output, imageQuality: "allow-upscale" as const },
  };
  await ready(page, allowed);
  const state = await paint(page, bad);
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    expect(state.images.find((i) => i.nodeId === "photo")?.upscaled).toBe(true);
    expect(
      state.diagnostics.some((d) => d.code === "image_resolution_insufficient"),
    ).toBe(true);
    expect(state.buffers.livePixels).toBe(0);
  }
});

test("unknown targets/context reset and an interrupted new prepare never leave a stale ready frame", async ({
  page,
}) => {
  const { source, input } = fixture();
  await open(page, 1920);
  await ready(page, input);
  const frame = sampleMotionStep(source.document, "detail", 400);
  expect((await paint(page, { ...frame, foreign: restPose })).status).toBe(
    "error",
  );
  expect((await pixel(page, 440, 180))[3]).toBe(0);
  await ready(page, input);
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("#scene");
    if (c) {
      const width = c.width;
      c.width = width;
    }
  });
  expect((await paint(page, frame)).status).toBe("error");
  // No same-key static cache hit may reuse assets from a discarded preparation.
  await ready(page, input);
  expect((await paint(page, frame)).status).toBe("ready");
  const media = fixture(1920, true).input;
  const asset = media.document.assets[0];
  if (!asset) throw Error("motion photo missing");
  asset.url = "/late-motion-photo.png";
  const png = new PNG({ width: 256, height: 128 });
  let requested = false;
  await page.route("**/late-motion-photo.png", async (route) => {
    requested = true;
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route
      .fulfill({ contentType: "image/png", body: PNG.sync.write(png) })
      .catch(() => {});
  });
  await page.evaluate((input) => window.sceneHarness.setInput(input), media);
  await expect.poll(() => requested).toBe(true);
  const interrupted = await paint(page, frame);
  expect(interrupted.status).toBe("error");
  await page.waitForTimeout(400);
  expect(
    await page.evaluate(() => window.sceneHarness.states().renderer?.status),
  ).toBe("error");
  expect((await pixel(page, 440, 180))[3]).toBe(0);
  await ready(page, input);
  expect((await paint(page, frame)).status).toBe("ready");
});
