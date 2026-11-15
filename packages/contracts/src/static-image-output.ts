import type { ImageSource, SceneDocument, SceneElement } from "./scene";
import type {
  NormalizedImageRegion,
  StaticAppearance,
} from "./static-appearance";
import type { StaticEditorNode, StaticEditorSource } from "./static-editor";

export type StaticImageCatalog = Pick<SceneDocument, "assets"> &
  Partial<Pick<SceneDocument, "assetFamilies">>;
export type StaticImageProjection = {
  source: ImageSource;
  crop: NormalizedImageRegion;
  imageOutput?: StaticAppearance["imageOutput"];
};
const sameRef = (
  a: { id: string; revision: number },
  b: { id: string; revision: number },
) => a.id === b.id && a.revision === b.revision;
const fullCrop: NormalizedImageRegion = { x: 0, y: 0, width: 1, height: 1 };
export function imageCropWithinRegion(
  crop: NormalizedImageRegion,
  region: NormalizedImageRegion,
) {
  return (
    crop.x >= region.x - 1e-12 &&
    crop.y >= region.y - 1e-12 &&
    crop.x + crop.width <= region.x + region.width + 1e-12 &&
    crop.y + crop.height <= region.y + region.height + 1e-12
  );
}
export function cropInsideImageRegion(
  crop: NormalizedImageRegion,
  region: NormalizedImageRegion,
): NormalizedImageRegion {
  const x = Math.max(0, (crop.x - region.x) / region.width),
    y = Math.max(0, (crop.y - region.y) / region.height);
  return {
    x,
    y,
    width: Math.min(1 - x, crop.width / region.width),
    height: Math.min(1 - y, crop.height / region.height),
  };
}
export function staticEditorImageSource(
  source: StaticEditorSource,
  catalog: StaticImageCatalog,
  node: Pick<StaticEditorNode, "id" | "source" | "imageFamily">,
): ImageSource {
  if (node.imageFamily && node.source === node.imageFamily.previewSource) {
    const imageFamily = node.imageFamily;
    const family = catalog.assetFamilies?.find((f) => sameRef(f, imageFamily));
    if (
      !family?.variants.some((v) =>
        catalog.assets.some(
          (a) => sameRef(a, v.asset) && a.url === node.source,
        ),
      )
    )
      throw new Error(`editor_family_unresolved: ${node.id}`);
    return {
      type: "family",
      family: { id: family.id, revision: family.revision },
    };
  }
  const asset = node.source
    ? catalog.assets.find((a) => a.url === node.source)
    : catalog.assets.find(
        (a) => source.emptyImage && sameRef(a, source.emptyImage),
      );
  if (!asset) throw new Error(`editor_image_unresolved: ${node.id}`);
  return { type: "asset", asset: { id: asset.id, revision: asset.revision } };
}
/** Work with the original crop, including small native Scene overrides. An old
 * derivative never changes the view when another crop or photo is selected. */
export function resolveStaticEditorImage(
  source: StaticEditorSource,
  catalog: StaticImageCatalog,
  node: Pick<StaticEditorNode, "id" | "source" | "imageFamily" | "imageCrop">,
  crop: NormalizedImageRegion = node.imageCrop ?? fullCrop,
): StaticImageProjection {
  const original = staticEditorImageSource(source, catalog, node);
  const binding = source.imageOutputs?.find(
    (binding) => binding.nodeId === node.id,
  );
  const asset =
    binding &&
    catalog.assets.find(
      (asset) => sameRef(asset, binding.source) && asset.url === node.source,
    );
  if (
    !binding ||
    !asset ||
    !imageCropWithinRegion(crop, binding.sourceRegion) ||
    (original.type === "asset" &&
      source.emptyImage &&
      sameRef(original.asset, source.emptyImage))
  )
    return { source: original, crop };
  const output = catalog.assets.find((asset) => sameRef(asset, binding.output));
  if (!output) throw new Error(`editor_image_output_unresolved: ${node.id}`);
  return {
    source: { type: "asset", asset: { ...binding.output } },
    crop: cropInsideImageRegion(crop, binding.sourceRegion),
    imageOutput: {
      source: original,
      output: { ...binding.output },
      sourceRegion: { ...binding.sourceRegion },
      crop: { ...crop },
      ...(binding.originalPixels
        ? { originalPixels: { ...binding.originalPixels } }
        : {}),
    },
  };
}
/** Shared by Scene data resolution and resource/quality preparation. An explicit
 * different picture keeps the original-coordinate crop, not the derivative ROI. */
export function resolveStaticImageOutput(
  node: Extract<SceneElement, { type: "image" }>,
  value: ImageSource,
  catalog: Pick<SceneDocument, "assetFamilies">,
): {
  source: ImageSource;
  crop: NormalizedImageRegion;
  logicalSize?: { width: number; height: number };
} {
  const output = node.appearance?.imageOutput;
  if (!output) return { source: value, crop: node.crop };
  const exactOriginal =
    output.source.type === value.type &&
    (output.source.type === "asset" && value.type === "asset"
      ? sameRef(output.source.asset, value.asset)
      : output.source.type === "family" &&
        value.type === "family" &&
        sameRef(output.source.family, value.family));
  const memberOfOriginal =
    output.source.type === "family" &&
    value.type === "asset" &&
    catalog.assetFamilies
      .find(
        (f) =>
          output.source.type === "family" && sameRef(f, output.source.family),
      )
      ?.variants.some(
        (variant) =>
          value.type === "asset" && sameRef(variant.asset, value.asset),
      );
  if (
    (value.type === "asset" && sameRef(value.asset, output.output)) ||
    exactOriginal ||
    memberOfOriginal
  )
    return {
      source: { type: "asset", asset: { ...output.output } },
      crop: node.crop,
      ...(output.originalPixels
        ? {
            logicalSize: {
              width: output.originalPixels.width * output.crop.width,
              height: output.originalPixels.height * output.crop.height,
            },
          }
        : {}),
    };
  return { source: value, crop: output.crop };
}

export function imageOutputMetadataError(
  node: Extract<SceneElement, { type: "image" }>,
): string | null {
  const output = node.appearance?.imageOutput;
  if (!output) return null;
  if (
    node.source.type !== "asset" ||
    !sameRef(node.source.asset, output.output) ||
    !imageCropWithinRegion(output.crop, output.sourceRegion)
  )
    return "출력 사진의 자산과 원본 영역이 다릅니다.";
  const projected = cropInsideImageRegion(output.crop, output.sourceRegion);
  if (
    (Object.keys(projected) as (keyof NormalizedImageRegion)[]).some(
      (key) => Math.abs(projected[key] - node.crop[key]) > 1e-9,
    )
  )
    return "출력 사진의 보정 좌표와 원본 영역이 다릅니다.";
  return null;
}
