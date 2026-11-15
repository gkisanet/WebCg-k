import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { isHtmlPlayoutInput, playoutRenderInputKey } from "@webcg/contracts";
import { htmlTransitionFixture } from "../fixtures/html-transitions";

test("composite shares font bytes and retains fonts on HTML data updates", async ({
  page,
}) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const bytes = await readFile(
    `${root}apps/studio/public/fonts/SUIT-Regular.woff2`,
  );
  const sha = createHash("sha256").update(bytes).digest("hex");
  const f = htmlTransitionFixture({
    in: { kind: "cut" },
    out: { kind: "cut" },
  });
  const font = {
    id: "shared",
    revision: 1,
    url: "/shared.woff2",
    weight: 400,
    style: "normal" as const,
  };
  const layer = f.snapshot.layers[0];
  if (!layer || !isHtmlPlayoutInput(layer.input))
    throw Error("HTML fixture missing");
  layer.input.document.fonts = [
    {
      family: `WebCGAsset-${sha}-400-normal`,
      font,
      sha256: sha,
      byteLength: bytes.length,
    },
  ];
  layer.input.document.defaultFont = layer.input.document.fonts[0]?.family;
  layer.inputKey = playoutRenderInputKey(layer.input);
  const other = structuredClone(layer);
  other.blockId = "another-html";
  other.block.id = other.blockId;
  other.block.usage.id = other.blockId;
  other.block.trackId = "another-track";
  f.snapshot.layers.push(other);
  f.snapshot.paintOrder.push(other.blockId);
  f.snapshot.assets = [
    {
      kind: "font",
      id: font.id,
      revision: 1,
      descriptor: font,
      sha256: sha,
      byteLength: bytes.length,
    },
  ];
  let downloads = 0;
  await page.route("**/shared.woff2", async (route) => {
    downloads++;
    await route.fulfill({ contentType: "font/woff2", body: bytes });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/__pool_fixture__", (route) =>
    route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" }),
  );
  await page.goto("/__pool_fixture__");
  const result = await page.evaluate(
    async ({ root, snapshot }) => {
      const { SessionCompositeOutput } = (await import(
        `/@fs${root}packages/scene/src/playout/SessionCompositeOutput.ts`
      )) as typeof import("../../../packages/scene/src/playout/SessionCompositeOutput");
      const c = (await import(
        `/@fs${root}packages/contracts/src/index.ts`
      )) as typeof import("@webcg/contracts");
      const canvas = document.querySelector("canvas");
      if (!canvas) throw Error("canvas missing");
      const host = new SessionCompositeOutput(canvas, {
        profile: "hd",
        fetchAsset: (url: string, init: RequestInit) => fetch(url, init),
      });
      const action = {
        kind: "position" as const,
        preparationId: "fixture",
        digest: "a".repeat(64),
      };
      const send = async () => {
        const parsed = c.playoutOutputSnapshotSchema.safeParse(snapshot);
        if (!parsed.success) throw Error(JSON.stringify(parsed.error.issues));
        const digest = [
          ...new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(c.playoutOutputSnapshotKey(snapshot)),
            ),
          ),
        ]
          .map((n) => n.toString(16).padStart(2, "0"))
          .join("");
        const prepared = await host.prepare(snapshot, digest, action);
        if (prepared.status !== "ready") throw Error(JSON.stringify(prepared));
        const committed = await host.commit(digest);
        if (committed.status !== "committed")
          throw Error(JSON.stringify(committed));
      };
      try {
        await send();
        const frames = [...document.querySelectorAll("iframe")];
        const first = snapshot.layers[0];
        if (!first || !c.isHtmlPlayoutInput(first.input))
          throw Error("HTML missing");
        first.input.data.headline = "문구만 변경";
        if (!("kind" in first.block.usage) || first.block.usage.kind !== "html")
          throw Error("HTML usage missing");
        first.block.usage.htmlInputs.headline = "문구만 변경";
        first.inputKey = c.playoutRenderInputKey(first.input);
        await send();
        return {
          frames: frames.length,
          retained: frames.every(
            (frame, i) => frame === document.querySelectorAll("iframe")[i],
          ),
        };
      } finally {
        host.dispose();
      }
    },
    { root, snapshot: f.snapshot },
  );
  expect(result).toEqual({ frames: 2, retained: true });
  expect(downloads).toBe(1);
  expect(errors).toEqual([]);
});
