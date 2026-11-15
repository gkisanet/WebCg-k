/** Native PVW composition in the real browser; no output commands or stored publications. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { PNG } from "pngjs";
import { nativeMotionFixture } from "./fixtures/native-motion";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${root}${process.env.WEBCG_MOTION_CHECK_DIR ?? ".local/v2/s1-motion-preview"}`;
await mkdir(out, { recursive: true });
const png = new PNG({ width: 1024, height: 512 });
for (let i = 0; i < png.data.length; i += 4)
  png.data.set([20, 120, 180, 255], i);
const output = process.env.WEBCG_MOTION_OUTPUT === "uhd" ? 3840 : 1920;
const browser = await chromium.launch();
const page = await browser.newPage();
const errors: string[] = [],
  apiRequests: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (new URL(r.url()).pathname.startsWith("/api/")) apiRequests.push(r.url());
});
await page.addInitScript("window.__name = value => value");
await page.route("**/__motion-preview-check__", (r) =>
  r.fulfill({ contentType: "text/html", body: "<canvas id=output></canvas>" }),
);
try {
  await page.goto("http://127.0.0.1:5278/__motion-preview-check__");
  const result = await page.evaluate(
    async ({ root, input, png }) => {
      const path = "/src/services/CompositionRenderer.ts";
      const { CompositionRenderer } = (await import(
        path
      )) as typeof import("../../apps/studio/src/services/CompositionRenderer");
      const contractPath = `/@fs${root}packages/contracts/src/index.ts`;
      const { parseRenderInput } = (await import(
        contractPath
      )) as typeof import("../../packages/contracts/src/index");
      const canvas = document.querySelector<HTMLCanvasElement>("#output");
      if (!canvas) throw Error("canvas");
      const checks: string[] = [];
      function check(ok: unknown, name: string) {
        if (!ok) throw Error(name);
        checks.push(name);
      }
      async function wait(fn: () => boolean) {
        const end = performance.now() + 10000;
        while (!fn()) {
          if (performance.now() > end) throw Error("preview timeout");
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      let state: import("../../apps/studio/src/services/CompositionRenderer").CompositionState =
        { status: "loading", key: "", failedIds: [] };
      let frames = 0,
        fetched = 0,
        fail = false;
      let release: (() => void) | null = null;
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const renderer = new CompositionRenderer(
        canvas,
        (s) => {
          state = s;
          if (s.status === "ready") frames++;
        },
        {
          fetchAsset: async (url) => {
            fetched++;
            if (url.endsWith("slow.png"))
              await new Promise<void>((r) => {
                release = r;
              });
            return fail
              ? new Response("failure", { status: 503 })
              : new Response(bytes, {
                  headers: { "content-type": "image/png" },
                });
          },
        },
      );
      const viewport = { width: 384, height: 216, dpr: 1 };
      const pixel = (x: number, y: number) =>
        [
          ...(canvas.getContext("2d")?.getImageData(x, y, 1, 1).data ?? []),
        ].join(",");
      const parent = structuredClone(input.input);
      const band = parent.document.elements.find((n) => n.id === "band");
      if (band?.type !== "rect") throw Error("band fixture");
      parent.document.elements = [
        {
          ...band,
          id: "parent",
          x: 0,
          y: 0,
          width: 1920,
          height: 30,
          fill: "#00ff00",
        },
      ];
      parent.document.assets = [];
      const background = parseRenderInput(parent);
      const first = input.program.motion.steps[0];
      if (!first) throw Error("first step");
      first.tracks.push({
        id: "move-band",
        nodeId: "band",
        kind: "change",
        preset: "fade",
        easing: "linear",
        delayMs: 0,
        durationMs: 300,
        to: { x: 300, y: 0, scale: 1, rotation: 0, opacity: 1 },
      });
      const layers = [
        { id: "parent", input: background },
        { id: "child", input },
      ];
      renderer.update(layers, ["parent", "child"], viewport);
      await wait(() => state?.status === "ready");
      check(
        pixel(10, 2) === "0,255,0,255",
        "static parent visible with motion child",
      );
      await wait(() => pixel(215, 30) === "255,0,0,255");
      check(
        pixel(150, 30) !== "255,0,0,255",
        "motion renders actual changing pixels",
      );
      check(
        frames === 1,
        "animation does not republish identical React readiness state",
      );
      check(
        pixel(10, 2) === "0,255,0,255",
        "parent pixels preserved during child playback",
      );
      const before = fetched;
      renderer.update(structuredClone(layers), ["parent", "child"], viewport);
      check(
        pixel(215, 30) === "255,0,0,255",
        "equivalent request does not restart motion",
      );
      await new Promise((r) => setTimeout(r, 1100));
      const ended = frames;
      await new Promise((r) => setTimeout(r, 100));
      check(frames === ended, "completed step stops RAF");
      check(fetched === before, "motion ticks do not fetch assets");
      const hold = structuredClone(input);
      hold.startStepId = "hold";
      renderer.update([{ id: "child", input: hold }], ["child"], viewport);
      await wait(() => state?.status === "ready");
      check(
        pixel(215, 30) === "255,0,0,255",
        "fixed later starting step inherits prior pose",
      );
      renderer.update([{ id: "child", input: hold }], ["child"], {
        width: 320,
        height: 180,
        dpr: 1,
      });
      await wait(() => state?.status === "ready" || state?.status === "error");
      check(
        state?.status === "ready" &&
          canvas.width === 320 &&
          pixel(175, 25) === "255,0,0,255",
        "host viewport shrink reparses the motion preparation after canvas reset",
      );
      renderer.update([{ id: "child", input: hold }], ["child"], viewport);
      await wait(() => state?.status === "ready" || state?.status === "error");
      check(
        state?.status === "ready" &&
          canvas.width === 384 &&
          pixel(215, 30) === "255,0,0,255",
        "host viewport growth preserves the selected start and prepared frame",
      );
      const slow = structuredClone(input);
      const image = slow.input.document.assets[0];
      if (!image) throw Error("image");
      image.url = "/slow.png";
      renderer.update([{ id: "child", input: slow }], ["child"], viewport);
      await wait(() => !!release);
      check(canvas.width === 0, "pending assets hide preceding composition");
      renderer.update(
        [{ id: "parent", input: background }],
        ["parent"],
        viewport,
      );
      const finish = release as (() => void) | null;
      if (finish) finish();
      await wait(() => state?.status === "ready");
      check(
        pixel(10, 2) === "0,255,0,255" && pixel(215, 30) === "0,0,0,0",
        "late preparation cannot replace newer selection",
      );
      fail = true;
      renderer.update([{ id: "child", input: slow }], ["child"], viewport);
      await wait(() => !!release); // release the second slow fetch too
      await new Promise((r) => setTimeout(r, 30));
      const finishAgain = release as (() => void) | null;
      if (finishAgain) finishAgain();
      await wait(() => state?.status === "error");
      check(canvas.width === 0, "failed assets clear animated output");
      fail = false;
      renderer.update([{ id: "child", input }], ["child"], viewport);
      await wait(() => state?.status === "ready");
      check(canvas.width === 384, "explicit retry recovers");
      renderer.clear();
      renderer.setPlaying(false);
      renderer.update([{ id: "child", input }], ["child"], viewport);
      await wait(() => state?.status === "ready");
      const firstFrame = canvas.toDataURL();
      await new Promise((r) => setTimeout(r, 400));
      check(
        canvas.toDataURL() === firstFrame,
        "mixed preparation barrier keeps motion at time zero",
      );
      renderer.setPlaying(true, performance.now());
      await wait(() => canvas.toDataURL() !== firstFrame);
      check(true, "host barrier release starts the prepared private motion");
      renderer.clear();
      const cleared = frames;
      await new Promise((r) => setTimeout(r, 100));
      check(
        canvas.width === 0 && frames === cleared,
        "clear cancels pending animation",
      );
      renderer.dispose();
      let frozen: typeof state = { status: "loading", key: "", failedIds: [] };
      const output = new CompositionRenderer(
        canvas,
        (s) => {
          frozen = s;
        },
        { fetchAsset: async () => new Response(bytes), frozenProgram: true },
      );
      output.update([{ id: "child", input }], ["child"], viewport);
      check(
        frozen?.status === "error" && canvas.width === 0,
        "observed PGM rejects preview-only motion input",
      );
      output.dispose();
      return checks;
    },
    {
      root,
      input: nativeMotionFixture(output).input,
      png: PNG.sync.write(png).toString("base64"),
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(apiRequests, []);
  await writeFile(
    `${out}/composition-${output}.json`,
    JSON.stringify(
      { checks: result, pageErrors: errors, apiRequests },
      null,
      2,
    ),
  );
  console.log(
    `Native motion composition ${output}: ${result.length} checks passed`,
  );
} finally {
  await browser.close();
}
