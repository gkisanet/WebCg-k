import {
  canonicalJson,
  htmlRequiredImages,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  type PlayoutExecute,
  type PlayoutMotionSample,
  type PlayoutOutputAsset,
  type PlayoutOutputProfile,
  type PlayoutOutputSnapshot,
  type PlayoutOutputSnapshotLayer,
  parsePlayoutOutputSnapshot,
  playoutInputAssetDescriptors,
  playoutOutputSettings,
  playoutOutputSnapshotKey,
  playoutRenderInputKey,
  type RenderInput,
  walkElements,
} from "@webcg/contracts";
import { buildHtmlRuntime, HtmlRuntimeClient } from "../html-runtime";
import { type AssetFetcher, MAX_RENDER_PIXELS } from "../index";
import { paintBoard } from "../whiteboard";
import { FrozenOutputBuffer } from "./FrozenOutputBuffer";
import { NativeMotionOutputLayer } from "./NativeMotionOutputLayer";
import { OutputPreparationError } from "./output-failure";
import { PreparationAssetPool } from "./PreparationAssetPool";
import { SessionOutputBuffer } from "./SessionOutputBuffer";

export type CompositeOutputState = {
  output: {
    status: "blank" | "committed" | "applying" | "invalid" | "disposed";
    digest: string | null;
    reason?: string;
  };
  candidate: { status: "idle" | "preparing" | "ready" | "failed" | "disposed" };
};
async function hash(value: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
const paint = () =>
  new Promise<void>((resolve) => {
    let first = 0;
    let second = 0;
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      resolve();
    };
    // Output windows and hidden PGM panels can suspend paint callbacks. The
    // compositor state is already committed; a missing rAF must not strand ACK.
    const timer = setTimeout(finish, 100);
    first = requestAnimationFrame(() => {
      second = requestAnimationFrame(finish);
    });
  });
const paintCut = () =>
  new Promise<void>((resolve) => {
    let frame = 0;
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resolve();
    };
    const timer = setTimeout(finish, 16);
    frame = requestAnimationFrame(finish);
  });
class NativeLayerBuffer extends FrozenOutputBuffer<{ blockId: string }> {
  async prepareLayer(
    blockId: string,
    input: RenderInput,
    assets: PlayoutOutputAsset[],
    profile: PlayoutOutputProfile,
  ) {
    const payload = canonicalJson({ blockId, input, assets, profile });
    const digest = await hash(payload);
    const result = await this.prepareRequest(() => ({
      digest,
      canonicalPayload: payload,
      digestMismatchReason: "output_layer_hash_mismatch",
      profile,
      assets,
      paintOrder: [blockId],
      layers: [{ blockId, input }],
      metadata: { blockId },
    }));
    if (result.status !== "ready")
      throw result.status === "failed"
        ? new OutputPreparationError(result.reason, result.diagnostics)
        : new Error("output_native_layer_failed");
    return digest;
  }
}
type Entry = {
  layer: PlayoutOutputSnapshotLayer;
  baseKey: string;
  node: HTMLDivElement;
  html?: HtmlRuntimeClient;
  abort?: AbortController;
  native?: NativeLayerBuffer;
  nativeDigest?: string;
  motion?: NativeMotionOutputLayer;
  fault: string;
};
type Candidate = {
  generation: number;
  digest: string;
  snapshot: PlayoutOutputSnapshot;
  entries: Map<string, Entry>;
  owned: Set<Entry>;
  action?: PlayoutExecute["command"];
  stop: AbortController;
  updates: Map<Entry, Record<string, string | number | boolean>>;
  restore: PlayoutMotionSample[];
};
const clipIdentity = (layer: PlayoutOutputSnapshotLayer) => ({
  executionId: layer.executionId ?? null,
  automation: layer.automation
    ? {
        grantId: layer.automation.grantId,
        slotId: layer.automation.slotId,
        regions: layer.automation.regions,
      }
    : null,
});
const baseKey = (layer: PlayoutOutputSnapshotLayer) =>
  canonicalJson({
    input:
      isHtmlPlayoutInput(layer.input) || isNativeMotionPlayoutInput(layer.input)
        ? { ...layer.input, step: null }
        : playoutRenderInputKey(layer.input),
    automation: clipIdentity(layer),
  });

const canUpdateHtml = (
  layer: PlayoutOutputSnapshotLayer,
  previous: Entry | undefined,
  action?: PlayoutExecute["command"],
) =>
  ((!!layer.executionId && previous?.layer.executionId === layer.executionId) ||
    action?.kind === "position" ||
    (action?.kind === "update" && action.targetBlockId === layer.blockId) ||
    (action?.kind === "html-control" && action.blockId === layer.blockId)) &&
  previous?.html &&
  !previous.fault &&
  isHtmlPlayoutInput(previous.layer.input) &&
  // Changed 3D data may require different textures/programs. Prepare a separate
  // realm off air instead of introducing GPU resource work in an active update.
  previous.layer.input.document.renderProfile !== "webgl-managed" &&
  isHtmlPlayoutInput(layer.input) &&
  canonicalJson(previous.layer.input.document) ===
    canonicalJson(layer.input.document) &&
  canonicalJson(clipIdentity(previous.layer)) ===
    canonicalJson(clipIdentity(layer));

/** Native output keeps its existing canvas buffer. Mixed output owns ordered
 * native canvases and opaque-origin HTML realms at the same fixed profile.
 * Preparation never changes active HTML; NEXT runs only after the server permit.
 * Receipts are returned only after actual lifecycle completion and a paint. */
export class SessionCompositeOutput {
  private boardCanvas: HTMLCanvasElement | null = null;
  private boardKey = "";
  private paintWhiteboard(snapshot: PlayoutOutputSnapshot) {
    const board = snapshot.whiteboard;
    if (!board) {
      this.boardCanvas?.remove();
      this.boardCanvas = null;
      this.boardKey = "";
      return;
    }
    const key = `${board.executionId}:${board.revision}`;
    if (key === this.boardKey) return;
    if (!this.boardCanvas) {
      this.boardCanvas = document.createElement("canvas");
      this.boardCanvas.dataset.whiteboardOutput = "true";
      Object.assign(this.boardCanvas.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: "2147483000",
      });
      this.stack.append(this.boardCanvas);
    }
    if (this.boardCanvas.width !== board.content.width)
      this.boardCanvas.width = board.content.width;
    if (this.boardCanvas.height !== board.content.height)
      this.boardCanvas.height = board.content.height;
    paintBoard(this.boardCanvas, board.content.strokes);
    this.boardKey = key;
  }
  private clock: { nowMs: number; at: number } | null = null;
  setClock(nowMs: number) {
    this.clock = { nowMs, at: performance.now() };
    for (const entry of this.active.values()) entry.html?.setClock(nowMs);
  }
  private readonly native: SessionOutputBuffer;
  private readonly host: HTMLDivElement;
  private readonly stack: HTMLDivElement;
  private readonly resize: ResizeObserver;
  private readonly width: number;
  private readonly height: number;
  private mixed = false;
  private disposed = false;
  private generation = 0;
  private active = new Map<string, Entry>();
  private candidate: Candidate | null = null;
  private animations = new Set<Animation>();
  private enteringAnimations = new Map<
    Entry,
    { animation: Animation; timer?: ReturnType<typeof setTimeout> }
  >();
  private exiting = new Map<
    Entry,
    {
      animation?: Animation;
      timer?: ReturnType<typeof setTimeout>;
      stop: AbortController;
    }
  >();
  private state: CompositeOutputState = {
    output: { status: "blank", digest: null },
    candidate: { status: "idle" },
  };
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: {
      profile: PlayoutOutputProfile;
      fetchAsset: AssetFetcher;
      onState?: (state: CompositeOutputState) => void;
    },
  ) {
    const settings = playoutOutputSettings(options.profile);
    this.width = settings.width;
    this.height = settings.height;
    this.native = new SessionOutputBuffer(canvas, {
      ...options,
      onState: (s) => {
        if (!this.mixed) options.onState?.(s);
      },
    });
    this.host = document.createElement("div");
    this.host.id = "output-composite";
    this.host.style.display = "none";
    this.stack = document.createElement("div");
    Object.assign(this.stack.style, {
      position: "relative",
      width: `${this.width}px`,
      height: `${this.height}px`,
      transformOrigin: "0 0",
    });
    this.host.append(this.stack);
    canvas.after(this.host);
    this.resize = new ResizeObserver(() => this.scale());
    this.resize.observe(this.host);
  }
  private scale() {
    this.stack.style.transform = `scale(${this.host.clientWidth / this.width})`;
  }
  private notify() {
    this.options.onState?.(structuredClone(this.state));
  }
  getState(): CompositeOutputState {
    return this.mixed ? structuredClone(this.state) : this.native.getState();
  }
  private stopEnteringAnimation(entry: Entry, finalizeOpacity?: string) {
    const running = this.enteringAnimations.get(entry);
    if (!running) return;
    clearTimeout(running.timer);
    this.enteringAnimations.delete(entry);
    running.animation.cancel();
    if (finalizeOpacity !== undefined)
      entry.node.style.opacity = finalizeOpacity;
  }
  private flushExiting(predicate?: (entry: Entry) => boolean) {
    for (const [entry, state] of this.exiting) {
      if (predicate && !predicate(entry)) continue;
      clearTimeout(state.timer);
      state.stop.abort();
      state.animation?.cancel();
      this.exiting.delete(entry);
      this.destroy(entry);
    }
  }
  private destroy(entry: Entry) {
    this.stopEnteringAnimation(entry);
    entry.abort?.abort();
    entry.html?.destroy();
    entry.native?.dispose();
    entry.motion?.dispose();
    entry.node.remove();
  }
  private cancel() {
    this.generation++;
    this.candidate?.stop.abort();
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
    if (this.candidate)
      for (const entry of this.candidate.owned) this.destroy(entry);
    this.candidate = null;
  }
  cancelPreparation() {
    this.cancel();
    this.native.cancelPreparation();
    this.state.candidate = { status: "idle" };
    if (this.mixed) this.notify();
  }
  private failEntry(entry: Entry, reason: string) {
    entry.fault = reason;
    if (this.active.get(entry.layer.blockId) !== entry) return;
    for (const activeEntry of this.active.values())
      this.stopEnteringAnimation(activeEntry);
    this.flushExiting();
    this.cancel();
    this.state = {
      output: { status: "invalid", digest: null, reason },
      candidate: { status: "idle" },
    };
    this.notify();
  }
  async prepare(
    value: unknown,
    digest: string,
    action?: PlayoutExecute["command"],
    restore: PlayoutMotionSample[] = [],
  ) {
    const snapshot = parsePlayoutOutputSnapshot(value);
    if (
      !this.mixed &&
      !snapshot.whiteboard &&
      !snapshot.layers.some(
        (l) =>
          isHtmlPlayoutInput(l.input) ||
          isNativeMotionPlayoutInput(l.input) ||
          l.block.transitions,
      )
    )
      return this.native.prepare(snapshot, digest);
    if (!this.mixed) this.state = this.native.getState();
    this.mixed = true;
    this.host.style.display = "block";
    this.scale();
    this.cancel();
    if (this.disposed) return { status: "disposed" as const };
    const candidate: Candidate = {
      generation: this.generation,
      digest,
      snapshot,
      entries: new Map(),
      owned: new Set(),
      action,
      stop: new AbortController(),
      updates: new Map(),
      restore,
    };
    this.candidate = candidate;
    let assets: PreparationAssetPool | undefined;
    const current = () =>
      !this.disposed &&
      this.candidate === candidate &&
      candidate.generation === this.generation;
    this.state.candidate = { status: "preparing" };
    this.notify();
    try {
      if (snapshot.profile !== this.options.profile)
        throw new Error("output_profile_mismatch");
      if ((await hash(playoutOutputSnapshotKey(snapshot))) !== digest)
        throw new Error("output_snapshot_digest_mismatch");
      if (!current()) return { status: "superseded" as const };
      // A prepared candidate and the outgoing scene may coexist. Each scene
      // admits one declared managed WebGL graphic; arbitrary legacy HTML is
      // deliberately not classified by searching its JS source.
      if (
        snapshot.layers.filter(
          (layer) =>
            isHtmlPlayoutInput(layer.input) &&
            layer.input.document.renderProfile === "webgl-managed",
        ).length > 1
      )
        throw new Error("output_webgl_layer_budget_exceeded");
      this.flushExiting((entry) =>
        snapshot.layers.some((layer) => layer.blockId === entry.layer.blockId),
      );
      // Reserve active planes plus all proposed native backbuffers/HTML planes.
      const pixels = this.width * this.height;
      const entryPixels = (e: Entry) =>
        e.html
          ? Math.max(
              pixels,
              e.html.build.doc.layout.grid.width *
                e.html.build.doc.layout.grid.height,
            )
          : e.motion
            ? e.motion.renderPixels
            : pixels * 2;
      const held = [...this.active.values()].reduce(
        (sum, e) => sum + entryPixels(e),
        0,
      );
      const exitingPixels = [...this.exiting.keys()].reduce(
        (sum, e) => sum + entryPixels(e),
        0,
      );
      const proposed = snapshot.layers.reduce((sum, layer) => {
        const previous = this.active.get(layer.blockId);
        const force =
          action?.kind === "take" && action.targetBlockId === layer.blockId;
        if (
          previous &&
          !previous.fault &&
          (previous.baseKey === baseKey(layer) ||
            canUpdateHtml(layer, previous, action)) &&
          !force
        )
          return sum;
        return (
          sum +
          (isHtmlPlayoutInput(layer.input)
            ? Math.max(
                pixels,
                layer.input.document.layout.grid.width *
                  layer.input.document.layout.grid.height,
              )
            : isNativeMotionPlayoutInput(layer.input)
              ? pixels * 2
              : pixels * 4)
        );
      }, 0);
      // Motion planes disable node caching: reserve their prepared frame and
      // visible canvas first, then add the measured whole-program scratch peak.
      const motionExtras = () =>
        [...candidate.owned].reduce(
          (sum, e) =>
            sum + Math.max(0, (e.motion?.renderPixels ?? 0) - pixels * 2),
          0,
        );
      const boardPixels = snapshot.whiteboard
        ? snapshot.whiteboard.content.width * snapshot.whiteboard.content.height
        : 0;
      if (
        held + exitingPixels + proposed + pixels * 2 + boardPixels >
        MAX_RENDER_PIXELS
      )
        this.flushExiting();
      if (held + proposed + pixels * 2 + boardPixels > MAX_RENDER_PIXELS)
        throw new Error("output_render_budget_exceeded");
      const changedLayers = snapshot.layers.filter((layer) => {
        const previous = this.active.get(layer.blockId);
        return (
          !previous ||
          !!previous.fault ||
          previous.baseKey !== baseKey(layer) ||
          (action?.kind === "take" && action.targetBlockId === layer.blockId)
        );
      });
      const newAssetUrls = changedLayers.flatMap((layer) =>
        (["font", "image"] as const).flatMap((kind) =>
          playoutInputAssetDescriptors(layer.input, kind).map((a) => a.url),
        ),
      );
      assets = new PreparationAssetPool(
        snapshot.assets,
        this.options.fetchAsset,
        candidate.stop.signal,
        newAssetUrls,
      );
      // Native descriptors can include unused photographs and resolution
      // variants. Let AssetStore choose those on demand; warm only used fonts.
      const warmUrls = changedLayers.flatMap((layer) => {
        if (isHtmlPlayoutInput(layer.input)) {
          // A retained realm already owns its fonts. Data-only changes prepare
          // selected images, without downloading the same fonts again.
          const kinds = canUpdateHtml(
            layer,
            this.active.get(layer.blockId),
            action,
          )
            ? (["image"] as const)
            : (["font", "image"] as const);
          return kinds.flatMap((kind) =>
            playoutInputAssetDescriptors(layer.input, kind).map((a) => a.url),
          );
        }
        const usedFonts = new Set(
          Array.from(walkElements(layer.input.document.elements)).flatMap(
            ({ node }) =>
              node.type === "text"
                ? [
                    node.font,
                    ...(node.textFormatting?.runs ?? []).flatMap((run) =>
                      run.style.font ? [run.style.font] : [],
                    ),
                  ].map((a) => canonicalJson([a.id, a.revision]))
                : [],
          ),
        );
        return layer.input.document.fonts
          .filter((a) => usedFonts.has(canonicalJson([a.id, a.revision])))
          .map((a) => a.url);
      });
      await assets.warm(3, warmUrls);
      if (!current()) return { status: "superseded" as const };
      const fetchPreparedAsset = assets.fetch;
      for (const blockId of snapshot.paintOrder) {
        const layer = snapshot.layers.find((l) => l.blockId === blockId);
        if (!layer) throw new Error("output_frame_layer_missing");
        const previous = this.active.get(blockId);
        const force =
          action?.kind === "take" && action.targetBlockId === blockId;
        const reuse =
          previous &&
          !previous.fault &&
          previous.baseKey === baseKey(layer) &&
          !force;
        const update = canUpdateHtml(layer, previous, action);
        if (
          update &&
          !reuse &&
          previous?.html &&
          isHtmlPlayoutInput(layer.input)
        ) {
          const input = layer.input;
          const data = await previous.html.prepareData(input.data, {
            signal: candidate.stop.signal,
            fetchAsset: async (url, init) => {
              const binding = htmlRequiredImages(
                input.document,
                input.data,
              ).find((b) => b.asset.url === url);
              const asset = snapshot.assets.find(
                (a) =>
                  a.kind === "image" &&
                  a.id === binding?.asset.id &&
                  a.revision === binding.asset.revision,
              );
              if (
                !binding ||
                !asset ||
                canonicalJson(asset.descriptor) !==
                  canonicalJson(binding.asset) ||
                asset.sha256 !== binding.sha256 ||
                asset.byteLength !== binding.byteLength
              )
                throw new Error("output_html_asset_manifest_mismatch");
              return fetchPreparedAsset(url, init);
            },
          });
          if (!current()) return { status: "superseded" as const };
          candidate.entries.set(blockId, previous);
          candidate.updates.set(previous, data);
          continue;
        }
        if (reuse) {
          candidate.entries.set(blockId, previous);
          continue;
        }
        const entry: Entry = {
          layer,
          baseKey: baseKey(layer),
          node: document.createElement("div"),
          fault: "",
        };
        entry.node.dataset.outputLayer = blockId;
        Object.assign(entry.node.style, {
          position: "absolute",
          inset: "0",
          opacity: "0",
          pointerEvents: "none",
        });
        if (layer.automation) {
          const path = layer.automation.regions
            .map((r) => {
              const x = r.x * this.width,
                y = r.y * this.height,
                right = (r.x + r.width) * this.width,
                bottom = (r.y + r.height) * this.height;
              return `M ${x} ${y} H ${right} V ${bottom} H ${x} Z`;
            })
            .join(" ");
          entry.node.style.clipPath = `path("${path}")`;
        }
        candidate.owned.add(entry);
        candidate.entries.set(blockId, entry);
        this.stack.append(entry.node);
        if (isHtmlPlayoutInput(layer.input)) {
          const input = layer.input;
          const stop = new AbortController();
          entry.abort = stop;
          const build = await buildHtmlRuntime(layer.input.document, {
            signal: stop.signal,
            fetchAsset: async (url, init) => {
              const bindings = [
                ...(input.document.fonts ?? []).map((b) => ({
                  ...b,
                  kind: "font",
                  descriptor: b.font,
                })),
                ...htmlRequiredImages(input.document, input.data).map((b) => ({
                  ...b,
                  kind: "image",
                  descriptor: b.asset,
                })),
              ];
              const binding = bindings.find((b) => b.descriptor.url === url);
              const asset = snapshot.assets.find(
                (a) =>
                  a.kind === binding?.kind &&
                  a.id === binding.descriptor.id &&
                  a.revision === binding.descriptor.revision,
              );
              if (
                !binding ||
                !asset ||
                canonicalJson(asset.descriptor) !==
                  canonicalJson(binding.descriptor) ||
                asset.sha256 !== binding.sha256 ||
                asset.byteLength !== binding.byteLength
              )
                throw new Error("output_html_asset_manifest_mismatch");
              return fetchPreparedAsset(url, init);
            },
          });
          if (!current()) return { status: "superseded" as const };
          const client = new HtmlRuntimeClient(
            build,
            (message) => this.failEntry(entry, message),
            { playbackControlled: true },
          );
          entry.html = client;
          client.frame.title = "HTML 실제 출력";
          const grid = build.doc.layout.grid,
            scale = Math.min(
              this.width / grid.width,
              this.height / grid.height,
            );
          Object.assign(client.frame.style, {
            position: "absolute",
            border: "0",
            transformOrigin: "0 0",
            transform: `translate(${(this.width - grid.width * scale) / 2}px,${(this.height - grid.height * scale) / 2}px) scale(${scale})`,
          });
          client.frame.style.clipPath = `path('${build.targets.map((t) => `M${t.x} ${t.y}h${t.width}v${t.height}h-${t.width}Z`).join(" ")}')`;
          const ready = await client.mount(entry.node, layer.input.data, {
            step: layer.input.step,
            visible: false,
          });
          if (this.clock)
            client.setClock(
              this.clock.nowMs + performance.now() - this.clock.at,
            );
          if (ready.step !== layer.input.step || ready.visible || entry.fault)
            throw new Error(entry.fault || "output_html_prepare_mismatch");
          if (
            input.document.playoutMotion &&
            (layer.block.transitions?.in.kind !== "builtin" ||
              !action ||
              action.kind === "update")
          ) {
            const settled = await client.command("settle", {
              step: input.step,
            });
            if (!settled.visible || settled.step !== input.step || entry.fault)
              throw new Error(entry.fault || "output_html_settle_mismatch");
          }
        } else if (isNativeMotionPlayoutInput(layer.input)) {
          const node = document.createElement("canvas");
          node.dataset.block = blockId;
          entry.node.append(node);
          const buffer = new NativeMotionOutputLayer(node, {
            profile: snapshot.profile,
            fetchAsset: fetchPreparedAsset,
            invalid: (reason) => this.failEntry(entry, reason),
          });
          entry.motion = buffer;
          await buffer.prepare(
            layer.input,
            snapshot.assets,
            held + proposed + motionExtras() + pixels,
          );
        } else {
          const node = document.createElement("canvas");
          node.dataset.block = blockId;
          entry.node.append(node);
          const descriptors = [
            ...layer.input.document.assets,
            ...layer.input.document.fonts,
          ];
          const assets = snapshot.assets.filter((a) =>
            descriptors.some((d) => d.id === a.id && d.revision === a.revision),
          );
          const buffer = new NativeLayerBuffer(node, {
            profile: snapshot.profile,
            fetchAsset: fetchPreparedAsset,
            onState: (s) => {
              if (s.output.status === "invalid")
                this.failEntry(
                  entry,
                  s.output.reason || "output_native_invalid",
                );
            },
          });
          entry.native = buffer;
          entry.nativeDigest = await buffer.prepareLayer(
            blockId,
            layer.input,
            assets,
            snapshot.profile,
          );
        }
        if (!current()) return { status: "superseded" as const };
        const extraMotion = motionExtras();
        if (held + proposed + extraMotion + pixels * 2 > MAX_RENDER_PIXELS)
          throw Error("output_render_budget_exceeded");
      }
      this.state.candidate = { status: "ready" };
      this.notify();
      return { status: "ready" as const, digest };
    } catch (error) {
      if (!current()) return { status: "superseded" as const };
      const reason = error instanceof Error ? error.message : String(error);
      this.cancel();
      this.state.candidate = { status: "failed" };
      this.notify();
      return {
        status: "failed" as const,
        reason,
        diagnostics:
          error instanceof OutputPreparationError ? error.diagnostics : [],
      };
    } finally {
      assets?.dispose();
    }
  }
  async commit(digest: string, onStarted?: () => void) {
    if (!this.mixed) {
      const result = this.native.commit(digest);
      if (result.status === "committed") onStarted?.();
      return result;
    }
    const candidate = this.candidate;
    if (
      this.disposed ||
      !candidate ||
      candidate.digest !== digest ||
      this.state.candidate.status !== "ready"
    )
      return {
        status: "blocked" as const,
        reason: "output_candidate_not_ready",
      };
    const current = () =>
      !this.disposed &&
      this.candidate === candidate &&
      candidate.generation === this.generation;
    try {
      this.state.output = { ...this.state.output, status: "applying" };
      this.notify();
      const motionStarts: Array<() => void> = [];
      const htmlStarts: Array<() => Promise<void>> = [];
      const htmlApplies: Array<() => Promise<void>> = [];
      for (const blockId of candidate.snapshot.paintOrder) {
        const entry = candidate.entries.get(blockId),
          layer = candidate.snapshot.layers.find((l) => l.blockId === blockId);
        if (!entry || !layer) throw new Error("output_frame_layer_missing");
        if (entry.html && isHtmlPlayoutInput(layer.input)) {
          const client = entry.html,
            input = layer.input;
          const fresh = candidate.owned.has(entry);
          const update = candidate.updates.get(entry);
          const needsStep =
            fresh ||
            !isHtmlPlayoutInput(entry.layer.input) ||
            entry.layer.input.step !== input.step;
          const settled = fresh && !!input.document.playoutMotion;
          if (
            settled &&
            layer.block.transitions?.in.kind === "builtin" &&
            candidate.action &&
            candidate.action.kind !== "update"
          ) {
            htmlStarts.push(async () => {
              const result = await client.command("show", { step: input.step });
              if (result.step !== input.step || !result.visible || entry.fault)
                throw new Error(entry.fault || "output_html_apply_mismatch");
            });
          } else if (settled)
            htmlStarts.push(async () => {
              // Restore the settled pose without replaying IN. Continuous CSS
              // loops start only after this commit's execution permit.
              const result = await client.command("resume-loops");
              if (result.step !== input.step || !result.visible || entry.fault)
                throw new Error(entry.fault || "output_html_apply_mismatch");
            });
          if (update || (needsStep && !settled)) {
            const apply = async () => {
              if (update) {
                const result = await client.command("update", { data: update });
                if (!current()) return;
                if (
                  result.step !==
                    (isHtmlPlayoutInput(entry.layer.input)
                      ? entry.layer.input.step
                      : input.step) ||
                  !result.visible ||
                  entry.fault
                )
                  throw new Error(entry.fault || "output_html_update_mismatch");
                entry.baseKey = baseKey(layer);
              }
              if (needsStep && !settled) {
                const result = await client.command(fresh ? "show" : "goto", {
                  step: input.step,
                });
                if (
                  result.step !== input.step ||
                  !result.visible ||
                  entry.fault
                )
                  throw new Error(entry.fault || "output_html_apply_mismatch");
              }
            };
            if (fresh && input.document.renderProfile === "webgl-managed")
              htmlStarts.push(apply);
            else htmlApplies.push(apply);
          }
        } else if (entry.motion && isNativeMotionPlayoutInput(layer.input)) {
          const motion = entry.motion,
            input = layer.input;
          const previous = this.active.get(blockId);
          if (candidate.owned.has(entry)) {
            if (
              (candidate.action?.kind === "update" ||
                (candidate.action?.kind === "position" &&
                  isNativeMotionPlayoutInput(
                    previous?.layer.input ?? layer.input,
                  ) &&
                  previous?.layer.input &&
                  "step" in previous.layer.input &&
                  previous.layer.input.step === input.step)) &&
              previous?.motion
            ) {
              const previousMotion = previous.motion;
              motionStarts.push(() => motion.replace(previousMotion));
            } else
              motionStarts.push(() =>
                motion.start(
                  input.step,
                  candidate.action
                    ? undefined
                    : candidate.restore.find(
                        (sample) => sample.blockId === blockId,
                      ),
                ),
              );
          } else if (
            isNativeMotionPlayoutInput(entry.layer.input) &&
            entry.layer.input.step !== layer.input.step
          )
            motionStarts.push(() => motion.start(input.step));
        } else if (entry.native && candidate.owned.has(entry)) {
          if (
            entry.native.commit(entry.nativeDigest || "").status === "blocked"
          )
            throw new Error("output_native_commit_failed");
        }
        if (!current())
          return { status: "blocked" as const, reason: "output_superseded" };
      }
      // Preserve synchronous activation when prewarming has already settled all
      // layers. Only real HTML work needs a Promise boundary before activation.
      if (htmlApplies.length) {
        let index = 0;
        const applyLayers = async () => {
          while (current() && index < htmlApplies.length) {
            const apply = htmlApplies[index++];
            if (apply) await apply();
          }
        };
        // Independent clients overlap; each client's update -> goto stays ordered.
        await Promise.all(
          Array.from({ length: Math.min(4, htmlApplies.length) }, applyLayers),
        );
      }
      if (!current())
        return { status: "blocked" as const, reason: "output_superseded" };

      // Project fades operate on the complete layer, independently of GU and
      // HTML lifecycle. Restore/NEXT keep settled opacity; CUT fences animations.
      const leaving = [...this.active.values()].filter(
        (entry) => candidate.entries.get(entry.layer.blockId) !== entry,
      );
      const animate = async (entry: Entry, side: "in" | "out") => {
        const transition = entry.layer.block.transitions?.[side];
        const final = side === "in" ? "1" : "0";
        if (transition?.kind !== "fade") {
          entry.node.style.opacity = final;
          return;
        }
        const animation = entry.node.animate(
          [{ opacity: side === "in" ? 0 : 1 }, { opacity: Number(final) }],
          {
            duration: transition.durationMs,
            easing: "linear",
            fill: "forwards",
          },
        );
        this.animations.add(animation);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            animation.finished,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, transition.durationMs + 100);
            }),
          ]);
          if (current()) entry.node.style.opacity = final;
        } finally {
          clearTimeout(timer);
          this.animations.delete(animation);
          animation.cancel();
        }
      };
      const startEnteringFade = (entry: Entry, durationMs: number) => {
        this.stopEnteringAnimation(entry);
        const animation = entry.node.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: durationMs,
          easing: "linear",
          fill: "forwards",
        });
        const finish = () => {
          const state = this.enteringAnimations.get(entry);
          if (!state || state.animation !== animation) return;
          clearTimeout(state.timer);
          this.enteringAnimations.delete(entry);
          if (this.active.get(entry.layer.blockId) === entry)
            entry.node.style.opacity = "1";
          animation.cancel();
        };
        const timer = setTimeout(finish, durationMs + 100);
        this.enteringAnimations.set(entry, { animation, timer });
        void animation.finished.then(finish, finish);
      };
      const startExitingFade = (
        entry: Entry,
        controlled: boolean,
        durationMs: number,
        callOutHook: boolean,
      ) => {
        const from = Number(getComputedStyle(entry.node).opacity);
        const startOpacity = Number.isFinite(from) ? from : 1;
        this.stopEnteringAnimation(entry);
        const stop = new AbortController();
        const animation = entry.node.animate(
          [{ opacity: startOpacity }, { opacity: 0 }],
          {
            duration: durationMs,
            easing: "linear",
            fill: "forwards",
          },
        );
        const record: {
          animation?: Animation;
          timer?: ReturnType<typeof setTimeout>;
          stop: AbortController;
        } = { animation, stop };
        this.exiting.set(entry, record);
        const complete = async () => {
          if (this.exiting.get(entry) !== record) return;
          clearTimeout(record.timer);
          if (stop.signal.aborted) return;
          entry.node.style.opacity = "0";
          animation.cancel();
          if (entry.html && !stop.signal.aborted) {
            if (controlled) await entry.html.command("cut").catch(() => {});
            else if (callOutHook)
              await entry.html.command("out").catch(() => {});
          }
          if (this.exiting.get(entry) === record) {
            this.exiting.delete(entry);
            this.destroy(entry);
          }
        };
        record.timer = setTimeout(() => void complete(), durationMs + 100);
        void animation.finished.then(
          () => void complete(),
          () => void complete(),
        );
      };
      this.canvas.style.display = "none";
      for (const start of motionStarts) start();
      this.native.cut();
      this.host.style.display = "block";
      this.scale();
      const transitioning =
        candidate.action?.kind === "position" ||
        candidate.action?.kind === "take" ||
        candidate.action?.kind === "out" ||
        candidate.action?.kind === "next";
      const tasks: Promise<void>[] = [];
      for (const [index, blockId] of candidate.snapshot.paintOrder.entries()) {
        const entry = candidate.entries.get(blockId) as Entry;
        entry.layer = candidate.snapshot.layers.find(
          (layer) => layer.blockId === blockId,
        ) as PlayoutOutputSnapshotLayer;
        entry.node.style.zIndex = String(index);
        entry.html?.setPlayback(true);
        if (
          candidate.owned.has(entry) &&
          transitioning &&
          entry.layer.block.transitions?.in.kind === "fade"
        )
          startEnteringFade(entry, entry.layer.block.transitions.in.durationMs);
        else if (
          candidate.owned.has(entry) &&
          transitioning &&
          entry.layer.block.transitions?.in.kind !== "builtin"
        )
          tasks.push(animate(entry, "in"));
        else if (!this.enteringAnimations.has(entry))
          entry.node.style.opacity = "1";
      }
      for (const start of htmlStarts) tasks.push(start());
      for (const entry of leaving) {
        const controlled =
          isHtmlPlayoutInput(entry.layer.input) &&
          !!entry.layer.input.document.playoutMotion;
        const outKind = entry.layer.block.transitions?.out.kind;
        if (
          !entry.motion &&
          transitioning &&
          entry.layer.block.transitions?.out.kind === "fade" &&
          (!controlled || outKind !== "builtin")
        ) {
          startExitingFade(
            entry,
            controlled,
            entry.layer.block.transitions.out.durationMs,
            transitioning,
          );
          continue;
        }
        tasks.push(
          (async () => {
            if (controlled && entry.html) {
              if (
                transitioning &&
                entry.layer.block.transitions?.out.kind === "builtin"
              ) {
                const result = await entry.html.command("out");
                if (result.visible || entry.fault)
                  throw new Error(entry.fault || "output_html_out_mismatch");
                if (current()) entry.node.style.opacity = "0";
              } else {
                if (transitioning) await animate(entry, "out");
                if (current()) await entry.html.command("cut");
              }
              return;
            }
            // Undeclared publications retain their historical lifecycle order.
            await Promise.all([
              transitioning && entry.layer.block.transitions
                ? animate(entry, "out")
                : Promise.resolve(),
              transitioning && entry.motion
                ? entry.motion.out()
                : Promise.resolve(),
            ]);
            if (!current()) return;
            if (transitioning && entry.html) {
              const result = await entry.html.command("out");
              if (result.visible || entry.fault)
                throw new Error(entry.fault || "output_html_out_mismatch");
            }
          })(),
        );
      }
      // Layers have been activated and transition tasks launched. This callback
      // observes compositor activation, not physical pixels or completion.
      if (current()) onStarted?.();
      await Promise.all(tasks);
      if (!current())
        return { status: "blocked" as const, reason: "output_superseded" };
      // Reorder by stacking level: moving an iframe's ancestor in the DOM
      // recreates its browsing context and loses the prepared HTML realm.
      for (const entry of this.active.values())
        if (
          candidate.entries.get(entry.layer.blockId) !== entry &&
          !this.exiting.has(entry)
        )
          this.destroy(entry);
      for (const [index, blockId] of candidate.snapshot.paintOrder.entries()) {
        const entry = candidate.entries.get(blockId) as Entry;
        entry.layer = candidate.snapshot.layers.find(
          (l) => l.blockId === blockId,
        ) as PlayoutOutputSnapshotLayer;
        entry.node.style.zIndex = String(index);
        if (!this.enteringAnimations.has(entry)) entry.node.style.opacity = "1";
      }
      this.active = candidate.entries;
      candidate.owned.clear();
      this.canvas.style.display = "none";
      this.host.style.display = "block";
      this.scale();
      this.native.cut();
      this.paintWhiteboard(candidate.snapshot);
      await (candidate.action?.kind === "cut" ? paintCut() : paint());
      if (!current())
        return { status: "blocked" as const, reason: "output_superseded" };
      this.candidate = null;
      this.state = {
        output: { status: "committed", digest },
        candidate: { status: "idle" },
      };
      this.notify();
      return { status: "committed" as const, digest };
    } catch (error) {
      if (!current())
        return { status: "blocked" as const, reason: "output_superseded" };
      const reason = error instanceof Error ? error.message : String(error);
      this.cancel();
      this.state = {
        output: { status: "invalid", digest: null, reason },
        candidate: { status: "failed" },
      };
      this.notify();
      return { status: "blocked" as const, reason };
    }
  }
  cut() {
    this.boardCanvas?.remove();
    this.boardCanvas = null;
    this.boardKey = "";
    this.cancel();
    this.flushExiting();
    for (const entry of this.active.values()) this.destroy(entry);
    this.active.clear();
    this.host.style.display = "none";
    this.canvas.style.display = "";
    this.native.cut();
    this.state = {
      output: { status: "blank", digest: null },
      candidate: { status: "idle" },
    };
    if (this.mixed) this.notify();
    return this.getState();
  }
  motionSamples(): PlayoutMotionSample[] {
    return [...this.active.values()].flatMap((entry) =>
      entry.motion ? [entry.motion.sample(entry.layer.blockId)] : [],
    );
  }
  freeze() {
    for (const animation of this.animations) {
      try {
        animation.commitStyles();
      } catch {}
    }
    for (const [entry, running] of this.enteringAnimations) {
      try {
        running.animation.commitStyles();
      } catch {}
      clearTimeout(running.timer);
      running.animation.cancel();
      this.enteringAnimations.delete(entry);
    }
    this.flushExiting();
    this.cancel();
    for (const entry of this.active.values()) {
      entry.motion?.freeze();
      entry.html?.setPlayback(false);
    }
  }
  dispose() {
    if (this.disposed) return;
    this.cut();
    this.disposed = true;
    this.native.dispose();
    this.resize.disconnect();
    this.host.remove();
    this.state = {
      output: { status: "disposed", digest: null },
      candidate: { status: "disposed" },
    };
    if (this.mixed) this.notify();
  }
}
