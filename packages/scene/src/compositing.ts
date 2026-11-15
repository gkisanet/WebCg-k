import {
  type MotionPose,
  motionBackgroundMatrix,
  type SceneDocument,
  type SceneElement,
} from "@webcg/contracts";
import type { Point, Size } from "./coordinates";
import { effectBounds } from "./effect-math";
import {
  boxCorners,
  IDENTITY,
  localMatrix,
  type Matrix,
  multiply,
} from "./geometry";
import type { Diagnostic, ImageRect } from "./images";

export const MAX_RENDER_PIXELS = 67_108_864;
export const MAX_RENDER_SIDE = 16_384;

export class RenderPreparationError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(`${diagnostic.code}: ${diagnostic.path}: ${diagnostic.message}`);
  }
}
function renderError(path: string, message: string, nodeId?: string): never {
  throw new RenderPreparationError({
    code: "render_budget_exceeded",
    path,
    nodeId,
    message,
  });
}
export interface CompositeNode {
  id: string;
  path: string;
  world: Matrix;
  /** Conservative document-space ink bounds, independent of selection geometry. */
  contentBounds: ImageRect | null;
  outputBounds: ImageRect | null;
  localContentBounds: ImageRect | null;
  effectStages: { id: string; bounds: ImageRect }[];
  isolated: boolean;
  /** Integer, screen-aligned backing pixels; does not constrain the group's authored box. */
  buffer: ImageRect | null;
  paint: { local: ImageRect; pixels: Size } | null;
}
export interface CompositePlan {
  nodes: Map<string, CompositeNode>;
  view: Matrix;
  frame: Size;
  framePixels: number;
  requiresBlend: boolean;
  requiresMaskCompositing: boolean;
  peakPixels: number;
}
export interface MotionEnvelope {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  maxScale: number;
  minRotation: number;
  maxRotation: number;
}
function bounds(points: Point[]): ImageRect {
  const x = Math.min(...points.map((p) => p.x)),
    y = Math.min(...points.map((p) => p.y));
  return {
    x,
    y,
    width: Math.max(...points.map((p) => p.x)) - x,
    height: Math.max(...points.map((p) => p.y)) - y,
  };
}
function union(a: ImageRect | null, b: ImageRect | null): ImageRect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}
function intersection(a: ImageRect | null, b: ImageRect): ImageRect | null {
  if (!a) return null;
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width),
    bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y
    ? { x, y, width: right - x, height: bottom - y }
    : null;
}
function checkSize(size: Size, path: string, nodeId?: string) {
  if (
    ![size.width, size.height].every(
      (v) => Number.isSafeInteger(v) && v > 0 && v <= MAX_RENDER_SIDE,
    ) ||
    size.width * size.height > MAX_RENDER_PIXELS
  )
    renderError(
      path,
      `요구 버퍼 ${size.width}×${size.height} (${size.width * size.height} pixels), 한도 변 ${MAX_RENDER_SIDE} / ${MAX_RENDER_PIXELS} pixels`,
      nodeId,
    );
}

/** Plan finite effect ink before allocating any frame, image or filter buffers. */
export function planCompositing(
  scene: SceneDocument,
  frame: Size,
  view: Matrix,
  background?: MotionPose,
  motion?: { poses: Map<string, MotionEnvelope>; background: MotionEnvelope },
): CompositePlan {
  checkSize(frame, "viewport");
  const nodes = new Map<string, CompositeNode>();
  let requiresBlend = false;
  let requiresMaskCompositing = false;
  function visit(
    node: SceneElement,
    parent: Matrix,
    path: string,
  ): {
    output: ImageRect | null;
    parentOutput: ImageRect | null;
    peak: number;
  } {
    requiresBlend ||= node.blendMode !== "normal";
    requiresMaskCompositing ||=
      node.mask?.type === "alpha-image" ||
      node.effects.some(
        (e) => e.enabled && (e.type === "dropShadow" || e.sigma > 0),
      );
    const world = multiply(parent, localMatrix(node));
    const envelope = motion?.poses.get(node.id);
    // The centre moves in parent coordinates. Scale/rotation acts about the
    // authored origin before the saved affine transform and all ancestors.
    const envelopeBox = (box: ImageRect, parentMatrix: Matrix): ImageRect => {
      if (!envelope)
        return bounds(
          boxCorners(box, multiply(parentMatrix, localMatrix(node))),
        );
      const matrix = multiply(parentMatrix, node.affineTransform ?? IDENTITY);
      const px = node.origin.x * node.width,
        py = node.origin.y * node.height;
      const centres = bounds(
        boxCorners(
          {
            x: node.x + px + envelope.minX,
            y: node.y + py + envelope.minY,
            width: envelope.maxX - envelope.minX,
            height: envelope.maxY - envelope.minY,
          },
          matrix,
        ),
      );
      let left: number, right: number, top: number, bottom: number;
      if (envelope.minRotation !== envelope.maxRotation) {
        const radius =
          Math.max(
            ...boxCorners(box).map((p) => Math.hypot(p.x - px, p.y - py)),
          ) * envelope.maxScale;
        right = radius * Math.hypot(matrix[0], matrix[2]);
        left = -right;
        bottom = radius * Math.hypot(matrix[1], matrix[3]);
        top = -bottom;
      } else {
        const angle =
          ((node.rotationDeg + envelope.minRotation) * Math.PI) / 180;
        const c = Math.cos(angle) * envelope.maxScale,
          s = Math.sin(angle) * envelope.maxScale;
        const offsets = bounds([
          { x: 0, y: 0 },
          ...boxCorners(box).map((p) => {
            const x = c * (p.x - px) - s * (p.y - py),
              y = s * (p.x - px) + c * (p.y - py);
            return {
              x: matrix[0] * x + matrix[2] * y,
              y: matrix[1] * x + matrix[3] * y,
            };
          }),
        ]);
        left = offsets.x;
        right = offsets.x + offsets.width;
        top = offsets.y;
        bottom = offsets.y + offsets.height;
      }
      return {
        x: centres.x + left,
        y: centres.y + top,
        width: centres.width + right - left,
        height: centres.height + bottom - top,
      };
    };
    const imageAdjusted =
      node.type === "image" && node.appearance?.imageAdjust !== undefined;
    let content: ImageRect | null = null,
      localContent: ImageRect | null = null,
      childPeak = 0;
    if (node.type === "group") {
      if (
        node.background !== null &&
        (!background || (background.visible && background.opacity > 0))
      ) {
        const box = { x: 0, y: 0, width: node.width, height: node.height };
        if (motion) {
          // OUT presets only translate or shrink a background around its centre.
          const b = motion.background;
          localContent = {
            x: b.minX,
            y: b.minY,
            width: node.width + b.maxX - b.minX,
            height: node.height + b.maxY - b.minY,
          };
          content = bounds(boxCorners(localContent, world));
        } else if (background) {
          const matrix = motionBackgroundMatrix(
            node.width,
            node.height,
            background,
          );
          localContent = bounds(boxCorners(box, matrix));
          content = bounds(boxCorners(box, multiply(world, matrix)));
        } else {
          localContent = box;
          content = bounds(boxCorners(box, world));
        }
      }
      for (const [i, child] of node.children.entries()) {
        const result = visit(child, world, `${path}.children.${i}`);
        content = union(content, result.output);
        localContent = union(localContent, result.parentOutput);
        childPeak = Math.max(childPeak, result.peak);
      }
    } else {
      const spread =
        node.type !== "image" ? (node.appearance?.stroke?.width ?? 0) / 2 : 0;
      localContent = {
        x: -spread,
        y: -spread,
        width: node.width + spread * 2,
        height: node.height + spread * 2,
      };
      if (node.type === "rect" && node.appearance?.rings) {
        const shape = bounds(
          node.appearance.rings.flat().map(([x, y]) => ({ x, y })),
        );
        localContent = {
          x: shape.x - spread,
          y: shape.y - spread,
          width: shape.width + spread * 2,
          height: shape.height + spread * 2,
        };
      }
      content = envelopeBox(localContent, parent);
    }
    let localInk = node.mask
      ? intersection(localContent, node.mask)
      : localContent;
    const stages: { id: string; bounds: ImageRect }[] = [];
    let work = content;
    let scratchCopies = node.mask || imageAdjusted ? 1 : 0;
    for (const effect of node.effects) {
      if (!effect.enabled || !localInk) continue;
      localInk = effectBounds(localInk, effect);
      stages.push({ id: effect.id, bounds: localInk });
      work = union(work, envelopeBox(localInk, parent));
      scratchCopies = Math.max(
        scratchCopies,
        effect.type === "blur"
          ? effect.sigma > 0
            ? 4
            : 0
          : effect.sigma > 0
            ? 5
            : 1,
      );
    }
    const hasProcessing =
      imageAdjusted ||
      node.mask !== null ||
      node.effects.some((e) => e.enabled);
    const processed = hasProcessing
      ? localInk
        ? envelopeBox(localInk, parent)
        : null
      : content;
    // Source-over with alpha=1 is associative. Flatten only boundaries that cannot
    // expose an outside backdrop to their immediate children's blend operations.
    // An explicit clip must cover the completed node once, including antialiased edges.
    const isolated =
      hasProcessing ||
      node.clip !== null ||
      node.opacity !== 1 ||
      !!envelope ||
      node.blendMode !== "normal" ||
      (node.type === "group" &&
        node.children.some((child) => child.blendMode !== "normal"));
    const output = node.clip
      ? intersection(processed, envelopeBox(node.clip, parent))
      : processed;
    let buffer: ImageRect | null = null;
    if (isolated && work) {
      const projected = bounds(boxCorners(work, view));
      const x = Math.floor(projected.x) - 1,
        y = Math.floor(projected.y) - 1;
      buffer = {
        x,
        y,
        width: Math.ceil(projected.x + projected.width) + 1 - x,
        height: Math.ceil(projected.y + projected.height) + 1 - y,
      };
      checkSize(buffer, path, node.id);
    }
    let paint: CompositeNode["paint"] = null;
    if (node.type !== "group" && node.appearance?.gradient && localContent) {
      let matrix = multiply(view, world);
      let scale = 1;
      if (envelope) {
        matrix = multiply(
          view,
          multiply(parent, node.affineTransform ?? IDENTITY),
        );
        scale = envelope.maxScale;
        if (envelope.minRotation !== envelope.maxRotation) {
          const xx = matrix[0] ** 2 + matrix[1] ** 2,
            yy = matrix[2] ** 2 + matrix[3] ** 2,
            xy = matrix[0] * matrix[2] + matrix[1] * matrix[3];
          const singular = Math.sqrt(
            (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2,
          );
          matrix = [singular, 0, 0, singular, 0, 0];
        } else {
          const angle =
            ((node.rotationDeg + envelope.minRotation) * Math.PI) / 180;
          matrix = multiply(matrix, [
            Math.cos(angle),
            Math.sin(angle),
            -Math.sin(angle),
            Math.cos(angle),
            0,
            0,
          ]);
        }
      }
      const paintSize = {
        width: Math.max(
          1,
          Math.ceil(
            localContent.width * Math.hypot(matrix[0], matrix[1]) * scale,
          ),
        ),
        height: Math.max(
          1,
          Math.ceil(
            localContent.height * Math.hypot(matrix[2], matrix[3]) * scale,
          ),
        ),
      };
      checkSize(paintSize, `${path}.appearance.gradient`, node.id);
      paint = { local: localContent, pixels: paintSize };
    }
    const pixels = buffer ? buffer.width * buffer.height : 0;
    const peak =
      pixels +
      Math.max(
        childPeak,
        pixels * scratchCopies,
        paint ? paint.pixels.width * paint.pixels.height : 0,
      );
    if (frame.width * frame.height + peak > MAX_RENDER_PIXELS)
      renderError(
        path,
        `프레임과 중첩 버퍼의 동시 요구량 ${frame.width * frame.height + peak} pixels, 한도 ${MAX_RENDER_PIXELS}`,
        node.id,
      );
    nodes.set(node.id, {
      id: node.id,
      path,
      world,
      contentBounds: content,
      localContentBounds: localContent,
      effectStages: stages,
      outputBounds: output,
      isolated,
      buffer,
      paint,
    });
    return {
      output,
      parentOutput: (() => {
        const ink = node.clip ? intersection(localInk, node.clip) : localInk;
        return ink ? envelopeBox(ink, IDENTITY) : null;
      })(),
      peak,
    };
  }
  let subtreePeak = 0;
  for (const [i, node] of scene.elements.entries())
    subtreePeak = Math.max(
      subtreePeak,
      visit(node, IDENTITY, `document.elements.${i}`).peak,
    );
  return {
    nodes,
    frame,
    view,
    framePixels: frame.width * frame.height,
    requiresBlend,
    requiresMaskCompositing,
    peakPixels: Math.max(
      requiresMaskCompositing ? 6 : requiresBlend ? 4 : 0,
      frame.width * frame.height + subtreePeak,
    ),
  };
}

export interface RenderBuffer {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  pixels: number;
}
/** Every managed canvas has a lexical lifetime; siblings reuse the budget, not pixels. */
export class RenderBuffers {
  private buffers = new Set<RenderBuffer>();
  private reservations = new Set<{ pixels: number }>();
  livePixels = 0;
  peakPixels = 0;
  managedPeakPixels = 0;
  constructor(
    private plannedPeak: number,
    private retainedPixels: () => number = () => 0,
  ) {}
  private recordPeak() {
    this.peakPixels = Math.max(this.peakPixels, this.livePixels);
    this.managedPeakPixels = Math.max(
      this.managedPeakPixels,
      this.livePixels + this.retainedPixels(),
    );
  }
  allocate(size: Size, path: string): RenderBuffer {
    checkSize(size, path);
    const pixels = size.width * size.height;
    if (
      this.livePixels + pixels >
      Math.min(this.plannedPeak, MAX_RENDER_PIXELS)
    )
      renderError(
        path,
        `요구 ${this.livePixels + pixels} pixels가 계획/할당 한도 ${this.plannedPeak}를 넘습니다.`,
      );
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext("2d", { colorSpace: "srgb" });
      if (!context || context.isContextLost())
        throw new Error("Canvas 2D 할당 실패");
      const buffer = { canvas, context, pixels };
      this.buffers.add(buffer);
      this.livePixels += pixels;
      this.recordPeak();
      return buffer;
    } catch (error) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      renderError(
        path,
        `요구 ${size.width}×${size.height} (${pixels} pixels) 할당 실패: ${String(error)}`,
      );
    }
  }
  reserve(size: Size, copies: number, path: string): () => void {
    checkSize(size, path);
    const pixels = size.width * size.height * copies;
    if (
      this.livePixels + pixels >
      Math.min(this.plannedPeak, MAX_RENDER_PIXELS)
    )
      renderError(
        path,
        `작업 메모리 요구 ${this.livePixels + pixels} pixels, 계획/한도 ${this.plannedPeak}`,
      );
    const reservation = { pixels };
    this.reservations.add(reservation);
    this.livePixels += pixels;
    this.recordPeak();
    return () => {
      if (this.reservations.delete(reservation)) this.livePixels -= pixels;
    };
  }
  check(buffer: RenderBuffer, path: string) {
    if (buffer.context.isContextLost())
      renderError(
        path,
        `요구 ${buffer.canvas.width}×${buffer.canvas.height} (${buffer.pixels} pixels) 합성 중 Canvas context 손실`,
      );
  }
  release(buffer: RenderBuffer) {
    if (!this.detach(buffer)) return;
    buffer.canvas.width = 0;
    buffer.canvas.height = 0;
  }
  /** Transfer ownership without copying or changing premultiplied pixels. */
  detach(buffer: RenderBuffer): boolean {
    if (!this.buffers.delete(buffer)) return false;
    this.livePixels -= buffer.pixels;
    return true;
  }
  dispose() {
    for (const buffer of this.buffers) this.release(buffer);
    for (const reservation of this.reservations)
      this.livePixels -= reservation.pixels;
    this.reservations.clear();
  }
}

/** Verify actual sRGB blend pixels; silently ignored Canvas operations are not support. */
export function probeBlendModes(): number {
  const buffers = new RenderBuffers(4);
  try {
    const { context } = buffers.allocate(
      { width: 2, height: 1 },
      "blendMode.probe",
    );
    if (!context) throw new Error("Canvas 2D 없음");
    for (const [mode, expected] of [
      ["multiply", [102, 26, 51]],
      ["screen", [230, 140, 255]],
    ] as const) {
      context.globalCompositeOperation = "source-over";
      context.clearRect(0, 0, 2, 1);
      context.fillStyle = "#cc6633";
      context.fillRect(0, 0, 1, 1);
      context.globalCompositeOperation = mode;
      context.fillStyle = "#8040ff";
      context.fillRect(0, 0, 2, 1);
      const release = buffers.reserve(
        { width: 2, height: 1 },
        1,
        "blendMode.probe.readback",
      );
      try {
        const pixels = context.getImageData(0, 0, 2, 1).data;
        if (
          expected.some(
            (value, i) => Math.abs((pixels[i] ?? -1000) - value) > 1,
          ) ||
          pixels[3] !== 255 ||
          pixels[4] !== 128 ||
          pixels[5] !== 64 ||
          pixels[6] !== 255 ||
          pixels[7] !== 255
        )
          throw new Error(`${mode} 픽셀 probe 불일치`);
      } finally {
        release();
      }
    }
    return buffers.peakPixels;
  } catch (error) {
    throw new RenderPreparationError({
      code: "unsupported_effect",
      path: "blendMode",
      message: `Canvas blend 지원 검사 실패: ${String(error)}`,
    });
  } finally {
    buffers.dispose();
  }
}
