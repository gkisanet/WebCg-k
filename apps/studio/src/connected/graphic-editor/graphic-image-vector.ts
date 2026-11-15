import {
  normalizeSvg,
  type SvgImageSource,
  svgSourceSchema,
} from "@webcg/contracts";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import type { GraphicApi, StoredAsset } from "../../services/api";

/** Read editable vector data only when the server also grants original access.
 * Old AI assets predate the retained safe source and use their checked original. */
export async function graphicImageVector(
  api: GraphicApi,
  asset: StoredAsset,
  signal?: AbortSignal,
): Promise<SvgImageSource | undefined> {
  if (asset.kind !== "image" || asset.original?.mimeType !== "image/svg+xml")
    return undefined;
  let source = asset.vector;
  if (!source) {
    const target = graphicImageAssetPath(
      asset.original.url,
      api.base,
      window.location.origin,
      "original",
    );
    if (target.id !== asset.id || target.revision !== asset.revision)
      throw Error("invalid_response");
    const bytes = await api.request<ArrayBuffer>(
      `${target.path}/original`,
      { signal },
      (r) => r.arrayBuffer(),
    );
    if (bytes.byteLength !== asset.original.byteLength)
      throw Error("invalid_response");
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== asset.original.sha256) throw Error("invalid_response");
    source = {
      kind: "svg",
      version: 1,
      ...normalizeSvg(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    };
  }
  signal?.throwIfAborted();
  const checked = svgSourceSchema.parse(source);
  if (
    checked.width !== asset.original.width ||
    checked.height !== asset.original.height ||
    !api.allowed("asset.use")
  )
    throw Error("invalid_response");
  return { ...checked, origin: "asset" };
}
