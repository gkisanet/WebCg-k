import { inputKey, type RenderInput } from "@webcg/contracts";
import { DEFAULT_CAMERA, SceneRuntime } from "@webcg/scene";
import { workspaceAssetFetcher } from "../../../apps/studio/src/services/workspace-assets";

let renderers: SceneRuntime[] = [];
let input: RenderInput;
const harness = {
  async open(next: RenderInput, workspaceId: string) {
    for (const renderer of renderers) renderer.dispose();
    input = next;
    const fetchAsset = workspaceAssetFetcher({
      apiOrigin: location.origin,
      workspaceId,
      accessToken: async () => "fixture-editor",
    });
    renderers = ["first", "second"].map(
      (id) =>
        new SceneRuntime(
          document.getElementById(id) as HTMLCanvasElement,
          undefined,
          { fetchAsset },
        ),
    );
    return this.render(false);
  },
  async render(forcePrepare: boolean) {
    return Promise.all(
      renderers.map((renderer) =>
        renderer.render(
          input,
          { width: 640, height: 360, left: 0, top: 0, dpr: 1 },
          DEFAULT_CAMERA,
          { forcePrepare },
        ),
      ),
    );
  },
  captures() {
    return renderers.map((renderer) => {
      try {
        return renderer.capture(inputKey(input)).dataUrl;
      } catch {
        return null;
      }
    });
  },
};
declare global {
  interface Window {
    assetHarness: typeof harness;
  }
}
window.assetHarness = harness;
