import type {
  AssetFamilyRevision,
  ImageSource,
  NativeMotionProgram,
  RenderInput,
  SceneLeaf,
} from "@webcg/contracts";
import {
  motionTrackEndpoints,
  restPose,
  sampleMotionTrack,
} from "@webcg/contracts";
import type { Size } from "./coordinates";
import { IDENTITY, localMatrix, type Matrix, multiply } from "./geometry";

export type ImageNode = Extract<SceneLeaf, { type: "image" }>;
export type ImageVariant = AssetFamilyRevision["variants"][number];
export function isExplicitEmptyImage(node: ImageNode, source: ImageSource) {
  const empty = node.appearance?.emptyImage;
  return (
    !!empty &&
    source.type === "asset" &&
    source.asset.id === empty.id &&
    source.asset.revision === empty.revision
  );
}
export interface ImageRect extends Size {
  x: number;
  y: number;
}
export interface Diagnostic {
  code: string;
  path: string;
  nodeId?: string;
  message: string;
  required?: number | null;
  available?: number | null;
  unit?: "width" | "height" | "lines" | "dependency";
}
export class ImagePreparationError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(`${diagnostic.code}: ${diagnostic.path}: ${diagnostic.message}`);
  }
}
export function imageError(
  code: string,
  path: string,
  message: string,
  nodeId?: string,
): never {
  throw new ImagePreparationError({ code, path, nodeId, message });
}

export function imagePlacement(
  source: Size,
  target: Size,
  fit: ImageNode["fit"],
): ImageRect {
  if (fit === "stretch")
    return {
      x: 0,
      y: 0,
      width: target.width,
      height: target.height,
    };
  // Normalize only when an extreme positive crop would overflow division.
  // The usual path preserves existing placement arithmetic and pixels.
  let basis = source;
  if (
    !Number.isFinite(target.width / source.width) ||
    !Number.isFinite(target.height / source.height)
  ) {
    const longest = Math.max(source.width, source.height);
    basis = { width: source.width / longest, height: source.height / longest };
  }
  const scale = (fit === "contain" ? Math.min : Math.max)(
    target.width / basis.width,
    target.height / basis.height,
  );
  return {
    x: (target.width - basis.width * scale) / 2,
    y: (target.height - basis.height * scale) / 2,
    width: basis.width * scale,
    height: basis.height * scale,
  };
}

export function imageGeometry(
  size: Size,
  node: Pick<ImageNode, "crop" | "width" | "height" | "fit">,
  scale: number | Size,
  path = "image.crop",
  logicalSize?: Size,
) {
  const sourceRect = {
    x: node.crop.x * size.width,
    y: node.crop.y * size.height,
    width: node.crop.width * size.width,
    height: node.crop.height * size.height,
  };
  const destinationRect = imagePlacement(
    logicalSize ?? sourceRect,
    { width: node.width, height: node.height },
    node.fit,
  );
  const requiredPixels = {
    width:
      destinationRect.width * (typeof scale === "number" ? scale : scale.width),
    height:
      destinationRect.height *
      (typeof scale === "number" ? scale : scale.height),
  };
  if (
    ![
      ...Object.values(destinationRect),
      ...Object.values(requiredPixels),
    ].every(Number.isFinite) ||
    destinationRect.width <= 0 ||
    destinationRect.height <= 0 ||
    requiredPixels.width <= 0 ||
    requiredPixels.height <= 0
  )
    imageError(
      "image_geometry_invalid",
      path,
      "crop/fit 결과가 표현 가능한 픽셀 범위를 벗어났습니다.",
    );
  return {
    sourceRect,
    destinationRect,
    requiredPixels,
    sufficient:
      sourceRect.width >= requiredPixels.width &&
      sourceRect.height >= requiredPixels.height,
  };
}

/** Only document placement and output determine resolution; camera/DPR never enter. */
export function selectImageVariant(
  family: AssetFamilyRevision,
  node: ImageNode,
  input: RenderInput,
  path: string,
  preparedScale?: Size,
): ImageVariant {
  const scale = preparedScale ??
    imageOutputScales(input).get(node.id) ?? { width: 1, height: 1 };
  const ordered = [...family.variants].sort(
    (a, b) =>
      a.pixelWidth * a.pixelHeight - b.pixelWidth * b.pixelHeight ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const adequate = ordered.find(
    (variant) =>
      imageGeometry(
        { width: variant.pixelWidth, height: variant.pixelHeight },
        node,
        scale,
        path,
      ).sufficient,
  );
  if (adequate) return adequate;
  const largest = ordered.at(-1);
  if (!largest)
    imageError(
      "image_variant_missing",
      path,
      "선택할 이미지 변형본이 없습니다.",
      node.id,
    );
  if (input.output.imageQuality === "strict")
    imageError(
      "image_resolution_insufficient",
      path,
      "출력에 필요한 이미지 해상도가 부족합니다.",
      node.id,
    );
  return (
    ordered.find(
      (variant) =>
        variant.pixelWidth * variant.pixelHeight ===
        largest.pixelWidth * largest.pixelHeight,
    ) ?? largest
  );
}

/** Matrix columns express each image sampling axis at final output resolution.
 * Camera zoom and DPR affect authoring visibility but never broadcast demand. */
export function imageOutputScales(input: RenderInput): Map<string, Size> {
  const outputScale = Math.min(
    input.output.width / input.document.width,
    input.output.height / input.document.height,
  );
  const result = new Map<string, Size>();
  const axisScale = (x: number, y: number) => {
    const magnitude = Math.hypot(x, y);
    return Math.abs(magnitude - 1) < 1e-12 ? 1 : magnitude;
  };
  function visit(nodes: RenderInput["document"]["elements"], parent: Matrix) {
    for (const node of nodes) {
      const world = multiply(parent, localMatrix(node));
      result.set(node.id, {
        width: outputScale * axisScale(world[0], world[1]),
        height: outputScale * axisScale(world[2], world[3]),
      });
      if (node.type === "group") visit(node.children, world);
    }
  }
  visit(input.document.elements, IDENTITY);
  return result;
}

/** Reserve every scale key, including intermediate peaks and inherited poses.
 * Bounded timing curves cannot overshoot these endpoints. Rotation under a
 * non-uniform ancestor uses its largest singular value, not just today's axes. */
export function motionImageOutputScales(
  input: RenderInput,
  program: NativeMotionProgram,
): Map<string, Size> {
  const frames = new Map(program.elements.map((n) => [n.id, { ...restPose }]));
  const maxima = new Map(program.elements.map((n) => [n.id, 1]));
  const rotates = new Set<string>();
  for (const step of program.motion.steps)
    for (const track of step.tracks) {
      const before = frames.get(track.nodeId);
      if (!before) throw Error("motion_track_target_invalid");
      const { from, to } = motionTrackEndpoints(before, track);
      maxima.set(
        track.nodeId,
        Math.max(
          maxima.get(track.nodeId) ?? 1,
          before.scale,
          from.scale,
          to.scale,
          ...(track.keyframes?.scale ?? []).map((key) => key.value),
        ),
      );
      if (
        [
          before.rotation,
          from.rotation,
          to.rotation,
          ...(track.keyframes?.rotation ?? []).map((key) => key.value),
        ].some((rotation) => rotation !== 0)
      )
        rotates.add(track.nodeId);
      frames.set(
        track.nodeId,
        sampleMotionTrack(before, track, track.delayMs + track.durationMs),
      );
    }
  const result = imageOutputScales(input);
  const outputScale = Math.min(
    input.output.width / input.document.width,
    input.output.height / input.document.height,
  );
  function visit(nodes: RenderInput["document"]["elements"], parent: Matrix) {
    for (const node of nodes) {
      const world = multiply(parent, localMatrix(node));
      const axes = result.get(node.id);
      const maximum = maxima.get(node.id) ?? 1;
      if (axes) {
        if (rotates.has(node.id)) {
          const xx = world[0] ** 2 + world[1] ** 2;
          const yy = world[2] ** 2 + world[3] ** 2;
          const xy = world[0] * world[2] + world[1] * world[3];
          const singular = Math.sqrt(
            (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2,
          );
          const demand = outputScale * maximum * singular;
          result.set(node.id, { width: demand, height: demand });
        } else
          result.set(node.id, {
            width: axes.width * maximum,
            height: axes.height * maximum,
          });
      }
      if (node.type === "group") visit(node.children, world);
    }
  }
  visit(input.document.elements, IDENTITY);
  return result;
}

export interface ImageReceipt {
  nodeId: string;
  usage: "content" | "mask";
  source: ImageSource;
  variantId?: string;
  asset: { id: string; revision: number };
  /** Present only after checking the selected family file bytes. */
  sha256?: string;
  actualPixels: Size;
  sourceRect: ImageRect;
  destinationRect: ImageRect;
  requiredPixels: Size;
  upscaled: boolean;
  /** An explicitly cleared field has no image resolution requirement. */
  empty?: true;
}

export const MAX_IMAGE_PIXELS = 16_777_216;
export const MAX_BITMAP_PIXELS = 33_554_432;
export function checkImageSize(size: Size, path: string) {
  if (
    size.width < 1 ||
    size.height < 1 ||
    size.width > 16_384 ||
    size.height > 16_384 ||
    size.width * size.height > MAX_IMAGE_PIXELS
  )
    imageError(
      "image_budget_exceeded",
      path,
      `이미지 크기 ${size.width}×${size.height}가 디코딩 한도를 넘습니다.`,
    );
}
