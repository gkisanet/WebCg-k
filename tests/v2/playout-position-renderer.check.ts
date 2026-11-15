/** Real isolated HTML realms: position replay and per-layer OUT, no live output. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import type { PlayoutTransitions } from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${root}.local/v2/playout-position-renderer`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript("globalThis.__name = value => value");
await page.route("**/__position-output__", (route) =>
  route.fulfill({
    contentType: "text/html",
    body: "<style>canvas{width:960px;height:540px}</style>",
  }),
);
await page.goto("http://127.0.0.1:5278/__position-output__");
const results = [];
try {
  for (const profile of ["hd", "uhd"] as const) {
    for (const kind of ["cut", "fade", "builtin"] as const) {
      const transition: PlayoutTransitions["in"] =
        kind === "fade" ? { kind, durationMs: 180 } : { kind };
      const fixture = htmlTransitionFixture(
        { in: transition, out: transition },
        profile,
      );
      results.push(
        await page.evaluate(
          async ({ root, fixture, kind, profile }) => {
            const { SessionCompositeOutput } = (await import(
              `/@fs${root}apps/renderer/src/SessionCompositeOutput.ts`
            )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
            const c = (await import(
              `/@fs${root}packages/contracts/src/index.ts`
            )) as typeof import("@webcg/contracts");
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
              Array.from(
                new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(
                      c.playoutOutputSnapshotKey(snapshot),
                    ),
                  ),
                ),
              )
                .map((n) => n.toString(16).padStart(2, "0"))
                .join("");
            const action = {
              kind: "position" as const,
              preparationId: fixture.preparation.id,
              digest: fixture.preparation.digest,
            };
            const check = (value: unknown, message: string) => {
              if (!value) throw Error(message);
            };
            const flush = () =>
              new Promise((resolve) => setTimeout(resolve, 30));
            const send = async (snapshot: typeof fixture.snapshot) => {
              const digest = await hash(snapshot);
              check(
                (await host.prepare(snapshot, digest, action)).status ===
                  "ready",
                "prepare ready",
              );
              const start = performance.now();
              check(
                (await host.commit(digest)).status === "committed",
                "commit applied",
              );
              await flush();
              return performance.now() - start;
            };
            try {
              await send(fixture.snapshot);
              const iframe = document.querySelector("iframe");
              check(iframe, "HTML realm exists");
              const startEvents = events.length;
              await send(fixture.snapshot);
              check(
                document.querySelector("iframe") === iframe,
                "same step keeps realm",
              );
              check(
                events.length === startEvents,
                "same step sends no lifecycle command",
              );
              const next = structuredClone(fixture.snapshot);
              const layer = next.layers[0];
              if (!layer || !c.isHtmlPlayoutInput(layer.input))
                throw Error("HTML fixture");
              layer.input.step = "second";
              layer.inputKey = c.playoutRenderInputKey(layer.input);
              await send(next);
              check(
                document.querySelector("iframe") === iframe,
                "step keeps realm",
              );
              check(
                events.at(-1)?.operation === "goto" &&
                  events.at(-1)?.step === "second",
                "step dispatches goto",
              );
              const stepEvents = events.length;
              await send(next);
              check(
                events.length === stepEvents,
                "repeat second step does not restart",
              );
              await send(fixture.snapshot);
              check(
                events.at(-1)?.operation === "goto" &&
                  events.at(-1)?.step === "first",
                "backwards goes to explicit step",
              );
              const updated = structuredClone(next);
              const updatedLayer = updated.layers[0];
              if (
                !updatedLayer ||
                !c.isHtmlPlayoutInput(updatedLayer.input) ||
                !c.isCuesheetHtml(updatedLayer.block.usage)
              )
                throw Error("HTML fixture");
              updatedLayer.input.data.headline = "새 문구";
              updatedLayer.block.usage.htmlInputs.headline = "새 문구";
              updatedLayer.inputKey = c.playoutRenderInputKey(
                updatedLayer.input,
              );
              const shows = events.filter(
                (event) => event.operation === "show",
              ).length;
              await send(updated);
              check(
                document.querySelector("iframe") === iframe,
                "data plus step update keeps realm",
              );
              check(
                events.filter((event) => event.operation === "show").length ===
                  shows,
                "data update does not replay IN",
              );
              check(
                events.at(-1)?.operation === "goto" &&
                  events.at(-1)?.step === "second",
                "data plus step update goes to selected step",
              );
              const empty = c.createPlayoutOutputSnapshot({
                workspaceId: fixture.project.workspaceId,
                projectId: fixture.project.id,
                profile,
              });
              const startOutEvents = events.filter(
                (event) => event.operation === "out",
              ).length;
              const elapsed = await send(empty);
              check(!document.querySelector("iframe"), "empty retires realm");
              check(
                events.filter((event) => event.operation === "out").length ===
                  startOutEvents + (kind === "builtin" ? 1 : 0),
                "configured OUT hook only",
              );
              if (kind === "fade" || kind === "builtin")
                check(elapsed >= 140, "OUT animation awaited");
              await send(empty);
              return {
                profile,
                kind,
                elapsed,
                checks: [
                  "repeat preserves realm and lifecycle",
                  "forward/backward step uses goto",
                  "blank uses configured OUT",
                  "empty repeat succeeds",
                ],
              };
            } finally {
              host.dispose();
              canvas.remove();
              window.removeEventListener("message", listener);
            }
          },
          { root, fixture, kind, profile },
        ),
      );
    }
  }
  const native = nativeMotionSessionFixture();
  const nativeResult = await page.evaluate(
    async ({ root, preparation }) => {
      const { SessionCompositeOutput } = (await import(
        `/@fs${root}apps/renderer/src/SessionCompositeOutput.ts`
      )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
      const c = (await import(
        `/@fs${root}packages/contracts/src/index.ts`
      )) as typeof import("@webcg/contracts");
      const snapshot = c.takePlayoutOutputSnapshot(
        c.createPlayoutOutputSnapshot({
          workspaceId: preparation.candidate.workspaceId,
          projectId: preparation.candidate.project.id,
          profile: "hd",
        }),
        preparation,
      );
      const digest = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(c.playoutOutputSnapshotKey(snapshot)),
          ),
        ),
      )
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      const action = {
        kind: "position" as const,
        preparationId: preparation.id,
        digest: preparation.digest,
      };
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const host = new SessionCompositeOutput(canvas, {
        profile: "hd",
        fetchAsset: async () => {
          throw Error("unexpected native asset");
        },
      });
      try {
        if (
          (await host.prepare(snapshot, digest, action)).status !== "ready" ||
          (await host.commit(digest)).status !== "committed"
        )
          throw Error("native prepare/apply");
        await new Promise((resolve) => setTimeout(resolve, 500));
        const before = host.motionSamples();
        const node = document.querySelector(
          `[data-output-layer="${preparation.candidate.targetBlockId}"]`,
        );
        if (
          (await host.prepare(snapshot, digest, action)).status !== "ready" ||
          (await host.commit(digest)).status !== "committed"
        )
          throw Error("native repeat");
        const after = host.motionSamples();
        if (
          JSON.stringify(before) !== JSON.stringify(after) ||
          !before.length ||
          before[0]?.playing ||
          document.querySelector(
            `[data-output-layer="${preparation.candidate.targetBlockId}"]`,
          ) !== node
        )
          throw Error("native repeat restarted motion");
        return {
          checks: [
            "native motion time/step and plane preserved on repeated position",
          ],
          before,
          after,
        };
      } finally {
        host.dispose();
        canvas.remove();
      }
    },
    { root, preparation: native.prepare() },
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ results, nativeResult, errors }, null, 2),
  );
  console.log(JSON.stringify({ combinations: results.length, errors }));
} finally {
  await browser.close();
}
