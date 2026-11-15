/** Real isolated iframe/output-host acceptance. No network output commands. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import type { PlayoutTransitions } from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${root}.local/v2/html-transitions`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript("globalThis.__name = value => value");
await page.route("**/__html-transitions__", (r) =>
  r.fulfill({
    contentType: "text/html",
    body: "<style>body{margin:0;background:#222}canvas{width:960px;height:540px}</style>",
  }),
);
await page.goto("http://127.0.0.1:5278/__html-transitions__");
const results: unknown[] = [];
try {
  for (const profile of ["hd", "uhd"] as const) {
    for (const enter of ["cut", "fade", "builtin"] as const) {
      for (const leave of ["cut", "fade", "builtin"] as const) {
        const transition = (kind: typeof enter): PlayoutTransitions["in"] =>
          kind === "fade" ? { kind, durationMs: 120 } : { kind };
        const fixture = htmlTransitionFixture(
          { in: transition(enter), out: transition(leave) },
          profile,
        );
        const result = await page.evaluate(
          async ({ root, fixture, enter, leave, profile }) => {
            const { SessionCompositeOutput } = (await import(
              `/@fs${root}apps/renderer/src/SessionCompositeOutput.ts`
            )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
            const contracts = (await import(
              `/@fs${root}packages/contracts/src/index.ts`
            )) as typeof import("@webcg/contracts");
            const checks: string[] = [];
            const check = (condition: unknown, name: string) => {
              if (!condition) throw Error(name);
              checks.push(name);
            };
            const events: { operation: string; step: string }[] = [];
            const listener = (event: MessageEvent) => {
              if (event.data?.fixture === "html-transition")
                events.push(event.data);
            };
            window.addEventListener("message", listener);
            const canvas = document.createElement("canvas");
            document.body.append(canvas);
            const host = new SessionCompositeOutput(canvas, {
              profile,
              fetchAsset: async () => {
                throw Error("unexpected asset");
              },
            });
            const hash = async (snapshot: unknown) =>
              [
                ...new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(
                      contracts.playoutOutputSnapshotKey(
                        contracts.parsePlayoutOutputSnapshot(snapshot),
                      ),
                    ),
                  ),
                ),
              ]
                .map((n) => n.toString(16).padStart(2, "0"))
                .join("");
            const action = {
              kind: "take" as const,
              targetBlockId: fixture.block.id,
              preparationId: fixture.preparation.id,
              digest: fixture.preparation.digest,
            };
            const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
            try {
              const digest = await hash(fixture.snapshot);
              check(
                (await host.prepare(fixture.snapshot, digest, action))
                  .status === "ready",
                "TAKE prepared",
              );
              check(
                !events.some((e) => e.operation === "show"),
                "prepare never starts IN",
              );
              const commit = host.commit(digest);
              await delay(60);
              const layer = document.querySelector<HTMLElement>(
                `[data-output-layer="${fixture.block.id}"]`,
              );
              check(!!layer, "layer exists");
              if (enter === "builtin")
                check(
                  layer &&
                    getComputedStyle(layer).opacity === "1" &&
                    events.some((e) => e.operation === "show"),
                  "built-in IN runs on visible layer without outer fade",
                );
              if (enter === "fade")
                check(
                  layer &&
                    Number(getComputedStyle(layer).opacity) > 0 &&
                    Number(getComputedStyle(layer).opacity) < 1,
                  "FADE has intermediate opacity",
                );
              check((await commit).status === "committed", "TAKE committed");
              check(
                events.filter((e) => e.operation === "show").length ===
                  (enter === "builtin" ? 1 : 0),
                "CUT/FADE do not run show hook",
              );
              check(
                events.filter((e) => e.operation === "settle").length ===
                  (enter === "builtin" ? 0 : 1),
                "CUT/FADE settle selected step",
              );
              const next = contracts.nextPlayoutOutputSnapshot(
                fixture.snapshot,
                fixture.block.id,
                "first",
              );
              const nextHash = await hash(next);
              check(
                (
                  await host.prepare(next, nextHash, {
                    kind: "next",
                    blockId: fixture.block.id,
                    expectedStep: "first",
                  })
                ).status === "ready",
                "NEXT prepared",
              );
              check(
                (await host.commit(nextHash)).status === "committed",
                "NEXT committed",
              );
              check(
                events.some(
                  (e) => e.operation === "goto" && e.step === "second",
                ),
                "NEXT invokes selected step",
              );
              const edited = structuredClone(fixture.project);
              const changed = edited.sequences[0]?.blocks[0];
              if (!changed || !contracts.isCuesheetHtml(changed.usage))
                throw Error("HTML update fixture");
              changed.usage.htmlInputs.headline = "갱신된 문구";
              changed.usage.revision++;
              changed.revision++;
              edited.revision++;
              const candidate = contracts.buildPlayoutOutputCandidate(
                edited,
                { ...fixture.request, expectedRevision: edited.revision },
                fixture.materials,
              );
              const payload = { candidate, assets: [] };
              const preparationDigest = [
                ...new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(
                      contracts.playoutOutputPreparationPayload(payload),
                    ),
                  ),
                ),
              ]
                .map((n) => n.toString(16).padStart(2, "0"))
                .join("");
              const preparation = contracts.parsePlayoutOutputPreparation({
                ...fixture.preparation,
                ...payload,
                id: "updated",
                digest: preparationDigest,
              });
              const updated = contracts.updatePlayoutOutputSnapshot(
                next,
                preparation,
              );
              const updatedHash = await hash(updated);
              const entered = events.filter(
                (e) => e.operation === "show",
              ).length;
              check(
                (
                  await host.prepare(updated, updatedHash, {
                    kind: "update",
                    targetBlockId: fixture.block.id,
                    preparationId: preparation.id,
                    digest: preparation.digest,
                  })
                ).status === "ready",
                "UPDATE prepared",
              );
              check(
                (await host.commit(updatedHash)).status === "committed",
                "UPDATE committed",
              );
              check(
                events.at(-1)?.operation === "update" &&
                  events.at(-1)?.step === "second" &&
                  events.filter((e) => e.operation === "show").length ===
                    entered,
                "UPDATE preserves current step and never repeats IN",
              );
              const outSnapshot = contracts.outPlayoutOutputSnapshot(
                updated,
                fixture.block.id,
              );
              const outHash = await hash(outSnapshot);
              check(
                (
                  await host.prepare(outSnapshot, outHash, {
                    kind: "out",
                    blockId: fixture.block.id,
                  })
                ).status === "ready",
                "OUT prepared",
              );
              const removing = host.commit(outHash);
              await delay(60);
              if (leave === "builtin")
                check(
                  layer &&
                    getComputedStyle(layer).opacity === "1" &&
                    events.some((e) => e.operation === "out"),
                  "built-in OUT stays visible until hook ends",
                );
              if (leave === "fade")
                check(
                  layer &&
                    Number(getComputedStyle(layer).opacity) > 0 &&
                    Number(getComputedStyle(layer).opacity) < 1,
                  "OUT FADE has intermediate opacity",
                );
              check((await removing).status === "committed", "OUT committed");
              check(
                events.filter((e) => e.operation === "out").length ===
                  (leave === "builtin" ? 1 : 0),
                "CUT/FADE skip out hook",
              );
              const before = events.filter(
                (e) => e.operation === "show",
              ).length;
              check(
                (await host.prepare(next, nextHash)).status === "ready",
                "restore prepared",
              );
              check(
                (await host.commit(nextHash)).status === "committed",
                "restore committed",
              );
              check(
                events.filter((e) => e.operation === "show").length ===
                  before &&
                  events.at(-1)?.operation === "settle" &&
                  events.at(-1)?.step === "second",
                "restore settles current step without replaying IN",
              );
              host.cut();
              check(
                host.getState().output.status === "blank",
                "CUT immediately blanks output",
              );
              if (enter !== "cut") {
                check(
                  (await host.prepare(fixture.snapshot, digest, action))
                    .status === "ready",
                  "interrupted TAKE prepared",
                );
                const pending = host.commit(digest);
                await delay(40);
                host.cut();
                check(
                  (await pending).status === "blocked",
                  "CUT fences pending transition receipt",
                );
                await delay(200);
                check(
                  host.getState().output.status === "blank" &&
                    !document.querySelector("[data-output-layer]"),
                  "late transition cannot resurrect output",
                );
              }
              return { profile, enter, leave, checks, events };
            } finally {
              host.dispose();
              canvas.remove();
              window.removeEventListener("message", listener);
            }
          },
          { root, fixture, enter, leave, profile },
        );
        results.push(result);
      }
    }
  }
  const runtimeChecks = await page.evaluate(
    async ({ root, doc }) => {
      const { buildHtmlRuntime, HtmlRuntimeClient } = (await import(
        `/@fs${root}packages/scene/src/html-runtime.ts`
      )) as typeof import("../../packages/scene/src/html-runtime");
      const previewPath = "/src/features/playout/html-transition-preview.ts";
      const { previewHtmlTransition } = (await import(
        previewPath
      )) as typeof import("../../apps/studio/src/features/playout/html-transition-preview");
      const checks: string[] = [],
        events: string[] = [];
      const check = (ok: unknown, name: string) => {
        if (!ok) throw Error(name);
        checks.push(name);
      };
      const listener = (event: MessageEvent) => {
        if (event.data?.fixture === "html-transition")
          events.push(event.data.operation);
      };
      window.addEventListener("message", listener);
      const clients: InstanceType<typeof HtmlRuntimeClient>[] = [];
      const create = async (document: typeof doc) => {
        const client = new HtmlRuntimeClient(
          await buildHtmlRuntime(document),
          () => {},
        );
        // Keep all test realms in the viewport; offscreen WAAPI can be suspended.
        Object.assign(client.frame.style, {
          position: "fixed",
          top: "0",
          left: "0",
          transform: "scale(0.5)",
          transformOrigin: "0 0",
        });
        clients.push(client);
        await client.mount(window.document.body, document.values, {
          step: "first",
          visible: false,
        });
        return client;
      };
      try {
        for (const side of ["settle", "show", "out"]) {
          const invalid = structuredClone(doc);
          invalid.js = `export default () => ({${["settle", "show", "out"]
            .filter((n) => n !== side)
            .map((n) => `${n}(){}`)
            .join(",")}});`;
          let rejected = false;
          try {
            await create(invalid);
          } catch (error) {
            rejected = String(error).includes(side);
          }
          check(rejected, `missing ${side} hook fails preparation`);
        }
        const oneSide = structuredClone(doc);
        oneSide.playoutMotion = { in: true, out: false };
        const client = await create(oneSide);
        let rejected = false;
        try {
          await previewHtmlTransition(
            client,
            { kind: "builtin" },
            "out",
            "first",
          );
        } catch {
          rejected = true;
        }
        check(rejected, "unsupported preview direction rejects");
        events.length = 0;
        await previewHtmlTransition(
          client,
          { kind: "fade", durationMs: 100 },
          "in",
          "second",
        );
        check(events.join() === "settle", "personal FADE only settles");
        await previewHtmlTransition(client, { kind: "cut" }, "out", "second");
        check(
          client.frame.style.visibility === "hidden" &&
            events.join() === "settle",
          "personal CUT skips HTML out",
        );
        await previewHtmlTransition(client, { kind: "builtin" }, "in", "first");
        check(
          events.at(-1) === "show" &&
            client.frame.style.visibility === "visible",
          "personal built-in IN visible",
        );
        const legacy = structuredClone(doc);
        delete legacy.playoutMotion;
        const old = await create(legacy);
        events.length = 0;
        await previewHtmlTransition(
          old,
          { kind: "fade", durationMs: 100 },
          "in",
          "first",
        );
        await previewHtmlTransition(old, { kind: "cut" }, "out", "first");
        check(
          events.join() === "show,out",
          "undeclared legacy HTML preserves show/out lifecycle",
        );
        const slow = structuredClone(doc);
        slow.js = `export default () => ({settle:()=>new Promise(r=>setTimeout(r,180)),show(){},out(){}});`;
        const timeout = await create(slow);
        rejected = false;
        try {
          await timeout.command("settle", { step: "second" }, 30);
        } catch {
          rejected = true;
        }
        check(rejected, "hanging settle times out");
        const cut = await timeout.command("cut");
        check(!cut.visible, "CUT supersedes hanging settle");
        await new Promise((r) => setTimeout(r, 200));
        check(
          !(await timeout.command("out")).visible,
          "late hook never restores visibility",
        );
        return checks;
      } finally {
        clients.forEach((client) => {
          client.destroy();
        });
        window.removeEventListener("message", listener);
      }
    },
    { root, doc: htmlTransitionFixture().publication.document },
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ results, runtimeChecks, errors }, null, 2),
  );
  console.log(
    JSON.stringify({
      combinations: results.length,
      runtimeChecks: runtimeChecks.length,
      errors: errors.length,
      out,
    }),
  );
} finally {
  await browser.close();
}
