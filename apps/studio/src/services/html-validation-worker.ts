import {
  HTML_OUTPUT_RUNTIME_VERSION,
  HTML_VALIDATION_METHOD,
  type HtmlValidationInput,
  type HtmlValidationReport,
} from "@webcg/contracts";
import { buildHtmlRuntime, HtmlRuntimeClient } from "@webcg/scene/html-runtime";

declare global {
  interface Window {
    htmlValidation: {
      method: string;
      runtimeVersion: number;
      prepare(input: HtmlValidationInput): Promise<HtmlValidationReport>;
      finish(): Promise<HtmlValidationReport>;
    };
  }
}
let runtime: HtmlRuntimeClient | undefined;
let phase = "prepare",
  fault = false;
const report = (passed: boolean): HtmlValidationReport => ({
  passed,
  diagnostics: passed ? [] : [{ phase, code: "execution_failed" }],
});
window.htmlValidation = {
  method: HTML_VALIDATION_METHOD,
  runtimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
  async prepare(input) {
    try {
      runtime?.destroy();
      fault = false;
      phase = "prepare";
      if (
        input.method !== HTML_VALIDATION_METHOD ||
        input.runtimeVersion !== HTML_OUTPUT_RUNTIME_VERSION
      )
        throw new Error();
      const key = (url: string) =>
        new URL(url, location.origin).pathname.replace(/\/content$/, "");
      const assets = new Map(input.assets.map((a) => [key(a.url), a]));
      const build = await buildHtmlRuntime(input.document, {
        fetchAsset: async (value, init) => {
          init.signal.throwIfAborted();
          const asset = assets.get(key(value));
          if (!asset) throw new Error("asset_missing");
          return new Response(
            Uint8Array.from(atob(asset.bytes), (c) => c.charCodeAt(0)),
            { headers: { "content-type": asset.mimeType } },
          );
        },
      });
      runtime = new HtmlRuntimeClient(build, () => {
        fault = true;
      });
      const host = document.getElementById("validation-preview");
      if (!host) throw new Error();
      host.replaceChildren();
      const scale = Math.min(
        960 / input.document.layout.grid.width,
        540 / input.document.layout.grid.height,
      );
      runtime.frame.style.cssText = `border:0;transform-origin:0 0;transform:scale(${scale})`;
      await runtime.mount(host, input.document.values, {
        step: input.document.steps[0]?.id ?? "",
        visible: false,
      });
      phase = "show";
      await runtime.command("show", {
        step: input.document.steps[0]?.id ?? "",
      });
      if (fault) throw new Error();
      return report(true);
    } catch {
      return report(false);
    }
  },
  async finish() {
    try {
      if (!runtime) throw new Error();
      const doc = runtime.build.doc;
      phase = "update";
      await runtime.command("update", { data: doc.values });
      for (const step of doc.steps.slice(1)) {
        phase = `goto:${step.id}`.slice(0, 80);
        await runtime.command("goto", { step: step.id });
      }
      phase = "out";
      await runtime.command("out");
      if (doc.playoutMotion) {
        for (const step of doc.steps) {
          phase = "settle";
          const state = await runtime.command("settle", { step: step.id });
          if (!state.visible || state.step !== step.id) throw new Error();
        }
        phase = "cut";
        await runtime.command("cut");
      }
      phase = "dispose";
      await runtime.command("dispose");
      if (fault) throw new Error();
      return report(true);
    } catch {
      return report(false);
    } finally {
      runtime?.destroy();
      runtime = undefined;
    }
  },
};
