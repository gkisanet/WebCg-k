import {
  canonicalJson,
  inputKey,
  type PlayoutOutputAsset,
  type PlayoutOutputProfile,
  playoutOutputSettings,
  type RenderInput,
} from "@webcg/contracts";
import {
  type AssetFetcher,
  type Diagnostic,
  MAX_RENDER_PIXELS,
  type ReadyFrame,
  SceneRuntime,
} from "../index";

export type FrozenOutputAssetReceipt = Pick<
  PlayoutOutputAsset,
  "id" | "revision" | "kind" | "sha256" | "byteLength"
>;
export type FrozenOutputLayerReceipt = Pick<
  ReadyFrame,
  "revision" | "dataRevision" | "images" | "diagnostics" | "text" | "buffers"
> & { blockId: string; inputKey: string };
export type FrozenOutputReadyReceipt<M extends object> = M & {
  digest: string;
  profile: PlayoutOutputProfile;
  width: number;
  height: number;
  paintOrder: string[];
  readyAt: string;
  renderPixelsPeak: number;
  bitmapPixelsPeak: number;
  layers: FrozenOutputLayerReceipt[];
  /** Only assets actually fetched and verified for these prepared frames. */
  assets: FrozenOutputAssetReceipt[];
};
export type FrozenOutputCommitReceipt<M extends object> =
  FrozenOutputReadyReceipt<M> & { committedAt: string };
export interface FrozenOutputState<M extends object> {
  profile: PlayoutOutputProfile;
  width: number;
  height: number;
  generation: number;
  output: {
    status: "blank" | "committed" | "invalid" | "disposed";
    digest: string | null;
    receipt: FrozenOutputCommitReceipt<M> | null;
    reason?: string;
  };
  candidate: {
    status: "idle" | "preparing" | "ready" | "failed" | "disposed";
    digest: string | null;
    receipt: FrozenOutputReadyReceipt<M> | null;
    reason?: string;
    failedBlockId: string | null;
    diagnostics: Diagnostic[];
  };
}
export type FrozenOutputPreparationResult<M extends object> =
  | { status: "ready"; digest: string; receipt: FrozenOutputReadyReceipt<M> }
  | {
      status: "failed";
      digest: string | null;
      reason: string;
      failedBlockId: string | null;
      diagnostics: Diagnostic[];
    }
  | { status: "superseded" | "disposed"; digest: string | null };
export type FrozenOutputCommitResult<M extends object> =
  | {
      status: "committed" | "alreadyCommitted";
      digest: string;
      receipt: FrozenOutputCommitReceipt<M>;
    }
  | { status: "blocked"; digest: string; reason: string };

/** Wrappers validate their own source contract before constructing this request. */
export type FrozenOutputFrameRequest<M extends object> = {
  digest: string;
  canonicalPayload: string;
  digestMismatchReason: string;
  profile: PlayoutOutputProfile;
  paintOrder: string[];
  assets: PlayoutOutputAsset[];
  layers: Array<{ blockId: string; input: RenderInput }>;
  metadata: M;
};

type PreparedFrame<M extends object> = {
  canvas: HTMLCanvasElement;
  receipt: FrozenOutputReadyReceipt<M>;
  generation: number;
};
type CommittedFrame<M extends object> = {
  canvas: HTMLCanvasElement;
  receipt: FrozenOutputCommitReceipt<M>;
};

const idleCandidate = <
  M extends object,
>(): FrozenOutputState<M>["candidate"] => ({
  status: "idle",
  digest: null,
  receipt: null,
  failedBlockId: null,
  diagnostics: [],
});
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const releaseCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = canvas.height = 0;
};
async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Also fence a host transport that settles late despite cancellation. */
function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    task.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(signal.reason);
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** Read at most the immutable manifest's declared bytes, even for chunked bodies. */
async function readAssetBytes(
  response: Response,
  asset: PlayoutOutputAsset,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || response.redirected)
    throw new Error(`output_asset_fetch_failed: ${asset.id}@${asset.revision}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`output_asset_body_missing: ${asset.id}`);
  const chunks: Uint8Array[] = [];
  let count = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      count += value.byteLength;
      if (count > asset.byteLength)
        throw new Error(`output_asset_byte_length_mismatch: ${asset.id}`);
      chunks.push(value);
    }
    if (count !== asset.byteLength)
      throw new Error(`output_asset_byte_length_mismatch: ${asset.id}`);
    const bytes = new Uint8Array(count);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function verifiedOutputAssetFetcher(
  assets: PlayoutOutputAsset[],
  fetchAsset: AssetFetcher,
  verified = new Map<string, FrozenOutputAssetReceipt>(),
): AssetFetcher {
  const manifest = new Map<string, PlayoutOutputAsset>();
  for (const asset of assets) {
    const previous = manifest.get(asset.descriptor.url);
    if (previous && canonicalJson(previous) !== canonicalJson(asset))
      throw new Error(`output_asset_url_ambiguous: ${asset.id}`);
    manifest.set(asset.descriptor.url, asset);
  }
  return async (url, init) => {
    // Only an exact manifest URL reaches the host's authorized transport.
    const asset = manifest.get(url);
    if (!asset) throw new Error("output_asset_url_not_in_manifest");
    init.signal.throwIfAborted();
    const response = await abortable(
      fetchAsset(url, init).then((result) => {
        if (init.signal.aborted) {
          void result.body?.cancel().catch(() => {});
          init.signal.throwIfAborted();
        }
        return result;
      }),
      init.signal,
    );
    const bytes = await readAssetBytes(response, asset, init.signal);
    if ((await sha256(bytes)) !== asset.sha256)
      throw new Error(`output_asset_hash_mismatch: ${asset.id}`);
    init.signal.throwIfAborted();
    verified.set(canonicalJson([asset.id, asset.revision]), {
      id: asset.id,
      revision: asset.revision,
      kind: asset.kind,
      sha256: asset.sha256,
      byteLength: asset.byteLength,
    });
    return new Response(bytes, {
      headers: {
        "Content-Type":
          response.headers.get("Content-Type") ?? "application/octet-stream",
      },
    });
  };
}

/** Rendering foundation only. No session, lease, command acceptance or device ACK.
 * The host exclusively owns the visible canvas and supplies an authorized transport.
 * Preparing/rejecting a candidate never changes the last committed output pixels. */
export class FrozenOutputBuffer<M extends object> {
  private generation = 0;
  private disposed = false;
  private worker: Promise<void> = Promise.resolve();
  private activeRuntime: SceneRuntime | null = null;
  private readyFrame: PreparedFrame<M> | null = null;
  private committedFrame: CommittedFrame<M> | null = null;
  private readonly observer: MutationObserver;
  private state: FrozenOutputState<M>;
  private readonly width: number;
  private readonly height: number;
  private readonly onContextLost = () =>
    this.invalidateOutput("output_context_lost");
  private readonly onContextRestored = () =>
    this.invalidateOutput("output_context_restored");

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: {
      profile: PlayoutOutputProfile;
      fetchAsset: AssetFetcher;
      onState?: (state: FrozenOutputState<M>) => void;
    },
  ) {
    this.options = { ...options };
    const { width, height } = playoutOutputSettings(options.profile);
    this.width = width;
    this.height = height;
    if (typeof options.fetchAsset !== "function")
      throw new Error("output_asset_transport_required");
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    this.context(canvas);
    this.state = {
      profile: options.profile,
      width,
      height,
      generation: 0,
      output: { status: "blank", digest: null, receipt: null },
      candidate: idleCandidate<M>(),
    };
    this.observer = new MutationObserver((records) => {
      if (records.length) this.invalidateOutput("output_canvas_changed");
    });
    this.observer.observe(canvas, {
      attributes: true,
      attributeFilter: ["width", "height"],
    });
    canvas.addEventListener("contextlost", this.onContextLost);
    canvas.addEventListener("contextrestored", this.onContextRestored);
    this.notify();
  }

  getState(): FrozenOutputState<M> {
    this.inspectOutput();
    return structuredClone(this.state);
  }

  protected prepareRequest(
    parse: () => FrozenOutputFrameRequest<M>,
  ): Promise<FrozenOutputPreparationResult<M>> {
    if (this.disposed)
      return Promise.resolve({ status: "disposed", digest: null });
    this.inspectOutput();
    const generation = this.advance();
    let request: FrozenOutputFrameRequest<M>;
    try {
      request = parse();
      if (!/^[0-9a-f]{64}$/.test(request.digest))
        throw new Error("output_digest_invalid");
      if (request.profile !== this.options.profile)
        throw new Error("output_profile_mismatch");
      if (
        this.canvas.width !== this.width ||
        this.canvas.height !== this.height ||
        this.canvas.getContext("2d")?.isContextLost()
      )
        throw new Error("output_canvas_invalid: explicit CUT/reset required");
    } catch (error) {
      return Promise.resolve(this.failed(null, error, null, []));
    }
    this.state.candidate = {
      ...idleCandidate<M>(),
      status: "preparing",
      digest: request.digest,
    };
    this.notify();
    const task = this.worker.then(() => this.prepareFrame(request, generation));
    this.worker = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  commit(digest: string): FrozenOutputCommitResult<M> {
    this.inspectOutput();
    if (this.disposed)
      return { status: "blocked", digest, reason: "output_disposed" };
    if (
      this.state.output.status === "committed" &&
      this.committedFrame?.receipt.digest === digest
    )
      return {
        status: "alreadyCommitted",
        digest,
        receipt: structuredClone(this.committedFrame.receipt),
      };
    const frame = this.readyFrame;
    if (
      !frame ||
      frame.generation !== this.generation ||
      frame.receipt.digest !== digest ||
      this.state.candidate.status !== "ready"
    )
      return {
        status: "blocked",
        digest,
        reason: "output_candidate_not_ready",
      };
    try {
      this.copy(frame.canvas);
    } catch (error) {
      // The old offscreen frame remains available for a synchronous rollback.
      let restored = false;
      try {
        if (this.committedFrame) {
          this.copy(this.committedFrame.canvas);
          restored = true;
        }
      } catch {}
      if (!restored) this.invalidateOutput("output_commit_failed");
      else {
        releaseCanvas(frame.canvas);
        this.readyFrame = null;
        this.failed(digest, error, null, []);
      }
      return { status: "blocked", digest, reason: message(error) };
    }
    const receipt: FrozenOutputCommitReceipt<M> = {
      ...frame.receipt,
      committedAt: new Date().toISOString(),
    };
    const previous = this.committedFrame;
    this.committedFrame = { canvas: frame.canvas, receipt };
    this.readyFrame = null;
    if (previous) releaseCanvas(previous.canvas);
    this.state.output = { status: "committed", digest, receipt };
    this.state.candidate = idleCandidate<M>();
    this.notify();
    return { status: "committed", digest, receipt: structuredClone(receipt) };
  }

  cut(): FrozenOutputState<M> {
    if (this.disposed) return this.getState();
    this.advance();
    if (this.committedFrame) releaseCanvas(this.committedFrame.canvas);
    this.committedFrame = null;
    try {
      // Explicit CUT also re-establishes the owned profile after an external reset.
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      this.observer.takeRecords();
      this.context(this.canvas);
      this.state.output = { status: "blank", digest: null, receipt: null };
    } catch (error) {
      this.state.output = {
        status: "invalid",
        digest: null,
        receipt: null,
        reason: message(error),
      };
    }
    this.state.candidate = idleCandidate<M>();
    this.notify();
    return this.getState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.advance();
    this.disposed = true;
    this.observer.disconnect();
    this.canvas.removeEventListener("contextlost", this.onContextLost);
    this.canvas.removeEventListener("contextrestored", this.onContextRestored);
    if (this.committedFrame) releaseCanvas(this.committedFrame.canvas);
    this.committedFrame = null;
    releaseCanvas(this.canvas);
    this.state.output = { status: "disposed", digest: null, receipt: null };
    this.state.candidate = { ...idleCandidate<M>(), status: "disposed" };
    this.notify();
  }

  cancelPreparation() {
    if (this.disposed) return;
    this.advance();
    this.state.candidate = idleCandidate<M>();
    this.notify();
  }

  private advance(): number {
    this.generation++;
    this.state.generation = this.generation;
    this.activeRuntime?.dispose();
    this.activeRuntime = null;
    if (this.readyFrame) releaseCanvas(this.readyFrame.canvas);
    this.readyFrame = null;
    return this.generation;
  }

  private inspectOutput(): void {
    if (this.disposed) return;
    // Setting an unchanged width also clears pixels. Check records, not just size.
    if (
      this.observer.takeRecords().length ||
      this.canvas.width !== this.width ||
      this.canvas.height !== this.height ||
      this.canvas.getContext("2d")?.isContextLost()
    )
      this.invalidateOutput("output_canvas_changed");
  }

  private invalidateOutput(reason: string): void {
    if (this.disposed) return;
    if (
      this.state.output.status === "invalid" &&
      this.state.candidate.status !== "preparing" &&
      this.state.candidate.status !== "ready" &&
      !this.activeRuntime &&
      !this.readyFrame &&
      !this.committedFrame
    )
      return;
    this.advance();
    if (this.committedFrame) releaseCanvas(this.committedFrame.canvas);
    this.committedFrame = null;
    this.state.output = { ...this.state.output, status: "invalid", reason };
    this.state.candidate = idleCandidate<M>();
    this.notify();
  }

  private notify(): void {
    try {
      this.options.onState?.(structuredClone(this.state));
    } catch (error) {
      // Subscriber failures must not roll back a committed frame or alter receipts.
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  private context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const context = canvas.getContext("2d", {
      alpha: true,
      colorSpace: "srgb",
    });
    if (
      !context ||
      context.isContextLost() ||
      context.getContextAttributes().alpha === false
    )
      throw new Error("output_rgba_canvas_unavailable");
    return context;
  }

  private copy(source: HTMLCanvasElement): void {
    if (
      source.width !== this.width ||
      source.height !== this.height ||
      this.canvas.width !== this.width ||
      this.canvas.height !== this.height
    )
      throw new Error("output_canvas_size_mismatch");
    this.context(source);
    const context = this.context(this.canvas);
    context.save();
    try {
      context.resetTransform();
      context.globalAlpha = 1;
      context.globalCompositeOperation = "copy";
      context.filter = "none";
      context.shadowBlur = 0;
      context.shadowColor = "#00000000";
      context.drawImage(source, 0, 0);
      if (context.isContextLost()) throw new Error("output_context_lost");
    } finally {
      context.restore();
    }
  }

  private stale(generation: number, digest: string) {
    return generation !== this.generation || this.disposed
      ? ({
          status: this.disposed ? "disposed" : "superseded",
          digest,
        } as const)
      : null;
  }

  private failed(
    digest: string | null,
    error: unknown,
    failedBlockId: string | null,
    diagnostics: Diagnostic[],
  ): FrozenOutputPreparationResult<M> {
    const reason = message(error);
    this.state.candidate = {
      status: "failed",
      digest,
      receipt: null,
      reason,
      failedBlockId,
      diagnostics,
    };
    this.notify();
    return { status: "failed", digest, reason, failedBlockId, diagnostics };
  }

  private verifiedFetcher(
    assets: PlayoutOutputAsset[],
    verified: Map<string, FrozenOutputAssetReceipt>,
  ): AssetFetcher {
    return verifiedOutputAssetFetcher(
      assets,
      this.options.fetchAsset,
      verified,
    );
  }

  private async prepareFrame(
    request: FrozenOutputFrameRequest<M>,
    generation: number,
  ): Promise<FrozenOutputPreparationResult<M>> {
    const { digest } = request;
    let stage: HTMLCanvasElement | null = null;
    let failedBlockId: string | null = null;
    let diagnostics: Diagnostic[] = [];
    try {
      const before = this.stale(generation, digest);
      if (before) return before;
      const actual = await sha256(
        new TextEncoder().encode(request.canonicalPayload),
      );
      const afterHash = this.stale(generation, digest);
      if (afterHash) return afterHash;
      if (actual !== digest) throw new Error(request.digestMismatchReason);
      const verified = new Map<string, FrozenOutputAssetReceipt>();
      const fetchAsset = this.verifiedFetcher(request.assets, verified);
      const framePixels = this.width * this.height;
      // Visible PGM + old committed backbuffer + candidate + one public layer.
      const reservedPixels = framePixels * (3 + (this.committedFrame ? 1 : 0));
      if (reservedPixels + framePixels > MAX_RENDER_PIXELS)
        throw new Error("output_render_budget_exceeded");
      stage = document.createElement("canvas");
      stage.width = this.width;
      stage.height = this.height;
      const composite = this.context(stage);
      const layers: FrozenOutputLayerReceipt[] = [];
      let renderPixelsPeak = reservedPixels;
      let bitmapPixelsPeak = 0;
      const byId = new Map(
        request.layers.map((layer) => [layer.blockId, layer]),
      );
      for (const blockId of request.paintOrder) {
        failedBlockId = blockId;
        const layer = byId.get(blockId);
        if (!layer) throw new Error("output_frame_layer_missing");
        const layerCanvas = document.createElement("canvas");
        layerCanvas.width = this.width;
        layerCanvas.height = this.height;
        const runtime = new SceneRuntime(layerCanvas, undefined, {
          fetchAsset,
        });
        this.activeRuntime = runtime;
        try {
          const frame = await runtime.render(
            layer.input,
            {
              width: this.width,
              height: this.height,
              left: 0,
              top: 0,
              dpr: 1,
            },
            undefined,
            { cache: false, reservedPixels },
          );
          const superseded = this.stale(generation, digest);
          if (superseded) return superseded;
          if (frame.status !== "ready") {
            if (frame.status === "error") {
              diagnostics = frame.diagnostics;
              throw new Error(frame.error);
            }
            throw new Error("output_layer_not_ready");
          }
          if (
            frame.key !== inputKey(layer.input) ||
            frame.width !== this.width ||
            frame.height !== this.height ||
            frame.buffers.plannedPeakPixels + reservedPixels >
              MAX_RENDER_PIXELS ||
            frame.cache.managedPeakPixels > MAX_RENDER_PIXELS
          )
            throw new Error("output_layer_receipt_mismatch");
          this.context(layerCanvas);
          if (composite.isContextLost())
            throw new Error("output_stage_context_lost");
          composite.globalAlpha = 1;
          composite.globalCompositeOperation = "source-over";
          composite.drawImage(layerCanvas, 0, 0);
          renderPixelsPeak = Math.max(
            renderPixelsPeak,
            frame.cache.managedPeakPixels,
          );
          bitmapPixelsPeak = Math.max(bitmapPixelsPeak, frame.bitmapPixels);
          layers.push({
            blockId,
            inputKey: frame.key,
            revision: frame.revision,
            dataRevision: frame.dataRevision,
            images: frame.images,
            diagnostics: frame.diagnostics,
            text: frame.text,
            buffers: frame.buffers,
          });
        } finally {
          runtime.dispose();
          if (this.activeRuntime === runtime) this.activeRuntime = null;
          releaseCanvas(layerCanvas);
        }
      }
      this.inspectOutput();
      const afterRender = this.stale(generation, digest);
      if (afterRender) return afterRender;
      if (composite.isContextLost())
        throw new Error("output_stage_context_lost");
      const receipt: FrozenOutputReadyReceipt<M> = {
        ...request.metadata,
        digest,
        profile: this.options.profile,
        width: this.width,
        height: this.height,
        paintOrder: [...request.paintOrder],
        readyAt: new Date().toISOString(),
        renderPixelsPeak,
        bitmapPixelsPeak,
        layers,
        assets: request.assets.flatMap((asset) => {
          const used = verified.get(canonicalJson([asset.id, asset.revision]));
          return used ? [used] : [];
        }),
      };
      this.readyFrame = { canvas: stage, receipt, generation };
      stage = null;
      this.state.candidate = {
        ...idleCandidate<M>(),
        status: "ready",
        digest,
        receipt,
      };
      this.notify();
      const afterNotification = this.stale(generation, digest);
      if (afterNotification) return afterNotification;
      return { status: "ready", digest, receipt: structuredClone(receipt) };
    } catch (error) {
      const superseded = this.stale(generation, digest);
      if (superseded) return superseded;
      return this.failed(digest, error, failedBlockId, diagnostics);
    } finally {
      if (stage) releaseCanvas(stage);
    }
  }
}
