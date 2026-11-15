import {
  canonicalJson,
  inputKey,
  MotionPlayback,
  type NativeMotionRenderInput,
  nativeMotionInputKey,
  nativeMotionRenderInputSchema,
  parseRenderInput,
  type RenderInput,
} from "@webcg/contracts";
import {
  type AssetFetcher,
  type FrameState,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE,
  SceneRuntime,
} from "@webcg/scene";

export type PreviewInput = RenderInput | NativeMotionRenderInput;
const isMotion = (input: PreviewInput): input is NativeMotionRenderInput =>
  "kind" in input && input.kind === "native-motion";
const previewKey = (input: PreviewInput) =>
  isMotion(input) ? nativeMotionInputKey(input) : inputKey(input);
export type CompositionLayer = { id: string; input: PreviewInput };
export type CompositionState = {
  status: "loading" | "ready" | "error";
  key: string;
  failedIds: string[];
  reason?: string;
  renderPixels?: number;
};
type Viewport = { width: number; height: number; dpr: number };
type Expected = { input: PreviewInput; inputKey: string; renderKey: string };
type Entry = {
  canvas: HTMLCanvasElement;
  runtime: SceneRuntime;
  renderKey: string | null;
  viewportKey: string | null;
  state: FrameState;
  onLost: () => void;
  preparedKey: string | null;
  preparing: boolean;
  motion: MotionPlayback | null;
  motionComplete: boolean;
};
type Request = {
  key: string;
  order: string[];
  expected: Map<string, Expected>;
  viewport: Viewport;
  width: number;
  height: number;
  failed: boolean;
  committed: boolean;
  notified: boolean;
};

/** Identity includes the explicit paint order, never cuesheet depth or parent IDs. */
export function compositionKey(
  layers: CompositionLayer[],
  paintOrder: string[],
  viewport: Viewport,
): string {
  return canonicalJson({
    layers: layers
      .map((layer) => ({ id: layer.id, input: previewKey(layer.input) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    paintOrder,
    viewport,
  });
}

/** Independent scenes retain their own Runtime, coordinates and compositing boundaries.
 * Only fully prepared frames enter the public canvas, together in explicit paint order. */
export class CompositionRenderer {
  private readonly entries = new Map<string, Entry>();
  private readonly stage = document.createElement("canvas");
  private current: Request | null = null;
  private running = false;
  private raf: number | null = null;
  private painting = false;
  private disposed = false;
  private playing: boolean;
  private readonly onLost = () => {
    if (this.current)
      this.fail(this.current.order, "합성 미리보기 화면을 다시 준비하세요.");
  };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callback: (state: CompositionState) => void,
    private readonly options: {
      fetchAsset: AssetFetcher;
      frozenProgram?: boolean;
      playing?: boolean;
      /** Personal text editing may retain the last frame within an explicit scope. */
      retainFrame?: boolean;
    },
  ) {
    this.playing = options.playing ?? true;
    this.stage.width = this.stage.height = 0;
    this.canvas.addEventListener("contextlost", this.onLost);
  }

  update(
    layers: CompositionLayer[],
    paintOrder: string[],
    viewport: Viewport,
  ): void {
    if (this.disposed) return;
    let key = "";
    try {
      key = compositionKey(layers, paintOrder, viewport);
      // An equivalent request must neither blank a ready frame nor restart a
      // pending preparation. Explicit clear, failure and retry still work.
      if (
        this.current?.key === key &&
        !this.current.failed &&
        (!this.current.committed ||
          (this.canvas.width === this.current.width &&
            this.canvas.height === this.current.height))
      )
        return;
      this.stopAnimation();
      this.current = null;
      if (!this.options.retainFrame) this.clearOutput();
      const ids = new Set(layers.map((layer) => layer.id));
      if (
        layers.length > (this.options.frozenProgram ? 16 : 8) ||
        ids.size !== layers.length ||
        layers.some((layer) => !layer.id || layer.id.length > 160) ||
        paintOrder.length !== layers.length ||
        new Set(paintOrder).size !== layers.length ||
        paintOrder.some((id) => !ids.has(id))
      )
        throw new Error("최대 8개 그래픽의 합성 순서를 확인하세요.");
      // Clearing a selection also works while the host is hidden or has no size.
      if (!layers.length) {
        this.clearOutput();
        for (const [id, entry] of this.entries) this.release(id, entry);
        this.callback({ status: "ready", key, failedIds: [] });
        return;
      }
      const { width, height, dpr } = viewport;
      if (
        ![width, height, dpr].every(
          (value) => Number.isFinite(value) && value > 0,
        )
      )
        throw new Error("미리보기 화면 크기를 확인하세요.");
      const backingWidth = Math.round(width * dpr);
      const backingHeight = Math.round(height * dpr);
      if (
        this.canvas.width !== backingWidth ||
        this.canvas.height !== backingHeight
      )
        this.clearOutput();
      const pixels = backingWidth * backingHeight;
      // Every retained scene canvas, stage and public canvas, plus one active render
      // frame. Rendering is sequential and Runtime node caches are disabled below.
      if (
        !Number.isSafeInteger(pixels) ||
        backingWidth < 1 ||
        backingHeight < 1 ||
        backingWidth > MAX_RENDER_SIDE ||
        backingHeight > MAX_RENDER_SIDE ||
        pixels * (layers.length + 3) > MAX_RENDER_PIXELS
      )
        throw new Error("합성 미리보기의 화면 메모리 한도를 넘었습니다.");
      const expected = new Map<string, Expected>();
      let sceneSize: { width: number; height: number } | undefined;
      for (const layer of layers) {
        const input = isMotion(layer.input)
          ? nativeMotionRenderInputSchema.parse(layer.input)
          : parseRenderInput(layer.input);
        if (isMotion(input) && this.options.frozenProgram)
          throw new Error("모션 송출 실행은 아직 지원하지 않습니다.");
        const scene = isMotion(input) ? input.input.document : input.document;
        if (
          !this.options.frozenProgram &&
          sceneSize &&
          (scene.width !== sceneSize.width || scene.height !== sceneSize.height)
        )
          throw new Error(
            "그래픽의 원본 화면 크기가 다릅니다. 같은 크기의 그래픽으로 미리보세요.",
          );
        sceneSize = scene;
        const sourceKey = previewKey(input);
        expected.set(layer.id, {
          input,
          inputKey: sourceKey,
          renderKey: canonicalJson([sourceKey, viewport]),
        });
      }
      for (const [id, entry] of this.entries) {
        if (!ids.has(id)) this.release(id, entry);
      }
      // Viewport changes must not retain the preceding, potentially larger canvases.
      const viewportKey = canonicalJson(viewport);
      for (const entry of this.entries.values()) {
        if (
          entry.viewportKey !== viewportKey ||
          (entry.state.status === "ready" &&
            (entry.canvas.width !== backingWidth ||
              entry.canvas.height !== backingHeight))
        ) {
          entry.canvas.width = entry.canvas.height = 0;
          entry.renderKey = null;
        }
      }
      this.current = {
        key,
        order: [...paintOrder],
        expected,
        viewport: { ...viewport },
        width: backingWidth,
        height: backingHeight,
        failed: false,
        committed: false,
        notified: false,
      };
      this.callback({ status: "loading", key, failedIds: [] });
      for (const layer of layers)
        if (!this.entries.has(layer.id))
          this.entries.set(layer.id, this.createEntry(layer.id));
      this.commit();
      this.pump();
    } catch (error) {
      this.stopAnimation();
      this.current = null;
      this.clearOutput();
      this.callback({
        status: "error",
        key,
        failedIds: layers.map((layer) => layer.id),
        reason:
          error instanceof Error && !("issues" in error)
            ? error.message
            : "합성할 그래픽 입력을 확인하세요.",
      });
    }
  }

  private createEntry(id: string): Entry {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    const entry: Entry = {
      canvas,
      renderKey: null,
      viewportKey: null,
      state: { status: "idle", key: null },
      preparedKey: null,
      preparing: false,
      motion: null,
      motionComplete: true,
      runtime: new SceneRuntime(
        canvas,
        (state) => {
          if (this.disposed || this.entries.get(id) !== entry) return;
          entry.state = state;
          const expected = this.current?.expected.get(id);
          if (!expected || expected.renderKey !== entry.renderKey) return;
          if (state.status === "error" || state.status === "disposed")
            this.fail(
              [id],
              state.status === "error" &&
                state.diagnostics.some(
                  (d) => d.code === "render_budget_exceeded",
                )
                ? "그래픽의 확대·효과 범위가 출력 한도를 넘었습니다. 크기나 효과를 줄이세요."
                : "그래픽 미리보기를 준비하지 못했습니다. 다시 확인하세요.",
            );
          else if (!entry.preparing && !this.painting) this.commit();
        },
        this.options,
      ),
      onLost: () => {
        entry.state = {
          status: "error",
          key: null,
          error: "context_lost",
          diagnostics: [],
        };
        if (this.current?.expected.has(id))
          this.fail([id], "그래픽 미리보기 화면을 다시 준비하세요.");
      },
    };
    canvas.addEventListener("contextlost", entry.onLost);
    return entry;
  }

  /** Keep at most one Runtime's transient draw buffers alive at a time. */
  private pump(): void {
    const request = this.current;
    if (
      this.disposed ||
      this.running ||
      !request ||
      request.failed ||
      request.committed
    )
      return;
    for (const id of request.order) {
      const expected = request.expected.get(id);
      const entry = this.entries.get(id);
      if (!expected || !entry) return;
      if (
        entry.renderKey === expected.renderKey &&
        entry.state.status === "ready" &&
        entry.preparedKey === expected.inputKey &&
        entry.canvas.width === request.width &&
        entry.canvas.height === request.height
      )
        continue;
      this.running = true;
      entry.renderKey = expected.renderKey;
      entry.viewportKey = canonicalJson(request.viewport);
      entry.preparing = true;
      entry.preparedKey = null;
      entry.motion = null;
      const prepare = isMotion(expected.input)
        ? entry.runtime.prepareMotion.bind(entry.runtime)
        : entry.runtime.render.bind(entry.runtime);
      void prepare(
        expected.input,
        { ...request.viewport, left: 0, top: 0 },
        undefined,
        { cache: false },
      )
        .then((state) => {
          if (
            this.entries.get(id) !== entry ||
            entry.renderKey !== expected.renderKey ||
            state.status !== "ready" ||
            state.key !== expected.inputKey
          )
            return;
          entry.preparedKey = expected.inputKey;
          if (isMotion(expected.input)) {
            entry.motion = new MotionPlayback(
              expected.inputKey,
              expected.input.program,
            );
            const sample = entry.motion.seek(
              expected.input.startStepId,
              0,
              performance.now(),
            );
            entry.motionComplete = sample.snapshot.timeMs >= sample.durationMs;
            if (sample.frame)
              entry.runtime.renderMotionFrame(
                sample.frame,
                expected.inputKey,
                null,
                sample.background,
              );
          }
        })
        .catch(() => {
          if (
            this.entries.get(id) === entry &&
            this.current?.expected.get(id)?.renderKey === entry.renderKey
          )
            this.fail(
              [id],
              "그래픽 미리보기를 준비하지 못했습니다. 다시 확인하세요.",
            );
        })
        .finally(() => {
          entry.preparing = false;
          this.running = false;
          this.commit();
          this.pump();
        });
      return;
    }
  }

  private commit(): void {
    const request = this.current;
    if (this.disposed || !request || request.failed || request.committed)
      return;
    const frames: Entry[] = [];
    for (const id of request.order) {
      const entry = this.entries.get(id);
      const expected = request.expected.get(id);
      if (
        !entry ||
        !expected ||
        entry.preparing ||
        entry.renderKey !== expected.renderKey ||
        entry.state.status !== "ready" ||
        entry.preparedKey !== expected.inputKey
      )
        return;
      if (
        entry.canvas.width !== request.width ||
        entry.canvas.height !== request.height
      )
        return;
      // Runtime does not accept an external buffer budget. Check its actual layout/
      // effects receipt before exposing a result, in addition to the frame preflight.
      if (
        (entry.state.buffers.motionPeakPixels ??
          entry.state.buffers.plannedPeakPixels) +
          request.width * request.height * (request.order.length + 2) >
        MAX_RENDER_PIXELS
      ) {
        this.fail([id], "그래픽 효과를 포함한 합성 메모리 한도를 넘었습니다.");
        return;
      }
      frames.push(entry);
    }
    try {
      if (frames.length) {
        this.stage.width = request.width;
        this.stage.height = request.height;
        const stage = this.stage.getContext("2d", { colorSpace: "srgb" });
        if (!stage || stage.isContextLost())
          throw new Error("canvas_unavailable");
        stage.globalAlpha = 1;
        stage.globalCompositeOperation = "source-over";
        for (const entry of frames) {
          if (entry.canvas.getContext("2d")?.isContextLost())
            throw new Error("canvas_unavailable");
          stage.drawImage(entry.canvas, 0, 0);
        }
        if (stage.isContextLost()) throw new Error("canvas_unavailable");
        this.canvas.width = request.width;
        this.canvas.height = request.height;
        this.canvas.style.width = `${request.viewport.width}px`;
        this.canvas.style.height = `${request.viewport.height}px`;
        const output = this.canvas.getContext("2d", { colorSpace: "srgb" });
        if (!output || output.isContextLost())
          throw new Error("canvas_unavailable");
        output.globalAlpha = 1;
        output.globalCompositeOperation = "source-over";
        output.drawImage(this.stage, 0, 0);
        if (output.isContextLost()) throw new Error("canvas_unavailable");
      }
      request.committed = true;
      if (!request.notified) {
        request.notified = true;
        this.callback({
          status: "ready",
          key: request.key,
          failedIds: [],
          renderPixels:
            request.width * request.height * (frames.length + 2) +
            Math.max(
              ...frames.map((entry) =>
                entry.state.status === "ready"
                  ? (entry.state.buffers.motionPeakPixels ??
                    entry.state.buffers.plannedPeakPixels)
                  : 0,
              ),
            ),
        });
      }
      this.animate();
    } catch {
      this.fail(
        request.order,
        "합성 미리보기를 그리지 못했습니다. 다시 확인하세요.",
      );
    } finally {
      this.stage.width = this.stage.height = 0;
    }
  }

  private stopAnimation(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    for (const entry of this.entries.values())
      entry.motion?.pause(performance.now());
  }

  /** A mixed preview prepares at time zero; its host starts every native plane
   * with one clock only after the HTML show receipts have arrived. */
  setPlaying(playing: boolean, at = performance.now()): void {
    if (this.disposed || this.playing === playing) return;
    this.playing = playing;
    if (!playing) this.stopAnimation();
    else {
      for (const entry of this.entries.values())
        if (entry.motion && !entry.motionComplete) entry.motion.resume(at);
      this.animate();
    }
  }

  private animate(): void {
    const request = this.current;
    if (
      this.disposed ||
      !this.playing ||
      !request ||
      request.failed ||
      !request.committed ||
      this.raf !== null ||
      this.painting
    )
      return;
    const now = performance.now();
    const moving = request.order.filter((id) => {
      const entry = this.entries.get(id);
      return entry?.motion && !entry.motionComplete;
    });
    if (!moving.length) return;
    // Completion follows the last painted sample, not an unpainted clock read.
    for (const id of moving) {
      const motion = this.entries.get(id)?.motion;
      if (motion && !motion.sample(now).snapshot.playing) motion.resume(now);
    }
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      if (this.current !== request || request.failed || this.disposed) return;
      this.painting = true;
      request.committed = false;
      try {
        const at = performance.now();
        for (const id of request.order) {
          const entry = this.entries.get(id);
          if (!entry?.motion || !entry.preparedKey || entry.motionComplete)
            continue;
          const sample = entry.motion.sample(at);
          entry.motionComplete = sample.snapshot.timeMs >= sample.durationMs;
          if (sample.frame)
            entry.runtime.renderMotionFrame(
              sample.frame,
              entry.preparedKey,
              null,
              sample.background,
            );
          if (request.failed) break;
        }
      } catch {
        this.fail(request.order, "모션 미리보기를 다시 준비하세요.");
      } finally {
        this.painting = false;
      }
      this.commit();
    });
  }

  private fail(ids: string[], reason: string): void {
    const request = this.current;
    if (this.disposed || !request || request.failed) return;
    request.failed = true;
    this.stopAnimation();
    this.clearOutput();
    this.callback({
      status: "error",
      key: request.key,
      failedIds: [...ids],
      reason,
    });
  }

  private clearOutput(): void {
    this.canvas.width = this.canvas.height = 0;
    this.stage.width = this.stage.height = 0;
  }

  /** Hide an incomplete selection while retaining unchanged parents' prepared scenes. */
  clear(keepIds?: readonly string[]): void {
    if (this.disposed) return;
    this.stopAnimation();
    this.current = null;
    this.clearOutput();
    if (keepIds) {
      const keep = new Set(keepIds);
      for (const [id, entry] of this.entries)
        if (!keep.has(id)) this.release(id, entry);
    }
    this.callback({ status: "loading", key: "", failedIds: [] });
  }

  private release(id: string, entry: Entry): void {
    this.entries.delete(id);
    entry.canvas.removeEventListener("contextlost", entry.onLost);
    entry.runtime.dispose();
    entry.canvas.width = entry.canvas.height = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopAnimation();
    this.disposed = true;
    this.current = null;
    this.canvas.removeEventListener("contextlost", this.onLost);
    for (const [id, entry] of this.entries) this.release(id, entry);
    this.clearOutput();
  }
}
