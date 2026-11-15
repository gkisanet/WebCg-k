import {
  canonicalJson,
  type SceneDocument,
  type StaticEditorSource,
  staticEditorAssetFace,
  walkElements,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import sharp from "sharp";
import { sha256 } from "./asset-files";
import type { StoredAsset } from "./assets";
import type { WorkspaceScope } from "./workspaces";

const key = (ref: { id: string; revision: number }) =>
  canonicalJson([ref.id, ref.revision]);

/** A vector's editable source must describe the same immutable asset used by
 * its output. Existing asset grants/access checks are performed by the caller. */
export function staticEditorVectorIssues(
  source: StaticEditorSource | undefined,
  assets: readonly StoredAsset[],
) {
  return (source?.document.elements ?? []).flatMap((node, index) => {
    if (!node.vector) return [];
    const asset = assets.find(
      (asset) => asset.kind === "image" && asset.descriptor.url === node.source,
    );
    return asset?.kind === "image" &&
      asset.original?.mimeType === "image/svg+xml" &&
      (asset.vector
        ? sha256(Buffer.from(asset.vector.svg))
        : asset.original.sha256) === sha256(Buffer.from(node.vector.svg)) &&
      asset.original.width === node.vector.width &&
      asset.original.height === node.vector.height
      ? []
      : [
          {
            code: "editor_vector_source_mismatch",
            path: ["editorSource", "document", "elements", index, "vector"],
          },
        ];
  });
}

export function emptyImageReferences(
  scene: SceneDocument,
  source?: StaticEditorSource,
) {
  const refs = new Map<
    string,
    {
      ref: { id: string; revision: number };
      path: (string | number)[];
    }
  >();
  if (source?.emptyImage)
    refs.set(key(source.emptyImage), {
      ref: source.emptyImage,
      path: ["editorSource", "emptyImage"],
    });
  for (const { node, path } of walkElements(scene.elements)) {
    const ref = node.type === "image" ? node.appearance?.emptyImage : undefined;
    if (ref && !refs.has(key(ref)))
      refs.set(key(ref), {
        ref,
        path: ["scene", ...path, "appearance", "emptyImage"],
      });
  }
  return refs;
}

export async function validEmptyImage(asset: StoredAsset, bytes: Buffer) {
  if (asset.kind !== "image" || asset.width !== 1 || asset.height !== 1)
    return false;
  try {
    const { data, info } = await sharp(bytes, { limitInputPixels: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return (
      info.width === 1 &&
      info.height === 1 &&
      info.channels === 4 &&
      data[3] === 0
    );
  } catch {
    return false;
  }
}

export function staticEditorFontIssues(
  source: StaticEditorSource | undefined,
  assets: StoredAsset[],
) {
  return (source?.fonts ?? []).flatMap((binding, index) => {
    const asset = assets.find((asset) => key(asset) === key(binding.font));
    const face =
      asset?.kind === "font"
        ? staticEditorAssetFace({
            ...asset.descriptor,
            sha256: asset.sha256,
          })
        : undefined;
    return face?.family === binding.family && face.weight === binding.weight
      ? []
      : [
          {
            code: "editor_font_face_mismatch",
            path: ["editorSource", "fonts", index],
          },
        ];
  });
}

/** `assets` must already have passed the caller's access and descriptor checks.
 * Read provenance internally after those rows are locked. Publication grants can
 * use the prepared PNG, while public asset DTOs still hide original information.
 */
export async function staticEditorImageOutputIssues(
  client: PoolClient,
  scope: WorkspaceScope,
  source: StaticEditorSource | undefined,
  scene: SceneDocument,
  assets: readonly StoredAsset[],
) {
  const issues: { code: string; path: (string | number)[] }[] = [];
  const byKey = new Map(assets.map((asset) => [key(asset), asset]));
  const catalog = new Map(scene.assets.map((asset) => [key(asset), asset]));
  const originalImages = new Set(
    source?.document.elements
      .filter((node) => node.type === "image")
      .map((node) => node.id),
  );
  const checked = new Map<string, unknown>();
  for (const [index, binding] of (source?.imageOutputs ?? []).entries()) {
    const input = byKey.get(key(binding.source));
    const output = byKey.get(key(binding.output));
    const path = ["editorSource", "imageOutputs", index];
    const mismatch = () =>
      issues.push({ code: "editor_image_output_mismatch", path });
    if (
      !originalImages.has(binding.nodeId) ||
      input?.kind !== "image" ||
      output?.kind !== "image" ||
      canonicalJson(input.descriptor) !==
        canonicalJson(catalog.get(key(input))) ||
      canonicalJson(output.descriptor) !==
        canonicalJson(catalog.get(key(output)))
    ) {
      mismatch();
      continue;
    }
    const outputKey = key(output);
    if (!checked.has(outputKey)) {
      const result = await client.query<{ derived_from: unknown }>(
        `SELECT document->'derivedFrom' AS derived_from FROM v2_authoring.assets
         WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE`,
        [scope.workspaceId, output.id, output.revision],
      );
      checked.set(outputKey, result.rows[0]?.derived_from);
    }
    const provenance = checked.get(outputKey) as
      | { asset?: unknown; sourceRegion?: unknown; originalPixels?: unknown }
      | null
      | undefined;
    if (
      !provenance ||
      canonicalJson(provenance.asset) !== canonicalJson(binding.source) ||
      canonicalJson(provenance.sourceRegion) !==
        canonicalJson(binding.sourceRegion) ||
      (binding.originalPixels !== undefined &&
        canonicalJson(provenance.originalPixels) !==
          canonicalJson(binding.originalPixels))
    )
      mismatch();
  }
  return issues;
}
