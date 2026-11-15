/** Actual browser output-host acceptance without API/auth simulation. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  compileStaticEditor,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  nativeMotionPlayoutInputSchema,
  nextPlayoutOutputSnapshot,
  outPlayoutOutputSnapshot,
  parsePlayoutOutputPreparation,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
  updatePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import { nativeMotionFixture } from "./fixtures/native-motion";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_MOTION_HOST_OUT ?? ".local/v2/s1-motion-execution/host";
await mkdir(out, { recursive: true });
const digest = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
function image(width: number, green = false) {
  const png = new PNG({ width, height: width / 2 });
  for (let i = 0; i < png.data.length; i += 4)
    png.data.set(green ? [30, 180, 60, 255] : [20, 120, 180, 255], i);
  return PNG.sync.write(png);
}
const browser = await chromium.launch();
const results: unknown[] = [];
try {
  for (const profile of ["hd", "uhd"] as const) {
    const f = nativeMotionFixture(profile === "hd" ? 1920 : 3840);
    let scene = f.request.publication.definition.base;
    const small = scene.assets[0];
    const photo = scene.elements.find((n) => n.id === "photo");
    assert(small && photo?.type === "image");
    const large = { ...small, id: "large-photo", url: "/large-photo.png" };
    scene.assets.push(large);
    scene.assetFamilies = [
      {
        id: "family",
        revision: 1,
        compositionId: "same-photo",
        canonicalWidth: 1024,
        canonicalHeight: 512,
        variants: [
          { asset: small, width: 256 },
          { asset: large, width: 1024 },
        ].map(({ asset, width }) => ({
          id: `size-${width}`,
          asset: { id: asset.id, revision: asset.revision },
          pixelWidth: width,
          pixelHeight: width / 2,
          sha256: digest(image(width)),
          compositionId: "same-photo",
          orientation: "normalized" as const,
        })),
      },
    ];
    photo.source = { type: "family", family: { id: "family", revision: 1 } };
    const source = f.request.publication.definition.editorSource;
    assert(source);
    const sourcePhoto = source.document.elements.find((n) => n.id === "photo");
    assert(sourcePhoto?.type === "image");
    sourcePhoto.imageFamily = {
      id: "family",
      revision: 1,
      previewSource: sourcePhoto.source,
    };
    const green = { ...large, id: "green-photo", url: "/green-photo.png" };
    scene.assets.push(green);
    const blueFamily = scene.assetFamilies[0];
    const largeVariant = blueFamily?.variants[1];
    assert(blueFamily && largeVariant);
    scene.assetFamilies.push({
      ...blueFamily,
      id: "green-family",
      variants: [
        {
          ...largeVariant,
          id: "green-size",
          asset: { id: green.id, revision: green.revision },
          sha256: digest(image(1024, true)),
        },
      ],
    });
    sourcePhoto.fieldId = "photo-field";
    source.document.fields = [
      {
        id: "photo-field",
        label: "사진",
        type: "image",
        default: { type: "family", family: { id: "family", revision: 1 } },
      },
    ];
    source.assetFamilies = scene.assetFamilies;
    scene = compileStaticEditor(source, scene);
    f.request.publication.definition.base = scene;
    f.request.publication.form = [
      { fieldId: "photo-field", help: "", semanticId: null },
    ];
    const sequence = createPlayoutSequence(
      [f.request.usage],
      playoutLayoutSchema.parse({}),
      (() => {
        let n = 0;
        return () => `photo-${++n}`;
      })(),
    );
    const project = structuredClone(nativeMotionSessionFixture().project);
    project.workspaceId = f.request.publication.workspaceId;
    project.source = {
      ...project.source,
      cuesheetId: f.request.usage.cuesheetId,
      items: [f.request.usage],
    };
    project.sequences = [sequence];
    const block = sequence.blocks[0];
    assert(block);
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: 1,
        sequenceId: sequence.id,
        blockId: block.id,
        profile,
      },
      {
        publications: [f.request.publication],
        dataAssets: { ...f.request.dataAssets, schemaVersion: 1 },
      },
    );
    const assets = scene.assets.map((descriptor) => {
      const bytes = image(
        descriptor.id === small.id ? 256 : 1024,
        descriptor.id === green.id,
      );
      return {
        kind: "image" as const,
        id: descriptor.id,
        revision: descriptor.revision,
        descriptor,
        sha256: digest(bytes),
        byteLength: bytes.length,
      };
    });
    const payload = { candidate, assets };
    const preparation = parsePlayoutOutputPreparation({
      ...payload,
      id: "photo-prep",
      status: "candidate",
      createdAt: "2026-10-09T00:00:00.000Z",
      digest: digest(playoutOutputPreparationPayload(payload)),
    });
    const blank = createPlayoutOutputSnapshot({
      workspaceId: project.workspaceId,
      projectId: project.id,
      profile,
    });
    const snapshot = takePlayoutOutputSnapshot(blank, preparation);
    assert(
      nativeMotionPlayoutInputSchema.safeParse(snapshot.layers[0]?.input)
        .success,
    );
    if ("kind" in block.usage) throw Error("native block missing");
    block.revision++;
    block.usage.revision++;
    block.usage.data.revision++;
    block.usage.data.values["photo-field"] = {
      type: "family",
      family: { id: "green-family", revision: 1 },
    };
    project.revision++;
    sequence.revision++;
    const updatedCandidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: block.id,
        profile,
      },
      {
        publications: [f.request.publication],
        dataAssets: { ...f.request.dataAssets, schemaVersion: 1 },
      },
    );
    const updatePayload = { candidate: updatedCandidate, assets };
    const updatePreparation = parsePlayoutOutputPreparation({
      ...preparation,
      ...updatePayload,
      id: "photo-update",
      digest: digest(playoutOutputPreparationPayload(updatePayload)),
    });
    const updatedSnapshot = updatePlayoutOutputSnapshot(
      snapshot,
      updatePreparation,
    );
    const page = await browser.newPage();
    await page.routeWebSocket(/.*/, (socket) => socket.close());
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript("globalThis.__name = value => value");
    await page.goto("http://127.0.0.1:4179/?mode=development");
    const result = await page.evaluate(
      async ({
        snapshot,
        updatedSnapshot,
        updatedDigest,
        goodBytes,
        moduleUrl,
        profile,
        digest,
      }) => {
        const { SessionCompositeOutput } = (await import(
          moduleUrl
        )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
        const {
          playoutOutputSnapshotKey,
          playoutRenderInputKey,
          nativeMotionPlayoutInputSchema,
        } = (await import(
          "/@fs/" +
            moduleUrl.split("/@fs/")[1]?.split("/apps/")[0] +
            "/packages/contracts/src/index.ts"
        )) as typeof import("@webcg/contracts");
        const hash = async (value: string | Uint8Array) =>
          Array.from(
            new Uint8Array(
              await crypto.subtle.digest(
                "SHA-256",
                typeof value === "string"
                  ? new TextEncoder().encode(value)
                  : (value as BufferSource),
              ),
            ),
            (n) => n.toString(16).padStart(2, "0"),
          ).join("");
        const canvas = document.createElement("canvas");
        document.body.append(canvas);
        const requested: string[] = [];
        let mode = "good",
          release: (() => void) | undefined;
        const host = new SessionCompositeOutput(canvas, {
          profile,
          fetchAsset: async (url, init) => {
            requested.push(url);
            if (mode === "late")
              await new Promise<void>((resolve) => {
                release = resolve;
              });
            if (init.signal?.aborted) throw Error("cancelled");
            const bytes = mode === "bad" ? [1, 2, 3] : goodBytes[url];
            if (!bytes) throw Error("fixture image URL missing");
            return new Response(new Uint8Array(bytes), {
              headers: { "content-type": "image/png" },
            });
          },
        });
        const action = {
          kind: "take" as const,
          targetBlockId: snapshot.layers[0]?.blockId ?? "",
          preparationId: "photo-prep",
          digest: snapshot.layers[0]?.preparationDigest ?? "",
        };
        const sample = () => host.motionSamples()[0];
        const pixel = () => {
          const c = document.querySelector<HTMLCanvasElement>(
            `[data-output-layer="${action.targetBlockId}"] canvas`,
          );
          if (!c) throw Error("motion canvas missing");
          const scale = profile === "uhd" ? 2 : 1;
          return Array.from(
            c.getContext("2d")?.getImageData(110 * scale, 110 * scale, 1, 1)
              .data ?? [],
          );
        };
        try {
          const ready = await host.prepare(snapshot, digest, action);
          if (ready.status !== "ready") throw Error(JSON.stringify(ready));
          if (sample()) throw Error("hidden preparation started motion");
          const committed = await host.commit(digest);
          if (committed.status !== "committed")
            throw Error(JSON.stringify(committed));
          const first = pixel();
          await new Promise((resolve) => setTimeout(resolve, 600));
          const during = sample();
          if (!during?.playing || during.timeMs < 300)
            throw Error("real RAF did not advance");
          if (
            requested.length !== 1 ||
            !requested[0]?.endsWith("large-photo.png")
          )
            throw Error(JSON.stringify(requested));
          const updateReady = await host.prepare(
            updatedSnapshot,
            updatedDigest,
            {
              kind: "update",
              targetBlockId: action.targetBlockId,
              preparationId: "photo-update",
              digest: updatedSnapshot.layers[0]?.preparationDigest ?? "",
            },
          );
          if (updateReady.status !== "ready")
            throw Error(JSON.stringify(updateReady));
          const updateCommitted = await host.commit(updatedDigest);
          const updatedSample = sample();
          if (
            updateCommitted.status !== "committed" ||
            !updatedSample ||
            updatedSample.step !== during.step ||
            updatedSample.timeMs < during.timeMs
          )
            throw Error("UPDATE rewound motion");
          const after = pixel();
          // A new private plane verifies bytes again. Corruption cannot replace active output.
          mode = "bad";
          const corrupt = await host.prepare(snapshot, digest, action);
          if (
            corrupt.status !== "failed" ||
            host.getState().output.digest !== updatedDigest
          )
            throw Error("corrupt candidate changed output");
          const retained = pixel();
          const oversized = structuredClone(snapshot);
          const template = oversized.layers[0];
          if (!template) throw Error("layer missing");
          oversized.layers = Array.from({ length: 16 }, (_, index) => {
            const layer = structuredClone(template);
            const id = `budget-${index}`;
            layer.blockId = layer.block.id = layer.block.usage.id = id;
            layer.block.trackId = `track-${index}`;
            if ("kind" in layer.block.usage)
              throw Error("native block missing");
            layer.block.usage.instance.id = `instance-${index}`;
            const input = nativeMotionPlayoutInputSchema.parse(layer.input);
            input.usage.id = id;
            input.usage.instance.id = layer.block.usage.instance.id;
            layer.input = input;
            layer.inputKey = playoutRenderInputKey(input);
            return layer;
          });
          oversized.paintOrder = oversized.layers.map((l) => l.blockId);
          const budget = await host.prepare(
            oversized,
            await hash(playoutOutputSnapshotKey(oversized)),
            action,
          );
          if (
            budget.status !== "failed" ||
            budget.reason !== "output_render_budget_exceeded" ||
            host.getState().output.digest !== updatedDigest
          )
            throw Error("output budget did not preserve active plane");
          // Even hash-valid bytes must decode before commit.
          const badDecode = structuredClone(snapshot);
          for (const a of badDecode.assets) {
            a.sha256 = await hash(new Uint8Array([1, 2, 3]));
            a.byteLength = 3;
          }
          for (const layer of badDecode.layers) {
            const input = nativeMotionPlayoutInputSchema.parse(layer.input);
            for (const family of input.document.assetFamilies)
              for (const variant of family.variants)
                variant.sha256 =
                  badDecode.assets.find((a) => a.id === variant.asset.id)
                    ?.sha256 ?? "";
            layer.input = input;
            layer.inputKey = playoutRenderInputKey(input);
          }
          const decode = await host.prepare(
            badDecode,
            await hash(playoutOutputSnapshotKey(badDecode)),
            action,
          );
          if (
            decode.status !== "failed" ||
            host.getState().output.digest !== updatedDigest
          )
            throw Error("decode failure changed output");
          mode = "late";
          const late = host.prepare(snapshot, digest, action);
          while (!release)
            await new Promise((resolve) => setTimeout(resolve, 10));
          host.cut();
          release();
          const superseded = await late;
          await new Promise((resolve) => setTimeout(resolve, 50));
          if (
            superseded.status !== "superseded" ||
            sample() ||
            document.querySelector("[data-output-layer]")
          )
            throw Error("late prepare escaped CUT");
          // Restore exact frozen input at the confirmed pose with no downtime inference.
          mode = "good";
          const restored = await host.prepare(snapshot, digest, undefined, [
            {
              blockId: action.targetBlockId,
              step: "intro",
              timeMs: 500,
              playing: false,
            },
          ]);
          if (restored.status !== "ready")
            throw Error(JSON.stringify(restored));
          await host.commit(digest);
          const restoredSample = sample();
          await new Promise((resolve) => setTimeout(resolve, 80));
          if (sample()?.timeMs !== 500 || sample()?.playing)
            throw Error("restore restarted clock");
          return {
            profile,
            first,
            after,
            retained,
            requested: requested.length,
            during,
            updatedSample,
            corrupt,
            budget,
            decode,
            superseded,
            restoredSample,
            restorePixel: pixel(),
          };
        } finally {
          host.dispose();
          canvas.remove();
        }
      },
      {
        snapshot,
        updatedSnapshot,
        updatedDigest: digest(playoutOutputSnapshotKey(updatedSnapshot)),
        goodBytes: Object.fromEntries(
          scene.assets.map((a) => [
            a.url,
            [...image(a.id === small.id ? 256 : 1024, a.id === green.id)],
          ]),
        ),
        moduleUrl: `/@fs/${process.cwd()}/apps/renderer/src/SessionCompositeOutput.ts`,
        profile,
        digest: digest(playoutOutputSnapshotKey(snapshot)),
      },
    );
    for (const value of [result.first, result.restorePixel])
      assert.deepEqual(value, [20, 120, 180, 255]);
    for (const value of [result.after, result.retained])
      assert.deepEqual(value, [30, 180, 60, 255]);
    assert.deepEqual(errors, []);
    results.push({ ...result, errors });
    console.log(
      `${profile}: peak photo, real RAF, verified bytes/decode failure retention, late prepare CUT, fixed pose restore passed`,
    );
    await page.close();
  }
  const forest = nativeMotionSessionFixture();
  const blank = createPlayoutOutputSnapshot({
    workspaceId: forest.project.workspaceId,
    projectId: forest.project.id,
    profile: "hd",
  });
  const other = takePlayoutOutputSnapshot(blank, forest.prepare("other"));
  const withMotion = takePlayoutOutputSnapshot(other, forest.prepare());
  const held = nextPlayoutOutputSnapshot(
    withMotion,
    forest.block().id,
    "intro",
  );
  const ended = outPlayoutOutputSnapshot(held, forest.block().id);
  const page = await browser.newPage();
  await page.routeWebSocket(/.*/, (socket) => socket.close());
  await page.addInitScript("globalThis.__name = value => value");
  await page.goto("http://127.0.0.1:4179/?mode=development");
  const mixed = await page.evaluate(
    async ({ other, withMotion, held, ended, blockId, moduleUrl }) => {
      const { SessionCompositeOutput } = (await import(
        moduleUrl
      )) as typeof import("../../apps/renderer/src/SessionCompositeOutput");
      const { playoutOutputSnapshotKey } = (await import(
        "/@fs/" +
          moduleUrl.split("/@fs/")[1]?.split("/apps/")[0] +
          "/packages/contracts/src/index.ts"
      )) as typeof import("@webcg/contracts");
      const hash = async (snapshot: typeof other) =>
        Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(playoutOutputSnapshotKey(snapshot)),
            ),
          ),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const host = new SessionCompositeOutput(canvas, {
        profile: "hd",
        fetchAsset: async () => {
          throw Error("asset-free forest must not fetch");
        },
      });
      const run = async (
        snapshot: typeof other,
        action: import("@webcg/contracts").PlayoutExecute["command"],
      ) => {
        const digest = await hash(snapshot);
        const ready = await host.prepare(snapshot, digest, action);
        if (ready.status !== "ready") throw Error(JSON.stringify(ready));
        const committed = await host.commit(digest);
        if (committed.status !== "committed")
          throw Error(JSON.stringify(committed));
      };
      try {
        await run(other, {
          kind: "take",
          targetBlockId: other.layers[0]?.blockId ?? "",
          preparationId: "fixture",
          digest: "a".repeat(64),
        });
        await run(withMotion, {
          kind: "take",
          targetBlockId: blockId,
          preparationId: "fixture",
          digest: "a".repeat(64),
        });
        const staticNodes = new Map(
          withMotion.layers
            .filter((l) => l.blockId !== blockId)
            .map((l) => [
              l.blockId,
              document.querySelector(
                `[data-output-layer="${l.blockId}"] canvas`,
              ),
            ]),
        );
        await new Promise((resolve) => setTimeout(resolve, 400));
        await run(held, { kind: "next", blockId, expectedStep: "intro" });
        for (const [id, node] of staticNodes)
          if (
            !node ||
            document.querySelector(`[data-output-layer="${id}"] canvas`) !==
              node
          )
            throw Error("NEXT replaced preserved static plane");
        await run(ended, { kind: "out", blockId });
        for (const [id, node] of staticNodes)
          if (
            document.querySelector(`[data-output-layer="${id}"] canvas`) !==
            node
          )
            throw Error("OUT replaced preserved static plane");
        if (
          host.motionSamples().length ||
          document.querySelector(`[data-output-layer="${blockId}"]`)
        )
          throw Error("motion OUT retained plane");
        return {
          staticPlanesRetained: staticNodes.size,
          initialLayers: withMotion.layers.length,
          remainingLayers: ended.layers.length,
        };
      } finally {
        host.dispose();
        canvas.remove();
      }
    },
    {
      other,
      withMotion,
      held,
      ended,
      blockId: forest.block().id,
      moduleUrl: `/@fs/${process.cwd()}/apps/renderer/src/SessionCompositeOutput.ts`,
    },
  );
  assert.equal(mixed.staticPlanesRetained, 2);
  results.push(mixed);
  await page.close();
  console.log(
    "hd mixed forest: TAKE/NEXT/OUT preserve actual parent and independent static planes",
  );
  await writeFile(`${out}/acceptance.json`, JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
