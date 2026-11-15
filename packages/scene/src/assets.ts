import {
  type FontAsset,
  type ImageAsset,
  type RenderInput,
  type ResolvedSceneData,
  resolveStaticImageOutput,
  type SceneDocument,
  walkElements,
} from "@webcg/contracts";

import {
  checkImageSize,
  type Diagnostic,
  type ImageNode,
  ImagePreparationError,
  type ImageReceipt,
  type ImageVariant,
  imageError,
  imageGeometry,
  imageOutputScales,
  isExplicitEmptyImage,
  MAX_BITMAP_PIXELS,
  selectImageVariant,
} from "./images";

export interface PreparedAssets {
  fonts: Map<string, string>;
  images: Map<string, { bitmap: ImageBitmap; receipt: ImageReceipt }>;
  masks: Map<string, { bitmap: ImageBitmap; receipt: ImageReceipt }>;
  diagnostics: Diagnostic[];
  bitmapPixels: number;
}
/** Shared with authoring overlays; a descriptor identifies the exact loaded face. */
export function sceneFontFamily(asset: FontAsset): string {
  return `scene_${Array.from(new TextEncoder().encode(JSON.stringify(asset)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
/** Host-owned transport: credentials never belong in a scene document, asset URL or render key. */
export type AssetFetcher = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Response>;
interface ImageEntry {
  controller: AbortController;
  promise: Promise<ImageBitmap>;
  bitmap?: ImageBitmap;
}
interface ImagePlan {
  scale: { width: number; height: number };
  logicalSize?: { width: number; height: number };
  usage: "content" | "mask";
  node: ImageNode;
  path: string;
  source: import("@webcg/contracts").ImageSource;
  asset: ImageAsset;
  variant?: ImageVariant;
  empty: boolean;
  key: string;
}
export function assetKey(asset: { id: string; revision: number }): string {
  return JSON.stringify([asset.id, asset.revision]);
}

/** Per-runtime resource lifetime: reusable across frames, released on disposal. */
export class AssetStore {
  private fonts = new Map<string, Promise<string>>();
  private images = new Map<string, ImageEntry>();
  private generation = 0;
  private bitmapPixels = 0;
  private faces: FontFace[] = [];
  private controller = new AbortController();
  constructor(
    private timeoutMs = 10_000,
    private fetcher: AssetFetcher = (url, init) => fetch(url, init),
  ) {}

  canReuse(): boolean {
    return (
      this.faces.every(
        (face) => face.status === "loaded" && document.fonts.has(face),
      ) &&
      [...this.images.values()].every(
        (entry) =>
          entry.bitmap && entry.bitmap.width > 0 && entry.bitmap.height > 0,
      )
    );
  }

  private async fetchAsset(url: string): Promise<Response> {
    const response = await this.fetcher(url, {
      signal: AbortSignal.any([
        this.controller.signal,
        AbortSignal.timeout(this.timeoutMs),
      ]),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }
  private font(asset: FontAsset): Promise<string> {
    const key = JSON.stringify(asset);
    const existing = this.fonts.get(key);
    if (existing) return existing;
    const pending = (async () => {
      try {
        const bytes = await (await this.fetchAsset(asset.url)).arrayBuffer();
        // Full descriptor encoded into a CSS-safe name: revisions cannot alias.
        const family = sceneFontFamily(asset);
        const face = new FontFace(family, bytes, {
          weight: String(asset.weight),
          style: asset.style,
        });
        await face.load();
        this.controller.signal.throwIfAborted();
        document.fonts.add(face);
        this.faces.push(face);
        return family;
      } catch (error) {
        this.fonts.delete(key);
        throw new Error(
          `폰트 ${asset.id}@${asset.revision} 준비 실패: ${String(error)}`,
        );
      }
    })();
    this.fonts.set(key, pending);
    return pending;
  }
  private evict(key: string, entry: ImageEntry) {
    entry.controller.abort();
    if (entry.bitmap) {
      this.bitmapPixels -= entry.bitmap.width * entry.bitmap.height;
      entry.bitmap.close();
    }
    this.images.delete(key);
  }
  /** Superseded fetch/decode cannot retain resources or publish late results. */
  invalidate() {
    this.generation++;
    for (const [key, entry] of this.images)
      if (!entry.bitmap) this.evict(key, entry);
  }
  releaseImages() {
    for (const [key, entry] of this.images) this.evict(key, entry);
  }
  async prepareFonts(scene: SceneDocument): Promise<Map<string, string>> {
    const used = new Set(
      Array.from(walkElements(scene.elements)).flatMap(({ node }) =>
        node.type === "text"
          ? [
              assetKey(node.font),
              ...(node.textFormatting?.runs ?? []).flatMap((run) =>
                run.style.font ? [assetKey(run.style.font)] : [],
              ),
            ]
          : [],
      ),
    );
    const entries = await Promise.all(
      scene.fonts
        .filter((font) => used.has(assetKey(font)))
        .map(async (font) => [assetKey(font), await this.font(font)] as const),
    );
    this.controller.signal.throwIfAborted();
    // A removed private face must not silently turn actual metrics into fallback metrics.
    for (const face of this.faces)
      if (face.status === "loaded" && !document.fonts.has(face))
        document.fonts.add(face);
    return new Map(entries);
  }
  private image(plan: ImagePlan): Promise<ImageBitmap> {
    const { asset, variant, key, path, node, empty } = plan;
    const existing = this.images.get(key);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const entry: ImageEntry = {
      controller,
      promise: Promise.resolve().then(async () => {
        let bitmap: ImageBitmap | undefined;
        try {
          if (empty) {
            // Blank fields do not depend on a placeholder download. Share one
            // transparent bitmap under the normal eviction/disposal lifecycle.
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            bitmap = await createImageBitmap(canvas);
          } else {
            const response = await this.fetcher(asset.url, {
              signal: AbortSignal.any([
                controller.signal,
                this.controller.signal,
                AbortSignal.timeout(this.timeoutMs),
              ]),
            });
            if (!response.ok)
              imageError(
                "image_fetch_failed",
                path,
                `이미지 ${asset.id}@${asset.revision} 준비 실패: HTTP ${response.status}`,
                node.id,
              );
            const bytes = await response.arrayBuffer();
            if (variant) {
              const hash = Array.from(
                new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
                (byte) => byte.toString(16).padStart(2, "0"),
              ).join("");
              if (hash !== variant.sha256)
                imageError(
                  "image_hash_mismatch",
                  path,
                  `이미지 ${asset.id} SHA-256이 manifest와 다릅니다.`,
                  node.id,
                );
            }
            controller.signal.throwIfAborted();
            // Family files are already orientation-normalized at registration. Do not rotate again.
            bitmap = await createImageBitmap(
              new Blob([bytes]),
              variant ? { imageOrientation: "none" } : undefined,
            );
          }
          controller.signal.throwIfAborted();
          this.controller.signal.throwIfAborted();
          checkImageSize(bitmap, path);
          if (
            variant &&
            (bitmap.width !== variant.pixelWidth ||
              bitmap.height !== variant.pixelHeight)
          )
            imageError(
              "image_dimensions_mismatch",
              path,
              `실제 ${bitmap.width}×${bitmap.height}, manifest ${variant.pixelWidth}×${variant.pixelHeight}`,
              node.id,
            );
          const pixels = bitmap.width * bitmap.height;
          if (this.bitmapPixels + pixels > MAX_BITMAP_PIXELS)
            imageError(
              "image_budget_exceeded",
              path,
              `활성 bitmap ${this.bitmapPixels + pixels} pixels가 ${MAX_BITMAP_PIXELS} 한도를 넘습니다.`,
              node.id,
            );
          this.bitmapPixels += pixels;
          entry.bitmap = bitmap;
          return bitmap;
        } catch (error) {
          bitmap?.close();
          if (this.images.get(key) === entry) this.images.delete(key);
          if (error instanceof ImagePreparationError) throw error;
          imageError(
            "image_decode_failed",
            path,
            `이미지 ${asset.id}@${asset.revision} 준비 실패: ${String(error)}`,
            node.id,
          );
        }
      }),
    };
    this.images.set(key, entry);
    return entry.promise;
  }
  async prepare(
    input: RenderInput,
    data: ResolvedSceneData,
    preparedFonts?: Map<string, string>,
    scales = imageOutputScales(input),
  ): Promise<PreparedAssets> {
    const generation = this.generation;
    try {
      const elements = Array.from(walkElements(input.document.elements));
      const requests = elements.flatMap(({ node, path }) => {
        const uses: {
          node: ImageNode;
          source: import("@webcg/contracts").ImageSource | undefined;
          location: string;
          usage: "content" | "mask";
          logicalSize?: { width: number; height: number };
        }[] = [];
        if (node.type === "image") {
          const resolved = data.images.get(node.id);
          const projected = resolved
            ? resolveStaticImageOutput(node, resolved, input.document)
            : undefined;
          uses.push({
            node: projected ? { ...node, crop: projected.crop } : node,
            source: projected?.source,
            ...(projected?.logicalSize
              ? { logicalSize: projected.logicalSize }
              : {}),
            location: `${path.join(".")}.source`,
            usage: "content",
          });
        }
        if (node.mask?.type === "alpha-image")
          uses.push({
            node: {
              ...node,
              type: "image",
              fieldId: null,
              source: node.mask.source,
              x: node.mask.x,
              y: node.mask.y,
              width: node.mask.width,
              height: node.mask.height,
              fit: "stretch",
              crop: { x: 0, y: 0, width: 1, height: 1 },
            },
            source: node.mask.source,
            location: `${path.join(".")}.mask.source`,
            usage: "mask",
          });
        return uses;
      });
      const plans: ImagePlan[] = requests.flatMap(
        ({ node, source, location, usage, logicalSize }) => {
          if (!source)
            imageError(
              "image_source_missing",
              location,
              "해결된 이미지가 없습니다.",
              node.id,
            );
          const family =
            source.type === "family"
              ? input.document.assetFamilies.find(
                  (family) => assetKey(family) === assetKey(source.family),
                )
              : undefined;
          const variant = family
            ? selectImageVariant(
                family,
                node,
                input,
                location,
                scales.get(node.id),
              )
            : undefined;
          const reference =
            variant?.asset ??
            (source.type === "asset" ? source.asset : undefined);
          const asset = input.document.assets.find(
            (asset) => reference && assetKey(asset) === assetKey(reference),
          );
          if (!asset)
            imageError(
              "image_source_missing",
              location,
              "선택한 파일이 없습니다.",
              node.id,
            );
          const empty =
            usage === "content" && isExplicitEmptyImage(node, source);
          if (variant)
            checkImageSize(
              { width: variant.pixelWidth, height: variant.pixelHeight },
              location,
            );
          return [
            {
              scale: scales.get(node.id) ?? { width: 1, height: 1 },
              node,
              logicalSize,
              usage,
              path: location,
              source,
              asset,
              variant,
              empty,
              key: empty
                ? "static-empty-image"
                : JSON.stringify([
                    asset,
                    variant
                      ? [
                          variant.sha256,
                          variant.pixelWidth,
                          variant.pixelHeight,
                          variant.orientation,
                        ]
                      : null,
                  ]),
            },
          ];
        },
      );
      const active = new Map(plans.map((plan) => [plan.key, plan]));
      for (const [key, entry] of this.images)
        if (!active.has(key)) this.evict(key, entry);
      // Reject known active demand before fetching or allocating selected images.
      const declaredPixels = Array.from(active.values()).reduce(
        (sum, plan) =>
          sum +
          (plan.variant
            ? plan.variant.pixelWidth * plan.variant.pixelHeight
            : (this.images.get(plan.key)?.bitmap?.width ?? 0) *
              (this.images.get(plan.key)?.bitmap?.height ?? 0)),
        0,
      );
      if (declaredPixels > MAX_BITMAP_PIXELS)
        imageError(
          "image_budget_exceeded",
          "document.assets",
          `활성 bitmap ${declaredPixels} pixels가 ${MAX_BITMAP_PIXELS} 한도를 넘습니다.`,
        );
      const diagnostics: Diagnostic[] = [];
      const [fontEntries, imageEntries] = await Promise.all([
        preparedFonts ?? this.prepareFonts(input.document),
        Promise.all(
          plans.map(async (plan) => {
            const bitmap = await this.image(plan);
            const geometry = plan.empty
              ? {
                  sourceRect: { x: 0, y: 0, width: 1, height: 1 },
                  destinationRect: {
                    x: 0,
                    y: 0,
                    width: plan.node.width,
                    height: plan.node.height,
                  },
                  requiredPixels: { width: 0, height: 0 },
                  sufficient: true,
                }
              : imageGeometry(
                  bitmap,
                  plan.node,
                  plan.scale,
                  plan.path,
                  plan.logicalSize,
                );
            if (!geometry.sufficient) {
              const diagnostic = {
                code: "image_resolution_insufficient",
                path: plan.path,
                nodeId: plan.node.id,
                message: `요구 ${geometry.requiredPixels.width}×${geometry.requiredPixels.height}, crop ${geometry.sourceRect.width}×${geometry.sourceRect.height} pixels`,
              };
              if (input.output.imageQuality === "strict")
                throw new ImagePreparationError(diagnostic);
              diagnostics.push(diagnostic);
            }
            const receipt: ImageReceipt = {
              nodeId: plan.node.id,
              usage: plan.usage,
              source: plan.source,
              asset: { id: plan.asset.id, revision: plan.asset.revision },
              ...(plan.variant
                ? { variantId: plan.variant.id, sha256: plan.variant.sha256 }
                : {}),
              actualPixels: { width: bitmap.width, height: bitmap.height },
              sourceRect: geometry.sourceRect,
              destinationRect: {
                ...geometry.destinationRect,
                ...(plan.usage === "mask"
                  ? { x: plan.node.x, y: plan.node.y }
                  : {}),
              },
              requiredPixels: geometry.requiredPixels,
              upscaled: !geometry.sufficient,
              ...(plan.empty ? { empty: true as const } : {}),
            };
            return [plan.node.id, { bitmap, receipt }] as const;
          }),
        ),
      ]);
      // Stable node order, regardless of the order in which requests completed.
      diagnostics.sort(
        (a, b) =>
          plans.findIndex((p) => p.path === a.path) -
          plans.findIndex((p) => p.path === b.path),
      );
      return {
        fonts: new Map(fontEntries),
        images: new Map(
          imageEntries.filter(([, value]) => value.receipt.usage === "content"),
        ),
        masks: new Map(
          imageEntries.filter(([, value]) => value.receipt.usage === "mask"),
        ),
        diagnostics,
        bitmapPixels: this.bitmapPixels,
      };
    } catch (error) {
      if (generation === this.generation)
        for (const [key, entry] of this.images) this.evict(key, entry);
      throw error;
    }
  }
  dispose() {
    this.generation++;
    this.controller.abort();
    for (const face of this.faces) document.fonts.delete(face);
    for (const [key, entry] of this.images) this.evict(key, entry);
    this.fonts.clear();
    this.faces = [];
  }
}
