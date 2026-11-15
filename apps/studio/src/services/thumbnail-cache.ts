import {
  canonicalJson,
  type Thumbnail,
  thumbnailSchema,
} from "@webcg/contracts";
import { type GraphicApi, RequestError } from "./api";

export type CachedThumbnail = {
  metadata: Thumbnail;
  poster: string;
  motion: string | null;
};
type Entry = {
  stop: AbortController;
  task: Promise<CachedThumbnail>;
  value: CachedThumbnail | null;
  users: number;
  bytes: number;
};
export type ThumbnailScope = { context: string };
type Cache = {
  auth: ThumbnailScope;
  entries: Map<string, Entry>;
  bytes: number;
  unsubscribe?: () => void;
};
const caches = new WeakMap<GraphicApi, Cache>();
const scopeContext = (api: GraphicApi) => {
  const state = api.session.snapshot();
  return canonicalJson({
    phase: state.phase,
    owner: state.ownerId,
    workspace: api.workspace,
    grants: [
      ...(state.access?.workspaces.find((w) => w.id === api.workspace)
        ?.capabilities ?? []),
    ].sort(),
  });
};
const free = (entry: Entry) => {
  entry.stop.abort();
  if (entry.value) {
    URL.revokeObjectURL(entry.value.poster);
    if (entry.value.motion) URL.revokeObjectURL(entry.value.motion);
  }
};
function handleDenied(api: GraphicApi, error: unknown) {
  if (
    !(error instanceof RequestError) ||
    (error.status !== 403 && error.status !== 401)
  )
    return;
  const cache = caches.get(api);
  cache?.entries.forEach(free);
  cache?.entries.clear();
  if (cache) cache.bytes = 0;
  void api.session.refreshAccess().catch(() => {});
}
/** Busy capture slots are temporary; share a bounded retry with every consumer
 * of this entry and stop immediately when the last consumer or authority leaves. */
async function readThumbnailMetadata(
  api: GraphicApi,
  path: string,
  signal: AbortSignal,
) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return thumbnailSchema.parse(
        await api.request(path, { signal }, undefined, 60000),
      );
    } catch (error) {
      if (
        !(error instanceof RequestError) ||
        error.status !== 503 ||
        error.code !== "thumbnail_busy" ||
        attempt >= 8
      )
        throw error;
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
          reject(signal.reason);
        };
        const timer = setTimeout(
          () => {
            signal.removeEventListener("abort", cancel);
            resolve();
          },
          Math.min(2000, 250 * 2 ** attempt),
        );
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
      });
    }
  }
}
// A session subscription must not keep abandoned workspace API instances and their blobs alive.
const collected = new FinalizationRegistry<Cache>((cache) => {
  cache.unsubscribe?.();
  cache.entries.forEach(free);
});
function cacheFor(api: GraphicApi) {
  let cache = caches.get(api);
  if (!cache) {
    cache = {
      auth: { context: scopeContext(api) },
      entries: new Map(),
      bytes: 0,
    };
    caches.set(api, cache);
    const current = cache;
    const reference = new WeakRef(api);
    cache.unsubscribe = api.session.subscribe(() => {
      const source = reference.deref();
      if (!source) return;
      const context = scopeContext(source);
      if (current.auth.context === context) return;
      current.entries.forEach(free);
      current.entries.clear();
      current.bytes = 0;
      current.auth = { context };
    });
    collected.register(api, cache);
  }
  return cache;
}
/** Verified token refresh preserves media; access changes create a new generation, even after recovery. */
export const thumbnailScope = (api: GraphicApi) => cacheFor(api).auth;
/** Only the current account/workspace context retains URLs; in-flight users share one request. */
export function acquireThumbnail(
  api: GraphicApi,
  kind: "native" | "html",
  id: string,
  revision: number,
) {
  const cache = cacheFor(api),
    auth = cache.auth;
  const key = JSON.stringify([kind, id, revision, 384, 216]);
  let entry = cache.entries.get(key);
  if (entry) {
    cache.entries.delete(key);
    cache.entries.set(key, entry);
    if (entry.value && entry.users === 0) {
      const current = entry,
        value = entry.value;
      entry.task = verifyThumbnail(api, value, current.stop.signal)
        .then(() => value)
        .catch((error: unknown) => {
          if (cache.entries.get(key) === current) {
            free(current);
            cache.bytes -= current.bytes;
            cache.entries.delete(key);
          }
          throw error;
        });
    }
  }
  if (!entry) {
    const stop = new AbortController();
    entry = {
      stop,
      users: 0,
      bytes: 0,
      value: null,
      task: Promise.resolve(null as never),
    };
    const current = entry;
    const path = `/thumbnails/${kind}/${encodeURIComponent(id)}/revisions/${revision}`;
    const assertCurrent = () => {
      stop.signal.throwIfAborted();
      if (
        cache.auth !== auth ||
        !api.allowed("asset.use") ||
        cache.entries.get(key) !== current
      )
        throw new Error("thumbnail_context_changed");
    };
    entry.task = (async () => {
      const metadata = await readThumbnailMetadata(api, path, stop.signal);
      assertCurrent();
      if (
        metadata.workspaceId !== api.workspace ||
        metadata.kind !== kind ||
        metadata.id !== id ||
        metadata.revision !== revision ||
        metadata.width !== 384 ||
        metadata.height !== 216
      )
        throw new Error("thumbnail_response_mismatch");
      const media = async (type: "poster" | "motion") => {
        const expected = metadata[type];
        if (!expected) return null;
        const blob = await api.request(
          `${path}/${type}?key=${metadata.key}`,
          { signal: stop.signal },
          (r) => r.blob(),
        );
        assertCurrent();
        const bytes = await blob.arrayBuffer();
        const digest = [
          ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        ]
          .map((v) => v.toString(16).padStart(2, "0"))
          .join("");
        assertCurrent();
        if (
          bytes.byteLength !== expected.byteLength ||
          digest !== expected.sha256 ||
          blob.type !== expected.mimeType
        )
          throw new Error("thumbnail_media_invalid");
        return blob;
      };
      const poster = await media("poster"),
        motion = await media("motion");
      assertCurrent();
      if (!poster) throw new Error("thumbnail_poster_missing");
      const value = {
        metadata,
        poster: URL.createObjectURL(poster),
        motion: motion ? URL.createObjectURL(motion) : null,
      };
      current.value = value;
      current.bytes = poster.size + (motion?.size ?? 0);
      cache.bytes += current.bytes;
      for (const [oldKey, old] of cache.entries) {
        if (cache.entries.size <= 40 && cache.bytes <= 32 * 1024 * 1024) break;
        if (old.users || old === current) continue;
        free(old);
        cache.bytes -= old.bytes;
        cache.entries.delete(oldKey);
      }
      return value;
    })().catch((error: unknown) => {
      handleDenied(api, error);
      if (cache.entries.get(key) === current) {
        free(current);
        cache.bytes -= current.bytes;
        cache.entries.delete(key);
      }
      throw error;
    });
    cache.entries.set(key, entry);
  }
  const current = entry;
  current.users++;
  let released = false;
  return {
    task: current.task,
    release() {
      if (released) return;
      released = true;
      if (
        --current.users === 0 &&
        !current.value &&
        cache.entries.get(key) === current
      ) {
        cache.entries.delete(key);
        current.stop.abort();
      }
    },
  };
}

/** A memory cache hit still rechecks current server authority; active cards also poll it. */
export async function verifyThumbnail(
  api: GraphicApi,
  value: CachedThumbnail,
  signal: AbortSignal,
) {
  const auth = thumbnailScope(api),
    expected = value.metadata;
  try {
    const current = await readThumbnailMetadata(
      api,
      `/thumbnails/${expected.kind}/${encodeURIComponent(expected.id)}/revisions/${expected.revision}`,
      signal,
    );
    signal.throwIfAborted();
    if (
      thumbnailScope(api) !== auth ||
      canonicalJson(current) !== canonicalJson(expected)
    )
      throw new Error("thumbnail_context_changed");
  } catch (error) {
    handleDenied(api, error);
    throw error;
  }
}

/** Retry an unused decoder/network result without poisoning another card. */
export function forgetThumbnail(
  api: GraphicApi,
  kind: "native" | "html",
  id: string,
  revision: number,
) {
  const cache = cacheFor(api),
    key = JSON.stringify([kind, id, revision, 384, 216]);
  const entry = cache.entries.get(key);
  if (entry && entry.users === 0) {
    free(entry);
    cache.bytes -= entry.bytes;
    cache.entries.delete(key);
  }
}
