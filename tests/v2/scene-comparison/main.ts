import {
  inputKey,
  materializeGraphicInstance,
  parseGraphicRequest,
  parseRenderInput,
} from "@webcg/contracts";
import { DEFAULT_CAMERA, type FrameState, SceneRuntime } from "@webcg/scene";
import { fixture } from "../fixtures/scene";
import type { DisplayOptions } from "../harness";

const host = document.querySelector("#surfaces");
if (!host) throw Error("missing comparison host");
const rendererOrigin = "http://127.0.0.1:4277";
let raw: unknown = fixture();
let graphic = false;
let options: DisplayOptions = {};
let rendererLoaded = false;
let sequence = 0;
const states: Record<string, FrameState> = {};
const runtimes = new Map<string, SceneRuntime>();
for (const id of ["editor", "thumbnail", "pvw", "pgm"]) {
  const canvas = document.createElement("canvas");
  canvas.dataset.surface = id;
  host.append(canvas);
  runtimes.set(
    id,
    new SceneRuntime(canvas, (state) => {
      states[id] = state;
    }),
  );
}
const renderer = document.createElement("iframe");
renderer.title = "독립 Scene Renderer 검사";
renderer.src = `${rendererOrigin}/?parentOrigin=${encodeURIComponent(location.origin)}`;
host.append(renderer);
function render() {
  const viewport = options.viewport ?? { width: 640, height: 360 };
  for (const [id, runtime] of runtimes) {
    const method = graphic
      ? runtime.renderGraphic.bind(runtime)
      : runtime.render.bind(runtime);
    void method(
      raw,
      { ...viewport, left: 0, top: 0, dpr: options.dpr ?? devicePixelRatio },
      id === "editor" ? (options.camera ?? DEFAULT_CAMERA) : DEFAULT_CAMERA,
      { cache: options.cache, forcePrepare: options.forcePrepare },
    );
  }
  renderer.width = String(viewport.width);
  renderer.height = String(viewport.height);
  if (rendererLoaded) {
    states.renderer = { status: "loading", key: null };
    renderer.contentWindow?.postMessage(
      {
        type: "scene:input",
        input: raw,
        graphic,
        requestId: ++sequence,
        options: {
          viewport,
          dpr: options.dpr,
          cache: options.cache,
          forcePrepare: options.forcePrepare,
        },
      },
      rendererOrigin,
    );
  }
}
renderer.addEventListener("load", () => {
  rendererLoaded = true;
  render();
});
window.addEventListener("message", (event: MessageEvent) => {
  if (
    event.origin !== rendererOrigin ||
    event.source !== renderer.contentWindow ||
    event.data?.type !== "scene:state" ||
    event.data.requestId !== sequence
  )
    return;
  states.renderer = event.data.state;
});
window.sceneHarness = {
  setInput(value) {
    raw = value;
    graphic = false;
    render();
  },
  setGraphic(value) {
    raw = value;
    graphic = true;
    render();
  },
  input: () =>
    graphic
      ? materializeGraphicInstance(raw).input
      : parseRenderInput(structuredClone(raw)),
  graphic: () => (graphic ? parseGraphicRequest(raw) : null),
  configure(value) {
    options = value;
    render();
  },
  states: () => states,
  capture(id, expectedInstanceKey) {
    const runtime = runtimes.get(id);
    if (!runtime) throw Error("comparison surface missing");
    const resolved = graphic ? materializeGraphicInstance(raw) : null;
    return runtime.capture(
      resolved?.inputKey ?? inputKey(raw),
      expectedInstanceKey ?? resolved?.instanceKey ?? null,
    );
  },
};
window.addEventListener("pagehide", () => {
  for (const runtime of runtimes.values()) runtime.dispose();
});
render();
