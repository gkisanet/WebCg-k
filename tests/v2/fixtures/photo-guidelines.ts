import {
  findElement,
  parseRenderInput,
  type SceneEffect,
} from "@webcg/contracts";
import { rect } from "./compositing";
import media from "./photo-guide-assets.json" with { type: "json" };
import { reuseInput } from "./reuse";

export const photoGuideCases = [
  "small-fit",
  "small-oversized",
  "static-shadow",
  "photo-shadow",
  "photo-blur",
  "large-blur",
  "large-full",
  "large-crop",
  "large-feather-blur",
] as const;
export type PhotoGuideCase = (typeof photoGuideCases)[number];

export function photoGuideInput(kind: PhotoGuideCase, uhd: boolean) {
  const input = reuseInput();
  const photo = findElement(input.document.elements, "photo");
  if (photo?.type !== "image") throw new Error("photo missing");
  input.document.id = `photo-guideline-${kind}`;
  input.document.background = "#00000000";
  input.document.fonts = [];
  input.document.fields = input.document.fields.filter(
    (field) => field.id === "photo-field",
  );
  input.data.values = {};
  photo.x = 160;
  photo.y = 120;
  photo.width = kind.startsWith("large-") ? 960 : 640;
  photo.height = (photo.width * 9) / 16;
  photo.fit = "stretch";
  photo.crop =
    kind === "large-crop"
      ? { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
      : { x: 0, y: 0, width: 1, height: 1 };
  photo.mask =
    kind === "large-feather-blur"
      ? {
          type: "rect",
          x: 0,
          y: 0,
          width: photo.width,
          height: photo.height,
          feather: 24,
        }
      : null;
  const shadow: SceneEffect = {
    id: "shadow",
    type: "dropShadow",
    enabled: true,
    sigma: 2,
    offsetX: 16,
    offsetY: 12,
    color: "#00000080",
  };
  const blurred =
    kind === "photo-blur" ||
    kind === "large-blur" ||
    kind === "large-feather-blur";
  photo.effects = blurred
    ? [{ id: "blur", type: "blur", enabled: true, sigma: 4 }, shadow]
    : kind === "photo-shadow"
      ? [shadow]
      : [];
  input.document.elements =
    kind === "static-shadow"
      ? [
          rect("card", photo.x, photo.y, photo.width, photo.height, "#ffffff", {
            effects: [shadow],
          }),
          photo,
        ]
      : [photo];
  for (const family of input.document.assetFamilies) {
    for (const asset of media.filter((a) => a.family === family.id)) {
      const ref = { id: `guide-${family.id}-${asset.width}`, revision: 1 };
      input.document.assets.push({ ...ref, url: `/${asset.file}` });
      family.variants.push({
        id: String(asset.width),
        asset: ref,
        pixelWidth: asset.width,
        pixelHeight: asset.height,
        sha256: asset.sha256,
        compositionId: family.compositionId,
        orientation: "normalized",
      });
    }
    if (kind !== "small-fit")
      family.variants = family.variants.filter((v) => v.pixelWidth === 3840);
  }
  const used = new Set(
    input.document.assetFamilies.flatMap((f) =>
      f.variants.map((v) => v.asset.id),
    ),
  );
  input.document.assets = input.document.assets.filter((a) => used.has(a.id));
  input.output = {
    width: uhd ? 3840 : 1920,
    height: uhd ? 2160 : 1080,
    imageQuality: "strict",
  };
  return parseRenderInput(input);
}
