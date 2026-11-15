import type {
  GraphicRenderRequest,
  MotionDocument,
  RenderInput,
} from "@webcg/contracts";
import type {
  Camera,
  FrameState,
  SceneMotionPlayerState,
  SceneRuntime,
  Size,
} from "@webcg/scene";

export interface DisplayOptions {
  viewport?: Size;
  dpr?: number;
  camera?: Camera;
  guides?: boolean;
  cache?: boolean;
  forcePrepare?: boolean;
}
export interface SceneHarness {
  setInput(input: unknown): void;
  setGraphic(request: unknown): void;
  graphic(): GraphicRenderRequest | null;
  input(): RenderInput;
  configure(options: DisplayOptions): void;
  motion?(frame: unknown): FrameState;
  setMotion?(document: MotionDocument, sourceKey: string): void;
  prepareMotion?(input: unknown): Promise<FrameState>;
  playback?(
    command:
      | "play"
      | "next"
      | "out"
      | "cut"
      | "pause"
      | "resume"
      | "seek"
      | "restore",
    value?: {
      stepId?: string;
      timeMs?: number;
      snapshot?: unknown;
      elapsedMs?: number;
    },
  ): SceneMotionPlayerState;
  playbackState?(): SceneMotionPlayerState | null;
  captureMotion?(expectedKey: string): ReturnType<SceneRuntime["capture"]>;
  states(): Record<string, FrameState>;
  capture(
    surface: string,
    expectedInstanceKey?: string,
  ): ReturnType<SceneRuntime["capture"]>;
}
declare global {
  interface Window {
    sceneHarness: SceneHarness;
  }
}
