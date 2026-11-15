import { createHash } from "node:crypto";
import { THUMBNAIL_METHOD } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import {
  acquireThumbnail,
  thumbnailScope,
} from "../../apps/studio/src/services/thumbnail-cache";

afterEach(() => vi.useRealTimers());

function fixture() {
  const listeners = new Set<() => void>();
  let grants = ["draft.read", "asset.use"],
    current = {
      phase: "ready",
      ownerId: "owner",
      access: { workspaces: [{ id: "workspace", capabilities: grants }] },
    };
  let mediaRequests = 0,
    accessRefreshes = 0;
  const bytes = Buffer.from("verified-thumbnail-fixture");
  const metadata = {
    schemaVersion: 1,
    workspaceId: "workspace",
    kind: "native",
    id: "graphic",
    revision: 1,
    key: "a".repeat(64),
    method: THUMBNAIL_METHOD,
    width: 384,
    height: 216,
    durationMs: 0,
    poster: {
      mimeType: "image/png",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.length,
    },
    motion: null,
  };
  let readMetadata = async () => metadata;
  const api = {
    owner: "owner",
    workspace: "workspace",
    allowed: (cap = "draft.read") => grants.includes(cap),
    session: {
      snapshot: () => current,
      subscribe: (callback: () => void) => {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      refreshAccess: async () => {
        accessRefreshes++;
      },
    },
    request: async (path: string) => {
      if (path.includes("/poster?")) {
        mediaRequests++;
        return new Blob([bytes], { type: "image/png" });
      }
      return readMetadata();
    },
  } as unknown as GraphicApi;
  const update = (capabilities: string[]) => {
    grants = capabilities;
    current = {
      ...current,
      access: { workspaces: [{ id: "workspace", capabilities }] },
    };
    listeners.forEach((callback) => {
      callback();
    });
  };
  return {
    api,
    update,
    metadata,
    mediaRequests: () => mediaRequests,
    accessRefreshes: () => accessRefreshes,
    delay: (read: typeof readMetadata) => {
      readMetadata = read;
    },
  };
}
it("verified same-owner authority/token refresh retains the existing media and generation", async () => {
  const value = fixture(),
    scope = thumbnailScope(value.api);
  const first = acquireThumbnail(value.api, "native", "graphic", 1);
  const captured = await first.task;
  first.release();
  value.update(["asset.use", "draft.read"]);
  expect(thumbnailScope(value.api)).toBe(scope);
  const second = acquireThumbnail(value.api, "native", "graphic", 1);
  expect((await second.task).poster).toBe(captured.poster);
  expect(value.mediaRequests()).toBe(1);
  second.release();
  value.update([]);
});
it("a denied first download clears already cached account media and refreshes server access", async () => {
  const value = fixture();
  const first = acquireThumbnail(value.api, "native", "graphic", 1);
  const captured = await first.task;
  first.release();
  expect((await fetch(captured.poster)).status).toBe(200);
  value.delay(async () => {
    throw new RequestError(403, "forbidden");
  });
  const denied = acquireThumbnail(value.api, "native", "other", 1);
  await expect(denied.task).rejects.toBeInstanceOf(RequestError);
  expect(value.accessRefreshes()).toBe(1);
  await expect(fetch(captured.poster)).rejects.toBeDefined();
  denied.release();
  value.update([]);
});
it("revocation and restored identical grants use a new generation and reject a late prior receipt", async () => {
  const value = fixture(),
    firstScope = thumbnailScope(value.api);
  let finish: (result: typeof value.metadata) => void = () => {};
  value.delay(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = acquireThumbnail(value.api, "native", "graphic", 1);
  const rejected = expect(old.task).rejects.toBeDefined();
  value.update(["draft.read"]);
  value.update(["draft.read", "asset.use"]);
  expect(thumbnailScope(value.api)).not.toBe(firstScope);
  value.delay(async () => value.metadata);
  const replacement = acquireThumbnail(value.api, "native", "graphic", 1);
  expect((await replacement.task).metadata.key).toBe(value.metadata.key);
  finish(value.metadata);
  await rejected;
  expect(value.mediaRequests()).toBe(1);
  old.release();
  replacement.release();
  value.update([]);
});
it("shares busy retries across cards and downloads verified media once", async () => {
  vi.useFakeTimers();
  const value = fixture();
  let attempts = 0;
  value.delay(async () => {
    if (attempts++ < 2) throw new RequestError(503, "thumbnail_busy");
    return value.metadata;
  });
  const first = acquireThumbnail(value.api, "native", "graphic", 1);
  const second = acquireThumbnail(value.api, "native", "graphic", 1);
  expect(second.task).toBe(first.task);
  await vi.advanceTimersByTimeAsync(750);
  expect((await first.task).metadata.key).toBe(value.metadata.key);
  expect(attempts).toBe(3);
  expect(value.mediaRequests()).toBe(1);
  first.release();
  second.release();
  value.update([]);
});
it("cancels a queued busy retry when its last card leaves", async () => {
  vi.useFakeTimers();
  const value = fixture();
  let attempts = 0;
  value.delay(async () => {
    attempts++;
    throw new RequestError(503, "thumbnail_busy");
  });
  const card = acquireThumbnail(value.api, "native", "graphic", 1);
  const rejected = expect(card.task).rejects.toBeDefined();
  await vi.advanceTimersByTimeAsync(0);
  card.release();
  await rejected;
  await vi.advanceTimersByTimeAsync(20000);
  expect(attempts).toBe(1);
  expect(value.mediaRequests()).toBe(0);
  value.update([]);
});
it("bounds busy retries and preserves a manual retry after persistent overload", async () => {
  vi.useFakeTimers();
  const value = fixture();
  let attempts = 0;
  value.delay(async () => {
    attempts++;
    throw new RequestError(503, "thumbnail_busy");
  });
  const card = acquireThumbnail(value.api, "native", "graphic", 1);
  const rejected = expect(card.task).rejects.toMatchObject({
    status: 503,
    code: "thumbnail_busy",
  });
  await vi.runAllTimersAsync();
  await rejected;
  expect(attempts).toBe(9);
  card.release();
  value.delay(async () => value.metadata);
  const retry = acquireThumbnail(value.api, "native", "graphic", 1);
  expect((await retry.task).metadata.key).toBe(value.metadata.key);
  retry.release();
  value.update([]);
});
