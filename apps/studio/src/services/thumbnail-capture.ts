import type { HtmlGraphicPublication } from "@webcg/contracts";
import { buildHtmlRuntime, HtmlRuntimeClient } from "@webcg/scene/html-runtime";
import { CompositionRenderer, type PreviewInput } from "./CompositionRenderer";

export type ThumbnailCaptureInput = {
  width: number;
  height: number;
  native?: PreviewInput;
  html?: HtmlGraphicPublication["document"];
  assets: Array<{ url: string; bytes: string; mimeType: string }>;
};
declare global {
  interface Window {
    thumbnailCapture: {
      prepare(input: ThumbnailCaptureInput): Promise<void>;
      start(): Promise<void>;
      assertHealthy(): void;
      encode(frames: string[], fps: number): Promise<string>;
      dispose(): void;
    };
  }
}
let native: CompositionRenderer | null = null;
let html: HtmlRuntimeClient | null = null;
let fault = "";
const host = document.getElementById("capture");
if (!host) throw new Error("capture_host_missing");
const dispose = () => {
  native?.dispose();
  html?.destroy();
  native = null;
  html = null;
  host.replaceChildren();
};
const assertHealthy = () => {
  if (fault) throw new Error(fault);
};
window.thumbnailCapture = {
  async prepare(input) {
    dispose();
    fault = "";
    const assets = new Map(
      input.assets.map((a) => [
        new URL(a.url, location.origin).pathname.replace(/\/content$/, ""),
        a,
      ]),
    );
    const fetchAsset = async (value: string, init: { signal: AbortSignal }) => {
      init.signal.throwIfAborted();
      const asset = assets.get(
        new URL(value, location.origin).pathname.replace(/\/content$/, ""),
      );
      if (!asset) throw new Error("capture_asset_missing");
      return new Response(
        Uint8Array.from(atob(asset.bytes), (c) => c.charCodeAt(0)),
        {
          headers: { "content-type": asset.mimeType },
        },
      );
    };
    if (input.native) {
      const canvas = document.createElement("canvas");
      Object.assign(canvas.style, { width: "100%", height: "100%" });
      host.append(canvas);
      await new Promise<void>((resolve, reject) => {
        native = new CompositionRenderer(
          canvas,
          (state) => {
            if (state.status === "ready") resolve();
            if (state.status === "error") {
              fault = state.reason ?? "capture_native_failed";
              reject(new Error(fault));
            }
          },
          { fetchAsset, playing: false },
        );
        native.update(
          [{ id: "capture", input: input.native as PreviewInput }],
          ["capture"],
          {
            width: input.width,
            height: input.height,
            dpr: 1,
          },
        );
      });
    } else if (input.html) {
      const build = await buildHtmlRuntime(input.html, { fetchAsset });
      html = new HtmlRuntimeClient(build, (reason) => {
        fault = reason;
      });
      const scale = Math.min(
        input.width / build.doc.layout.grid.width,
        input.height / build.doc.layout.grid.height,
      );
      Object.assign(html.frame.style, {
        position: "absolute",
        border: "0",
        top: "0",
        left: "0",
        visibility: "hidden",
        transformOrigin: "0 0",
        transform: `translate(${(input.width - build.doc.layout.grid.width * scale) / 2}px,${(input.height - build.doc.layout.grid.height * scale) / 2}px) scale(${scale})`,
        clipPath: `path('${build.targets.map((t) => `M${t.x} ${t.y}h${t.width}v${t.height}h-${t.width}Z`).join(" ")}')`,
      });
      const ready = await html.mount(host, input.html.values, {
        step: input.html.steps[0]?.id ?? "",
        visible: false,
      });
      assertHealthy();
      if (ready.visible || ready.step !== input.html.steps[0]?.id)
        throw new Error("capture_prepare_mismatch");
    } else throw new Error("capture_input_missing");
  },
  async start() {
    assertHealthy();
    native?.setPlaying(true);
    if (html) {
      const ready = await html.command("show", {
        step: html.build.doc.steps[0]?.id,
      });
      assertHealthy();
      if (!ready.visible || ready.step !== html.build.doc.steps[0]?.id)
        throw new Error("capture_show_mismatch");
      html.frame.style.visibility = "visible";
    }
  },
  assertHealthy,
  async encode(frames, fps) {
    // Encode verified screenshot pixels, including sandboxed HTML, without DOM serialization.
    dispose();
    const canvas = document.createElement("canvas");
    const images = await Promise.all(
      frames.map(async (source) => {
        const image = new Image();
        image.src = `data:image/png;base64,${source}`;
        await image.decode();
        return image;
      }),
    );
    canvas.width = images[0]?.width ?? 0;
    canvas.height = images[0]?.height ?? 0;
    const ctx = canvas.getContext("2d");
    if (!ctx || !canvas.width) throw new Error("capture_encoder_missing");
    const mimeType = "video/webm;codecs=vp9";
    if (!MediaRecorder.isTypeSupported(mimeType))
      throw new Error("capture_codec_unavailable");
    const stream = canvas.captureStream(0);
    const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 700000,
    });
    const chunks: Blob[] = [];
    const complete = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
      recorder.onerror = () => reject(new Error("capture_encoding_failed"));
    });
    try {
      recorder.start();
      for (const image of images) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        track.requestFrame();
        await new Promise((resolve) => setTimeout(resolve, 1000 / fps));
      }
      recorder.stop();
      const bytes = new Uint8Array(await (await complete).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768)
        binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(binary);
    } finally {
      stream.getTracks().forEach((track) => {
        track.stop();
      });
      canvas.width = canvas.height = 0;
    }
  },
  dispose,
};
