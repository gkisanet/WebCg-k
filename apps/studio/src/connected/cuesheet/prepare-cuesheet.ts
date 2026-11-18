import {
  type CuesheetItem,
  type CuesheetPreparation,
  canonicalJson,
  cuesheetPreparationSchema,
  htmlPublicationSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { SceneRuntime } from "@webcg/scene";
import { buildHtmlRuntime, HtmlRuntimeClient } from "@webcg/scene/html-runtime";
import type {
  CuesheetRecord,
  GraphicApi,
  StoredAsset,
} from "../../services/api";
import { itemPreview } from "../../services/usage";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import { summarizePreparation } from "./cuesheet-preparation";

export class PreparationChanged extends Error {
  constructor() {
    super("내용이 변경되어 다시 확인 중");
  }
}

export async function preparationSource(
  api: GraphicApi,
  id: string,
  signal: AbortSignal,
) {
  const source = cuesheetPreparationSchema.parse(
    await api.request(`/cuesheets/${encodeURIComponent(id)}/preparation`, {
      signal,
    }),
  );
  if (
    source.workspaceId !== api.workspace ||
    source.actorId !== api.owner ||
    source.cue.id !== id
  )
    throw Error("작업공간과 큐시트 연결을 확인하세요.");
  return source;
}

/** Only two callers run concurrently. Each caller owns at most one runtime and
 * always releases frames, fonts and image buffers before preparing another item. */
export async function prepareCuesheet(
  api: GraphicApi,
  source: CuesheetPreparation,
  signal: AbortSignal,
  draft?: CuesheetRecord,
) {
  const auth = api.session.snapshot();
  const transport = workspaceAssetFetcher({
    apiOrigin: location.origin,
    workspaceId: api.workspace,
    accessToken: () =>
      source.canUseAssets &&
      api.allowed("asset.use") &&
      api.session.snapshot() === auth
        ? api.session.accessToken()
        : Promise.resolve(null),
  });
  const fetchAsset: typeof transport = (url, init) =>
    transport(url, { signal: AbortSignal.any([signal, init.signal]) });
  if (draft && draft.cuesheet.revision !== source.cue.revision)
    throw Error("최신 저장본 확인 필요");
  const items = draft?.items ?? source.items;
  const reasons = new Map<string, string>();
  // Published revisions are immutable. Share only their reads within this
  // inspection; each item still validates its own input and actual assets.
  const publications = new Map<string, Promise<unknown>>();
  const readPublication = (path: string) => {
    let pending = publications.get(path);
    if (!pending) {
      pending = api.request<unknown>(path, { signal });
      publications.set(path, pending);
    }
    return pending;
  };
  for (const item of items) {
    signal.throwIfAborted();
    if (isCuesheetSection(item)) continue;
    let reason = "";
    try {
      reason = await prepareCuesheetItem(
        api,
        item,
        signal,
        fetchAsset,
        readPublication,
      );
    } catch (e) {
      signal.throwIfAborted();
      const message = e instanceof Error ? e.message : "";
      reason = /font|서체|폰트/i.test(message)
        ? "서체 확인 필요"
        : /image|asset|사진|자산/i.test(message)
          ? "사진·자산 확인 필요"
          : "디자인 연결 확인";
    }
    reasons.set(item.id, reason);
  }
  signal.throwIfAborted();
  const latest = await preparationSource(api, source.cue.id, signal);
  if (latest.stamp !== source.stamp || api.session.snapshot() !== auth)
    throw new PreparationChanged();
  return summarizePreparation(source, reasons, items);
}

export async function prepareCuesheetItem(
  api: GraphicApi,
  item: CuesheetItem,
  signal: AbortSignal,
  fetchAsset: ReturnType<typeof workspaceAssetFetcher>,
  readPublication: (path: string) => Promise<unknown> = (path) =>
    api.request(path, { signal }),
): Promise<string> {
  if (isCuesheetHtml(item)) {
    const publication = htmlPublicationSchema.parse(
      await readPublication(
        `/html-publications/${encodeURIComponent(item.ref.id)}/revisions/${item.ref.revision}`,
      ),
    );
    const {
      document: doc,
      values,
      step,
    } = resolveHtmlCuesheetUsage(publication, item);
    const empty = doc.fields.some(
      (f) =>
        (f.type === "text" || f.type === "multiline") &&
        !String(values[f.key] ?? "").trim(),
    );
    const build = await buildHtmlRuntime(doc, { fetchAsset, signal });
    signal.throwIfAborted();
    let fault = "";
    const client = new HtmlRuntimeClient(build, (message) => {
      fault = message;
    });
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:fixed;left:0;top:0;pointer-events:none;visibility:hidden;contain:strict;width:8192px;height:8192px";
    document.body.append(host);
    const abort = () => client.destroy();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await client.mount(host, values, { step, visible: false });
      signal.throwIfAborted();
      if (fault) throw Error(fault);
      return empty ? "문구 미입력" : "";
    } finally {
      signal.removeEventListener("abort", abort);
      client.destroy();
      host.remove();
    }
  }
  if (!isCuesheetGraphic(item)) return "디자인 연결 확인";
  const ref = item.instance.definitionRef;
  const publication = parseGraphicPublication(
    await readPublication(
      `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
    ),
  );
  if (
    publication.workspaceId !== api.workspace ||
    publication.definition.id !== ref.id ||
    publication.definition.revision !== ref.revision
  )
    return "디자인 연결 확인";
  const scene = publication.definition.base;
  if (
    scene.fields.some(
      (f) =>
        f.type === "string" &&
        !String(item.data.values[f.id] ?? f.default ?? "").trim(),
    )
  )
    return "문구 미입력";
  if (
    scene.fields.some(
      (f) => f.type === "image" && f.required && !item.data.values[f.id],
    )
  )
    return "사진 미입력";
  const refs = [
    ...new Map(
      Object.values(item.data.values).flatMap((value) =>
        typeof value !== "string" &&
        value.type === "asset" &&
        !scene.assets.some(
          (a) => a.id === value.asset.id && a.revision === value.asset.revision,
        )
          ? [[canonicalJson(value.asset), value.asset] as const]
          : [],
      ),
    ).values(),
  ];
  const assets = [];
  for (const ref of refs) {
    const asset = await api.request<StoredAsset>(
      `/assets/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
      { signal },
    );
    if (
      asset.kind !== "image" ||
      asset.workspaceId !== api.workspace ||
      asset.id !== ref.id ||
      asset.revision !== ref.revision
    )
      throw Error("image_asset_invalid");
    assets.push(asset.descriptor);
  }
  const preview = itemPreview(publication, item, {
    schemaVersion: 1,
    workspaceId: api.workspace,
    assets,
    assetFamilies: [],
  });
  if (preview.status !== "ready") return preview.reason;
  const runtime = new SceneRuntime(
    document.createElement("canvas"),
    undefined,
    { fetchAsset },
  );
  const abort = () => runtime.dispose();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const prepare = preview.motionInput
      ? runtime.prepareMotion.bind(runtime)
      : runtime.render.bind(runtime);
    const frame = await prepare(
      preview.motionInput ?? preview.input,
      { left: 0, top: 0, width: 320, height: 180, dpr: 1 },
      undefined,
      { cache: false, forcePrepare: true },
    );
    signal.throwIfAborted();
    if (frame.status === "error") {
      if (/overflow/.test(frame.error)) return "문구 넘침";
      throw Error(frame.error);
    }
    if (frame.status !== "ready") return "문구 확인 중";
    return frame.text.some((text) => text.overflow) ? "문구 넘침" : "";
  } finally {
    signal.removeEventListener("abort", abort);
    runtime.dispose();
  }
}
