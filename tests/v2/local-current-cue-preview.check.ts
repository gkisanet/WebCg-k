import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import type { GraphicPublication, GraphicUsage } from "@webcg/contracts";
import { itemPreview } from "../../apps/studio/src/services/usage";

type Stats = { sizes: number; waiting: number; ready: number };
declare global {
  interface Window {
    cuePreviewStats: Stats;
  }
}

/** Actual Auth/API page and Canvas pixels; all edits remain in the caller's new fixture. */
export async function verifyCurrentCuePreview(
  page: Page,
  publication: GraphicPublication,
  first: GraphicUsage,
  second: GraphicUsage,
  token: string,
  check: (label: string) => void,
) {
  const preview = page.locator(".cue-graphic-preview-screen .playout-preview");
  const canvas = preview.locator("canvas");
  const text = page.getByLabel("방송 문구 출연자 이름", { exact: true });
  // tsx's serialized callbacks retain function names with this browser helper.
  await page.evaluate("window.__name = (value) => value");
  await expect(preview).toHaveAttribute("data-status", "ready");
  await page.evaluate(() => {
    window.cuePreviewStats = { sizes: 0, waiting: 0, ready: 0 };
    const host = document.querySelector(".cue-graphic-preview-screen");
    if (!host) throw Error("Missing cue preview");
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "data-status") {
          if (
            (record.target as Element).getAttribute("data-status") === "ready"
          )
            window.cuePreviewStats.ready++;
          else window.cuePreviewStats.waiting++;
        } else window.cuePreviewStats.sizes++;
      }
    }).observe(host, {
      subtree: true,
      attributes: true,
      attributeFilter: ["width", "height", "data-status"],
    });
  });
  await page.waitForTimeout(5200);
  const idle = await page.evaluate(() => ({ ...window.cuePreviewStats }));
  assert.deepEqual(idle, { sizes: 0, waiting: 0, ready: 0 });
  check("Read-only polling never blanks or restarts the ready cue preview");

  async function expectedPixels(usage: GraphicUsage) {
    const preview = itemPreview(publication, usage);
    if (preview.status !== "ready") throw Error(preview.reason);
    return page.evaluate(
      async ({ input, token, workspaceId, root }) => {
        const scenePath = `/@fs${root}packages/scene/src/index.ts`;
        const fetcherPath = "/src/services/workspace-assets.ts";
        const { SceneRuntime } = (await import(
          scenePath
        )) as typeof import("../../packages/scene/src/index");
        const { workspaceAssetFetcher } = (await import(
          fetcherPath
        )) as typeof import("../../apps/studio/src/services/workspace-assets");
        const host = document.querySelector<HTMLCanvasElement>(
          ".cue-graphic-preview-screen canvas",
        );
        if (!host) throw Error("Missing preview canvas");
        const output = document.createElement("canvas");
        const runtime = new SceneRuntime(output, () => {}, {
          fetchAsset: workspaceAssetFetcher({
            apiOrigin: location.origin,
            workspaceId,
            accessToken: async () => token,
          }),
        });
        try {
          await runtime.render(
            input,
            {
              width: host.width / devicePixelRatio,
              height: host.height / devicePixelRatio,
              left: 0,
              top: 0,
              dpr: devicePixelRatio,
            },
            undefined,
            { cache: false },
          );
          return output.toDataURL();
        } finally {
          runtime.dispose();
        }
      },
      {
        input: preview.input,
        token,
        workspaceId: publication.workspaceId,
        root: fileURLToPath(new URL("../../", import.meta.url)),
      },
    );
  }
  async function hasPixels(usage: GraphicUsage) {
    await expect(preview).toHaveAttribute("data-status", "ready");
    const expected = await expectedPixels(usage);
    await expect
      .poll(
        async () =>
          (await canvas.evaluate((c) =>
            (c as HTMLCanvasElement).toDataURL(),
          )) === expected,
      )
      .toBe(true);
  }
  await text.fill("");
  await text.pressSequentially("기자 수정 문구", { delay: 35 });
  await expect(text).toHaveValue("기자 수정 문구");
  const edited = (value: string): GraphicUsage => ({
    ...first,
    data: {
      ...first.data,
      values: { ...first.data.values, "title-field": value },
    },
  });
  await hasPixels(edited("기자 수정 문구"));
  const typing = await page.evaluate(() => ({ ...window.cuePreviewStats }));
  assert(typing.waiting <= 1, "rapid typing prepares only the last input");
  assert(typing.sizes <= 6, "rapid typing commits only one prepared canvas");
  check(
    "Rapid typing renders the final text once and matches its actual Runtime pixels",
  );

  await text.fill("선택 직전 작성");
  await page.locator('[data-cue-select="second"]').click();
  await expect(text).toHaveValue("");
  await hasPixels(second);
  await page.waitForTimeout(250);
  await hasPixels(second);
  await page.locator('[data-cue-select="first"]').click();
  await expect(text).toHaveValue("선택 직전 작성");
  await hasPixels(edited("선택 직전 작성"));
  await text.fill("기자 수정 문구");
  await hasPixels(edited("기자 수정 문구"));
  check(
    "Selection cancels deferred text without painting the preceding item or losing its draft",
  );
  return { idleMs: 5200, idle, typing };
}
