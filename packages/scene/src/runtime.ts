import {
  GraphicDefinitionRegistry,
  inputKey,
  type MaterializedGraphic,
  materializeGraphicInstance,
  nativeMotionInputKey,
  nativeMotionRenderInputSchema,
  parseGraphicRequest,
  parseRenderInput,
  projectSceneMotionFrame,
  type RenderInput,
  type ResolvedField,
  type ResolvedSceneData,
  resolveSceneData,
  sceneMotionFrameKey,
  walkElements,
} from "@webcg/contracts";
import { type AssetFetcher, AssetStore, type PreparedAssets } from "./assets";
import { resolveSceneAutoBoxes } from "./auto-box-scene";
import { type CacheReceipt, NodeCache } from "./cache";
import {
  type CompositeNode,
  MAX_RENDER_PIXELS,
  planCompositing,
  probeBlendModes,
  RenderBuffers,
  RenderPreparationError,
} from "./compositing";
import {
  type Camera,
  DEFAULT_CAMERA,
  type Transform,
  type Viewport,
  viewportTransform,
} from "./coordinates";
import { drawScene, type TextLayout } from "./draw";
import { probeMaskCompositing } from "./effects";
import { type NodeGeometry, sceneGeometry } from "./geometry";
import {
  type Diagnostic,
  ImagePreparationError,
  type ImageReceipt,
  imageOutputScales,
  motionImageOutputScales,
} from "./images";
import {
  LayoutError,
  type LayoutReceipt,
  type LayoutStats,
  solveLayout,
} from "./layout";
import { planMotionCompositing } from "./motion-budget";
import { configureTextContext } from "./text-context";

export interface InstanceReceipt {
  key: string;
  provenance: MaterializedGraphic["provenance"];
}

export type FrameState =
  | { status: "idle" | "loading" | "disposed"; key: null }
  | { status: "error"; key: null; error: string; diagnostics: Diagnostic[] }
  | {
      status: "ready";
      key: string;
      /** Present only for a sampled frame of a separately prepared static input. */
      motion?: { baseKey: string };
      instance: InstanceReceipt | null;
      revision: number;
      dataRevision: number;
      transform: Transform;
      text: TextLayout[];
      fields: ResolvedField[];
      images: ImageReceipt[];
      diagnostics: Diagnostic[];
      bitmapPixels: number;
      cache: CacheReceipt & { managedPeakPixels: number };
      /** Wall-clock JS/Canvas submission timings; excludes subscriber work and PNG capture. */
      timings: { prepareMs: number; drawMs: number; totalMs: number };
      compositing: CompositeNode[];
      buffers: {
        plannedPeakPixels: number;
        peakPixels: number;
        livePixels: number;
        motionPeakPixels?: number;
      };
      geometry: NodeGeometry[];
      layout: { nodes: LayoutReceipt[]; stats: LayoutStats };
      width: number;
      height: number;
    };
export type ReadyFrame = Extract<FrameState, { status: "ready" }>;

interface PreparedFrame {
  input: RenderInput;
  data: ResolvedSceneData;
  assets: PreparedAssets;
  base: ReadyFrame;
  backingScale: { x: number; y: number };
  imageScales: ReturnType<typeof imageOutputScales>;
  reservedPixels: number;
  cacheEnabled: boolean;
  contextEpoch: number;
  generation: number;
}

export interface RenderOptions {
  cache?: boolean;
  /** Re-fetch/re-validate assets and bypass all rendered results. */
  forcePrepare?: boolean;
  /** Canvases retained by a host compositor while this private layer is prepared. */
  reservedPixels?: number;
}

export class SceneRuntime {
  private generation = 0;
  private disposed = false;
  private blendVerified = false;
  private masksVerified = false;
  private assets: AssetStore;
  private readonly cache = new NodeCache();
  private frameIdentity: string | null = null;
  private frameDigest: string | null = null;
  private proofTask: Promise<string | null> | null = null;
  private readonly canvasObserver: MutationObserver;
  private contextEpoch = 0;
  private readonly invalidateFrame = () => {
    this.contextEpoch++;
    this.preparedFrame = null;
    this.frameIdentity = null;
    this.frameDigest = null;
    this.cache.clear();
  };
  private readonly definitions = new GraphicDefinitionRegistry();
  private definitionLease: { release: () => void } | null = null;
  private state: FrameState = { status: "idle", key: null };
  private preparedFrame: PreparedFrame | null = null;
  constructor(
    private canvas: HTMLCanvasElement,
    private onState: (state: FrameState) => void = () => {},
    private options?: { assetTimeoutMs?: number; fetchAsset?: AssetFetcher },
  ) {
    this.assets = new AssetStore(options?.assetTimeoutMs, options?.fetchAsset);
    this.canvasObserver = new MutationObserver(this.invalidateFrame);
    this.canvasObserver.observe(canvas, {
      attributes: true,
      attributeFilter: ["width", "height"],
    });
    canvas.addEventListener("contextlost", this.invalidateFrame);
    canvas.addEventListener("contextrestored", this.invalidateFrame);
  }
  /** No retained pixel snapshot: a bounded readback checks the exclusively owned canvas. */
  private fingerprint(): Promise<string | null> {
    const epoch = this.contextEpoch;
    const context = this.canvas.getContext("2d");
    if (!context || context.isContextLost()) return Promise.resolve(null);
    try {
      const pixels = context.getImageData(
        0,
        0,
        this.canvas.width,
        this.canvas.height,
      ).data;
      const task = crypto.subtle.digest("SHA-256", pixels).then(
        (bytes) =>
          epoch !== this.contextEpoch || context.isContextLost()
            ? null
            : Array.from(new Uint8Array(bytes), (byte) =>
                byte.toString(16).padStart(2, "0"),
              ).join(""),
        () => null,
      );
      this.proofTask = task;
      return task.finally(() => {
        if (this.proofTask === task) this.proofTask = null;
      });
    } catch {
      return Promise.resolve(null);
    }
  }
  getState(): FrameState {
    return this.state;
  }
  private publish(state: FrameState) {
    this.state = state;
    this.onState(state);
  }
  private clear() {
    const context = this.canvas.getContext("2d");
    context?.resetTransform();
    context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
  async render(
    value: unknown,
    viewport: Viewport,
    camera: Camera = DEFAULT_CAMERA,
    options: RenderOptions = {},
  ): Promise<FrameState> {
    return this.renderRequest(value, false, viewport, camera, options);
  }
  async renderGraphic(
    value: unknown,
    viewport: Viewport,
    camera: Camera = DEFAULT_CAMERA,
    options: RenderOptions = {},
  ): Promise<FrameState> {
    return this.renderRequest(value, true, viewport, camera, options);
  }
  /** Prepare a fixed motion input, including its maximum photo resolution.
   * This renders a private design frame; the caller owns visibility and TAKE. */
  async prepareMotion(
    value: unknown,
    viewport: Viewport,
    camera: Camera = DEFAULT_CAMERA,
    options: RenderOptions = {},
  ): Promise<FrameState> {
    return this.renderRequest(value, false, viewport, camera, options, true);
  }
  private async renderRequest(
    value: unknown,
    graphic: boolean,
    viewport: Viewport,
    camera: Camera,
    options: RenderOptions,
    motion = false,
  ): Promise<FrameState> {
    if (this.disposed) throw new Error("해제된 Runtime입니다.");
    // A host may resize then request preparation in the same task. Consume
    // those resets before capturing the epoch; otherwise their queued observer
    // invalidates the newly prepared motion frame after the first await.
    if (this.canvasObserver.takeRecords().length) this.invalidateFrame();
    const generation = ++this.generation;
    const contextEpoch = this.contextEpoch;
    const previousPrepared = this.preparedFrame;
    this.preparedFrame = null;
    const previous = this.state.status === "ready" ? this.state : null;
    const previousIdentity = this.frameIdentity;
    const previousDigest = this.frameDigest;
    this.frameIdentity = null;
    this.frameDigest = null;
    this.cache.cancelPending();
    const previousLease = this.definitionLease;
    this.definitionLease = null;
    let lease: { release: () => void } | null = null;
    this.assets.invalidate();
    this.publish({ status: "loading", key: null });
    const started = performance.now();
    let buffers: RenderBuffers | undefined;
    try {
      const reservedPixels = options.reservedPixels ?? 0;
      if (
        !Number.isSafeInteger(reservedPixels) ||
        reservedPixels < 0 ||
        reservedPixels > MAX_RENDER_PIXELS
      )
        throw new RenderPreparationError({
          code: "render_budget_exceeded",
          path: "viewport",
          message: "합성 호스트의 화면 메모리 예약값을 확인하세요.",
        });
      // A new generation waits for the preceding bounded readback to release its bytes.
      // Superseded draws never overlap their work buffers with that verification array.
      await this.proofTask;
      if (generation !== this.generation || this.disposed) return this.state;
      if (options.forcePrepare) {
        this.cache.clear();
        this.assets.dispose();
        this.assets = new AssetStore(
          this.options?.assetTimeoutMs,
          this.options?.fetchAsset,
        );
      }
      const request = graphic ? parseGraphicRequest(value) : null;
      const materialized = request ? materializeGraphicInstance(request) : null;
      if (request) lease = this.definitions.acquire(request.definition);
      previousLease?.release();
      const motionInput = motion
        ? nativeMotionRenderInputSchema.parse(value)
        : null;
      const authoredInput =
        motionInput?.input ?? materialized?.input ?? parseRenderInput(value);
      const instance = materialized
        ? { key: materialized.instanceKey, provenance: materialized.provenance }
        : null;
      const data = resolveSceneData(authoredInput);
      const key = motionInput
        ? nativeMotionInputKey(motionInput)
        : inputKey(authoredInput);
      const needsFonts = Array.from(
        walkElements(authoredInput.document.elements),
      ).some(
        ({ node }) =>
          (node.type === "text" && node.layoutText !== null) ||
          (node.type === "group" && !!node.autoBox),
      );
      const fonts = needsFonts
        ? await this.assets.prepareFonts(authoredInput.document)
        : undefined;
      if (generation !== this.generation || this.disposed) return this.state;
      const measurementCanvas = needsFonts
        ? document.createElement("canvas")
        : null;
      let layout: ReturnType<typeof solveLayout>;
      try {
        if (measurementCanvas)
          measurementCanvas.width = measurementCanvas.height = 1;
        const context = measurementCanvas?.getContext("2d");
        const autoDocument = resolveSceneAutoBoxes(
          authoredInput.document,
          data.text,
          (node, text, size, spacing, style) => {
            if (!context || !fonts)
              throw Error("자동 상자 서체를 준비하지 못했습니다.");
            configureTextContext(
              context,
              authoredInput.document,
              fonts,
              { ...node, fontSize: size, letterSpacing: spacing },
              style,
            );
            context.textAlign = "left";
            context.textBaseline = "alphabetic";
            context.textRendering = "geometricPrecision";
            const m = context.measureText(text);
            return {
              width: m.width,
              ascent: Math.max(
                m.actualBoundingBoxAscent,
                m.fontBoundingBoxAscent ?? 0,
              ),
              descent: Math.max(
                m.actualBoundingBoxDescent,
                m.fontBoundingBoxDescent ?? 0,
              ),
              left: m.actualBoundingBoxLeft,
              right: m.actualBoundingBoxRight,
            };
          },
        );
        layout = solveLayout(
          autoDocument,
          (node, text, style) => {
            if (!context || !fonts)
              throw new Error("텍스트 측정 Canvas를 준비하지 못했습니다.");
            configureTextContext(
              context,
              authoredInput.document,
              fonts,
              node,
              style,
            );
            const m = context.measureText(text);
            return node.appearance?.text &&
              node.layoutItem?.width.mode === "hug"
              ? m.width +
                  2 *
                    Math.max(
                      0,
                      m.actualBoundingBoxLeft,
                      m.actualBoundingBoxRight - m.width,
                    )
              : m.width;
          },
          data.text,
          (node, text) => {
            if (!context || !fonts)
              throw Error("기준선 서체를 준비하지 못했습니다.");
            configureTextContext(context, authoredInput.document, fonts, node);
            context.textBaseline = "alphabetic";
            const m = context.measureText(text);
            return Math.max(
              node.fontSize,
              m.actualBoundingBoxAscent,
              m.fontBoundingBoxAscent ?? 0,
            );
          },
        );
      } finally {
        if (measurementCanvas)
          measurementCanvas.width = measurementCanvas.height = 0;
      }
      const authoredNodes = new Map(
        Array.from(
          walkElements(authoredInput.document.elements),
          ({ node }) => [node.id, node],
        ),
      );
      for (const receipt of layout.receipts) {
        const node = authoredNodes.get(receipt.nodeId);
        if (node)
          receipt.authored = {
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
          };
      }
      // Solved coordinates are transient. Never parse or key them as authored input.
      const input = {
        ...authoredInput,
        document: { ...authoredInput.document, elements: layout.tree },
      };
      const geometry = sceneGeometry(input.document);
      // left/top belong to pointer conversion; the canvas itself starts at (0, 0).
      const transform = viewportTransform(
        input.document,
        { ...viewport, left: 0, top: 0 },
        camera,
      );
      const width = Math.round(viewport.width * viewport.dpr);
      const height = Math.round(viewport.height * viewport.dpr);
      const backingScale = {
        x: width / viewport.width,
        y: height / viewport.height,
      };
      const view: import("./geometry").Matrix = [
        backingScale.x * transform.scale,
        0,
        0,
        backingScale.y * transform.scale,
        backingScale.x * transform.x,
        backingScale.y * transform.y,
      ];
      const plan = planCompositing(input.document, { width, height }, view);
      const motionPlan = motionInput
        ? planMotionCompositing(
            input.document,
            motionInput.program,
            { width, height },
            view,
          )
        : null;
      if (motionInput) {
        const output = input.output;
        const native = viewportTransform(input.document, {
          left: 0,
          top: 0,
          width: output.width,
          height: output.height,
          dpr: 1,
        });
        planMotionCompositing(input.document, motionInput.program, output, [
          native.scale,
          0,
          0,
          native.scale,
          native.x,
          native.y,
        ]);
      }
      const plannedPeak = motionPlan?.peakPixels ?? plan.peakPixels;
      if (plannedPeak + reservedPixels > MAX_RENDER_PIXELS)
        throw new RenderPreparationError({
          code: "render_budget_exceeded",
          path: "viewport",
          message: `레이어와 유지 화면의 요구 ${plannedPeak + reservedPixels} pixels가 한도 ${MAX_RENDER_PIXELS}를 넘습니다.`,
        });
      const identity = JSON.stringify([
        key,
        viewport.width,
        viewport.height,
        viewport.dpr,
        camera,
        width,
        height,
      ]);
      this.cache.begin(plannedPeak + reservedPixels, options.cache !== false);
      if (
        options.cache !== false &&
        !options.forcePrepare &&
        previous &&
        contextEpoch === this.contextEpoch &&
        previousIdentity === identity &&
        previousDigest &&
        this.assets.canReuse() &&
        this.canvas.width === width &&
        this.canvas.height === height &&
        this.canvas.style.width === `${viewport.width}px` &&
        this.canvas.style.height === `${viewport.height}px`
      ) {
        const digest = await this.fingerprint();
        if (generation !== this.generation || this.disposed) return this.state;
        if (digest === previousDigest) {
          this.frameIdentity = identity;
          this.frameDigest = digest;
          this.definitionLease = lease;
          lease = null;
          if (previousPrepared)
            this.preparedFrame = {
              ...previousPrepared,
              generation,
              contextEpoch,
            };
          const elapsed = performance.now() - started;
          this.publish({
            ...previous,
            instance,
            timings: { prepareMs: elapsed, drawMs: 0, totalMs: elapsed },
            buffers: {
              plannedPeakPixels: plan.peakPixels,
              ...(motionPlan
                ? { motionPeakPixels: motionPlan.peakPixels }
                : {}),
              peakPixels: plan.framePixels,
              livePixels: 0,
            },
            cache: {
              ...this.cache.commit(),
              frameHit: true,
              managedPeakPixels:
                plan.framePixels + this.cache.retainedPixels + reservedPixels,
            },
          });
          return this.state;
        }
      }
      this.clear();
      let probePixels = 0;
      if (!this.blendVerified && plan.requiresBlend) {
        probePixels = probeBlendModes();
        this.blendVerified = true;
      }
      if (!this.masksVerified && plan.requiresMaskCompositing) {
        probePixels = Math.max(probePixels, probeMaskCompositing());
        this.masksVerified = true;
      }
      const imageScales = motionInput
        ? motionImageOutputScales(input, motionInput.program)
        : imageOutputScales(input);
      const assets = await this.assets.prepare(input, data, fonts, imageScales);
      if (generation !== this.generation || this.disposed) return this.state;
      if (!this.assets.canReuse())
        throw new Error(
          "준비 중 폰트 또는 이미지 자원이 변경되었습니다. 다시 준비해야 합니다.",
        );
      const prepared = performance.now();
      // Draw into a private frame first. Errors never expose a partially ready scene.
      buffers = new RenderBuffers(
        plan.peakPixels,
        () => this.cache.retainedPixels + reservedPixels,
      );
      const buffer = buffers.allocate(plan.frame, "frame");
      const text = drawScene(
        buffer.context,
        input,
        assets,
        data,
        transform,
        backingScale,
        plan,
        buffers,
        this.cache,
      );
      buffers.check(buffer, "frame");
      this.canvas.width = width;
      this.canvas.height = height;
      // Ignore our resize records. External resets invalidate even matching pixels.
      this.canvasObserver.takeRecords();
      this.canvas.style.width = `${viewport.width}px`;
      this.canvas.style.height = `${viewport.height}px`;
      const target = this.canvas.getContext("2d");
      if (!target) throw new Error("Canvas 2D를 사용할 수 없습니다.");
      target.drawImage(buffer.canvas, 0, 0);
      if (target.isContextLost())
        throw new RenderPreparationError({
          code: "render_budget_exceeded",
          path: "viewport",
          message: `공개 Canvas ${width}×${height} (${width * height} pixels) 복사 실패`,
        });
      buffers.release(buffer);
      const digest = options.cache === false ? null : await this.fingerprint();
      if (generation !== this.generation || this.disposed) return this.state;
      if (
        target.isContextLost() ||
        this.canvas.width !== width ||
        this.canvas.height !== height
      )
        throw new RenderPreparationError({
          code: "render_budget_exceeded",
          path: "viewport",
          message:
            "프레임 준비 중 공개 Canvas가 변경되거나 context를 잃었습니다.",
        });
      this.frameIdentity = digest ? identity : null;
      this.frameDigest = digest;
      const cache = this.cache.commit();
      const drawn = performance.now();
      this.definitionLease = lease;
      lease = null;
      const ready: ReadyFrame = {
        status: "ready",
        key,
        instance,
        revision: input.document.revision,
        dataRevision: input.data.revision,
        transform,
        text,
        fields: data.fields,
        images: [...assets.images.values(), ...assets.masks.values()].map(
          ({ receipt }) => receipt,
        ),
        diagnostics: assets.diagnostics,
        bitmapPixels: assets.bitmapPixels,
        cache: {
          ...cache,
          managedPeakPixels: Math.max(
            buffers.managedPeakPixels,
            options.cache === false
              ? 0
              : plan.framePixels + cache.retainedPixels + reservedPixels,
            probePixels + reservedPixels,
          ),
        },
        timings: {
          prepareMs: prepared - started,
          drawMs: drawn - prepared,
          totalMs: drawn - started,
        },
        compositing: Array.from(plan.nodes.values()),
        buffers: {
          plannedPeakPixels: plan.peakPixels,
          ...(motionPlan ? { motionPeakPixels: motionPlan.peakPixels } : {}),
          peakPixels: Math.max(probePixels, buffers.peakPixels),
          livePixels: buffers.livePixels,
        },
        geometry,
        layout: { nodes: layout.receipts, stats: layout.stats },
        width,
        height,
      };
      this.preparedFrame = {
        input,
        data,
        assets,
        base: ready,
        backingScale,
        imageScales,
        reservedPixels,
        cacheEnabled: options.cache !== false,
        generation,
        contextEpoch,
      };
      this.publish(ready);
    } catch (error) {
      if (generation === this.generation && !this.disposed) {
        this.assets.releaseImages();
        this.invalidateFrame();
        this.clear();
        this.publish({
          status: "error",
          key: null,
          error: error instanceof Error ? error.message : String(error),
          diagnostics:
            error instanceof ImagePreparationError ||
            error instanceof RenderPreparationError
              ? [error.diagnostic]
              : error instanceof LayoutError
                ? error.diagnostics.map((diagnostic) => ({
                    ...diagnostic,
                    path: diagnostic.path.join("."),
                  }))
                : [],
        });
      }
    } finally {
      previousLease?.release();
      lease?.release();
      buffers?.dispose();
    }
    return this.state;
  }
  /** Paint a deterministic sample using already prepared text/photos. No fetch,
   * decode, layout solve or whole-frame SHA readback runs on animation ticks.
   * The caller owns the clock and command/OUT/CUT lifecycle. */
  renderMotionFrame(
    frame: unknown,
    expectedBaseKey: string,
    expectedInstanceKey: string | null = null,
    background?: unknown,
  ): FrameState {
    if (this.disposed) throw new Error("해제된 Runtime입니다.");
    const prepared = this.preparedFrame;
    let buffers: RenderBuffers | undefined;
    const started = performance.now();
    try {
      const target = this.canvas.getContext("2d");
      if (
        !prepared ||
        prepared.base.key !== expectedBaseKey ||
        (prepared.base.instance?.key ?? null) !== expectedInstanceKey ||
        prepared.generation !== this.generation ||
        prepared.contextEpoch !== this.contextEpoch ||
        !this.assets.canReuse() ||
        !target ||
        target.isContextLost() ||
        this.canvas.width !== prepared.base.width ||
        this.canvas.height !== prepared.base.height
      )
        throw new Error(
          "현재 입력의 준비된 자원으로만 모션을 그릴 수 있습니다.",
        );
      const projected = projectSceneMotionFrame(
        prepared.input.document,
        frame,
        background,
      );
      const input = { ...prepared.input, document: projected.document };
      const scales = imageOutputScales(input);
      const diagnostics = [...prepared.assets.diagnostics];
      const images = [
        ...prepared.assets.images.values(),
        ...prepared.assets.masks.values(),
      ].map(({ receipt }) => {
        if (receipt.empty) return receipt;
        const before = prepared.imageScales.get(receipt.nodeId);
        const after = scales.get(receipt.nodeId);
        if (!before || !after)
          throw new Error("모션 사진의 출력 좌표를 확인할 수 없습니다.");
        const requiredPixels = {
          width: (receipt.requiredPixels.width * after.width) / before.width,
          height:
            (receipt.requiredPixels.height * after.height) / before.height,
        };
        const upscaled =
          requiredPixels.width > receipt.sourceRect.width ||
          requiredPixels.height > receipt.sourceRect.height;
        if (upscaled) {
          const diagnostic: Diagnostic = {
            code: "image_resolution_insufficient",
            path: `motion.${receipt.nodeId}.${receipt.usage}`,
            nodeId: receipt.nodeId,
            message: `요구 ${requiredPixels.width}×${requiredPixels.height}, crop ${receipt.sourceRect.width}×${receipt.sourceRect.height} pixels`,
          };
          if (input.output.imageQuality === "strict")
            throw new ImagePreparationError(diagnostic);
          diagnostics.push(diagnostic);
        }
        return { ...receipt, requiredPixels, upscaled };
      });
      const transform = prepared.base.transform;
      const backing = prepared.backingScale;
      const plan = planCompositing(
        input.document,
        { width: prepared.base.width, height: prepared.base.height },
        [
          backing.x * transform.scale,
          0,
          0,
          backing.y * transform.scale,
          backing.x * transform.x,
          backing.y * transform.y,
        ],
        projected.background,
      );
      if (plan.peakPixels + prepared.reservedPixels > MAX_RENDER_PIXELS)
        throw new RenderPreparationError({
          code: "render_budget_exceeded",
          path: "motion",
          message: "모션 프레임과 유지 화면의 메모리 한도를 넘었습니다.",
        });
      // Never reuse the proof of the static frame after the first animated paint.
      this.frameIdentity = this.frameDigest = null;
      this.cache.begin(
        plan.peakPixels + prepared.reservedPixels,
        prepared.cacheEnabled,
      );
      buffers = new RenderBuffers(
        plan.peakPixels,
        () => this.cache.retainedPixels + prepared.reservedPixels,
      );
      const buffer = buffers.allocate(plan.frame, "motion.frame");
      const text = drawScene(
        buffer.context,
        input,
        prepared.assets,
        prepared.data,
        transform,
        backing,
        plan,
        buffers,
        this.cache,
        projected.background,
      );
      buffers.check(buffer, "motion.frame");
      target.resetTransform();
      target.clearRect(0, 0, this.canvas.width, this.canvas.height);
      target.drawImage(buffer.canvas, 0, 0);
      if (target.isContextLost())
        throw new Error("모션 화면의 Canvas context를 잃었습니다.");
      buffers.release(buffer);
      const cache = this.cache.commit();
      const elapsed = performance.now() - started;
      this.publish({
        ...prepared.base,
        key: sceneMotionFrameKey(
          prepared.base.key,
          projected.frame,
          projected.background,
        ),
        motion: { baseKey: prepared.base.key },
        text,
        images,
        diagnostics,
        geometry: sceneGeometry(input.document),
        compositing: Array.from(plan.nodes.values()),
        cache: {
          ...cache,
          managedPeakPixels: Math.max(
            buffers.managedPeakPixels,
            plan.framePixels + cache.retainedPixels + prepared.reservedPixels,
          ),
        },
        buffers: {
          plannedPeakPixels: plan.peakPixels,
          peakPixels: buffers.peakPixels,
          livePixels: buffers.livePixels,
        },
        timings: { prepareMs: 0, drawMs: elapsed, totalMs: elapsed },
      });
    } catch (error) {
      this.generation++;
      this.assets.invalidate();
      this.invalidateFrame();
      this.clear();
      this.publish({
        status: "error",
        key: null,
        error: error instanceof Error ? error.message : String(error),
        diagnostics:
          error instanceof ImagePreparationError ||
          error instanceof RenderPreparationError
            ? [error.diagnostic]
            : [],
      });
    } finally {
      buffers?.dispose();
    }
    return this.state;
  }
  capture(
    expectedKey: string,
    expectedInstanceKey: string | null = null,
  ): {
    key: string;
    instance: InstanceReceipt | null;
    dataUrl: string;
    width: number;
    height: number;
  } {
    if (
      this.state.status !== "ready" ||
      this.state.key !== expectedKey ||
      (this.state.instance?.key ?? null) !== expectedInstanceKey
    )
      throw new Error("현재 입력의 준비된 프레임만 캡처할 수 있습니다.");
    return {
      key: this.state.key,
      instance: this.state.instance
        ? structuredClone(this.state.instance)
        : null,
      dataUrl: this.canvas.toDataURL("image/png"),
      width: this.canvas.width,
      height: this.canvas.height,
    };
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    this.assets.dispose();
    this.invalidateFrame();
    this.canvas.removeEventListener("contextlost", this.invalidateFrame);
    this.canvas.removeEventListener("contextrestored", this.invalidateFrame);
    this.canvasObserver.disconnect();
    this.definitionLease?.release();
    this.definitionLease = null;
    this.clear();
    this.publish({ status: "disposed", key: null });
  }
}
