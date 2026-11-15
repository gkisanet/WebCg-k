import { describe, expect, it } from "vitest";
import { MAX_CACHE_PIXELS, NodeCache } from "../../packages/scene/src/cache";
import {
  MAX_RENDER_PIXELS,
  type RenderBuffer,
  type RenderBuffers,
} from "../../packages/scene/src/compositing";

// Policy tests use inert owners; actual Canvas release/pixels are checked in Chromium.
function buffer(pixels: number): RenderBuffer {
  return {
    pixels,
    canvas: { width: pixels, height: 1 },
    context: { isContextLost: () => false },
  } as RenderBuffer;
}
const owner = { detach: () => true } as unknown as RenderBuffers;
describe("bounded node result ownership", () => {
  it("evicts a replaced photo before older effects still used by the current input", () => {
    const cache = new NodeCache();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    const effects = buffer(20),
      oldPhoto = buffer(60),
      newPhoto = buffer(60);
    cache.stage("effects", effects, [], owner);
    cache.stage("old-photo", oldPhoto, [], owner);
    cache.commit();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    cache.get("old-photo");
    cache.stage(
      "new-photo",
      newPhoto,
      [],
      owner,
      new Set(),
      new Set(["effects", "new-photo"]),
    );
    expect(cache.commit()).toMatchObject({
      retainedPixels: 80,
      entries: 2,
      evictions: 1,
    });
    expect(cache.get("effects")).toBeDefined();
    expect(cache.get("old-photo")).toBeUndefined();
    expect(cache.get("new-photo")).toBeDefined();
    expect(oldPhoto.canvas.width).toBe(0);
    cache.clear();
  });
  it("refuses an ancestor without evicting reusable descendants or unrelated effects", () => {
    const cache = new NodeCache();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    const unrelated = buffer(10),
      photo = buffer(60),
      parent = buffer(70);
    cache.stage("unrelated", unrelated, [], owner);
    cache.stage("photo", photo, [], owner);
    cache.commit();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    cache.get("photo");
    cache.stage("parent", parent, [], owner, new Set(["photo"]));
    expect(cache.commit()).toMatchObject({
      retainedPixels: 70,
      entries: 2,
      evictions: 0,
    });
    expect(cache.get("photo")).toBeDefined();
    expect(cache.get("unrelated")).toBeDefined();
    expect(cache.get("parent")).toBeUndefined();
    expect(parent.canvas.width).toBe(70);
    cache.clear();
  });
  it("preflights pending capacity before evicting any committed result", () => {
    const cache = new NodeCache();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    cache.stage("existing", buffer(10), [], owner);
    cache.commit();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    cache.stage("pending-photo", buffer(60), [], owner);
    cache.stage("parent", buffer(70), [], owner);
    expect(cache.commit()).toMatchObject({
      retainedPixels: 70,
      entries: 2,
      evictions: 0,
    });
    expect(cache.get("existing")).toBeDefined();
    cache.clear();
  });
  it("evicts least recently used results while preserving recently read entries", () => {
    const cache = new NodeCache();
    cache.begin(1, true);
    const a = buffer(MAX_CACHE_PIXELS / 2),
      b = buffer(MAX_CACHE_PIXELS / 2),
      c = buffer(MAX_CACHE_PIXELS / 2);
    cache.stage("a", a, [], owner);
    cache.stage("b", b, [], owner);
    cache.commit();
    cache.begin(1, true);
    expect(cache.get("a")).toBeDefined();
    cache.stage("c", c, [], owner);
    cache.commit();
    expect(cache.get("b")).toBeUndefined();
    expect(b.canvas.width).toBe(0);
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("c")).toBeDefined();
    expect(cache.retainedPixels).toBe(MAX_CACHE_PIXELS);
    cache.clear();
    expect([a.canvas.width, c.canvas.width, cache.retainedPixels]).toEqual([
      0, 0, 0,
    ]);
  });
  it("caps entries, discards provisional results on cancellation, and never evicts an active provisional buffer", () => {
    const cache = new NodeCache();
    cache.begin(1, true);
    const owners = Array.from({ length: 40 }, () => buffer(1));
    owners.forEach((entry, i) => {
      cache.stage(String(i), entry, [], owner);
    });
    expect(cache.retainedPixels).toBe(32);
    expect(cache.get("0")).toBeUndefined();
    cache.cancelPending();
    expect(cache.retainedPixels).toBe(0);
    expect(owners.slice(0, 32).every((entry) => entry.canvas.width === 0)).toBe(
      true,
    );
    expect(owners.slice(32).every((entry) => entry.canvas.width === 1)).toBe(
      true,
    );
  });
  it("makes room for the original render plan and refuses oversized entries without taking ownership", () => {
    const cache = new NodeCache();
    cache.begin(1, true);
    const kept = buffer(200);
    cache.stage("old", kept, [], owner);
    cache.commit();
    cache.begin(MAX_RENDER_PIXELS - 100, true);
    expect(kept.canvas.width).toBe(0);
    const tooLarge = buffer(101),
      fits = buffer(100);
    cache.stage("large", tooLarge, [], owner);
    cache.stage("fits", fits, [], owner);
    expect(cache.commit().retainedPixels).toBe(100);
    expect(tooLarge.canvas.width).toBe(101);
    cache.begin(MAX_RENDER_PIXELS, true);
    expect(fits.canvas.width).toBe(0);
    expect(cache.retainedPixels).toBe(0);
    cache.begin(1, false);
    cache.stage("disabled", tooLarge, [], owner);
    expect(cache.commit().entries).toBe(0);
  });
});
