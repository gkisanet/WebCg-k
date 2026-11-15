import {
  inputKey,
  materializeGraphicInstance,
  nativeMotionRenderInputSchema,
  parseGraphicRequest,
  parseRenderInput,
} from "@webcg/contracts";
import {
  type FrameState,
  prepareSceneMotionPlayer,
  SceneMotionPlayer,
  SceneRuntime,
} from "@webcg/scene";
import { graphicFixture } from "../../../tests/v2/fixtures/graphics";
import { nestedFixture } from "../../../tests/v2/fixtures/nested";
import { fixture } from "../../../tests/v2/fixtures/scene";
import type { DisplayOptions } from "../../../tests/v2/harness";
import "./style.css";

const canvas = document.querySelector<HTMLCanvasElement>("#scene");
const status = document.querySelector<HTMLParagraphElement>("#status");
if (!canvas || !status) throw new Error("Renderer 표시 영역이 없습니다.");
const initial =
  new URLSearchParams(window.location.search).get("fixture") === "nested"
    ? nestedFixture()
    : fixture();
const output = new URLSearchParams(window.location.search).get("output");
if (output === "uhd")
  initial.output = { ...initial.output, width: 3840, height: 2160 };
let input: unknown = initial;
let graphic =
  new URLSearchParams(window.location.search).get("fixture") === "graphic";
if (graphic) input = { ...graphicFixture(), output: initial.output };
let motionPlayer: SceneMotionPlayer | null = null;
let motionGeneration = 0;
let requestId: number | null = null;
let options: DisplayOptions =
  output === "hd" || output === "uhd"
    ? { viewport: initial.output, dpr: 1 }
    : {};
// A frame reload can change document.referrer to the renderer itself. The host
// supplies its origin in the URL so reloads retain the same postMessage peer.
// Messages still require both this exact origin and window.parent as source.
function resolveParentOrigin(): string | null {
  const configured = new URLSearchParams(window.location.search).get(
    "parentOrigin",
  );
  const value = configured ?? document.referrer;
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return configured && configured !== url.origin ? null : url.origin;
  } catch {
    return null;
  }
}
const parentOrigin = resolveParentOrigin();
const runtime = new SceneRuntime(canvas, (state) => {
  status.textContent =
    state.status === "ready"
      ? ""
      : state.status === "error"
        ? `Render blocked: ${state.error}`
        : "필수 자산을 준비하고 있습니다. / Loading required assets.";
  status.hidden = state.status === "ready";
  canvas.dataset.status = state.status;
  if (parentOrigin && window.parent !== window)
    window.parent.postMessage(
      { type: "scene:state", state, requestId },
      parentOrigin,
    );
});
function render() {
  motionGeneration++;
  motionPlayer?.dispose();
  motionPlayer = null;
  const viewport = options.viewport ?? {
    width: window.innerWidth,
    height: window.innerHeight,
  };
  void (
    graphic ? runtime.renderGraphic.bind(runtime) : runtime.render.bind(runtime)
  )(
    input,
    {
      ...viewport,
      left: 0,
      top: 0,
      dpr: options.dpr ?? window.devicePixelRatio,
    },
    options.camera,
    { cache: options.cache, forcePrepare: options.forcePrepare },
  );
}
window.sceneHarness = {
  setInput(value) {
    graphic = false;
    input = value;
    render();
  },
  setGraphic(value) {
    graphic = true;
    input = value;
    render();
  },
  graphic: () => (graphic ? parseGraphicRequest(input) : null),
  input: () =>
    graphic
      ? materializeGraphicInstance(input).input
      : parseRenderInput(structuredClone(input)),
  configure(value) {
    options = value;
    render();
  },
  states: (): Record<string, FrameState> => ({ renderer: runtime.getState() }),
  async prepareMotion(value) {
    const generation = ++motionGeneration;
    motionPlayer?.dispose();
    motionPlayer = null;
    const parsed = nativeMotionRenderInputSchema.safeParse(value);
    if (parsed.success) {
      graphic = false;
      input = parsed.data.input;
    }
    const result = await prepareSceneMotionPlayer(
      runtime,
      value,
      {
        ...(options.viewport ?? {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
        left: 0,
        top: 0,
        dpr: options.dpr ?? window.devicePixelRatio,
      },
      options.camera,
      { cache: options.cache, forcePrepare: options.forcePrepare },
    );
    if (generation === motionGeneration) motionPlayer = result.player;
    else result.player?.dispose();
    return result.frame;
  },
  setMotion: (document, sourceKey) => {
    motionGeneration++;
    motionPlayer?.dispose();
    const resolved = graphic ? materializeGraphicInstance(input) : null;
    motionPlayer = new SceneMotionPlayer(runtime, {
      document,
      sourceKey,
      baseKey: resolved?.inputKey ?? inputKey(input),
      instanceKey: resolved?.instanceKey ?? null,
    });
  },
  playback: (command, value) => {
    if (!motionPlayer) throw Error("motion_player_missing");
    if (command === "play") return motionPlayer.playStep(value?.stepId ?? "");
    if (command === "seek")
      return motionPlayer.seek(value?.stepId ?? "", value?.timeMs ?? 0);
    if (command === "restore")
      return motionPlayer.restore(value?.snapshot, value?.elapsedMs ?? 0);
    return motionPlayer[command]();
  },
  playbackState: () => motionPlayer?.getState() ?? null,
  motion: (frame) => {
    motionPlayer?.dispose();
    motionPlayer = null;
    const resolved = graphic ? materializeGraphicInstance(input) : null;
    return runtime.renderMotionFrame(
      frame,
      resolved?.inputKey ?? inputKey(input),
      resolved?.instanceKey ?? null,
    );
  },
  captureMotion: (expectedKey) => {
    const resolved = graphic ? materializeGraphicInstance(input) : null;
    return runtime.capture(expectedKey, resolved?.instanceKey ?? null);
  },
  capture: (_surface, expectedInstanceKey) => {
    const resolved = graphic ? materializeGraphicInstance(input) : null;
    return runtime.capture(
      resolved?.inputKey ?? inputKey(input),
      expectedInstanceKey ?? resolved?.instanceKey ?? null,
    );
  },
};
window.addEventListener("message", (event) => {
  if (
    !parentOrigin ||
    event.origin !== parentOrigin ||
    event.source !== window.parent ||
    event.data?.type !== "scene:input"
  )
    return;
  input = event.data.input;
  graphic = event.data.graphic === true;
  requestId = event.data.requestId ?? null;
  options = event.data.options ?? {};
  render();
});
window.addEventListener("resize", render);
window.addEventListener("pagehide", () => {
  motionPlayer?.dispose();
  runtime.dispose();
});
render();
