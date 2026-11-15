/** Native output of a publication created through the actual reviewed product. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { type Browser, expect } from "@playwright/test";
import {
  canonicalJson,
  type GraphicPublication,
  isCuesheetGraphic,
  materializeGraphicUsage,
  type PlayoutProject,
  RUNTIME_VERSION,
  walkElements,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import type { ReadyFrame } from "../../packages/scene/src/runtime";
import "./harness";

type Options = {
  browser: Browser;
  endpoint: string;
  workspace: string;
  token: string;
  publication: GraphicPublication;
  out: string;
};
export async function verifyCurrentGraphicOutput(options: Options) {
  const { browser, endpoint, workspace, token, publication, out } = options;
  const request = async <T>(path: string, method = "GET", body?: unknown) => {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    assert(
      response.ok,
      `output fixture API ${method} ${path}: ${response.status}`,
    );
    return response.json() as Promise<T>;
  };
  const cueId = `output-${randomUUID()}`;
  const cue = await request<CuesheetRecord>("/cuesheets", "POST", {
    id: cueId,
    title: "제작 게시본 출력 검증",
    airDate: null,
  });
  const usage = newUsage(
    cueId,
    workspace,
    publication,
    "output-item",
    "실제 제작 게시본",
  );
  for (const field of publication.definition.base.fields) {
    if (field.type !== "string") continue;
    const node = [...walkElements(publication.definition.base.elements)]
      .map(({ node }) => node)
      .find((node) => node.type === "text" && node.fieldId === field.id);
    if (node?.type === "text") usage.data.values[field.id] = node.text;
  }
  const saved = await request<CuesheetRecord>(`/cuesheets/${cueId}`, "PUT", {
    expectedRevision: cue.cuesheet.revision,
    title: cue.cuesheet.title,
    airDate: null,
    items: [newSection(cueId, workspace, "output-section", "제작 확인"), usage],
  });
  const { project } = await request<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: `output-project-${randomUUID()}`,
      title: "제작 고정본 검증",
      outlet: "1TV",
      cuesheet: { id: cueId, expectedRevision: saved.cuesheet.revision },
      layout: {},
    },
  );
  assert.equal(
    project.sequences[0]?.blocks[0]?.widthGu,
    2,
    "ordinary graphics retain 2 GU",
  );
  const frozen = canonicalJson(project.source);
  await request(`/cuesheets/${cueId}`, "PUT", {
    expectedRevision: saved.cuesheet.revision,
    title: "제작 큐시트 이후 수정",
    airDate: null,
    items: saved.items.map((item) =>
      isCuesheetGraphic(item) ? { ...item, title: "이후 제작 제목" } : item,
    ),
  });
  const reread = await request<{ project: PlayoutProject }>(
    `/playout-projects/${project.id}`,
  );
  assert.equal(
    canonicalJson(reread.project.source),
    frozen,
    "later production edits do not mutate the frozen project",
  );
  const renderer = "http://127.0.0.1:4277";
  const log = createWriteStream(`${out}/renderer-process.log`, { flags: "a" });
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("../../node_modules/vite/bin/vite.js", import.meta.url),
      ),
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      "4277",
      "--strictPort",
    ],
    {
      cwd: fileURLToPath(new URL("../../apps/renderer", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  // Capture close before readiness: unlike exit it includes stdout/stderr.
  // Own Vite directly; a package-manager wrapper leaves descendant pipes open.
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const frames: Array<{ width: number; receipt: ReadyFrame }> = [];
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const failures: string[] = [];
  context.on("page", (page) =>
    page.on("pageerror", (error) => failures.push(error.message)),
  );
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null, "renderer preview must own its port");
      try {
        if ((await fetch(renderer)).ok) break;
      } catch {
        /* Local preview readiness. */
      }
      if (i === 99) throw Error("renderer preview readiness timeout");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // Credentials are sent only to the exact local API and this workspace. No
    // credential enters URLs, a stored document, a screenshot or console output.
    await context.route("**/api/v2/**", async (route) => {
      const incoming = new URL(route.request().url());
      if (
        incoming.origin !== renderer ||
        !incoming.pathname.startsWith(`/api/v2/workspaces/${workspace}/`)
      )
        return route.abort();
      const fetched = await fetch(
        `${endpoint}${incoming.pathname}${incoming.search}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      await route.fulfill({
        status: fetched.status,
        contentType:
          fetched.headers.get("content-type") ?? "application/octet-stream",
        body: Buffer.from(await fetched.arrayBuffer()),
      });
    });
    for (const width of [1920, 3840]) {
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const height = (width * 9) / 16;
      await page.setViewportSize({ width, height });
      await page.goto(renderer);
      await page.waitForFunction(() => !!window.sceneHarness);
      await page.evaluate(
        ({ width, height }) =>
          window.sceneHarness.configure({
            viewport: { width, height },
            dpr: 1,
          }),
        { width, height },
      );
      const materialized = materializeGraphicUsage({
        schemaVersion: 1,
        publication,
        usage,
        dataAssets: {
          schemaVersion: 1,
          workspaceId: workspace,
          assets: [],
          assetFamilies: [],
        },
        output: { width, height, imageQuality: "strict" },
        runtimeVersion: RUNTIME_VERSION,
        timeMs: 0,
      });
      await page.evaluate(
        (json) => window.sceneHarness.setInput(JSON.parse(json)),
        JSON.stringify(materialized.input),
      );
      try {
        await expect
          .poll(() =>
            page.evaluate(() => window.sceneHarness.states().renderer?.status),
          )
          .toBe("ready");
      } catch (error) {
        await writeFile(
          `${out}/output-failure-${width}.json`,
          JSON.stringify(
            await page.evaluate(() => ({
              states: window.sceneHarness.states(),
              input: window.sceneHarness.input(),
            })),
            null,
            2,
          ),
        );
        await page.screenshot({ path: `${out}/output-failure-${width}.png` });
        throw error;
      }
      const receipt = await page.evaluate(
        () => window.sceneHarness.states().renderer,
      );
      assert(receipt?.status === "ready");
      assert.equal(receipt.width, width);
      assert.equal(receipt.height, height);
      assert(
        receipt.text.length > 0,
        "actual product text renders with registered fonts",
      );
      assert(
        receipt.images.every((image) => !image.upscaled),
        "strict native output never silently upscales images",
      );
      const alpha = await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#scene");
        if (!canvas) throw Error("missing output canvas");
        const drawing = canvas.getContext("2d");
        if (!drawing) throw Error("missing output context");
        return [
          drawing.getImageData(0, 0, 1, 1).data[3],
          drawing.getImageData(canvas.width - 1, canvas.height - 1, 1, 1)
            .data[3],
        ];
      });
      assert.deepEqual(alpha, [0, 0], "transparent output corners");
      const pngUrl = await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#scene");
        if (!canvas) throw Error("missing output canvas");
        return canvas.toDataURL("image/png");
      });
      const pngPrefix = "data:image/png;base64,";
      assert(pngUrl.startsWith(pngPrefix));
      const pngBytes = Buffer.from(pngUrl.slice(pngPrefix.length), "base64");
      const png = PNG.sync.read(pngBytes);
      assert.equal(png.width, width);
      assert.equal(png.height, height);
      assert.deepEqual(
        [png.data[3], png.data[png.data.length - 1]],
        [0, 0],
        "exported PNG preserves the actual transparent output",
      );
      await writeFile(`${out}/actual-output-${width}.png`, pngBytes);
      frames.push({ width, receipt });
      await page.close();
    }
    assert.deepEqual(failures, []);
    await writeFile(
      `${out}/actual-output.json`,
      JSON.stringify(
        {
          cueId,
          projectId: project.id,
          sourceRevision: project.source.revision,
          frozen: true,
          frames,
          errors: failures,
        },
        null,
        2,
      ),
    );
    return {
      cueId,
      projectId: project.id,
      checks: [
        "actual publication → cue → frozen project",
        "later cue edit preserves frozen project",
        "2 GU ordinary graphic",
        "registered fonts and strict native HD/UHD transparent output",
      ],
    };
  } finally {
    await context.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timeout);
      }
    } else await closed;
    log.end();
    await finished(log);
  }
}
