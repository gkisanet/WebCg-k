import { resolveSceneData } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { AssetStore } from "../../packages/scene/src/assets";
import { mediaFixture } from "./fixtures/media";

function setup() {
  const { input, node } = mediaFixture();
  node.source = { type: "asset", asset: { id: "hd", revision: 1 } };
  const decoded: {
    width: number;
    height: number;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  const decode = vi.fn(async () => {
    const bitmap = { width: 1920, height: 1080, close: vi.fn() };
    decoded.push(bitmap);
    return bitmap;
  });
  const fetcher = vi.fn(async () => new Response("image bytes"));
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("createImageBitmap", decode);
  const store = new AssetStore();
  return {
    input,
    node,
    store,
    decoded,
    decode,
    fetcher,
    prepare: () => {
      store.invalidate();
      return store.prepare(input, resolveSceneData(input));
    },
  };
}
afterEach(() => vi.unstubAllGlobals());

it("shares active bitmaps, evicts unused revisions, and closes retained images once on dispose", async () => {
  const { input, node, store, decoded, fetcher, prepare } = setup();
  input.document.elements.push({ ...node, id: "second-use" });
  const first = await prepare();
  expect(first.bitmapPixels).toBe(1920 * 1080);
  expect(first.images.size).toBe(2);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await prepare();
  expect(fetcher).toHaveBeenCalledTimes(1);
  node.crop.x = 0; // Geometry changes reuse checked file, without closing a live bitmap.
  await prepare();
  expect(decoded[0]?.close).not.toHaveBeenCalled();
  input.document.elements = [node];
  node.source = { type: "asset", asset: { id: "uhd", revision: 1 } };
  await prepare();
  expect(decoded[0]?.close).toHaveBeenCalledTimes(1);
  expect(decoded[1]?.close).not.toHaveBeenCalled();
  store.dispose();
  store.dispose();
  for (const bitmap of decoded) expect(bitmap.close).toHaveBeenCalledTimes(1);
});

it("closes a superseded decode even when it finishes after the latest preparation", async () => {
  const { input, node, store, decoded, decode, prepare } = setup();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const late = { width: 1920, height: 1080, close: vi.fn() };
  decode.mockImplementationOnce(async () => {
    await gate;
    return late;
  });
  const stale = prepare();
  const rejected = expect(stale).rejects.toThrow("image_decode_failed");
  await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
  node.source = { type: "asset", asset: { id: "uhd", revision: 1 } };
  input.data.revision++;
  const current = await prepare();
  release();
  await rejected;
  expect(late.close).toHaveBeenCalledTimes(1);
  expect(current.bitmapPixels).toBe(1920 * 1080);
  expect(decoded[0]?.close).not.toHaveBeenCalled();
  store.dispose();
});

it("dispose aborts pending fetch and releases a decode that could not be canceled", async () => {
  const { store, decode, prepare } = setup();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bitmap = { width: 1920, height: 1080, close: vi.fn() };
  decode.mockImplementationOnce(async () => {
    await gate;
    return bitmap;
  });
  const pending = prepare();
  const rejected = expect(pending).rejects.toThrow("image_decode_failed");
  await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
  store.dispose();
  release();
  await rejected;
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

it("failed decode budgets close all active resources and allow the same file to retry", async () => {
  const { store, decode, decoded, prepare } = setup();
  const oversized = { width: 5000, height: 5000, close: vi.fn() };
  decode.mockResolvedValueOnce(oversized);
  await expect(prepare()).rejects.toThrow("image_budget_exceeded");
  expect(oversized.close).toHaveBeenCalledTimes(1);
  const ready = await prepare();
  expect(ready.bitmapPixels).toBe(1920 * 1080);
  expect(decoded[0]?.close).not.toHaveBeenCalled();
  store.dispose();
});

it("direct assets enforce aggregate decoded pixels and release successful siblings after failure", async () => {
  const { input, node, store, decode, prepare } = setup();
  input.document.elements = [];
  const bitmaps: {
    width: number;
    height: number;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  for (let i = 0; i < 3; i++) {
    input.document.assets.push({
      id: `image-${i}`,
      revision: 1,
      url: `/image-${i}`,
    });
    input.document.elements.push({
      ...node,
      id: `node-${i}`,
      source: { type: "asset", asset: { id: `image-${i}`, revision: 1 } },
    });
    const bitmap = { width: 4096, height: 4096, close: vi.fn() };
    bitmaps.push(bitmap);
    decode.mockResolvedValueOnce(bitmap);
  }
  await expect(prepare()).rejects.toThrow("image_budget_exceeded");
  for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledTimes(1);
  store.dispose();
  for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledTimes(1);
});

it("shares content/mask files while keeping usage receipts and rejects hidden mask failures", async () => {
  const { input, node, store, prepare, fetcher } = setup();
  node.mask = {
    type: "alpha-image",
    x: 10,
    y: 20,
    width: 100,
    height: 100,
    source: node.source,
  };
  const ready = await prepare();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(ready.images.get(node.id)?.receipt.usage).toBe("content");
  expect(ready.masks.get(node.id)?.receipt).toMatchObject({
    usage: "mask",
    sourceRect: { x: 0, y: 0, width: 1920, height: 1080 },
    destinationRect: { x: 10, y: 20, width: 100, height: 100 },
  });
  expect(ready.bitmapPixels).toBe(1920 * 1080);
  node.mask.source = { type: "asset", asset: { id: "uhd", revision: 1 } };
  node.opacity = 0;
  input.document.revision++;
  fetcher.mockResolvedValueOnce(new Response("missing", { status: 404 }));
  await expect(prepare()).rejects.toThrow("mask.source");
  store.dispose();
});
