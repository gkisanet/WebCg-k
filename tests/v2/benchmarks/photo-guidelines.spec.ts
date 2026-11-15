import { cpus, platform, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import type { ReadyFrame } from "@webcg/scene";
import { decode } from "../browser/helpers";
import { photoGuideCases, photoGuideInput } from "../fixtures/photo-guidelines";
import "../harness";

for (const mode of ["hd", "uhd"] as const) {
  test(`${mode} photo production guidelines: controlled size, crop and effects study`, async ({
    page,
    browser,
  }, info) => {
    page.on("console", (message) => {
      if (message.text().startsWith("photo-study "))
        console.log(message.text());
    });
    const cases = [];
    const captures = new Map<string, Buffer>();
    for (const kind of photoGuideCases) {
      const input = photoGuideInput(kind, mode === "uhd");
      await page.goto(`http://127.0.0.1:4277/?output=${mode}`);
      await page.waitForFunction(() => Boolean(window.sceneHarness));
      await expect
        .poll(() =>
          page.evaluate(() => window.sceneHarness.states().renderer?.status),
        )
        .toBe("ready");
      const result = await page.evaluate(
        async ({ input, kind }) => {
          const authored = JSON.stringify(input.document);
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
              (sum, b) => sum + b.width * b.height,
              0,
            ),
            canvasPixels: [...canvases].reduce(
              (sum, c) => sum + c.width * c.height,
              0,
            ),
          });
          const effectCount =
            kind === "photo-shadow" ? 1 : kind.includes("blur") ? 2 : 0;
          async function render(index: number, measured = false) {
            input.data.revision = index;
            const family = index % 2 ? "alternate-photo" : "photo";
            input.data.values["photo-field"] = {
              type: "family",
              family: { id: family, revision: 1 },
            };
            const before = decodes;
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
                throw new Error("photo study preparation timeout");
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
            const photo = state.images.find(
              (image) => image.nodeId === "photo",
            );
            const expectedWidth =
              kind === "small-fit"
                ? input.output.width === 3840
                  ? 1280
                  : 640
                : 3840;
            if (
              !photo ||
              photo.actualPixels.width !== expectedWidth ||
              !photo.sha256 ||
              photo.upscaled ||
              photo.source.type !== "family" ||
              photo.source.family.id !== family ||
              state.dataRevision !== index ||
              state.width !== input.output.width ||
              state.height !== input.output.height
            )
              throw new Error("wrong output, revision or photo selection");
            const resources = owned();
            if (
              resources.bitmapPixels !== state.bitmapPixels ||
              resources.canvasPixels !== state.cache.retainedPixels ||
              state.buffers.livePixels !== 0 ||
              state.cache.managedPeakPixels > 67108864 ||
              state.cache.retainedPixels > 4194304 ||
              state.cache.entries > 32 ||
              state.bitmapPixels > 33554432
            )
              throw new Error("photo study ownership/budget mismatch");
            if (
              measured &&
              (state.cache.frameHit ||
                decodes !== before + 1 ||
                state.cache.effectExecutions !== effectCount ||
                (kind === "static-shadow" &&
                  !state.cache.nodeHits.includes("card")))
            )
              throw new Error(
                `wrong photo reuse: ${JSON.stringify(state.cache)}`,
              );
            return {
              index,
              ...state.timings,
              photo,
              cache: state.cache,
              buffers: state.buffers,
              bitmapPixels: state.bitmapPixels,
              resources,
              decodedImages: decodes - before,
              effectBuffers: state.compositing
                .filter((node) => node.effectStages.length > 0)
                .map((node) => ({
                  id: node.id,
                  buffer: node.buffer,
                  stages: node.effectStages,
                })),
            };
          }
          try {
            window.sceneHarness.configure({
              viewport: input.output,
              dpr: 1,
              cache: true,
              forcePrepare: true,
            });
            const cold = await render(0);
            window.sceneHarness.configure({
              viewport: input.output,
              dpr: 1,
              cache: true,
              forcePrepare: false,
            });
            const warmup = [];
            for (let i = 1; i <= 5; i++) warmup.push(await render(i));
            const samples: Awaited<ReturnType<typeof render>>[] = [];
            let first = "";
            for (let i = 6; i <= 25; i++) {
              samples.push(await render(i, true));
              if (i === 6)
                first = window.sceneHarness.capture("renderer").dataUrl;
              if ((i - 5) % 10 === 0)
                console.log(
                  `photo-study ${input.output.width} ${kind}: ${i - 5}/20`,
                );
            }
            const last = window.sceneHarness.capture("renderer").dataUrl;
            const retained = owned();
            window.sceneHarness.configure({
              viewport: input.output,
              dpr: 1,
              cache: false,
            });
            const reference = await render(25);
            const off = window.sceneHarness.capture("renderer").dataUrl;
            if (
              reference.cache.retainedPixels !== 0 ||
              reference.cache.frameHit ||
              reference.cache.nodeHits.length
            )
              throw new Error("cache off retained results");
            const unchanged =
              JSON.stringify(window.sceneHarness.input().document) === authored;
            window.dispatchEvent(new Event("pagehide"));
            const released = owned();
            let captureBlocked = false;
            try {
              window.sceneHarness.capture("renderer");
            } catch {
              captureBlocked = true;
            }
            return {
              cold,
              warmup,
              samples,
              reference,
              first,
              last,
              off,
              retained,
              released,
              unchanged,
              captureBlocked,
              environment: {
                userAgent: navigator.userAgent,
                hardwareConcurrency: navigator.hardwareConcurrency,
                devicePixelRatio,
              },
            };
          } finally {
            window.createImageBitmap = originalDecode;
            HTMLCanvasElement.prototype.getContext = originalContext;
          }
        },
        { input, kind },
      );
      expect(result.unchanged).toBe(true);
      expect(result.captureBlocked).toBe(true);
      expect(result.released).toEqual({ bitmapPixels: 0, canvasPixels: 0 });
      expect(result.samples).toHaveLength(20);
      expect(result.warmup).toHaveLength(5);
      const last = decode(result.last),
        off = decode(result.off);
      expect([last.width, last.height]).toEqual([
        input.output.width,
        input.output.height,
      ]);
      expect(Buffer.compare(last.data, off.data)).toBe(0);
      expect(result.first).not.toBe(result.last);
      const scale = input.output.width / 1920;
      const pixel = (200 * scale * last.width + 240 * scale) * 4;
      expect([...last.data.subarray(pixel, pixel + 4)]).toEqual([
        40, 180, 220, 255,
      ]);
      captures.set(kind, last.data);
      const summary = Object.fromEntries(
        (["prepareMs", "drawMs", "totalMs"] as const).map((key) => {
          const values = result.samples
            .map((s) => s[key])
            .sort((a, b) => a - b);
          return [
            key,
            {
              p50: values[9],
              p95: values[18],
              min: values[0],
              max: values[19],
            },
          ];
        }),
      );
      const { first: _first, last: _last, off: _off, ...raw } = result;
      cases.push({
        kind,
        input,
        ...raw,
        summary,
        cacheOffDifferentChannels: 0,
      });
      console.log(
        `photo-study ${mode} ${kind} result ${JSON.stringify(summary)}`,
      );
    }
    for (const [a, b] of [
      ["small-fit", "small-oversized"],
      ["static-shadow", "photo-shadow"],
      ["large-full", "large-crop"],
    ]) {
      const left = captures.get(a ?? ""),
        right = captures.get(b ?? "");
      if (!left || !right) throw new Error("paired capture missing");
      expect(Buffer.compare(left, right), `${a} / ${b}`).toBe(0);
    }
    await info.attach(`v2-photo-guide-${mode}-performance.json`, {
      contentType: "application/json",
      body: JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          runtimeVersion: cases[0]?.input.runtimeVersion,
          browserVersion: browser.version(),
          mode,
          host: {
            cpu: cpus()[0]?.model,
            logicalCpus: cpus().length,
            totalMemoryBytes: totalmem(),
            platform: platform(),
            release: release(),
            node: process.version,
          },
          method:
            "Exploratory controlled study: one worker, native output DPR 1, strict, cache on. Per case new page, one forced runtime-cold prepare (HTTP/OS caches may remain), 5 warmups, 20 alternating-photo samples. Sequential cases; no timing threshold, no real-photo codec or TAKE/CEF certification. Runtime JS/Canvas timings include digest, exclude audit/capture/polling. Nearest-rank p50/p95 (20 samples). Final cache-off reference is correctness-only. Uncompressed pixel equality applies to these synthetic quadrant fixtures, not general photos.",
          pairedDifferentChannels: 0,
          cases,
        },
        null,
        2,
      ),
    });
  });
}
