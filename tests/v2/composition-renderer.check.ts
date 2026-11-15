/** Actual Canvas/Runtime acceptance; no login, API request, database or stored fixture. */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import type { CompositionState } from "../../apps/studio/src/services/CompositionRenderer";
import type { RenderInput } from "../../packages/contracts/src/index";
import type { SceneRuntime } from "../../packages/scene/src/index";

const studio = "http://127.0.0.1:5278";
const root = fileURLToPath(new URL("../../", import.meta.url));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const pageErrors: string[] = [];
const apiRequests: string[] = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("request", (request) => {
  if (new URL(request.url()).pathname.startsWith("/api/"))
    apiRequests.push(request.url());
});
try {
  // tsx preserves function names with this helper inside serialized evaluate callbacks.
  await page.addInitScript("window.__name = (value) => value");
  await page.route(`${studio}/__composition-renderer-check__`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body><canvas id=output></canvas></body></html>",
    }),
  );
  await page.goto(`${studio}/__composition-renderer-check__`);
  const result = await page.evaluate(
    async ({ root }) => {
      const rendererPath = "/src/services/CompositionRenderer.ts";
      const scenePath = `/@fs${root}packages/scene/src/index.ts`;
      const contractsPath = `/@fs${root}packages/contracts/src/index.ts`;
      const { CompositionRenderer, compositionKey } = (await import(
        rendererPath
      )) as typeof import("../../apps/studio/src/services/CompositionRenderer");
      const { SceneRuntime } = (await import(
        scenePath
      )) as typeof import("../../packages/scene/src/index");
      const { parseRenderInput, RUNTIME_VERSION } = (await import(
        contractsPath
      )) as typeof import("../../packages/contracts/src/index");
      const check = (value: unknown, message: string): void => {
        if (!value) throw new Error(message);
      };
      const wait = async (condition: () => boolean, message: string) => {
        const until = performance.now() + 10000;
        while (!condition()) {
          if (performance.now() > until) throw new Error(message);
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        }
      };
      const input = (
        id: string,
        fill: string,
        x = 0,
        width = 16,
      ): RenderInput =>
        parseRenderInput({
          runtimeVersion: RUNTIME_VERSION,
          timeMs: 0,
          output: { width: 16, height: 16, imageQuality: "strict" },
          data: { revision: 1, values: {} },
          document: {
            schemaVersion: 1,
            id,
            revision: 1,
            width: 16,
            height: 16,
            background: "#00000000",
            fonts: [],
            assets: [],
            elements: [
              {
                id: "shared-node",
                type: "rect",
                x,
                y: 0,
                width,
                height: 16,
                fill,
              },
            ],
          },
        });
      const photo = (id: string, url: string): RenderInput => {
        const next = input(id, "#ffffff");
        const first = next.document.elements[0];
        if (first?.type !== "rect") throw new Error("rect missing");
        const { fill: _fill, ...geometry } = first;
        next.document.assets = [{ id: "shared-asset", revision: 1, url }];
        next.document.elements = [
          {
            ...geometry,
            type: "image",
            fieldId: null,
            source: {
              type: "asset",
              asset: { id: "shared-asset", revision: 1 },
            },
            fit: "stretch",
            crop: { x: 0, y: 0, width: 1, height: 1 },
          },
        ];
        return parseRenderInput(next);
      };
      const viewport = { width: 16, height: 16, dpr: 1 };
      const A = { id: "A", input: input("parent-scene", "#ff0000") };
      const B = { id: "B", input: input("child-b", "#0000ff80", 8, 8) };
      const C = { id: "C", input: input("child-c", "#00ff0080", 0, 8) };
      const canvas = document.querySelector<HTMLCanvasElement>("#output");
      if (!canvas) throw new Error("canvas missing");
      const pixel = (x: number, y: number) =>
        Array.from(
          canvas.getContext("2d")?.getImageData(x, y, 1, 1).data ?? [],
        );
      const color = (x: number, expected: number[]) => {
        const actual = pixel(x, 8);
        check(
          actual.length === 4 &&
            actual.every(
              (value, index) =>
                Math.abs(value - (expected[index] ?? -999)) <= 1,
            ),
          `pixel ${x}: ${actual} !== ${expected}`,
        );
      };
      const empty = () =>
        check(
          canvas.width === 0 && canvas.height === 0,
          "an unready composition must expose no preceding pixels",
        );
      const states: CompositionState[] = [];
      let state: CompositionState = {
        status: "loading",
        key: "",
        failedIds: [],
      };
      const calls: { sceneId: string; runtime: SceneRuntime }[] = [];
      const renderTasks: Promise<unknown>[] = [];
      const original = SceneRuntime.prototype.render;
      SceneRuntime.prototype.render = function (
        this: SceneRuntime,
        ...args: Parameters<SceneRuntime["render"]>
      ) {
        calls.push({
          sceneId: (args[0] as RenderInput).document.id,
          runtime: this,
        });
        const task = original.apply(this, args);
        renderTasks.push(task);
        return task;
      };
      const gates = new Map<
        string,
        {
          started: boolean;
          release: (response: Response) => void;
          response: Promise<Response>;
        }
      >();
      const gate = (url: string) => {
        let release = (_response: Response): void => {};
        const response = new Promise<Response>((resolve) => {
          release = resolve;
        });
        const value = { started: false, release, response };
        gates.set(url, value);
        return value;
      };
      const renderer = new CompositionRenderer(
        canvas,
        (next) => {
          state = next;
          states.push(next);
        },
        {
          fetchAsset: async (url) => {
            const pending = gates.get(url);
            if (!pending) throw new Error(`unexpected asset request ${url}`);
            pending.started = true;
            // Deliberately ignore cancellation here: stale remote responses must remain harmless.
            return pending.response;
          },
        },
      );
      const ready = async (layers: (typeof A)[], order: string[]) => {
        const key = compositionKey(layers, order, viewport);
        await wait(
          () => state.key === key && state.status === "ready",
          `composition never became ready: ${state.reason ?? state.status}`,
        );
      };
      const count = (id: string) =>
        calls.filter((call) => call.sceneId === id).length;
      try {
        renderer.update([A, B], ["A", "B"], viewport);
        empty();
        await ready([A, B], ["A", "B"]);
        color(4, [255, 0, 0, 255]);
        color(12, [127, 0, 128, 255]);
        check(
          A.input.document.elements[0]?.id === B.input.document.elements[0]?.id,
          "fixture must exercise colliding node IDs",
        );
        check(
          count("parent-scene") === 1 && count("child-b") === 1,
          "each initial input renders once",
        );
        const parentRuntime = calls.find(
          (call) => call.sceneId === "parent-scene",
        )?.runtime;

        renderer.update([A, C], ["A", "C"], viewport);
        empty();
        await ready([A, C], ["A", "C"]);
        color(4, [127, 128, 0, 255]);
        color(12, [255, 0, 0, 255]);
        check(
          count("parent-scene") === 1,
          "replacing B with C must not invoke the parent's Runtime again",
        );
        check(
          calls.find((call) => call.sceneId === "parent-scene")?.runtime ===
            parentRuntime,
          "parent Runtime identity must survive child replacement",
        );
        check(count("child-c") === 1, "replacement child renders exactly once");
        const stableCalls = calls.length;
        const stableStates = states.length;
        renderer.update([C, A], ["A", "C"], viewport);
        await ready([A, C], ["A", "C"]);
        check(
          calls.length === stableCalls,
          "input array order and repeated updates must not rerender ready scenes",
        );
        check(
          states.length === stableStates,
          "an equivalent ready request must not emit loading/ready again",
        );
        color(4, [127, 128, 0, 255]);
        renderer.update([A, C], ["C", "A"], viewport);
        await ready([A, C], ["C", "A"]);
        color(4, [255, 0, 0, 255]);
        color(12, [255, 0, 0, 255]);
        check(
          calls.length === stableCalls,
          "paint order changes must reuse prepared Runtime frames",
        );
        renderer.clear();
        empty();
        renderer.update([A, C], ["A", "C"], viewport);
        await ready([A, C], ["A", "C"]);
        check(calls.length === stableCalls, "clear must retain Runtime frames");

        renderer.clear(["A"]);
        empty();
        renderer.update([A, C], ["A", "C"], viewport);
        await ready([A, C], ["A", "C"]);
        check(
          count("parent-scene") === 1,
          "pruning must preserve an explicitly kept parent",
        );
        check(
          count("child-c") === 2,
          "pruning must release the inactive child Runtime",
        );
        renderer.clear(["C"]);
        empty();
        renderer.update([A, C], ["A", "C"], viewport);
        await ready([A, C], ["A", "C"]);
        check(
          count("parent-scene") === 2,
          "leaving the parent's active branch must release its Runtime",
        );
        check(
          count("child-c") === 2,
          "pruning must preserve the currently active child",
        );
        const parentRendersBeforeEmpty = count("parent-scene");

        const wider = structuredClone(C);
        wider.input.document.width = 32;
        renderer.update([A, wider], ["A", "C"], viewport);
        check(
          state.status === "error" && state.reason?.includes("크기"),
          "mismatched source dimensions must fail",
        );
        empty();
        renderer.update([A, C], ["A", "A"], viewport);
        check(
          state.status === "error",
          "duplicate/missing paint order IDs must fail",
        );
        empty();
        renderer.update(
          Array.from({ length: 9 }, (_, index) => ({
            ...A,
            id: String(index),
          })),
          Array.from({ length: 9 }, (_, index) => String(index)),
          viewport,
        );
        check(
          state.status === "error",
          "more than eight active scenes must fail",
        );
        empty();
        const beforeBudget = calls.length;
        renderer.update([A, C], ["A", "C"], {
          width: 4096,
          height: 4096,
          dpr: 1,
        });
        check(
          state.status === "error" && state.reason?.includes("메모리"),
          "aggregate frame memory must fail before rendering",
        );
        check(
          calls.length === beforeBudget,
          "over-budget input must allocate no new Runtime render",
        );
        empty();
        renderer.update([], [], { width: 0, height: 0, dpr: 1 });
        check(
          state.status === "ready",
          "empty selection must clear even when its host is hidden",
        );
        empty();
        renderer.update([A], ["A"], viewport);
        await ready([A], ["A"]);
        check(
          count("parent-scene") === parentRendersBeforeEmpty + 1,
          "empty update must release prior Runtime instances",
        );
        check(
          calls.filter((call) => call.sceneId === "parent-scene").at(-1)
            ?.runtime !== parentRuntime,
          "a released Runtime must not be reused",
        );

        const failure = gate("/composition-test/failure.png");
        const F = {
          id: "failure",
          input: photo("failure-scene", "/composition-test/failure.png"),
        };
        renderer.update([A, F], ["A", "failure"], viewport);
        empty();
        await wait(() => failure.started, "asset preparation did not start");
        empty();
        failure.release(new Response("fixture unavailable", { status: 503 }));
        await wait(
          () => state.status === "error",
          "asynchronous asset failure must fail the complete output",
        );
        check(
          state.failedIds.includes("failure"),
          "the failed contributor must be identified",
        );
        empty();

        const source = document.createElement("canvas");
        source.width = source.height = 1;
        const sourceContext = source.getContext("2d");
        if (!sourceContext) throw new Error("source context missing");
        sourceContext.fillStyle = "#ffffff";
        sourceContext.fillRect(0, 0, 1, 1);
        const blob = await new Promise<Blob>((resolve, reject) =>
          source.toBlob((value) =>
            value ? resolve(value) : reject(new Error("PNG encoding failed")),
          ),
        );
        const slow = gate("/composition-test/slow.png");
        const S = {
          id: "slow",
          input: photo("slow-scene", "/composition-test/slow.png"),
        };
        renderer.update([A, S], ["A", "slow"], viewport);
        await wait(() => slow.started, "slow asset preparation did not start");
        const countWhileLoading = calls.length;
        const statesWhileLoading = states.length;
        renderer.update([A, S], ["A", "slow"], viewport);
        check(
          calls.length === countWhileLoading,
          "the same pending input must not render twice",
        );
        check(
          states.length === statesWhileLoading,
          "an equivalent pending request must not restart its loading state",
        );
        const supersededKey = compositionKey([A, S], ["A", "slow"], viewport);
        const transition = states.length;
        renderer.update([A, C], ["A", "C"], viewport);
        empty();
        slow.release(new Response(blob));
        await ready([A, C], ["A", "C"]);
        check(
          !states
            .slice(transition)
            .some(
              (entry) =>
                entry.status === "ready" && entry.key === supersededKey,
            ),
          "superseded asset completion must never publish an old composition",
        );
        color(4, [127, 128, 0, 255]);
        color(12, [255, 0, 0, 255]);
        check(
          count("parent-scene") === parentRendersBeforeEmpty + 1,
          "parent stays prepared across failed and superseded children",
        );

        canvas.dispatchEvent(new Event("contextlost"));
        check(
          state.status === "error",
          "context loss after ready must invalidate the displayed result",
        );
        empty();
        renderer.update([A, C], ["A", "C"], viewport);
        await ready([A, C], ["A", "C"]);
        const disposeGate = gate("/composition-test/dispose.png");
        const D = {
          id: "dispose",
          input: photo("dispose-scene", "/composition-test/dispose.png"),
        };
        renderer.update([A, D], ["A", "dispose"], viewport);
        await wait(
          () => disposeGate.started,
          "dispose asset preparation did not start",
        );
        renderer.dispose();
        empty();
        const statesAtDispose = states.length;
        disposeGate.release(new Response(blob));
        await Promise.allSettled(renderTasks);
        check(
          states.length === statesAtDispose,
          "disposed renderer must publish no late state",
        );
        const callsAtDispose = calls.length;
        renderer.update([A], ["A"], viewport);
        check(
          calls.length === callsAtDispose,
          "disposed renderer must not restart",
        );
        empty();
        return {
          parentRendersBeforeEmpty,
          parentRendersAfterEmpty: count("parent-scene"),
          renderCalls: calls.length,
          readyCompositions: states.filter((entry) => entry.status === "ready")
            .length,
          assertions:
            "reuse, identity, node IDs, alpha/order pixels, retained/pruned branches, dimensions/order/count/budget guards, empty hidden host, async failure, stale completion, context loss, disposal",
        };
      } finally {
        renderer.dispose();
        SceneRuntime.prototype.render = original;
      }
    },
    { root },
  );
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(apiRequests, []);
  console.log(
    `Composition renderer browser passed: ${JSON.stringify(result)}. API requests: 0.`,
  );
} finally {
  await browser.close();
}
