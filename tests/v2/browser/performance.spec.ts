import { cpus, platform, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import type { ReadyFrame } from "@webcg/scene";
import { reuseInput } from "../fixtures/reuse";
import { decode } from "./helpers";
import "../harness";

for (const mode of ["hd", "uhd"] as const) {
  for (const scenario of ["fixed", "name", "photo"] as const) {
    test(`100 ${scenario} ${mode.toUpperCase()} updates compare cache off/on after 10 warmups and release ownership`, async ({
      page,
      browser,
    }, info) => {
      // This is a correctness/resource gate, not a wall-clock performance threshold.
      // UHD photo replacement computes the full photo filters 222 times across the pair.
      test.setTimeout(900000);
      page.on("console", (message) => {
        if (message.text().startsWith("reuse-benchmark "))
          console.log(message.text());
      });
      const input = reuseInput(scenario);
      if (mode === "uhd")
        input.output = { width: 3840, height: 2160, imageQuality: "strict" };
      const runs = [];
      for (const cache of [false, true]) {
        await page.goto(`http://127.0.0.1:4277/?output=${mode}`);
        await page.waitForFunction(() => Boolean(window.sceneHarness));
        await expect
          .poll(() =>
            page.evaluate(() => window.sceneHarness.states().renderer?.status),
          )
          .toBe("ready");
        const result = await page.evaluate(
          async ({ input, cache, scenario }) => {
            const originalDocument = JSON.stringify(input.document);
            const bitmaps = new Set<ImageBitmap>(),
              canvases = new Set<HTMLCanvasElement>();
            const originalDecode = window.createImageBitmap;
            const originalContext = HTMLCanvasElement.prototype.getContext;
            let decodes = 0;
            window.createImageBitmap = (async (
              ...args: Parameters<typeof originalDecode>
            ) => {
              const bitmap = (await Reflect.apply(
                originalDecode,
                window,
                args,
              )) as ImageBitmap;
              bitmaps.add(bitmap);
              decodes++;
              return bitmap;
            }) as typeof originalDecode;
            HTMLCanvasElement.prototype.getContext = function (
              this: HTMLCanvasElement,
              ...args: Parameters<typeof originalContext>
            ) {
              if (!this.isConnected) canvases.add(this);
              return Reflect.apply(originalContext, this, args);
            } as typeof originalContext;
            const owned = () => ({
              bitmapPixels: [...bitmaps].reduce(
                (sum, bitmap) => sum + bitmap.width * bitmap.height,
                0,
              ),
              canvasPixels: [...canvases].reduce(
                (sum, canvas) => sum + canvas.width * canvas.height,
                0,
              ),
            });
            let lastKey: string | null = null;
            function update(index: number) {
              if (scenario === "fixed") return;
              input.data.revision = index;
              if (scenario === "name")
                input.data.values["title-field"] =
                  index % 2
                    ? "첫 번째 이름 · 방송 그래픽"
                    : "두 번째 이름 · 방송 그래픽";
              else
                input.data.values["photo-field"] = {
                  type: "family",
                  family: {
                    id: index % 2 ? "alternate-photo" : "photo",
                    revision: 1,
                  },
                };
            }
            async function render(index: number, measured = false) {
              update(index);
              const decodedBefore = decodes;
              window.sceneHarness.setInput(input);
              const deadline = performance.now() + 45000;
              let state: ReadyFrame;
              for (;;) {
                const current = window.sceneHarness.states().renderer;
                if (current?.status === "error") throw new Error(current.error);
                if (current?.status === "ready") {
                  state = current;
                  break;
                }
                if (performance.now() > deadline)
                  throw new Error("benchmark preparation timeout");
                await new Promise((resolve) => setTimeout(resolve, 0));
              }
              const resources = owned();
              if (
                state.dataRevision !== input.data.revision ||
                state.width !== input.output.width ||
                state.height !== input.output.height
              )
                throw new Error("wrong request/output receipt");
              if (
                resources.bitmapPixels !== state.bitmapPixels ||
                resources.canvasPixels !== state.cache.retainedPixels ||
                state.buffers.livePixels !== 0
              )
                throw new Error("actual ownership differs from receipt");
              if (
                state.cache.retainedPixels > 4_194_304 ||
                state.cache.entries > 32 ||
                state.cache.managedPeakPixels > 67_108_864 ||
                state.bitmapPixels > 33_554_432
              )
                throw new Error("resource budget exceeded");
              if (measured) {
                if ((state.key === lastKey) !== (scenario === "fixed"))
                  throw new Error("input identity did not follow the scenario");
                if (
                  !cache &&
                  (state.cache.frameHit ||
                    state.cache.nodeHits.length ||
                    state.cache.retainedPixels ||
                    state.cache.effectExecutions === 0)
                )
                  throw new Error("cache-off skipped computation");
                if (
                  cache &&
                  scenario === "fixed" &&
                  (!state.cache.frameHit || state.cache.effectExecutions !== 0)
                )
                  throw new Error("fixed frame did not hit");
                if (
                  cache &&
                  scenario === "name" &&
                  (state.cache.frameHit ||
                    !state.cache.nodeHits.some(
                      (id) => id === "photo" || id === "media-group",
                    ) ||
                    state.cache.effectExecutions !== 0)
                )
                  throw new Error(
                    "name update recalculated independent effects",
                  );
                if (
                  scenario === "photo" &&
                  (state.cache.frameHit ||
                    !state.cache.nodeMisses.includes("photo") ||
                    decodes === decodedBefore ||
                    (cache && state.cache.effectExecutions !== 2))
                )
                  throw new Error(
                    "photo replacement reused obsolete pixels or recomputed unrelated effects",
                  );
              }
              const title = state.fields.find(
                (field) => field.id === "title-field",
              )?.value;
              if (title !== input.data.values["title-field"])
                throw new Error("stale bound title");
              const image = state.images.find(
                (image) => image.nodeId === "photo",
              );
              const expectedAsset = `${scenario === "photo" && index % 2 ? "alternate-" : ""}${input.output.width === 3840 ? "uhd" : "hd"}`;
              if (image?.asset.id !== expectedAsset || !image.sha256)
                throw new Error("wrong/unverified selected photo");
              lastKey = state.key;
              return {
                index,
                ...state.timings,
                buffers: state.buffers,
                cache: state.cache,
                bitmapPixels: state.bitmapPixels,
                decodedImages: decodes - decodedBefore,
                photoAsset: image.asset,
                resources,
              };
            }
            try {
              window.sceneHarness.configure({
                viewport: input.output,
                dpr: 1,
                cache,
                forcePrepare: true,
              });
              const cold = await render(0);
              const captures = {
                cold: window.sceneHarness.capture("renderer").dataUrl,
                first: "",
                last: "",
              };
              window.sceneHarness.configure({
                viewport: input.output,
                dpr: 1,
                cache,
                forcePrepare: false,
              });
              const warmup = [];
              for (let i = 1; i <= 10; i++) warmup.push(await render(i));
              const samples: Awaited<ReturnType<typeof render>>[] = [];
              for (let i = 11; i <= 110; i++) {
                samples.push(await render(i, true));
                if ((i - 10) % 25 === 0)
                  console.log(
                    `reuse-benchmark ${input.output.width} ${scenario} cache ${cache ? "on" : "off"}: ${i - 10}/100`,
                  );
                if (i === 11)
                  captures.first =
                    window.sceneHarness.capture("renderer").dataUrl;
              }
              captures.last = window.sceneHarness.capture("renderer").dataUrl;
              const summary = (key: "prepareMs" | "drawMs" | "totalMs") => {
                const values = samples
                  .map((sample) => sample[key])
                  .sort((a, b) => a - b);
                return {
                  p50: values[49],
                  p95: values[94],
                  min: values[0],
                  max: values[99],
                };
              };
              const retained = owned();
              const unchangedDocument =
                JSON.stringify(window.sceneHarness.input().document) ===
                  originalDocument &&
                JSON.stringify(input.document) === originalDocument;
              window.dispatchEvent(new Event("pagehide"));
              const released = owned();
              let captureBlocked = false;
              try {
                window.sceneHarness.capture("renderer");
              } catch {
                captureBlocked = true;
              }
              return {
                cacheEnabled: cache,
                cold,
                warmup,
                samples,
                summary: {
                  prepareMs: summary("prepareMs"),
                  drawMs: summary("drawMs"),
                  totalMs: summary("totalMs"),
                },
                captures,
                retained,
                released,
                captureBlocked,
                unchangedDocument,
                disposed: window.sceneHarness.states().renderer?.status,
                environment: {
                  userAgent: navigator.userAgent,
                  hardwareConcurrency: navigator.hardwareConcurrency,
                  devicePixelRatio,
                  viewport: { width: innerWidth, height: innerHeight },
                },
              };
            } finally {
              window.createImageBitmap = originalDecode;
              HTMLCanvasElement.prototype.getContext = originalContext;
            }
          },
          { input, cache, scenario },
        );
        expect(result.warmup).toHaveLength(10);
        expect(result.samples).toHaveLength(100);
        expect(result.unchangedDocument).toBe(true);
        expect(result.captureBlocked).toBe(true);
        expect(result.disposed).toBe("disposed");
        expect(result.released).toEqual({ bitmapPixels: 0, canvasPixels: 0 });
        for (const sample of result.samples) {
          expect(sample.totalMs).toBeCloseTo(
            sample.prepareMs + sample.drawMs,
            5,
          );
          expect(sample.buffers.peakPixels).toBeLessThanOrEqual(
            sample.buffers.plannedPeakPixels,
          );
        }
        runs.push(result);
        console.log(
          `${mode.toUpperCase()} ${scenario} cache ${cache ? "on" : "off"}`,
          JSON.stringify(result.summary),
          "retained",
          JSON.stringify(result.retained),
        );
      }
      const off = runs[0],
        on = runs[1];
      if (!off || !on) throw new Error("benchmark pair missing");
      for (const position of ["cold", "first", "last"] as const) {
        const a = decode(off.captures[position]),
          b = decode(on.captures[position]);
        expect([a.width, a.height, b.width, b.height]).toEqual([
          input.output.width,
          input.output.height,
          input.output.width,
          input.output.height,
        ]);
        expect(Buffer.compare(a.data, b.data)).toBe(0);
      }
      expect(off.captures.first === off.captures.last).toBe(
        scenario === "fixed",
      );
      const artifact = {
        measuredAt: new Date().toISOString(),
        browserVersion: browser.version(),
        runtimeVersion: input.runtimeVersion,
        output: input.output,
        fixture: input.document.id,
        scenario,
        host: {
          platform: platform(),
          release: release(),
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          totalMemoryBytes: totalmem(),
          node: process.version,
        },
        method:
          "Raw RenderInput, one native renderer. Each cache mode reloads the page and force-prepares runtime assets (HTTP/OS caches may remain). Cold index 0, 10 warmups, 100 samples 11..110. Fixed input unchanged; names/photos alternate, data revision increments. Sequential off then on, same scene/output/browser. Runtime JS/Canvas timings include frame digest; PNG captures at cold/first/last and ownership audit are outside timings. Concurrent suite worker/host load may vary. Nearest-rank p50/p95. Not TAKE latency, GPU fence, FPS or CEF equipment certification.",
        rgbaDifferentChannels: 0,
        runs: runs.map(({ captures: _captures, ...run }) => run),
      };
      await info.attach(`v2-04-${mode}-${scenario}-performance.json`, {
        body: JSON.stringify(artifact, null, 2),
        contentType: "application/json",
      });
    });
  }
}
