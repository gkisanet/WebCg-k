import { cpus, platform, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import { walkElements } from "@webcg/contracts";
import type { ReadyFrame } from "@webcg/scene";
import { layoutStressFixture } from "../fixtures/layout-acceptance";
import { decode } from "./helpers";
import "../harness";

for (const topology of ["wide", "deep"] as const) {
  for (const mode of ["hd", "uhd"] as const) {
    test(`1000-node ${topology} automatic layout at native ${mode} has bounded work and releases resources`, async ({
      page,
      context,
      browser,
    }, info) => {
      test.setTimeout(180000);
      const { input, leafCount, depth, innerWidth, innerHeight } =
        layoutStressFixture(topology);
      if (mode === "uhd")
        input.output = { width: 3840, height: 2160, imageQuality: "strict" };
      const nodes = Array.from(walkElements(input.document.elements));
      expect(nodes).toHaveLength(1000);
      expect(Math.max(...nodes.map((node) => node.depth))).toBe(depth);
      const runs = [];
      for (const cache of [false, true]) {
        await page.goto(`http://127.0.0.1:4277/?output=${mode}`);
        await page.waitForFunction(() => Boolean(window.sceneHarness));
        await expect
          .poll(() =>
            page.evaluate(() => window.sceneHarness.states().renderer?.status),
          )
          .toBe("ready");
        const cdp = await context.newCDPSession(page);
        await cdp.send("Performance.enable");
        const heap = async () => {
          await cdp.send("HeapProfiler.collectGarbage");
          const { metrics } = await cdp.send("Performance.getMetrics");
          return Object.fromEntries(
            metrics
              .filter(
                ({ name }) =>
                  name === "JSHeapUsedSize" || name === "JSHeapTotalSize",
              )
              .map(({ name, value }) => [name, value]),
          );
        };
        const heapBefore = await heap();
        const result = await page.evaluate(
          async ({
            input,
            cache,
            leafCount,
            depth,
            innerWidth,
            innerHeight,
          }) => {
            const originalDocument = JSON.stringify(input.document);
            const canvases = new Set<HTMLCanvasElement>();
            const originalContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (
              this: HTMLCanvasElement,
              ...args: Parameters<typeof originalContext>
            ) {
              if (!this.isConnected) canvases.add(this);
              return Reflect.apply(originalContext, this, args);
            } as typeof originalContext;
            const owned = () =>
              [...canvases].reduce(
                (sum, canvas) => sum + canvas.width * canvas.height,
                0,
              );
            const measured = () =>
              [...canvases].filter(
                (canvas) => canvas.dataset.layoutMeasurement === "true",
              );
            // Record actual measurement allocations before Runtime releases their 1×1 backing.
            const instrumented = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (
              this: HTMLCanvasElement,
              ...args: Parameters<typeof originalContext>
            ) {
              if (this.width === 1 && this.height === 1)
                this.dataset.layoutMeasurement = "true";
              return Reflect.apply(instrumented, this, args);
            } as typeof originalContext;
            async function render(index: number) {
              input.data = {
                revision: index + 1,
                values: { label: index % 2 ? "A" : "가" },
              };
              window.sceneHarness.setInput(input);
              const deadline = performance.now() + 45000;
              let state: ReadyFrame;
              for (;;) {
                const current = window.sceneHarness.states().renderer;
                if (current?.status === "error") throw new Error(current.error);
                if (
                  current?.status === "ready" &&
                  current.dataRevision === input.data.revision
                ) {
                  state = current;
                  break;
                }
                if (performance.now() > deadline)
                  throw new Error("capacity render timeout");
                await new Promise((resolve) => setTimeout(resolve, 0));
              }
              const stats = state.layout.stats;
              if (
                stats.nodes !== 1000 ||
                stats.tasks > 4 * stats.nodes ||
                stats.evaluatedTasks !== stats.tasks ||
                stats.visitedEdges !== stats.edges ||
                stats.fillRounds > stats.fillRoundLimit
              )
                throw new Error("DAG work exceeded the declared bound");
              if (
                state.text.length !== leafCount ||
                state.text.some(
                  (text) =>
                    text.overflow ||
                    text.lines.length !== 1 ||
                    text.lines[0]?.text !== input.data.values.label,
                )
              )
                throw new Error("missing or stale measured text");
              const leaves = state.layout.nodes.filter((node) =>
                node.nodeId.startsWith("cell-"),
              );
              const capped = Math.ceil(leafCount / 2);
              const share = (innerWidth - capped * 1.25) / (leafCount - capped);
              let x = 1;
              for (const [index, leaf] of leaves.entries()) {
                const width = index % 2 === 0 ? 1.25 : share;
                if (
                  Math.abs(leaf.resolved.width - width) > 1e-8 ||
                  Math.abs(leaf.resolved.x - x) > 1e-8 ||
                  leaf.resolved.y !== 1 ||
                  leaf.resolved.height !== innerHeight
                )
                  throw new Error(
                    "capacity geometry differs from independent allocation",
                  );
                x += width;
              }
              if (
                Math.abs(x - 1 - innerWidth) > 1e-8 ||
                leaves.length !== leafCount ||
                state.layout.nodes.some((node) => node.path.length / 2 > depth)
              )
                throw new Error("capacity geometry/depth incomplete");
              if (
                state.width !== input.output.width ||
                state.height !== input.output.height ||
                state.buffers.livePixels !== 0 ||
                state.buffers.peakPixels > state.buffers.plannedPeakPixels ||
                state.cache.managedPeakPixels > 67_108_864 ||
                state.cache.retainedPixels > 4_194_304 ||
                state.cache.entries > 32 ||
                state.bitmapPixels !== 0 ||
                owned() !== state.cache.retainedPixels ||
                measured().some(
                  (canvas) => canvas.width !== 0 || canvas.height !== 0,
                )
              )
                throw new Error(
                  "actual managed backing or output exceeds the contract",
                );
              if (
                state.cache.frameHit ||
                (!cache && state.cache.retainedPixels)
              )
                throw new Error("changed data reused an old frame");
              return {
                index,
                timings: state.timings,
                stats,
                buffers: state.buffers,
                cache: state.cache,
                ownedCanvasPixels: owned(),
                measurementCanvases: measured().length,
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
              const coldCapture =
                window.sceneHarness.capture("renderer").dataUrl;
              window.sceneHarness.configure({
                viewport: input.output,
                dpr: 1,
                cache,
              });
              const warmup = [];
              for (let index = 1; index <= 5; index++)
                warmup.push(await render(index));
              const samples: Awaited<ReturnType<typeof render>>[] = [];
              for (let index = 6; index <= 25; index++)
                samples.push(await render(index));
              const lastCapture =
                window.sceneHarness.capture("renderer").dataUrl;
              const unchangedDocument =
                JSON.stringify(window.sceneHarness.input().document) ===
                originalDocument;
              const retained = owned();
              window.dispatchEvent(new Event("pagehide"));
              let captureBlocked = false;
              try {
                window.sceneHarness.capture("renderer");
              } catch {
                captureBlocked = true;
              }
              const summary = (key: "prepareMs" | "drawMs" | "totalMs") => {
                const values = samples
                  .map((sample) => sample.timings[key])
                  .sort((a, b) => a - b);
                return {
                  min: values[0],
                  p50: values[9],
                  p95: values[18],
                  max: values[19],
                };
              };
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
                captures: { cold: coldCapture, last: lastCapture },
                retainedCanvasPixels: retained,
                releasedCanvasPixels: owned(),
                measurementCanvases: measured().length,
                unchangedDocument,
                captureBlocked,
                disposed: window.sceneHarness.states().renderer?.status,
                environment: {
                  userAgent: navigator.userAgent,
                  hardwareConcurrency: navigator.hardwareConcurrency,
                  dpr: devicePixelRatio,
                },
              };
            } finally {
              HTMLCanvasElement.prototype.getContext = originalContext;
            }
          },
          { input, cache, leafCount, depth, innerWidth, innerHeight },
        );
        const heapAfterDispose = await heap();
        await cdp.detach();
        expect(result.samples).toHaveLength(20);
        expect(result.warmup).toHaveLength(5);
        expect(result.measurementCanvases).toBeGreaterThanOrEqual(26);
        expect(result.releasedCanvasPixels).toBe(0);
        expect(result.unchangedDocument).toBe(true);
        expect(result.captureBlocked).toBe(true);
        expect(result.disposed).toBe("disposed");
        expect(result.captures.cold).not.toBe(result.captures.last);
        runs.push({ ...result, heapBefore, heapAfterDispose });
      }
      const off = runs[0],
        on = runs[1];
      if (!off || !on) throw new Error("capacity cache pair missing");
      for (const key of ["cold", "last"] as const) {
        const a = decode(off.captures[key]),
          b = decode(on.captures[key]);
        expect([a.width, a.height, b.width, b.height]).toEqual([
          input.output.width,
          input.output.height,
          input.output.width,
          input.output.height,
        ]);
        expect(Buffer.compare(a.data, b.data)).toBe(0);
      }
      const artifact = {
        measuredAt: new Date().toISOString(),
        browserVersion: browser.version(),
        runtimeVersion: input.runtimeVersion,
        fixture: input.document.id,
        topology,
        nodeCount: 1000,
        depth,
        leafCount,
        output: input.output,
        host: {
          platform: platform(),
          release: release(),
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          totalMemoryBytes: totalmem(),
          node: process.version,
        },
        method:
          "Synthetic capacity fixture with tiny 1-unit text, not a production template. Each native renderer cache mode: reload, forced cold prepare, 5 warmups, 20 alternating bound-string updates. Independent capped/equal-fill formula; DAG visits and 1e-8 geometry; actual detached Canvas and measurement backing checked on every frame and zero after disposal. JS/Canvas submission timings include parsing, fonts, layout, drawing and cache digest; not isolated solver time, GPU fence, FPS or TAKE latency. PNG capture, ownership inspection and forced-GC CDP heap snapshots are outside timings. Heap includes retained harness input and browser/V8 overhead; snapshots are observations, not a leak threshold. Concurrent CI/host load may affect times.",
        rgbaDifferentChannels: 0,
        runs: runs.map(({ captures: _captures, ...run }) => run),
      };
      console.log(
        `layout-capacity ${mode} ${topology}`,
        JSON.stringify(
          runs.map((run) => ({
            cache: run.cacheEnabled,
            summary: run.summary,
            retainedPixels: run.retainedCanvasPixels,
          })),
        ),
      );
      await info.attach(`v2-05-${mode}-${topology}-capacity.json`, {
        body: JSON.stringify(artifact, null, 2),
        contentType: "application/json",
      });
    });
  }
}
