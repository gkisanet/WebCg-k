import {
  type NativeMotionPlayoutInput,
  nativeMotionPreparationInput,
  type PlayoutMotionSample,
  type PlayoutOutputAsset,
  type PlayoutOutputProfile,
  playoutOutputSettings,
} from "@webcg/contracts";
import {
  type AssetFetcher,
  prepareSceneMotionPlayer,
  SceneMotionPlayer,
  SceneRuntime,
} from "../index";
import { verifiedOutputAssetFetcher } from "./FrozenOutputBuffer";

/** A private prepared plane. Only the host's authorized commit starts its clock. */
export class NativeMotionOutputLayer {
  private runtime: SceneRuntime;
  private player: SceneMotionPlayer | null = null;
  private disposed = false;
  renderPixels = 0;
  private ending: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  constructor(
    private canvas: HTMLCanvasElement,
    private options: {
      profile: PlayoutOutputProfile;
      fetchAsset: AssetFetcher;
      invalid: (reason: string) => void;
    },
  ) {
    this.runtime = new SceneRuntime(canvas);
  }
  async prepare(
    input: NativeMotionPlayoutInput,
    assets: PlayoutOutputAsset[],
    reservedPixels: number,
  ) {
    const settings = playoutOutputSettings(this.options.profile);
    this.runtime.dispose();
    this.runtime = new SceneRuntime(this.canvas, undefined, {
      fetchAsset: verifiedOutputAssetFetcher(assets, this.options.fetchAsset),
    });
    const prepared = await prepareSceneMotionPlayer(
      this.runtime,
      nativeMotionPreparationInput(input),
      {
        width: settings.width,
        height: settings.height,
        dpr: 1,
        left: 0,
        top: 0,
      },
      undefined,
      { reservedPixels, cache: false },
    );
    if (this.disposed) {
      prepared.player?.dispose();
      throw Error("motion_layer_disposed");
    }
    if (!prepared.player || prepared.frame.status !== "ready")
      throw Error("output_motion_prepare_failed");
    this.renderPixels =
      (prepared.frame.buffers.motionPeakPixels ??
        prepared.frame.buffers.plannedPeakPixels) +
      settings.width * settings.height;
    // The runtime is already prepared. Install the observer on a player sharing
    // that exact key; never create a second preparation or unverified asset path.
    prepared.player.dispose();
    const key = prepared.frame.key;
    this.player = new SceneMotionPlayer(this.runtime, {
      document: input.program,
      sourceKey: key,
      baseKey: key,
      onState: (state) => {
        if (this.disposed) return;
        if (state.frame.status !== "ready") {
          this.options.invalid("output_motion_frame_failed");
          this.ending?.reject(Error("output_motion_frame_failed"));
          this.ending = null;
        } else if (
          state.sample.snapshot.mode === "out" &&
          !state.sample.snapshot.playing
        ) {
          this.ending?.resolve();
          this.ending = null;
        }
      },
    });
    this.player.seek(input.step, 0);
  }
  start(step: string, sample?: PlayoutMotionSample) {
    if (!this.player) throw Error("motion_layer_not_ready");
    if (sample) {
      this.player.seek(step, sample.timeMs);
      if (sample.playing) this.player.resume();
    } else this.player.playStep(step);
    this.assertReady();
  }
  replace(previous: NativeMotionOutputLayer) {
    if (!this.player || !previous.player) throw Error("motion_layer_not_ready");
    const snapshot = previous.player.getState().sample.snapshot;
    this.player.restore({
      ...snapshot,
      sourceKey: this.player.getState().sample.snapshot.sourceKey,
    });
    this.assertReady();
  }
  private assertReady() {
    if (this.player?.getState().frame.status !== "ready")
      throw Error("output_motion_frame_failed");
  }
  sample(blockId: string): PlayoutMotionSample {
    if (!this.player) throw Error("motion_layer_not_ready");
    const snapshot = this.player.getState().sample.snapshot;
    return {
      blockId,
      step: snapshot.stepId,
      timeMs: snapshot.timeMs,
      playing: snapshot.playing,
    };
  }
  async out() {
    if (!this.player) throw Error("motion_layer_not_ready");
    const done = new Promise<void>((resolve, reject) => {
      this.ending = { resolve, reject };
    });
    try {
      this.player.out();
      this.assertReady();
    } catch (error) {
      this.ending?.reject(
        error instanceof Error ? error : Error(String(error)),
      );
      this.ending = null;
    }
    await done;
  }
  freeze() {
    this.player?.pause();
    this.ending?.reject(Error("motion_layer_fenced"));
    this.ending = null;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.player?.dispose();
    this.runtime.dispose();
    this.ending?.reject(Error("motion_layer_disposed"));
    this.ending = null;
    this.canvas.width = this.canvas.height = 0;
  }
}
