import {
  canonicalJson,
  type PlayoutOutputAsset,
  playoutOutputAssetSchema,
} from "@webcg/contracts";
import type { AssetFetcher } from "@webcg/scene";

const failure = (reason: string) => new Error(`Frozen program asset ${reason}`);

function assertAccess(signal: AbortSignal, isAuthorized: () => boolean) {
  if (signal.aborted)
    throw new DOMException("Frozen program asset fetch aborted", "AbortError");
  if (!isAuthorized()) throw failure("access unavailable");
}

/** A transport that ignores cancellation still cannot publish its late response. */
function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () =>
      reject(
        new DOMException("Frozen program asset fetch aborted", "AbortError"),
      );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    task.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
        else resolve(value);
      },
      () => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
        else reject(failure("fetch failed"));
      },
    );
  });
}

async function verifiedBytes(
  response: Response,
  asset: PlayoutOutputAsset,
  signal: AbortSignal,
  isAuthorized: () => boolean,
): Promise<Uint8Array<ArrayBuffer>> {
  const cancelBody = () => {
    void response.body?.cancel().catch(() => {});
  };
  const contentType = response.headers
    .get("Content-Type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const expectedType = asset.kind === "image" ? "image/png" : "font/woff2";
  const declaredLength = response.headers.get("Content-Length");
  try {
    assertAccess(signal, isAuthorized);
    if (!response.ok || response.redirected) throw failure("fetch failed");
    if (contentType !== expectedType) throw failure("content type mismatch");
    if (
      declaredLength !== null &&
      (!/^[0-9]+$/.test(declaredLength) ||
        Number(declaredLength) !== asset.byteLength)
    )
      throw failure("byte length mismatch");
  } catch (error) {
    cancelBody();
    throw error;
  }
  const reader = response.body?.getReader();
  if (!reader) throw failure("body missing");
  // The manifest schema imposes the existing 68 MiB bound. A single fixed
  // allocation also avoids keeping an unbounded number of streamed chunks.
  const bytes = new Uint8Array(asset.byteLength);
  let count = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      assertAccess(signal, isAuthorized);
      const { done, value } = await abortable(reader.read(), signal);
      assertAccess(signal, isAuthorized);
      if (done) break;
      if (value.byteLength > bytes.byteLength - count)
        throw failure("byte length mismatch");
      bytes.set(value, count);
      count += value.byteLength;
    }
    if (count !== bytes.byteLength) throw failure("byte length mismatch");
    return bytes;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/**
 * Read-only PGM transport. Only an exact frozen manifest URL reaches the
 * workspace-scoped host transport; every returned body is verified anew.
 * The caller must dispose its Runtime/canvas when authority is withdrawn.
 */
export function frozenProgramAssetFetcher(options: {
  manifest: readonly PlayoutOutputAsset[];
  fetchAsset: AssetFetcher;
  isAuthorized: () => boolean;
}): AssetFetcher {
  const byUrl = new Map<string, PlayoutOutputAsset>();
  const byIdentity = new Map<string, PlayoutOutputAsset>();
  for (const supplied of options.manifest) {
    const parsed = playoutOutputAssetSchema.safeParse(supplied);
    if (!parsed.success) throw failure("manifest invalid");
    const asset = parsed.data;
    let path: string;
    try {
      const url = new URL(asset.descriptor.url, "https://frozen.invalid");
      if (url.username || url.password || url.search || url.hash)
        throw failure("manifest invalid");
      path = url.pathname;
    } catch {
      throw failure("manifest invalid");
    }
    const match = path.match(
      /^\/api\/v2\/workspaces\/[^/]+\/assets\/([a-zA-Z0-9_-]+)\/revisions\/([1-9][0-9]*)\/content$/,
    );
    if (
      asset.id !== asset.descriptor.id ||
      asset.revision !== asset.descriptor.revision ||
      match?.[1] !== asset.id ||
      Number(match?.[2]) !== asset.revision
    )
      throw failure("manifest identity mismatch");
    const identity = canonicalJson([asset.id, asset.revision]);
    for (const previous of [
      byUrl.get(asset.descriptor.url),
      byIdentity.get(identity),
    ])
      if (previous && canonicalJson(previous) !== canonicalJson(asset))
        throw failure("manifest collision");
    byUrl.set(asset.descriptor.url, asset);
    byIdentity.set(identity, asset);
  }
  return async (url, init) => {
    assertAccess(init.signal, options.isAuthorized);
    const asset = byUrl.get(url);
    if (!asset) throw failure("URL absent from manifest");
    const response = await abortable(
      Promise.resolve()
        .then(() => {
          assertAccess(init.signal, options.isAuthorized);
          return options.fetchAsset(url, init);
        })
        .then((response) => {
          try {
            assertAccess(init.signal, options.isAuthorized);
          } catch (error) {
            void response.body?.cancel().catch(() => {});
            throw error;
          }
          return response;
        }),
      init.signal,
    );
    const bytes = await verifiedBytes(
      response,
      asset,
      init.signal,
      options.isAuthorized,
    );
    assertAccess(init.signal, options.isAuthorized);
    let digest: ArrayBuffer;
    try {
      digest = await abortable(
        crypto.subtle.digest("SHA-256", bytes),
        init.signal,
      );
    } catch {
      assertAccess(init.signal, options.isAuthorized);
      throw failure("hash failed");
    }
    assertAccess(init.signal, options.isAuthorized);
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== asset.sha256) throw failure("hash mismatch");
    // Do not forward private response headers or retain a reusable byte cache.
    return new Response(bytes, {
      headers: {
        "Content-Type": asset.kind === "image" ? "image/png" : "font/woff2",
        "Cache-Control": "no-store",
      },
    });
  };
}
