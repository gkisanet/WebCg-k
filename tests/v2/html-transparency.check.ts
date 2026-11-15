/** Real iframe/composite alpha regression; no account, API, DB or output command. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  parsePlayoutOutputPreparation,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import sharp from "sharp";
import { createServer } from "vite";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

declare global {
  interface Window {
    htmlTransparencyCleanup: () => Promise<void>;
  }
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = resolve(root, ".local/v2/html-transparency");
await mkdir(out, { recursive: true });
const fixture = htmlTransitionFixture({
  in: { kind: "cut" },
  out: { kind: "cut" },
});
const doc = fixture.publication.document;
doc.html = '<div class="opaque"></div><div class="half"></div>';
doc.css = `
  :host, body { background: transparent; }
  .opaque, .half { position: absolute; bottom: 0; width: 180px; height: 90px; }
  .opaque { left: 0; background: rgb(20, 100, 180); }
  .half { left: 180px; background: rgba(40, 160, 80, .5); }
`;
doc.js = "export default () => ({ settle() {} });";
doc.playoutMotion = { in: false, out: false };
const payload = {
  candidate: buildPlayoutOutputCandidate(
    fixture.project,
    fixture.request,
    fixture.materials,
  ),
  assets: [],
};
const preparation = parsePlayoutOutputPreparation({
  ...fixture.preparation,
  ...payload,
  digest: createHash("sha256")
    .update(playoutOutputPreparationPayload(payload))
    .digest("hex"),
});
const snapshot = takePlayoutOutputSnapshot(fixture.blank, preparation);
const digest = createHash("sha256")
  .update(playoutOutputSnapshotKey(snapshot))
  .digest("hex");
const ui = await createServer({
  root: resolve(root, "apps/studio"),
  configFile: resolve(root, "apps/studio/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [];
const apiRequests: string[] = [];
const results: unknown[] = [];
try {
  await ui.listen();
  const origin = ui.resolvedUrls?.local[0];
  assert.ok(origin);
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 640, height: 360 },
    colorScheme: "dark",
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      apiRequests.push(request.url());
  });
  await page.addInitScript("globalThis.__name = value => value");
  await page.route("**/__html-transparency__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><style>
      html, body { margin: 0; width: 640px; height: 360px; overflow: hidden; background: transparent; }
      #output-composite { width: 640px; height: 360px; overflow: hidden; }
    </style><div id="stage"></div>`,
    }),
  );
  await page.goto(`${origin}__html-transparency__`);
  const capture = async (name: string, background: number[]) => {
    const screenshot = await page.screenshot({
      path: resolve(out, `${name}.png`),
      omitBackground: true,
    });
    const { data, info } = await sharp(screenshot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [
      ...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4),
    ];
    const samples = {
      empty: pixel(10, 10),
      opaque: pixel(20, 345),
      half: pixel(80, 345),
    };
    const close = (actual: number[], expected: number[]) => {
      assert.ok(
        actual.every(
          (value, i) => Math.abs(value - (expected[i] ?? -999)) <= 1,
        ),
        `${name}: ${actual} !== ${expected}`,
      );
    };
    close(samples.empty, background);
    close(samples.opaque, [20, 100, 180, 255]);
    close(
      samples.half,
      background[3] === 0 ? [40, 160, 80, 128] : [147, 207, 167, 255],
    );
    results.push({ name, samples });
  };
  for (const kind of ["runtime", "composite"] as const) {
    for (const opaque of kind === "runtime" ? [false, true] : [false]) {
      await page.evaluate(
        async ({ root, kind, opaque, doc, snapshot, digest }) => {
          const stage = document.querySelector<HTMLElement>("#stage");
          if (!stage) throw Error("stage missing");
          if (kind === "runtime") {
            const { HtmlRuntimeClient, buildHtmlRuntime } = (await import(
              `/@fs${root}packages/scene/src/html-runtime.ts`
            )) as typeof import("../../packages/scene/src/html-runtime");
            const document = structuredClone(doc);
            if (opaque) document.css += "\n:host { background: white; }";
            const client = new HtmlRuntimeClient(
              await buildHtmlRuntime(document),
              (message) => {
                throw Error(message);
              },
            );
            Object.assign(client.frame.style, {
              position: "absolute",
              left: "0",
              top: "0",
              border: "0",
              transformOrigin: "0 0",
              transform: "scale(0.3333333333)",
            });
            await client.mount(stage, document.values, {
              step: "first",
              visible: true,
            });
            await client.command("settle", { step: "first" });
            window.htmlTransparencyCleanup = () => client.dispose();
          } else {
            const { SessionCompositeOutput } = (await import(
              `/@fs${root}apps/renderer/src/SessionCompositeOutput.ts`
            )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
            const canvas = document.createElement("canvas");
            stage.append(canvas);
            const output = new SessionCompositeOutput(canvas, {
              profile: "hd",
              fetchAsset: async () => {
                throw Error("unexpected asset request");
              },
            });
            if ((await output.prepare(snapshot, digest)).status !== "ready")
              throw Error("output prepare failed");
            if ((await output.commit(digest)).status !== "committed")
              throw Error("output commit failed");
            window.htmlTransparencyCleanup = async () => {
              output.dispose();
              canvas.remove();
            };
          }
        },
        { root, kind, opaque, doc, snapshot, digest },
      );
      // Switch the parent theme on the same mounted iframe, as in the Studio.
      for (const scheme of ["light", "dark", "light"] as const) {
        await page.evaluate(async (scheme) => {
          document.documentElement.style.colorScheme = scheme;
          await new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          );
        }, scheme);
        await capture(
          `${kind}-${opaque ? "white" : "transparent"}-${scheme}-${results.length}`,
          opaque ? [255, 255, 255, 255] : [0, 0, 0, 0],
        );
      }
      await page.evaluate(() => window.htmlTransparencyCleanup());
      assert.equal(
        await page.locator("iframe").count(),
        0,
        "iframe must be disposed",
      );
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(apiRequests, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify({ results, errors, apiRequests }, null, 2),
  );
  console.log(`HTML transparency: ${results.length} pixel captures passed`);
} finally {
  await browser?.close();
  await ui.close();
}
