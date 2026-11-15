import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = `${root}.local/seed-smoke`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
try {
  for (const [name, entry] of [["news7-logo", "news7-grid-fit.html"], ["nuri-flight", "index.html"], ["guryong-fire", "preview.html"], ["cheongju-flood", "preview.html"]]) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [], external = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route(/^https?:/, route => { external.push(route.request().url()); return route.abort(); });
    await page.goto(pathToFileURL(`${root}examples/broadcast/${name}/${entry}`).href);
    let stages = 1;
    if (name !== "news7-logo") {
      await page.waitForFunction(() => document.body.dataset.ready === "true", { timeout: 45_000 });
      if (name === "guryong-fire") {
        for (const stage of ["overview", "wind", "response"]) {
          await page.evaluate(stage => window.guryongGraphic.stage(stage), stage);
          await page.waitForTimeout(250);
        }
        stages = 3;
      } else if (name === "cheongju-flood") {
        for (let index = 0; index < 5; index++) {
          await page.evaluate(index => window.cheongjuFilm.stage(index), index);
          await page.waitForTimeout(250);
        }
        stages = 5;
      } else {
        const doc = JSON.parse(await readFile(`${root}examples/broadcast/nuri-flight/document.json`, "utf8"));
        for (const step of doc.steps) {
          await page.evaluate(async ({ values, step }) => {
            const ctx = { data: { ...values, sceneStage: step.label }, step: step.id, signal: new AbortController().signal };
            await window.nuriHooks.goto(ctx);
            await window.nuriHooks.settle(ctx);
          }, { values: doc.values, step });
          await page.waitForTimeout(100);
        }
        stages = doc.steps.length;
      }
      const canvas = page.locator("canvas").first();
      await canvas.waitFor({ state: "visible" });
      assert(await canvas.evaluate(c => c.width > 0 && c.height > 0));
      await page.locator("#stage").screenshot({ path: `${out}/${name}.png` });
    } else {
      await page.waitForTimeout(900);
      assert(await page.locator("svg").count());
      await page.locator(".news7-frame").screenshot({ path: `${out}/${name}.png` });
    }
    assert.deepEqual(errors, [], name);
    assert.deepEqual(external, [], `${name} must be offline`);
    results.push({ name, stages, pageErrors: errors.length, externalRequests: external.length });
    await page.close();
  }
  const report = { passed: true, scope: "Offline Chromium software rendering; no physical output acceptance", results };
  await writeFile(`${out}/graphics.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.info(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
