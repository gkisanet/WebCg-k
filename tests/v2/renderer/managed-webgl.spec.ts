import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import {
  isCuesheetHtml,
  isHtmlPlayoutInput,
  playoutOutputSnapshotKey,
  playoutRenderInputKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../fixtures/html-transitions";

function fixture(
  options: {
    delay?: number;
    fail?: string;
    id?: string;
    missing?: boolean;
  } = {},
) {
  const { snapshot } = htmlTransitionFixture({
    in: { kind: "builtin" },
    out: { kind: "builtin" },
  });
  const layer = snapshot.layers[0];
  if (!layer || !isHtmlPlayoutInput(layer.input)) throw Error("missing HTML");
  if (options.id) {
    layer.blockId = options.id;
    layer.block.id = options.id;
    layer.block.usage.id = options.id;
    layer.preparationId = options.id;
    snapshot.paintOrder = [options.id];
  }
  layer.input.document.renderProfile = "webgl-managed";
  layer.input.document.html = "<canvas width='32' height='32'></canvas>";
  layer.input.document.js = `export default (graphic) => {
    const emit = (kind, extra = {}) => parent.postMessage({ fixture: "managed-webgl", instance: graphic.instance, kind, ...extra }, "*");
    const canvas = graphic.targets[0].root.querySelector("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) throw Error("WebGL2 unavailable");
    let frames = 0, program;
    graphic.setRenderLoop(() => {
      ${options.fail === "draw" ? 'throw Error("fixture first draw failure");' : ""}
      if (!program) throw Error("render before warmup");
      gl.useProgram(program);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
      if (frames === 1) {
        const pixel = new Uint8Array(4); gl.readPixels(16, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        emit("first-draw", { pixel: [...pixel], renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) });
      }
      canvas.dataset.frames = String(frames);
    });
    return {
      ${
        options.missing
          ? ""
          : `async warmup({signal}) {
        emit("warmup-start");
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, ${options.delay ?? 40});
          signal.addEventListener("abort", () => { clearTimeout(timer); reject(Error("aborted")); }, { once: true });
        });
        ${options.fail === "warmup" ? 'throw Error("fixture warmup failure");' : ""}
        program = gl.createProgram();
        for (const [type, source] of [
          [gl.VERTEX_SHADER, "#version 300 es\\nvoid main(){vec2 p[3]=vec2[3](vec2(-1.,-1.),vec2(3.,-1.),vec2(-1.,3.));gl_Position=vec4(p[gl_VertexID],0.,1.);}"],
          [gl.FRAGMENT_SHADER, "#version 300 es\\nprecision mediump float;out vec4 c;void main(){c=vec4(.1,.5,1.,1.);}"]
        ]) {
          const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
          gl.attachShader(program, shader); gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
        emit("warmup-end");
      },`
      }
      settle() { emit("settle"); }, show() { emit("show"); },
      goto() { emit("goto"); }, update() { emit("update"); }, out() { emit("out"); },
      dispose() { graphic.setRenderLoop(null); gl.deleteProgram(program); }
    };
  };`;
  layer.inputKey = playoutRenderInputKey(layer.input);
  return snapshot;
}
const digest = (snapshot: ReturnType<typeof fixture>) =>
  createHash("sha256").update(playoutOutputSnapshotKey(snapshot)).digest("hex");

async function setup(page: Page) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  await page.route("**/__managed_webgl__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<style>body{margin:0}</style><canvas style='width:640px;height:360px'></canvas>",
    }),
  );
  await page.goto("/__managed_webgl__");
  await page.evaluate(async (root) => {
    const { SessionCompositeOutput } = await import(
      `/@fs${root}packages/scene/src/playout/SessionCompositeOutput.ts`
    );
    Reflect.set(
      window,
      "host",
      new SessionCompositeOutput(document.querySelector("canvas"), {
        profile: "hd",
        fetchAsset: fetch,
      }),
    );
    Reflect.set(window, "events", []);
    window.addEventListener("message", (event) => {
      if (event.data?.fixture === "managed-webgl")
        Reflect.get(window, "events").push(event.data);
    });
  }, root);
}
const prepare = (page: Page, snapshot: ReturnType<typeof fixture>) =>
  page.evaluate(
    async ({ snapshot, hash }) =>
      Reflect.get(window, "host").prepare(snapshot, hash, { kind: "position" }),
    { snapshot, hash: digest(snapshot) },
  );
const commit = (page: Page, snapshot: ReturnType<typeof fixture>) =>
  page.evaluate(
    (hash) => Reflect.get(window, "host").commit(hash),
    digest(snapshot),
  );
async function frames(page: Page, id: string) {
  return Number(
    await page
      .locator(`[data-output-layer="${id}"] iframe`)
      .contentFrame()
      .locator("canvas")
      .getAttribute("data-frames"),
  );
}
test.afterEach(async ({ page }) => {
  await page.evaluate(() => Reflect.get(window, "host")?.dispose());
});

test("warmup and a real WebGL draw precede ready; hidden loop sleeps and TAKE/NEXT reuse it", async ({
  page,
}) => {
  await setup(page);
  const snapshot = fixture();
  const id = snapshot.layers[0]?.blockId;
  if (!id) throw Error("HTML missing");
  expect((await prepare(page, snapshot)).status).toBe("ready");
  const events = await page.evaluate(() => Reflect.get(window, "events"));
  expect(events.map((e: { kind: string }) => e.kind)).toEqual([
    "warmup-start",
    "warmup-end",
    "first-draw",
  ]);
  expect(events[2].pixel).toEqual([26, 128, 255, 255]);
  const before = await frames(page, id);
  await page.waitForTimeout(220);
  expect(await frames(page, id)).toBe(before);
  const instance = await page.locator("iframe").getAttribute("data-instance");
  expect((await commit(page, snapshot)).status).toBe("committed");
  await expect.poll(() => frames(page, id)).toBeGreaterThan(before);
  const next = structuredClone(snapshot);
  const layer = next.layers[0];
  if (!layer || !isHtmlPlayoutInput(layer.input)) throw Error("HTML");
  layer.input.step = "second";
  layer.inputKey = playoutRenderInputKey(layer.input);
  expect((await prepare(page, next)).status).toBe("ready");
  expect((await commit(page, next)).status).toBe("committed");
  expect(await page.locator("iframe").getAttribute("data-instance")).toBe(
    instance,
  );
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, "events").filter(
          (e: { kind: string }) => e.kind === "warmup-start",
        ).length,
    ),
  ).toBe(1);
  await page.evaluate(() => Reflect.get(window, "host").freeze());
  await page.waitForTimeout(80);
  const frozen = await frames(page, id);
  await page.waitForTimeout(180);
  expect(await frames(page, id)).toBe(frozen);
  await page.evaluate(() => Reflect.get(window, "host").cut());
  await expect(page.locator("iframe")).toHaveCount(0);
  await test.info().attach("managed-webgl-readiness", {
    body: JSON.stringify(
      {
        events,
        offAirFrameCount: before,
        frozenFrameCount: frozen,
        ended: true,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
});

test("one active and one candidate are bounded; a failed candidate preserves active output", async ({
  page,
}) => {
  await setup(page);
  const first = fixture({ id: "first" });
  await prepare(page, first);
  await commit(page, first);
  const next = fixture({ id: "next" });
  expect((await prepare(page, next)).status).toBe("ready");
  await expect(page.locator("iframe")).toHaveCount(2);
  const hidden = await frames(page, "next");
  await page.waitForTimeout(180);
  expect(await frames(page, "next")).toBe(hidden);
  const invalid = fixture({ id: "invalid", fail: "warmup" });
  expect((await prepare(page, invalid)).status).toBe("failed");
  await expect(page.locator("iframe")).toHaveCount(1);
  const state = await page.evaluate(() =>
    Reflect.get(window, "host").getState(),
  );
  expect(state.output).toMatchObject({
    status: "committed",
    digest: digest(first),
  });
  const excess = structuredClone(first);
  excess.layers.push(...next.layers);
  excess.paintOrder.push(...next.paintOrder);
  const rejected = await prepare(page, excess);
  expect(rejected).toMatchObject({
    status: "failed",
    reason: "output_webgl_layer_budget_exceeded",
  });
  await expect(page.locator("iframe")).toHaveCount(1);
  expect((await prepare(page, next)).status).toBe("ready");
  expect((await commit(page, next)).status).toBe("committed");
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(page.locator('[data-output-layer="next"]')).toHaveCSS(
    "opacity",
    "1",
  );
});

test("CUT cancels warmup and never admits its late frame", async ({ page }) => {
  await setup(page);
  const snapshot = fixture({ delay: 1200 });
  const pending = prepare(page, snapshot);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Reflect.get(window, "events").some(
          (e: { kind: string }) => e.kind === "warmup-start",
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() => Reflect.get(window, "host").cut());
  expect((await pending).status).toBe("superseded");
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.waitForTimeout(1300);
  expect(
    await page.evaluate(() =>
      Reflect.get(window, "events").some(
        (e: { kind: string }) => e.kind === "first-draw",
      ),
    ),
  ).toBe(false);
});

test("changed 3D data warms a replacement before commit while an independent HTML band is retained", async ({
  page,
}) => {
  await setup(page);
  const first = fixture({ id: "main" });
  const band = htmlTransitionFixture().snapshot.layers[0];
  if (!band) throw Error("band missing");
  first.layers.push(band);
  first.paintOrder.push(band.blockId);
  expect((await prepare(page, first)).status).toBe("ready");
  expect((await commit(page, first)).status).toBe("committed");
  const old3d = await page
    .locator('[data-output-layer="main"] iframe')
    .getAttribute("data-instance");
  const oldBand = await page
    .locator(`[data-output-layer="${band.blockId}"] iframe`)
    .getAttribute("data-instance");
  const changed = structuredClone(first);
  const layer = changed.layers[0];
  if (
    !layer ||
    !isHtmlPlayoutInput(layer.input) ||
    !isCuesheetHtml(layer.block.usage)
  )
    throw Error("HTML missing");
  layer.input.data.headline = "new data";
  layer.block.usage.htmlInputs.headline = "new data";
  layer.inputKey = playoutRenderInputKey(layer.input);
  expect((await prepare(page, changed)).status).toBe("ready");
  await expect(page.locator('[data-output-layer="main"] iframe')).toHaveCount(
    2,
  );
  await expect(page.locator("iframe")).toHaveCount(3);
  expect((await commit(page, changed)).status).toBe("committed");
  expect(
    await page
      .locator('[data-output-layer="main"] iframe')
      .getAttribute("data-instance"),
  ).not.toBe(old3d);
  expect(
    await page
      .locator(`[data-output-layer="${band.blockId}"] iframe`)
      .getAttribute("data-instance"),
  ).toBe(oldBand);
  await expect(page.locator("iframe")).toHaveCount(2);
});

test("settled off-air pose stays paused until activation", async ({ page }) => {
  await setup(page);
  const snapshot = fixture();
  const layer = snapshot.layers[0];
  if (!layer) throw Error("HTML missing");
  layer.block.transitions = { in: { kind: "cut" }, out: { kind: "cut" } };
  expect((await prepare(page, snapshot)).status).toBe("ready");
  const held = await frames(page, layer.blockId);
  await page.waitForTimeout(200);
  expect(await frames(page, layer.blockId)).toBe(held);
  expect((await commit(page, snapshot)).status).toBe("committed");
  await expect.poll(() => frames(page, layer.blockId)).toBeGreaterThan(held);
  const kinds = await page.evaluate(() =>
    Reflect.get(window, "events").map((e: { kind: string }) => e.kind),
  );
  expect(kinds).toContain("settle");
  expect(kinds).not.toContain("show");
});

test("warmup timeout never reports ready and removes the candidate", async ({
  page,
}) => {
  await setup(page);
  const result = await prepare(page, fixture({ delay: 12000 }));
  expect(result.status).toBe("failed");
  expect(result.reason).toContain("8초");
  expect(result.reason).toContain("warmup()");
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("visible editor preview can finish show from its managed loop and CUT stops that loop", async ({
  page,
}) => {
  await setup(page);
  const layer = fixture().layers[0];
  if (!layer || !isHtmlPlayoutInput(layer.input)) throw Error("HTML missing");
  layer.input.document.js = layer.input.document.js
    .replace("let frames = 0, program;", "let frames = 0, program, finishShow;")
    .replace(
      "frames++;",
      'frames++; emit("frame"); if (finishShow) { finishShow(); finishShow = null; }',
    )
    .replace(
      'show() { emit("show"); }',
      'show() { emit("show"); return new Promise(resolve => { finishShow = resolve; }); }',
    );
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const result = await page.evaluate(
    async ({ root, input }) => {
      const { HtmlRuntimeClient, buildHtmlRuntime } = await import(
        `/@fs${root}packages/scene/src/html-runtime.ts`
      );
      const client = new HtmlRuntimeClient(
        await buildHtmlRuntime(input.document),
        () => {},
      );
      // Keep this standalone preview inside the viewport: Chromium may suspend
      // rAF for an offscreen iframe, independently of runtime readiness.
      client.frame.style.position = "fixed";
      client.frame.style.inset = "0";
      try {
        const state = await client.mount(document.body, input.data, {
          step: input.step,
          visible: true,
        });
        const cut = await client.command("cut");
        await new Promise((resolve) => setTimeout(resolve, 30));
        const count = () =>
          Reflect.get(window, "events").filter(
            (e: { kind: string }) => e.kind === "frame",
          ).length;
        const held = count();
        await new Promise((resolve) => setTimeout(resolve, 150));
        return { state, cut, held, afterCut: count() };
      } finally {
        client.destroy();
      }
    },
    { root, input: layer.input },
  );
  expect(result.state.visible).toBe(true);
  expect(result.cut.visible).toBe(false);
  expect(result.held).toBeGreaterThan(0);
  expect(result.afterCut).toBe(result.held);
  await expect(page.locator("iframe")).toHaveCount(0);
});

for (const options of [{ missing: true }, { fail: "draw" }])
  test(`no false ready: ${JSON.stringify(options)}`, async ({ page }) => {
    await setup(page);
    const result = await prepare(page, fixture(options));
    expect(result.status).toBe("failed");
    expect(result.reason).toContain(
      options.missing ? "warmup()" : "first draw failure",
    );
    await expect(page.locator("iframe")).toHaveCount(0);
  });
