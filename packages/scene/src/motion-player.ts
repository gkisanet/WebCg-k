import {
  canonicalJson,
  type MotionDocument,
  MotionPlayback,
  type MotionPlaybackSample,
  nativeMotionInputKey,
  nativeMotionRenderInputSchema,
  restPose,
} from "@webcg/contracts";
import type { Camera, Viewport } from "./coordinates";
import type { FrameState, RenderOptions, SceneRuntime } from "./runtime";

export interface MotionClock {
  now(): number;
  request(callback: () => void): number;
  cancel(id: number): void;
}
export interface SceneMotionPlayerState {
  sample: MotionPlaybackSample;
  frame: FrameState;
}

/** An error leaves no player. Hosts must stage this private runtime before
 * committing output and retain their own operation/generation guard. */
export async function prepareSceneMotionPlayer(
  runtime: SceneRuntime,
  value: unknown,
  viewport: Viewport,
  camera?: Camera,
  options?: RenderOptions,
): Promise<{ frame: FrameState; player: SceneMotionPlayer | null }> {
  // Snapshot before asynchronous font/image preparation; callers may edit/reuse
  // their object while a request is in flight.
  const parsed = nativeMotionRenderInputSchema.safeParse(value);
  const frame = await runtime.prepareMotion(
    parsed.success ? parsed.data : value,
    viewport,
    camera,
    options,
  );
  if (frame.status !== "ready") return { frame, player: null };
  if (!parsed.success) return { frame, player: null };
  const input = parsed.data;
  const key = nativeMotionInputKey(input);
  if (frame.key !== key) return { frame, player: null };
  return {
    frame,
    player: new SceneMotionPlayer(runtime, {
      document: input.program,
      sourceKey: key,
      baseKey: key,
    }),
  };
}

/** Owns local RAF only, using an already prepared private SceneRuntime. The
 * session host still owns staging/commit, command receipts and restore timing. */
export class SceneMotionPlayer {
  private playback: MotionPlayback;
  private document: MotionDocument;
  private clock: MotionClock;
  private raf: number | null = null;
  private epoch = 0;
  private disposed = false;
  private state: SceneMotionPlayerState;
  constructor(
    private runtime: SceneRuntime,
    private options: {
      document: MotionDocument;
      sourceKey: string;
      baseKey: string;
      instanceKey?: string | null;
      clock?: MotionClock;
      onState?: (state: SceneMotionPlayerState) => void;
    },
  ) {
    this.options = { ...options };
    this.playback = new MotionPlayback(
      canonicalJson({
        sourceKey: options.sourceKey,
        baseKey: options.baseKey,
        instanceKey: options.instanceKey ?? null,
      }),
      options.document,
    );
    this.document = {
      elements: options.document.elements.map(({ id, hidden }) => ({
        id,
        hidden,
      })),
    };
    this.options.document = this.document;
    this.clock = options.clock ?? {
      now: () => performance.now(),
      request: (callback) => requestAnimationFrame(callback),
      cancel: (id) => cancelAnimationFrame(id),
    };
    this.state = {
      sample: this.playback.sample(this.clock.now()),
      frame: runtime.getState(),
    };
  }
  getState(): SceneMotionPlayerState {
    return structuredClone(this.state);
  }
  private cancel() {
    this.epoch++;
    if (this.raf !== null) this.clock.cancel(this.raf);
    this.raf = null;
  }
  private paint(sample: MotionPlaybackSample) {
    const frame =
      sample.frame ??
      Object.fromEntries(
        this.document.elements.map((node) => [
          node.id,
          { ...restPose, visible: !node.hidden },
        ]),
      );
    const result = this.runtime.renderMotionFrame(
      frame,
      this.options.baseKey,
      this.options.instanceKey ?? null,
      sample.background,
    );
    if (result.status !== "ready") {
      this.cancel();
      sample = this.playback.pause(this.clock.now());
    }
    this.state = { sample, frame: result };
    this.options.onState?.(this.getState());
    return this.getState();
  }
  private schedule() {
    if (
      this.disposed ||
      this.raf !== null ||
      !this.state.sample.snapshot.playing ||
      this.state.frame.status !== "ready"
    )
      return;
    const epoch = this.epoch;
    this.raf = this.clock.request(() => {
      if (this.disposed || epoch !== this.epoch) return;
      this.raf = null;
      this.paint(this.playback.sample(this.clock.now()));
      // An observer may issue CUT/dispose synchronously while handling paint.
      if (epoch === this.epoch) this.schedule();
    });
  }
  private action(fn: (now: number) => MotionPlaybackSample) {
    if (this.disposed) throw Error("motion_player_disposed");
    // Validate/compute before cancelling an otherwise valid current playback.
    const sample = fn(this.clock.now());
    this.cancel();
    const result = this.paint(sample);
    this.schedule();
    return result;
  }
  playStep(stepId: string) {
    return this.action((now) => this.playback.playStep(stepId, now));
  }
  next() {
    return this.action((now) => this.playback.next(now));
  }
  out() {
    return this.action((now) => this.playback.out(now));
  }
  cut() {
    return this.action((now) => this.playback.cut(now));
  }
  pause() {
    return this.action((now) => this.playback.pause(now));
  }
  resume() {
    return this.action((now) => this.playback.resume(now));
  }
  seek(stepId: string, timeMs: number) {
    return this.action((now) => this.playback.seek(stepId, timeMs, now));
  }
  restore(snapshot: unknown, elapsedMs = 0) {
    return this.action((now) =>
      this.playback.restore(snapshot, now, elapsedMs),
    );
  }
  dispose() {
    this.cancel();
    this.disposed = true;
  }
}
