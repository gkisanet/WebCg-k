import {
  canonicalJson,
  HTML_OUTPUT_RUNTIME_VERSION,
  type HtmlImageValue,
  type HtmlValue,
  htmlDocumentSchema,
  isHtmlImageValue,
} from "@webcg/contracts";
import previewFont from "./html-assets/SUIT-Regular.woff2?inline";

type HtmlDocument = ReturnType<typeof htmlDocumentSchema.parse>;

/** Pixel boundaries are shared with the free-layout guide, independent of output size. */
export function htmlTargets(layout: HtmlDocument["layout"]) {
  const cells = layout.grid.root.cells.filter((c) =>
    layout.selectedIds.includes(c.id),
  );
  const rectangles =
    layout.mode === "separate"
      ? cells
      : [
          {
            id: "combined",
            name: cells.map((c) => c.name).join(" + "),
            x: Math.min(...cells.map((c) => c.x)),
            y: Math.min(...cells.map((c) => c.y)),
            width:
              Math.max(...cells.map((c) => c.x + c.width)) -
              Math.min(...cells.map((c) => c.x)),
            height:
              Math.max(...cells.map((c) => c.y + c.height)) -
              Math.min(...cells.map((c) => c.y)),
          },
        ];
  const combined = rectangles[0];
  if (layout.mode === "combined" && combined) {
    const area = cells.reduce((sum, cell) => sum + cell.width * cell.height, 0);
    const overlap = cells.some((cell, i) =>
      cells
        .slice(i + 1)
        .some(
          (other) =>
            Math.min(cell.x + cell.width, other.x + other.width) -
              Math.max(cell.x, other.x) >
              1e-7 &&
            Math.min(cell.y + cell.height, other.y + other.height) -
              Math.max(cell.y, other.y) >
              1e-7,
        ),
    );
    if (overlap || Math.abs(area - combined.width * combined.height) > 1e-7)
      throw new Error(
        "합칠 제작 영역은 겹치거나 빈 공간 없이 하나의 사각형이어야 합니다.",
      );
  }
  return rectangles.map((c) => {
    const x = Math.round(c.x * layout.grid.width),
      y = Math.round(c.y * layout.grid.height);
    return {
      id: c.id,
      label: c.name,
      x,
      y,
      width: Math.round((c.x + c.width) * layout.grid.width) - x,
      height: Math.round((c.y + c.height) * layout.grid.height) - y,
    };
  });
}

import htmlRuntimeSource from "./html-runtime-host.js?raw";

export const HTML_RUNTIME_VERSION = HTML_OUTPUT_RUNTIME_VERSION;
export type HtmlRuntimeOperation =
  | "prepare"
  | "show"
  | "settle"
  | "resume-loops"
  | "update"
  | "goto"
  | "out"
  | "cut"
  | "dispose";
export type HtmlRuntimeState = { step: string; visible: boolean };
export type HtmlRuntimeBuild = {
  version: 1;
  id: string;
  signature: string;
  doc: HtmlDocument;
  targets: ReturnType<typeof htmlTargets>;
  fontFaces?: {
    family: string;
    weight: number;
    style: "normal" | "italic";
    source: string;
  }[];
};
export function htmlBuildSignature(doc: HtmlDocument) {
  const value: unknown[] = [
    doc.html,
    doc.css,
    doc.js,
    doc.fields,
    doc.steps,
    doc.layout,
  ];
  if (doc.fonts?.length || doc.defaultFont)
    value.push(doc.fonts, doc.defaultFont);
  if (doc.playoutMotion) value.push(doc.playoutMotion);
  if (doc.renderProfile) value.push(doc.renderProfile);
  return JSON.stringify(value);
}

export type HtmlAssetFetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Response>;
// Resolver functions stay in the authenticated host, outside structured-clone messages.
const buildAssets = new WeakMap<
  HtmlRuntimeBuild,
  { fetchAsset?: HtmlAssetFetcher; signal?: AbortSignal }
>();

export async function resolveHtmlImage(
  value: HtmlImageValue,
  fetchAsset: HtmlAssetFetcher | undefined,
  signal: AbortSignal,
): Promise<string> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  signal.throwIfAborted();
  if (!fetchAsset) throw new Error("사진을 준비할 자산 연결이 없습니다.");
  const response = await fetchAsset(value.asset.url, { signal });
  if (!response.ok || !response.body)
    throw new Error(`사진 준비 HTTP ${response.status}`);
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > value.byteLength)
        throw new Error("사진 파일 길이가 다릅니다.");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal.throwIfAborted();
  if (size !== value.byteLength) throw new Error("사진 파일 길이가 다릅니다.");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (sha !== value.sha256) throw new Error("사진 파일 해시가 다릅니다.");
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n))
    throw new Error("정규화한 PNG 사진이 아닙니다.");
  const header = new DataView(bytes.buffer);
  if (
    bytes.length < 24 ||
    header.getUint32(16) !== value.width ||
    header.getUint32(20) !== value.height
  )
    throw new Error("사진 크기가 다릅니다.");
  const bitmap = await createImageBitmap(
    new Blob([bytes], { type: "image/png" }),
  );
  try {
    if (bitmap.width !== value.width || bitmap.height !== value.height)
      throw new Error("사진 크기가 다릅니다.");
  } finally {
    bitmap.close();
  }
  signal.throwIfAborted();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:image/png;base64,${btoa(binary)}`;
}

export async function buildHtmlRuntime(
  doc: HtmlDocument,
  options: { fetchAsset?: HtmlAssetFetcher; signal?: AbortSignal } = {},
): Promise<HtmlRuntimeBuild> {
  if (!htmlDocumentSchema.safeParse(doc).success)
    throw new Error("그래픽 문서·입력 구조·제작 영역을 확인하세요.");
  if (!doc.html.trim()) throw new Error("실행할 HTML을 먼저 작성하세요.");
  // Runtime assets are deliberately inline in H2. External libraries and assets
  // need the pinned asset resolver at the product integration boundary.
  if (/@import\b|url\(\s*["']?(?!data:)[^\s"')]/i.test(doc.css))
    throw new Error(
      "CSS 외부 자산은 아직 연결할 수 없습니다. 포함된 data 자산을 사용하세요.",
    );
  const parsed = new DOMParser().parseFromString(doc.html, "text/html");
  for (const img of parsed.querySelectorAll("img[src]")) {
    if (!/^data:image\//i.test(img.getAttribute("src") ?? ""))
      throw new Error(
        "HTML 이미지 자산을 찾을 수 없습니다. 포함된 data 이미지를 사용하세요.",
      );
  }
  const signal = options.signal ?? new AbortController().signal;
  const fontFaces: NonNullable<HtmlRuntimeBuild["fontFaces"]> = [];
  for (const binding of doc.fonts ?? []) {
    signal.throwIfAborted();
    if (!options.fetchAsset)
      throw new Error("등록 서체를 준비할 자산 연결이 없습니다.");
    const response = await options.fetchAsset(binding.font.url, { signal });
    if (!response.ok) throw new Error(`서체 준비 HTTP ${response.status}`);
    if (response.body === null) throw new Error("서체 파일이 없습니다.");
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > binding.byteLength)
          throw new Error("서체 파일 길이가 다릅니다.");
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    signal.throwIfAborted();
    if (size !== binding.byteLength)
      throw new Error("서체 파일 길이가 다릅니다.");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const sha = [
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    ]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("");
    if (sha !== binding.sha256) throw new Error("서체 파일 해시가 다릅니다.");
    signal.throwIfAborted();
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768)
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    fontFaces.push({
      family: binding.family,
      weight: binding.font.weight,
      style: binding.font.style,
      source: `data:application/octet-stream;base64,${btoa(binary)}`,
    });
  }
  const signature = htmlBuildSignature(doc);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(signature),
  );
  const id = [...new Uint8Array(digest)]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  const build: HtmlRuntimeBuild = {
    version: HTML_RUNTIME_VERSION,
    id,
    signature,
    doc: structuredClone(doc),
    targets: htmlTargets(doc.layout),
    ...(fontFaces.length ? { fontFaces } : {}),
  };
  buildAssets.set(build, options);
  return build;
}

type Reply = {
  instance: string;
  build: string;
  request: number;
  ok: boolean;
  state: HtmlRuntimeState;
  error?: string;
  event?: string;
  stage?: string;
};

/** One disposable execution realm, separate from Studio's origin and storage. */
export class HtmlRuntimeClient {
  readonly instance = crypto.randomUUID();
  readonly frame = document.createElement("iframe");
  private readonly nonce = crypto.randomUUID().replaceAll("-", "");
  private port: MessagePort | null = null;
  private sequence = 0;
  private closed = false;
  private requests = new Map<
    number,
    {
      resolve: (s: HtmlRuntimeState) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      stage?: string;
    }
  >();
  private disconnect = () => {};
  private readonly assetStop = new AbortController();
  private resolving = new AbortController();
  private readonly imageCache = new Map<
    string,
    { source: string; byteLength: number }
  >();
  private imageCacheBytes = 0;
  private async imageSource(
    value: HtmlImageValue,
    fetchAsset: HtmlAssetFetcher | undefined,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const key = canonicalJson(value),
      cached = this.imageCache.get(key);
    if (cached) {
      this.imageCache.delete(key);
      this.imageCache.set(key, cached);
      return cached.source;
    }
    const source = await resolveHtmlImage(value, fetchAsset, signal);
    signal.throwIfAborted();
    const budget = 32 * 1024 * 1024;
    if (value.byteLength <= budget) {
      while (
        this.imageCache.size >= 8 ||
        this.imageCacheBytes + value.byteLength > budget
      ) {
        const oldest = this.imageCache.keys().next().value;
        if (oldest === undefined) break;
        const entry = this.imageCache.get(oldest);
        this.imageCacheBytes -= entry?.byteLength ?? 0;
        this.imageCache.delete(oldest);
      }
      this.imageCache.set(key, { source, byteLength: value.byteLength });
      this.imageCacheBytes += value.byteLength;
    }
    return source;
  }
  constructor(
    readonly build: HtmlRuntimeBuild,
    private readonly fault: (message: string) => void,
    private readonly options: { playbackControlled?: boolean } = {},
  ) {
    const frame = this.frame;
    frame.className = "hg-runtime-frame";
    frame.title = "HTML 실행 미리보기";
    frame.dataset.instance = this.instance;
    frame.dataset.build = build.id;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.tabIndex = -1;
    // A dark embedding page otherwise makes Chromium paint the light iframe's
    // transparent canvas white, even when its html/body backgrounds are clear.
    frame.style.colorScheme = "normal";
    frame.style.background = "transparent";
    frame.style.width = `${build.doc.layout.grid.width}px`;
    frame.style.height = `${build.doc.layout.grid.height}px`;
  }

  async mount(
    parent: HTMLElement,
    data: Record<string, HtmlValue>,
    state: HtmlRuntimeState,
  ) {
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        window.removeEventListener("message", ready);
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error("실행 공간이 응답하지 않습니다. 다시 실행해 주세요."));
      }, 8000);
      const ready = (event: MessageEvent) => {
        if (
          event.source !== this.frame.contentWindow ||
          event.origin !== "null" ||
          event.data?.nonce !== this.nonce ||
          event.data?.event !== "webcg-html-ready"
        )
          return;
        finish();
        const channel = new MessageChannel();
        this.port = channel.port1;
        this.port.onmessage = ({ data: reply }: MessageEvent<Reply>) => {
          if (
            reply?.instance !== this.instance ||
            reply.build !== this.build.id ||
            this.closed
          )
            return;
          if (reply.event === "error") {
            const message = String(reply.error).slice(0, 1000);
            const pending = this.requests.get(reply.request);
            if (pending) {
              this.requests.delete(reply.request);
              clearTimeout(pending.timer);
              this.port?.postMessage({
                instance: this.instance,
                build: this.build.id,
                cancel: reply.request,
              });
              pending.reject(new Error(message));
            }
            this.fault(message);
            return;
          }
          const pending = this.requests.get(reply.request);
          if (!pending) return;
          if (reply.event === "progress") {
            if (typeof reply.stage === "string") {
              pending.stage = reply.stage.slice(0, 200);
              this.frame.dataset.runtimeStage = pending.stage;
            }
            return;
          }
          this.requests.delete(reply.request);
          clearTimeout(pending.timer);
          if (!reply.ok)
            pending.reject(new Error(String(reply.error).slice(0, 1000)));
          else if (
            !this.build.doc.steps.some((s) => s.id === reply.state?.step) ||
            typeof reply.state?.visible !== "boolean"
          )
            pending.reject(
              new Error("실행 응답의 단계가 문서와 맞지 않습니다."),
            );
          else pending.resolve(reply.state);
        };
        this.frame.contentWindow?.postMessage(
          {
            event: "webcg-html-connect",
            nonce: this.nonce,
            instance: this.instance,
            build: this.build.id,
          },
          "*",
          [channel.port2],
        );
        resolve();
      };
      this.disconnect = () => {
        finish();
        reject(new Error("실행 준비를 취소했습니다."));
      };
      window.addEventListener("message", ready);
      // Keep this bootstrap raw: bundlers otherwise wrap import() in helpers
      // outside the iframe, breaking the execution realm in production builds.
      const bootstrap = `${htmlRuntimeSource}\nhtmlRuntimeBootstrap(${JSON.stringify({ nonce: this.nonce, origin: location.origin })})`;
      this.frame.srcdoc = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${this.nonce}' blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}@font-face{font-family:'WebCG Preview';src:url('${previewFont}')}body{font-family:'WebCG Preview',sans-serif}</style></head><body><script nonce="${this.nonce}">${bootstrap.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
      parent.append(this.frame);
    });
    return this.command(
      "prepare",
      {
        build: this.build,
        data,
        state,
        playbackControlled: !!this.options.playbackControlled,
      },
      8000,
    );
  }

  /** Resolve managed images before an execution permit without changing realm data. */
  async prepareData(
    raw: Record<string, HtmlValue>,
    options?: { signal?: AbortSignal; fetchAsset?: HtmlAssetFetcher },
  ): Promise<Record<string, string | number | boolean>> {
    const build = buildAssets.get(this.build);
    const signal = AbortSignal.any([
      this.assetStop.signal,
      ...(build?.signal ? [build.signal] : []),
      ...(options?.signal ? [options.signal] : []),
    ]);
    const data: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(raw))
      data[key] = isHtmlImageValue(value)
        ? await this.imageSource(
            value,
            options?.fetchAsset ?? build?.fetchAsset,
            signal,
          )
        : value;
    signal.throwIfAborted();
    return data;
  }

  setClock(nowMs: number) {
    if (Number.isFinite(nowMs) && nowMs >= 0)
      this.port?.postMessage({
        instance: this.instance,
        build: this.build.id,
        clockNowMs: nowMs,
      });
  }
  /** Does not run a lifecycle hook or cancel an in-flight hook. Only the
   * compositor can activate its managed render loop after an output permit. */
  setPlayback(playing: boolean) {
    if (this.closed || !this.options.playbackControlled) return;
    this.port?.postMessage({
      instance: this.instance,
      build: this.build.id,
      playback: playing,
    });
  }
  async command(
    operation: HtmlRuntimeOperation,
    payload: unknown = {},
    timeout = 4000,
  ): Promise<HtmlRuntimeState> {
    if (this.closed || !this.port)
      return Promise.reject(new Error("실행 공간이 닫혔습니다."));
    const request = ++this.sequence;
    if (["prepare", "update", "cut", "dispose"].includes(operation)) {
      this.resolving.abort();
      this.resolving = new AbortController();
    }
    const options = buildAssets.get(this.build);
    const signal = AbortSignal.any([
      this.assetStop.signal,
      this.resolving.signal,
      ...(options?.signal ? [options.signal] : []),
    ]);
    if (
      (operation === "prepare" || operation === "update") &&
      payload &&
      typeof payload === "object" &&
      "data" in payload
    ) {
      const raw = (payload as { data: Record<string, HtmlValue> }).data;
      const data = await this.prepareData(raw, { signal });
      signal.throwIfAborted();
      if (request !== this.sequence)
        throw new Error("더 최근의 실행 명령으로 준비를 취소했습니다.");
      payload = { ...payload, data };
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const stage = this.requests.get(request)?.stage;
        this.requests.delete(request);
        this.port?.postMessage({
          instance: this.instance,
          build: this.build.id,
          cancel: request,
        });
        reject(
          new Error(
            `${operation}: ${timeout / 1000}초 안에 완료 응답이 없습니다.${stage ? ` 마지막 진행: ${stage}.` : " 실행 공간에서 진행 보고를 받지 못했습니다."} 즉시 숨김(CUT) 또는 미리보기 재시작으로 복구하세요.`,
          ),
        );
      }, timeout);
      this.requests.set(request, { resolve, reject, timer });
      this.port?.postMessage({
        instance: this.instance,
        build: this.build.id,
        request,
        operation,
        payload,
      });
    });
  }

  async dispose() {
    if (this.closed) return;
    // Removal is a forced boundary if author cleanup never acknowledges.
    try {
      if (this.port) await this.command("dispose", {}, 500);
    } catch {
      /* disposal is best effort */
    }
    this.destroy();
  }
  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.imageCache.clear();
    this.imageCacheBytes = 0;
    this.assetStop.abort();
    this.resolving.abort();
    this.disconnect();
    for (const p of this.requests.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("실행 인스턴스를 폐기했습니다."));
    }
    this.requests.clear();
    this.port?.close();
    this.frame.remove();
  }
}
