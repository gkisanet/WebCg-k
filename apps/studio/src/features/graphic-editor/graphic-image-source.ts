import { normalizeSvg, svgDataUrl } from "@webcg/contracts";
import type { GraphicApi, StoredAsset } from "../../services/api";

export type GraphicImageSourceState = {
  status: "loading" | "ready" | "error" | "empty";
  /** Display address only. This value must never replace document node.source. */
  source: string;
};
const loading: GraphicImageSourceState = { status: "loading", source: "" };
const error: GraphicImageSourceState = { status: "error", source: "" };
const empty: GraphicImageSourceState = { status: "empty", source: "" };

export function graphicImageAssetPath(
  source: string,
  workspaceBase: string,
  apiOrigin: string,
  kind: "content" | "original" = "content",
) {
  const origin = new URL(apiOrigin);
  const url = new URL(source, origin);
  const prefix = `${workspaceBase}/assets/`;
  const match = url.pathname
    .slice(prefix.length)
    .match(/^([a-zA-Z0-9_-]+)\/revisions\/([1-9][0-9]*)\/(content|original)$/);
  if (
    url.origin !== origin.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith(prefix) ||
    !match ||
    match[3] !== kind ||
    !Number.isSafeInteger(Number(match[2]))
  )
    throw new Error("image_source_scope_mismatch");
  return {
    id: match[1] as string,
    revision: Number(match[2]),
    path: `/assets/${match[1]}/revisions/${match[2]}`,
  };
}

type Record = {
  state: GraphicImageSourceState;
  abort?: AbortController;
  objectUrl?: string;
};

/** One preview scope per verified actor/workspace; no credential is attached to a document URL. */
export class GraphicImageSourceStore {
  private records = new Map<string, Record>();
  private listeners = new Set<() => void>();
  private sourceConsumers = new Map<string, number>();
  private unsubscribeSession?: () => void;
  constructor(
    private api: Pick<
      GraphicApi,
      "base" | "allowed" | "request" | "asset" | "session"
    >,
    private apiOrigin: string,
    private objectUrls: Pick<
      typeof URL,
      "createObjectURL" | "revokeObjectURL"
    > = URL,
  ) {}

  private allowed() {
    return this.api.allowed() && this.api.allowed("asset.use");
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  private release(record: Record) {
    record.abort?.abort();
    if (record.objectUrl) this.objectUrls.revokeObjectURL(record.objectUrl);
  }
  private clear() {
    for (const record of this.records.values()) this.release(record);
    this.records.clear();
  }
  subscribe = (listener: () => void, source?: string) => {
    this.listeners.add(listener);
    if (source)
      this.sourceConsumers.set(
        source,
        (this.sourceConsumers.get(source) ?? 0) + 1,
      );
    this.unsubscribeSession ??= this.api.session.subscribe(() => {
      if (!this.allowed()) this.clear();
      this.notify();
    });
    return () => {
      this.listeners.delete(listener);
      if (source) {
        const count = (this.sourceConsumers.get(source) ?? 1) - 1;
        if (count) this.sourceConsumers.set(source, count);
        else {
          this.sourceConsumers.delete(source);
          const record = this.records.get(source);
          if (record) this.release(record);
          this.records.delete(source);
          this.notify();
        }
      }
      if (!this.listeners.size) {
        this.clear();
        this.unsubscribeSession?.();
        this.unsubscribeSession = undefined;
      }
    };
  };
  snapshot(source: string): GraphicImageSourceState {
    if (!source) return empty;
    if (!this.allowed()) return error;
    return this.records.get(source)?.state ?? loading;
  }
  load(source: string) {
    if (
      !source ||
      !this.listeners.size ||
      !this.allowed() ||
      this.records.has(source)
    )
      return;
    // Local upload candidates use the same file validation as the reference dialog.
    // They are display-only until an upload returns a canonical asset descriptor.
    if (/^data:image\/(png|jpeg|webp);base64,/.test(source)) {
      this.records.set(source, { state: { status: "ready", source } });
      this.notify();
      return;
    }
    if (source.startsWith("data:image/svg+xml,")) {
      try {
        const checked = normalizeSvg(
          decodeURIComponent(source.slice("data:image/svg+xml,".length)),
        );
        this.records.set(source, {
          state: { status: "ready", source: svgDataUrl(checked.svg) },
        });
      } catch {
        this.records.set(source, { state: error });
      }
      this.notify();
      return;
    }
    let target: ReturnType<typeof graphicImageAssetPath>;
    try {
      target = graphicImageAssetPath(source, this.api.base, this.apiOrigin);
    } catch {
      this.records.set(source, { state: error });
      this.notify();
      return;
    }
    const record: Record = { state: loading, abort: new AbortController() };
    this.records.set(source, record);
    const signal = record.abort?.signal;
    const current = () =>
      !signal?.aborted && this.records.get(source) === record && this.allowed();
    void this.api
      .request<StoredAsset>(target.path, { signal })
      .then(async (value) => {
        if (!current()) return;
        const asset = this.api.asset(value);
        if (
          asset.kind !== "image" ||
          asset.id !== target.id ||
          asset.revision !== target.revision
        )
          throw new Error("invalid_image_response");
        const descriptor = graphicImageAssetPath(
          asset.descriptor.url,
          this.api.base,
          this.apiOrigin,
        );
        if (
          descriptor.id !== target.id ||
          descriptor.revision !== target.revision
        )
          throw new Error("invalid_image_response");
        // The server omits this address when original-file access is not granted.
        // Crop coordinates stay normalized; the document still references output content.
        const original = asset.original;
        if (original) {
          const raw = graphicImageAssetPath(
            original.url,
            this.api.base,
            this.apiOrigin,
            "original",
          );
          if (raw.id !== target.id || raw.revision !== target.revision)
            throw new Error("invalid_image_response");
        }
        // SVG originals are downloads, not raster previews. Their prepared PNG
        // also works for users who only have an output publication grant.
        const useOriginal = original && original.mimeType !== "image/svg+xml";
        const blob = await this.api.request<Blob>(
          `${target.path}/${useOriginal ? "original" : "content"}`,
          { signal },
          (r) => r.blob(),
        );
        if (!current()) return;
        if (!/^image\/(png|jpeg|webp)$/.test(blob.type))
          throw new Error("invalid_image_response");
        record.objectUrl = this.objectUrls.createObjectURL(blob);
        record.state = { status: "ready", source: record.objectUrl };
        this.notify();
      })
      .catch(() => {
        if (!current()) return;
        record.state = error;
        this.notify();
      });
  }
  retry(source: string) {
    const record = this.records.get(source);
    if (record) this.release(record);
    this.records.delete(source);
    this.load(source);
    this.notify();
  }
}
