/** Independent real HTML realms: bounded overlap, per-client order and CUT. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${root}.local/v2/latency-implementation/layers`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript("globalThis.__name = value => value");
  await page.route("**/__layer-concurrency__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<style>canvas{width:640px;height:360px}</style>",
    }),
  );
  const baseUrl =
    process.env.WEBCG_V2_LAYER_TEST_URL ?? "http://127.0.0.1:5278";
  await page.goto(`${baseUrl}/__layer-concurrency__`);
  const results = [];
  for (const mode of ["complete", "cut", "failure", "settled"] as const) {
    results.push(
      await page.evaluate(
        async ({ root, fixture, mode }) => {
          const { SessionCompositeOutput } = (await import(
            `/@fs${root}packages/scene/src/playout/SessionCompositeOutput.ts`
          )) as typeof import("../../packages/scene/src/playout/SessionCompositeOutput");
          const contracts = (await import(
            `/@fs${root}packages/contracts/src/index.ts`
          )) as typeof import("@webcg/contracts");
          const snapshot = structuredClone(fixture.snapshot);
          const template = snapshot.layers[0];
          if (!template) throw Error("missing template");
          snapshot.layers = Array.from({ length: 5 }, (_, index) => {
            const layer = structuredClone(template),
              id = `layer-${index}`;
            layer.blockId = layer.block.id = layer.block.usage.id = id;
            if (!contracts.isHtmlPlayoutInput(layer.input))
              throw Error("HTML required");
            if (mode !== "settled") delete layer.input.document.playoutMotion;
            layer.input.document.js = `export default () => {
          const id = ${JSON.stringify(id)};
          const hook = async (operation, ctx) => {
            parent.postMessage({fixture:"layer-concurrency",id,operation,state:"start"}, "*");
            await new Promise(resolve => {
              const done = () => { window.removeEventListener("message", release); ctx.signal.removeEventListener("abort", done); resolve(); };
              const release = event => { if(event.data?.releaseLayer === id && event.data.operation === operation) done(); };
              window.addEventListener("message", release);
              ctx.signal.addEventListener("abort", done, {once:true});
            });
            if (ctx.signal.aborted) return;
            if (${JSON.stringify(mode)} === "failure" && id === "layer-0") throw Error("fixture-hook-failure");
            parent.postMessage({fixture:"layer-concurrency",id,operation,state:"end"}, "*");
          };
          return { settle(){}, out(){}, show:ctx=>hook("show",ctx), update:ctx=>hook("update",ctx), goto:ctx=>hook("goto",ctx) };
        };`;
            layer.inputKey = contracts.playoutRenderInputKey(layer.input);
            return layer;
          });
          snapshot.paintOrder = snapshot.layers.map((layer) => layer.blockId);
          contracts.parsePlayoutOutputSnapshot(snapshot);
          const canvas = document.createElement("canvas");
          document.body.append(canvas);
          const host = new SessionCompositeOutput(canvas, {
            profile: "hd",
            fetchAsset: async () => {
              throw Error("unexpected asset");
            },
          });
          const records: { id: string; operation: string; state: string }[] =
            [];
          const waiting = new Map<
            string,
            { source: Window; id: string; operation: string }
          >();
          const listener = (event: MessageEvent) => {
            if (event.data?.fixture !== "layer-concurrency") return;
            const { id, operation, state } = event.data;
            records.push({ id, operation, state });
            const key = `${id}:${operation}`;
            if (state === "start")
              waiting.set(key, {
                source: event.source as Window,
                id,
                operation,
              });
            else waiting.delete(key);
          };
          window.addEventListener("message", listener);
          const waitFor = async (condition: () => boolean) => {
            const until = performance.now() + 5000;
            while (!condition()) {
              if (performance.now() > until)
                throw Error(`gate timeout: ${JSON.stringify(records)}`);
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          };
          const release = () => {
            for (const { source, id, operation } of waiting.values())
              source.postMessage({ releaseLayer: id, operation }, "*");
          };
          const hash = async (value: typeof snapshot) =>
            [
              ...new Uint8Array(
                await crypto.subtle.digest(
                  "SHA-256",
                  new TextEncoder().encode(
                    contracts.playoutOutputSnapshotKey(value),
                  ),
                ),
              ),
            ]
              .map((n) => n.toString(16).padStart(2, "0"))
              .join("");
          const check = (value: unknown, message: string) => {
            if (!value) throw Error(message);
          };
          try {
            const digest = await hash(snapshot);
            check(
              (await host.prepare(snapshot, digest)).status === "ready",
              "prepare",
            );
            const frames = [...document.querySelectorAll("iframe")];
            let started = false;
            const applying = host.commit(digest, () => {
              started = true;
            });
            if (mode === "settled") {
              check(
                started,
                "settled layers activate without an extra Promise wait",
              );
              check(
                (await applying).status === "committed",
                "settled frame committed",
              );
              check(records.length === 0, "settled frame runs no show hook");
              return { mode, records };
            }
            await waitFor(() => waiting.size === 4);
            check(
              records.filter((r) => r.state === "start").length === 4,
              "only four independent hooks enter",
            );
            check(
              !records.some((r) => r.id === "layer-4"),
              "fifth layer waits for capacity",
            );
            if (mode === "cut") {
              host.cut();
              check(
                (await applying).status === "blocked",
                "CUT supersedes all workers",
              );
              check(
                host.getState().output.status === "blank",
                "CUT remains blank",
              );
              check(
                document.querySelectorAll("iframe").length === 0,
                "CUT destroys pending realms",
              );
            } else if (mode === "failure") {
              waiting
                .get("layer-0:show")
                ?.source.postMessage(
                  { releaseLayer: "layer-0", operation: "show" },
                  "*",
                );
              check(
                (await applying).status === "blocked",
                "one failed layer blocks receipt",
              );
              check(
                !records.some((r) => r.id === "layer-4"),
                "failure fences queued layer",
              );
              check(
                document.querySelectorAll("iframe").length === 0,
                "failure releases owned realms",
              );
            } else {
              release();
              await waitFor(() => waiting.has("layer-4:show"));
              release();
              check(
                (await applying).status === "committed",
                "all hooks complete before receipt",
              );
              const updated = structuredClone(snapshot);
              for (const layer of updated.layers) {
                if (
                  !contracts.isHtmlPlayoutInput(layer.input) ||
                  !contracts.isCuesheetHtml(layer.block.usage)
                )
                  throw Error("HTML required");
                layer.input.data.headline = "updated";
                layer.block.usage.htmlInputs.headline = "updated";
                layer.input.step = "second";
                layer.inputKey = contracts.playoutRenderInputKey(layer.input);
              }
              const nextDigest = await hash(updated);
              check(
                (
                  await host.prepare(updated, nextDigest, {
                    kind: "position",
                    preparationId: fixture.preparation.id,
                    digest: fixture.preparation.digest,
                  })
                ).status === "ready",
                "update prepared",
              );
              check(
                [...document.querySelectorAll("iframe")].every(
                  (frame, i) => frame === frames[i],
                ),
                "update reuses realms",
              );
              const updating = host.commit(nextDigest);
              await waitFor(
                () =>
                  records.filter(
                    (r) => r.operation === "update" && r.state === "start",
                  ).length === 4,
              );
              const timer = setInterval(release, 10);
              try {
                check(
                  (await updating).status === "committed",
                  "update/goto committed",
                );
              } finally {
                clearInterval(timer);
              }
              for (const layer of updated.layers) {
                const operations = records
                  .filter((r) => r.id === layer.blockId)
                  .map((r) => `${r.operation}:${r.state}`);
                check(
                  JSON.stringify(operations) ===
                    JSON.stringify([
                      "show:start",
                      "show:end",
                      "update:start",
                      "update:end",
                      "goto:start",
                      "goto:end",
                    ]),
                  "per-client update/goto order",
                );
              }
            }
            return { mode, records };
          } finally {
            host.dispose();
            canvas.remove();
            window.removeEventListener("message", listener);
          }
        },
        {
          root,
          fixture: htmlTransitionFixture({
            in: { kind: "cut" },
            out: { kind: "cut" },
          }),
          mode,
        },
      ),
    );
  }
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ results, errors }, null, 2),
  );
  console.info(
    JSON.stringify({
      passed: results.map((result) => result.mode),
      evidence: `${out}/result.json`,
    }),
  );
} finally {
  await browser.close();
}
