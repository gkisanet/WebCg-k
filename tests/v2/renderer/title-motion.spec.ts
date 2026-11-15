import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  htmlDocumentSchema,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  playoutRenderInputKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { prepareTitleMotion } from "../fixtures/prepare-title-motion";

test("saved ID / next / title uses one prepared Three.js world across NEXT", async ({
  page,
}) => {
  const source = process.env.WEBCG_TITLE_SOURCE;
  test.skip(
    !source,
    "Set WEBCG_TITLE_SOURCE to the saved presentation-v7-opening JSON",
  );
  test.setTimeout(120_000);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const raw = await readFile(source as string);
  const original = htmlDocumentSchema.parse(JSON.parse(raw.toString()));
  const managed = prepareTitleMotion(original);
  const out = `${root}.local/v2/title-motion`;
  await mkdir(out, { recursive: true });
  await writeFile(
    `${out}/opening-managed.json`,
    JSON.stringify(managed, null, 2),
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let downloads = 0;
  for (const font of original.fonts ?? []) {
    const bytes = await readFile(
      `${root}tests/v2/fixtures/assets/SUIT-${font.font.weight === 700 ? "Bold" : "Regular"}.woff2`,
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(font.sha256);
    await page.route(`**${font.font.url}`, (route) => {
      downloads++;
      return route.fulfill({ body: bytes, contentType: "font/woff2" });
    });
  }
  await page.route("**/__title_fixture__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<style>body{margin:0}canvas{width:960px;height:540px}</style><canvas></canvas>",
    }),
  );
  await page.goto("/__title_fixture__");
  const variants: Record<string, unknown>[] = [];
  for (const [variant, doc] of [
    ["legacy", original],
    ["managed", managed],
  ] as const) {
    const { snapshot } = htmlTransitionFixture({
      in: { kind: "builtin" },
      out: { kind: "builtin" },
    });
    const layer = snapshot.layers[0];
    if (!layer || !isHtmlPlayoutInput(layer.input))
      throw Error("missing HTML layer");
    if (!isCuesheetHtml(layer.block.usage)) throw Error("missing HTML usage");
    layer.block.steps = doc.steps.map((x) => ({
      id: x.id,
      label: x.label || x.id,
    }));
    layer.block.usage.htmlInputs = {};
    layer.block.usage.htmlStep = "ident";
    layer.input.document = structuredClone(doc);
    layer.input.document.js = layer.input.document.js.replace(
      "function draw(){",
      "function draw(){canvas.dataset.frames=String(Number(canvas.dataset.frames||0)+1);",
    );
    layer.input.step = "ident";
    layer.input.data = {};
    layer.inputKey = playoutRenderInputKey(layer.input);
    snapshot.assets = (doc.fonts ?? []).map((font) => ({
      kind: "font" as const,
      id: font.font.id,
      revision: font.font.revision,
      descriptor: font.font,
      sha256: font.sha256,
      byteLength: font.byteLength,
    }));
    const result = await page.evaluate(
      async ({ root, snapshot, variant }) => {
        const { SessionCompositeOutput } = await import(
          `/@fs${root}packages/scene/src/playout/SessionCompositeOutput.ts`
        );
        const c = (await import(
          `/@fs${root}packages/contracts/src/index.ts`
        )) as typeof import("@webcg/contracts");
        const host = new SessionCompositeOutput(
          document.querySelector("canvas"),
          { profile: "hd", fetchAsset: fetch },
        );
        Reflect.set(window, "titleHost", host);
        const observations: unknown[] = [];
        const send = async (step: string, first = false) => {
          const layer = snapshot.layers[0];
          if (!layer || !c.isHtmlPlayoutInput(layer.input))
            throw Error("missing HTML");
          layer.input.step = step;
          layer.inputKey = c.playoutRenderInputKey(layer.input);
          const checked = c.playoutOutputSnapshotSchema.safeParse(snapshot);
          if (!checked.success)
            throw Error(JSON.stringify(checked.error.issues));
          const hash = [
            ...new Uint8Array(
              await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode(c.playoutOutputSnapshotKey(snapshot)),
              ),
            ),
          ]
            .map((x) => x.toString(16).padStart(2, "0"))
            .join("");
          const start = performance.now();
          const ready = await host.prepare(snapshot, hash, {
            kind: first ? "position" : "next",
          });
          const preparedMs = performance.now() - start;
          if (ready.status !== "ready") throw Error(JSON.stringify(ready));
          const instancesBefore = [...document.querySelectorAll("iframe")].map(
            (x) => x.dataset.instance,
          );
          const take = performance.now();
          let activationMs: number | null = null;
          const committed = await host.commit(hash, () => {
            activationMs = performance.now() - take;
          });
          const commitMs = performance.now() - take;
          if (committed.status !== "committed")
            throw Error(JSON.stringify(committed));
          observations.push({
            step,
            preparedMs,
            commitMs,
            activationMs,
            instancesBefore,
            instance: document.querySelector("iframe")?.dataset.instance,
          });
        };
        await send("ident", true);
        Reflect.set(window, "titleSend", send);
        Reflect.set(window, "titleObservations", observations);
        return { variant };
      },
      { root, snapshot, variant },
    );
    const frame = page.locator("iframe").contentFrame();
    await expect(frame.locator(".ident-notice")).toBeHidden();
    await expect
      .poll(async () =>
        Number(
          await frame.locator(".ident-canvas").getAttribute("data-frames"),
        ),
      )
      .toBeGreaterThan(3);
    const gpu = await frame
      .locator(".ident-canvas")
      .evaluate((canvas: HTMLCanvasElement) => {
        const gl = canvas.getContext("webgl2");
        const debug = gl?.getExtension("WEBGL_debug_renderer_info");
        return gl?.getParameter(
          debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
        );
      });
    await page.screenshot({ path: `${out}/${variant}-ident.png` });
    const priorDownloads = downloads;
    await page.evaluate(() => Reflect.get(window, "titleSend")("next"));
    await page.waitForTimeout(2600);
    await page.evaluate(() => Reflect.get(window, "titleSend")("title"));
    const observations = (await page.evaluate(() =>
      Reflect.get(window, "titleObservations"),
    )) as { instance: string; preparedMs: number; commitMs: number }[];
    if (variant === "managed")
      expect(new Set(observations.map((x) => x.instance)).size).toBe(1);
    expect(downloads - priorDownloads).toBe(0);
    await page.screenshot({ path: `${out}/${variant}-title.png` });
    await page.evaluate(() => Reflect.get(window, "titleHost").cut());
    await expect(page.locator("iframe")).toHaveCount(0);
    await page.evaluate(() => Reflect.get(window, "titleHost").dispose());
    variants.push({
      ...result,
      gpu,
      observations,
      warmFontRequests: downloads - priorDownloads,
    });
  }
  expect(errors).toEqual([]);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        sourceSha256: createHash("sha256").update(raw).digest("hex"),
        managedSha256: createHash("sha256")
          .update(JSON.stringify(managed))
          .digest("hex"),
        variants,
        errors,
        scope:
          "saved export, source compositor, Chromium; not current publication or physical output",
      },
      null,
      2,
    ),
  );
});
