import type { SceneElement } from "@webcg/contracts";
import type { PreparedAssets } from "./assets";
import {
  type CompositeNode,
  type RenderBuffer,
  RenderBuffers,
  RenderPreparationError,
} from "./compositing";
import { featherAlpha, gaussianPlane } from "./effect-math";
import { inverse, type Matrix, multiply, transformDelta } from "./geometry";
import { adjustImagePixels } from "./static-appearance";

/** ImageData is straight RGBA; convolution uses premultiplied color and alpha. */
function blur(
  buffer: RenderBuffer,
  sigmaX: number,
  sigmaY: number,
  buffers: RenderBuffers,
  path: string,
) {
  if (sigmaX === 0 && sigmaY === 0) return;
  const { width, height } = buffer.canvas;
  // ImageData RGBA8 + three scalar Float32 planes = four RGBA8-equivalent buffers.
  const release = buffers.reserve(buffer.canvas, 4, path);
  try {
    const image = buffer.context.getImageData(0, 0, width, height);
    const count = width * height;
    const a = new Float32Array(count),
      b = new Float32Array(count),
      alpha = new Float32Array(count);
    for (let i = 0; i < count; i++) a[i] = (image.data[i * 4 + 3] ?? 0) / 255;
    gaussianPlane(a, b, width, height, sigmaX, sigmaY);
    alpha.set(a);
    for (let channel = 0; channel < 3; channel++) {
      for (let i = 0; i < count; i++)
        a[i] =
          ((image.data[i * 4 + channel] ?? 0) * (image.data[i * 4 + 3] ?? 0)) /
          255;
      gaussianPlane(a, b, width, height, sigmaX, sigmaY);
      for (let i = 0; i < count; i++)
        image.data[i * 4 + channel] =
          (alpha[i] ?? 0) > 1e-8 ? (a[i] ?? 0) / (alpha[i] ?? 1) : 0;
    }
    for (let i = 0; i < count; i++)
      image.data[i * 4 + 3] = (alpha[i] ?? 0) * 255;
    buffer.context.putImageData(image, 0, 0);
  } finally {
    release();
  }
}

export function processEffects(
  buffer: RenderBuffer,
  node: SceneElement,
  prepared: CompositeNode,
  view: Matrix,
  assets: PreparedAssets,
  buffers: RenderBuffers,
) {
  if (!prepared.buffer) return;
  const matrix = multiply(view, prepared.world);
  matrix[4] -= prepared.buffer.x;
  matrix[5] -= prepared.buffer.y;
  const { context, canvas } = buffer;
  context.resetTransform();
  try {
    if (node.type === "image" && node.appearance?.imageAdjust) {
      const release = buffers.reserve(
        canvas,
        1,
        `${prepared.path}.appearance.imageAdjust`,
      );
      try {
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        adjustImagePixels(image.data, node.appearance.imageAdjust);
        context.putImageData(image, 0, 0);
      } finally {
        release();
      }
    }
    if (node.mask?.type === "rect") {
      const release = buffers.reserve(canvas, 1, `${prepared.path}.mask`);
      try {
        const image = context.getImageData(0, 0, canvas.width, canvas.height),
          inv = inverse(matrix);
        for (let y = 0; y < canvas.height; y++)
          for (let x = 0; x < canvas.width; x++) {
            const localX = inv[0] * (x + 0.5) + inv[2] * (y + 0.5) + inv[4];
            const localY = inv[1] * (x + 0.5) + inv[3] * (y + 0.5) + inv[5];
            const i = (y * canvas.width + x) * 4 + 3;
            image.data[i] =
              (image.data[i] ?? 0) * featherAlpha(node.mask, localX, localY);
          }
        context.putImageData(image, 0, 0);
      } finally {
        release();
      }
    } else if (node.mask?.type === "alpha-image") {
      const image = assets.masks.get(node.id);
      if (!image) throw new Error(`마스크 ${node.id} 준비 결과가 없습니다.`);
      const mask = buffers.allocate(canvas, `${prepared.path}.mask`);
      try {
        mask.context.setTransform(...matrix);
        mask.context.drawImage(
          image.bitmap,
          node.mask.x,
          node.mask.y,
          node.mask.width,
          node.mask.height,
        );
        context.globalCompositeOperation = "destination-in";
        context.drawImage(mask.canvas, 0, 0);
        context.globalCompositeOperation = "source-over";
      } finally {
        buffers.release(mask);
      }
    }
    for (const effect of node.effects) {
      if (!effect.enabled) continue;
      const stage = prepared.effectStages.find((s) => s.id === effect.id);
      if (!stage) continue; // Empty mask/content stays transparent, but assets were still prepared.
      const path = `${prepared.path}.effects.${effect.id}`;
      if (effect.type === "blur")
        blur(
          buffer,
          effect.sigma * view[0],
          effect.sigma * view[3],
          buffers,
          path,
        );
      else {
        const shadow = buffers.allocate(canvas, path);
        try {
          const delta = transformDelta(
            { x: effect.offsetX, y: effect.offsetY },
            matrix,
          );
          shadow.context.drawImage(canvas, delta.x, delta.y);
          shadow.context.globalCompositeOperation = "source-in";
          shadow.context.fillStyle = effect.color;
          shadow.context.fillRect(0, 0, canvas.width, canvas.height);
          shadow.context.globalCompositeOperation = "source-over";
          blur(
            shadow,
            effect.sigma * view[0],
            effect.sigma * view[3],
            buffers,
            path,
          );
          shadow.context.drawImage(canvas, 0, 0);
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(shadow.canvas, 0, 0);
        } finally {
          buffers.release(shadow);
        }
      }
      // Truncate each stage in its local finite region, before the next effect.
      if (effect.sigma > 0) {
        const clip = buffers.allocate(canvas, path);
        try {
          clip.context.setTransform(...matrix);
          clip.context.fillStyle = "#ffffff";
          clip.context.fillRect(
            stage.bounds.x,
            stage.bounds.y,
            stage.bounds.width,
            stage.bounds.height,
          );
          context.globalCompositeOperation = "destination-in";
          context.drawImage(clip.canvas, 0, 0);
          context.globalCompositeOperation = "source-over";
        } finally {
          buffers.release(clip);
        }
      }
    }
    buffers.check(buffer, prepared.path);
  } catch (error) {
    if (error instanceof RenderPreparationError) throw error;
    throw new RenderPreparationError({
      code: "render_budget_exceeded",
      path: prepared.path,
      nodeId: node.id,
      message: `효과 작업 ${canvas.width}×${canvas.height} (${canvas.width * canvas.height} pixels) 실패: ${String(error)}`,
    });
  }
}

/** Check the pixel operations actually used by masks/shadows, not Canvas.filter. */
export function probeMaskCompositing(): number {
  const buffers = new RenderBuffers(6);
  try {
    const source = buffers.allocate({ width: 2, height: 1 }, "effects.probe");
    const mask = buffers.allocate({ width: 2, height: 1 }, "effects.probe");
    source.context.fillStyle = "#ff000080";
    source.context.fillRect(0, 0, 2, 1);
    mask.context.fillStyle = "#00000080";
    mask.context.fillRect(0, 0, 1, 1);
    source.context.globalCompositeOperation = "destination-in";
    source.context.drawImage(mask.canvas, 0, 0);
    let release = buffers.reserve(
      { width: 2, height: 1 },
      1,
      "effects.probe.readback",
    );
    try {
      const pixels = source.context.getImageData(0, 0, 2, 1).data;
      if (Math.abs((pixels[3] ?? 0) - 64) > 1 || pixels[7] !== 0)
        throw new Error("destination-in alpha 불일치");
    } finally {
      release();
    }
    source.context.globalCompositeOperation = "source-in";
    source.context.fillStyle = "#00ff00";
    source.context.fillRect(0, 0, 2, 1);
    release = buffers.reserve(
      { width: 2, height: 1 },
      1,
      "effects.probe.readback",
    );
    try {
      const pixels = source.context.getImageData(0, 0, 2, 1).data;
      if (pixels[1] !== 255 || Math.abs((pixels[3] ?? 0) - 64) > 1)
        throw new Error("source-in alpha 불일치");
    } finally {
      release();
    }
    return buffers.peakPixels;
  } catch (error) {
    throw new RenderPreparationError({
      code: "unsupported_effect",
      path: "mask/effects",
      message: `Canvas alpha 합성 probe 실패: ${String(error)}`,
    });
  } finally {
    buffers.dispose();
  }
}
