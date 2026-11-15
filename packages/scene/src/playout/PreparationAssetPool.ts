import type { PlayoutOutputAsset } from "@webcg/contracts";
import type { AssetFetcher } from "../index";
import { verifiedOutputAssetFetcher } from "./FrozenOutputBuffer";

type Bytes = { data: Uint8Array<ArrayBuffer>; contentType: string };

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(signal.aborted ? signal.reason : error);
      },
    );
  });
}

/**
 * One immutable preparation only. Shares verified bytes across its planes and
 * overlaps independent downloads, never across commands, credentials or realms.
 * The caller releases the pool once every plane has consumed its assets.
 */
export class PreparationAssetPool {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly verified: AssetFetcher;
  private readonly eligible = new Set<string>();
  private readonly pending = new Map<string, Promise<Bytes>>();
  private readonly parentAbort = () => this.dispose();

  constructor(
    assets: PlayoutOutputAsset[],
    fetchAsset: AssetFetcher,
    private readonly parent: AbortSignal,
    urls: Iterable<string>,
    byteLimit = 32 * 1024 * 1024,
  ) {
    this.signal = this.controller.signal;
    this.verified = verifiedOutputAssetFetcher(assets, fetchAsset);
    const wanted = new Set(urls);
    let reserved = 0;
    // Fonts first so a large photograph does not consume the reuse allowance.
    for (const asset of [...assets].sort((a, b) =>
      a.kind === b.kind ? 0 : a.kind === "font" ? -1 : 1,
    )) {
      const url = asset.descriptor.url;
      if (
        !wanted.has(url) ||
        this.eligible.has(url) ||
        asset.byteLength > byteLimit - reserved
      )
        continue;
      this.eligible.add(url);
      reserved += asset.byteLength;
    }
    parent.addEventListener("abort", this.parentAbort, { once: true });
    if (parent.aborted) this.dispose();
  }

  private load(url: string): Promise<Bytes> {
    this.signal.throwIfAborted();
    const existing = this.pending.get(url);
    if (existing) return existing;
    const task = (async () => {
      const response = await this.verified(url, { signal: this.signal });
      const data = new Uint8Array(await response.arrayBuffer());
      this.signal.throwIfAborted();
      return {
        data,
        contentType:
          response.headers.get("Content-Type") ?? "application/octet-stream",
      };
    })();
    this.pending.set(url, task);
    void task.catch(() => {
      if (this.pending.get(url) === task) this.pending.delete(url);
    });
    return task;
  }

  readonly fetch: AssetFetcher = async (url, init) => {
    this.signal.throwIfAborted();
    init.signal.throwIfAborted();
    if (!this.eligible.has(url))
      return this.verified(url, {
        signal: AbortSignal.any([this.signal, init.signal]),
      });
    const bytes = await waitFor(this.load(url), init.signal);
    this.signal.throwIfAborted();
    init.signal.throwIfAborted();
    // A fresh body prevents one plane from consuming another plane's response.
    return new Response(bytes.data, {
      headers: {
        "Content-Type": bytes.contentType,
        "Cache-Control": "no-store",
      },
    });
  };

  async warm(concurrency = 3, urls: Iterable<string> = this.eligible) {
    this.signal.throwIfAborted();
    const queue = [...new Set(urls)].filter((url) => this.eligible.has(url));
    let next = 0;
    await Promise.all(
      Array.from(
        { length: Math.min(queue.length, Math.max(1, concurrency)) },
        async () => {
          while (next < queue.length) {
            const url = queue[next++];
            if (url) await this.load(url);
          }
        },
      ),
    );
    this.signal.throwIfAborted();
  }

  dispose() {
    this.parent.removeEventListener("abort", this.parentAbort);
    this.controller.abort();
    this.pending.clear();
  }
}
