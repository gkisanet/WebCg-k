import type {
  MotionPose,
  RenderInput,
  ResolvedSceneData,
  SceneElement,
  TextStyle,
} from "@webcg/contracts";
import { canonicalJson, motionBackgroundMatrix } from "@webcg/contracts";
import type { PreparedAssets } from "./assets";
import type { NodeCache } from "./cache";
import type { CompositePlan, RenderBuffer, RenderBuffers } from "./compositing";
import type { Point, Transform } from "./coordinates";
import { processEffects } from "./effects";
import { localMatrix, multiply } from "./geometry";
import {
  paintColor,
  paintGradientTexture,
  staticShape,
} from "./static-appearance";
import { layoutStaticRichText } from "./static-rich-text";
import { layoutStaticText } from "./static-text";
import { layoutText, type TextLayout } from "./text";
import { configureTextContext } from "./text-context";

export { imagePlacement } from "./images";
export { layoutText, type TextLayout, type TextLine } from "./text";

/** Document and group backgrounds share the explicit OUT/CUT pose, including
 * groups that contain no animated leaf. Preserve inherited alpha when painting. */
function drawBackground(
  context: CanvasRenderingContext2D,
  color: string,
  width: number,
  height: number,
  pose?: MotionPose,
) {
  context.save();
  context.fillStyle = color;
  if (pose) {
    context.globalAlpha *= pose.visible ? pose.opacity : 0;
    context.transform(...motionBackgroundMatrix(width, height, pose));
    context.fillRect(0, 0, width, height);
  } else context.fillRect(0, 0, width, height);
  context.restore();
}

export function drawScene(
  context: CanvasRenderingContext2D,
  input: RenderInput,
  assets: PreparedAssets,
  data: ResolvedSceneData,
  transform: Transform,
  backingScale: { x: number; y: number },
  plan: CompositePlan,
  buffers: RenderBuffers,
  cache?: NodeCache,
  background?: MotionPose,
): TextLayout[] {
  const { document: scene } = input;
  const nodeKeys = new Map<string, string>();
  function collectKeys(elements: SceneElement[]) {
    for (const element of elements) {
      if (cache && plan.nodes.get(element.id)?.buffer)
        nodeKeys.set(
          element.id,
          cache.key(element, input, data, assets, plan) +
            (background ? `:background:${canonicalJson(background)}` : ""),
        );
      if (element.type === "group") collectKeys(element.children);
    }
  }
  if (cache) collectKeys(scene.elements);
  const currentKeys = new Set(nodeKeys.values());
  context.setTransform(
    backingScale.x * transform.scale,
    0,
    0,
    backingScale.y * transform.scale,
    backingScale.x * transform.x,
    backingScale.y * transform.y,
  );
  context.save();
  context.beginPath();
  context.rect(0, 0, scene.width, scene.height);
  context.clip();
  drawBackground(
    context,
    scene.background,
    scene.width,
    scene.height,
    background,
  );
  const layouts: TextLayout[] = [];
  const visitedKeys: string[] = [];
  function drawNode(
    context: CanvasRenderingContext2D,
    element: SceneElement,
    targetOrigin: Point,
  ) {
    const prepared = plan.nodes.get(element.id);
    if (!prepared) throw new Error(`노드 ${element.id} 합성 계획이 없습니다.`);
    context.save();
    try {
      context.transform(...localMatrix(element));
      if (prepared.buffer) {
        const key = nodeKeys.get(element.id);
        if (key !== undefined) visitedKeys.push(key);
        const descendantStart = visitedKeys.length;
        const hit = key === undefined ? undefined : cache?.get(key);
        const buffer =
          hit?.buffer ?? buffers.allocate(prepared.buffer, prepared.path);
        const layoutStart = layouts.length;
        try {
          if (hit) {
            cache?.receipt.nodeHits.push(element.id);
            layouts.push(...structuredClone(hit.text));
          } else {
            cache?.receipt.nodeMisses.push(element.id);
            const view = multiply(plan.view, prepared.world);
            view[4] -= prepared.buffer.x;
            view[5] -= prepared.buffer.y;
            buffer.context.setTransform(...view);
            buffer.context.save();
            try {
              drawContent(buffer.context, element, prepared.buffer);
            } finally {
              buffer.context.restore();
            }
            processEffects(
              buffer,
              element,
              prepared,
              plan.view,
              assets,
              buffers,
            );
            if (cache)
              cache.receipt.effectExecutions += element.effects.filter(
                (effect) => effect.enabled,
              ).length;
            buffers.check(buffer, prepared.path);
          }
          // The owning clip cuts the completed node, after its children have composited.
          applyClip(context, element);
          context.resetTransform();
          context.globalAlpha = element.opacity;
          context.globalCompositeOperation =
            element.blendMode === "normal" ? "source-over" : element.blendMode;
          context.drawImage(
            buffer.canvas,
            prepared.buffer.x - targetOrigin.x,
            prepared.buffer.y - targetOrigin.y,
          );
          // Transfer only after this use is over, so eviction never touches an active canvas.
          if (!hit && key !== undefined)
            cache?.stage(
              key,
              buffer,
              layouts.slice(layoutStart),
              buffers,
              new Set(visitedKeys.slice(descendantStart)),
              currentKeys,
            );
        } finally {
          buffers.release(buffer);
        }
      } else {
        applyClip(context, element);
        drawContent(context, element, targetOrigin);
      }
    } finally {
      context.restore();
    }
  }
  function applyClip(context: CanvasRenderingContext2D, element: SceneElement) {
    if (!element.clip) return;
    context.beginPath();
    context.rect(
      element.clip.x,
      element.clip.y,
      element.clip.width,
      element.clip.height,
    );
    context.clip();
  }
  function drawContent(
    context: CanvasRenderingContext2D,
    element: SceneElement,
    targetOrigin: Point,
  ) {
    if (element.type === "group") {
      if (element.background !== null)
        drawBackground(
          context,
          element.background,
          element.width,
          element.height,
          background,
        );
      for (const child of element.children)
        drawNode(context, child, targetOrigin);
      return;
    }
    let paintBuffer: RenderBuffer | null = null;
    let paint: string | CanvasPattern =
      element.type === "rect"
        ? element.fill
        : element.type === "text"
          ? element.color
          : "#000000";
    const preparedPaint = plan.nodes.get(element.id)?.paint;
    try {
      if (preparedPaint && element.appearance?.gradient) {
        paintBuffer = buffers.allocate(
          preparedPaint.pixels,
          `elements.${element.id}.appearance.gradient`,
        );
        paintGradientTexture(
          paintBuffer.context,
          element.appearance,
          element.width,
          element.height,
          preparedPaint.local,
          preparedPaint.pixels,
        );
        const pattern = context.createPattern(paintBuffer.canvas, "no-repeat");
        if (!pattern) throw new Error("그라데이션 준비 실패");
        pattern.setTransform(
          new DOMMatrix([
            preparedPaint.local.width / preparedPaint.pixels.width,
            0,
            0,
            preparedPaint.local.height / preparedPaint.pixels.height,
            preparedPaint.local.x,
            preparedPaint.local.y,
          ]),
        );
        paint = pattern;
      }
      if (element.type !== "rect" || !element.appearance) {
        context.beginPath();
        const spread =
          element.type === "text"
            ? (element.appearance?.stroke?.width ?? 0) / 2
            : 0;
        context.rect(
          -spread,
          -spread,
          element.width + spread * 2,
          element.height + spread * 2,
        );
        context.clip();
      }
      const stroke = element.appearance?.stroke;
      if (stroke) {
        context.strokeStyle = paintColor(stroke.color, stroke.opacity);
        context.lineWidth = stroke.width;
        context.lineJoin = "round";
      }
      if (element.type === "rect") {
        context.fillStyle = paint;
        staticShape(context, element.appearance, element.width, element.height);
        context.fill("evenodd");
        if (stroke) context.stroke();
      } else if (element.type === "image") {
        const prepared = assets.images.get(element.id);
        if (!prepared)
          throw new Error(`이미지 ${element.id} 준비 결과가 없습니다.`);
        if (prepared.receipt.empty) return;
        const {
          bitmap,
          receipt: { sourceRect: source, destinationRect: target },
        } = prepared;
        context.drawImage(
          bitmap,
          source.x,
          source.y,
          source.width,
          source.height,
          target.x,
          target.y,
          target.width,
          target.height,
        );
      } else {
        configureTextContext(context, scene, assets.fonts, element);
        context.fillStyle = paint;
        const value = data.text.get(element.id);
        if (value === undefined)
          throw new Error(`텍스트 ${element.id} 데이터가 없습니다.`);
        const authoredText = element.appearance?.text;
        const staticText =
          authoredText?.metrics === "node"
            ? {
                ...authoredText,
                trackingPercent:
                  (element.letterSpacing / element.fontSize) * 100,
                leadingPercent: (element.lineHeight / element.fontSize) * 100,
              }
            : authoredText;
        const fittedSource = staticText
          ? {
              text: value,
              width: element.width,
              height: element.height,
              fontSize: element.fontSize,
              bold: false,
              align: element.align,
              textFit: staticText.mode,
              minFontSize: staticText.minimum,
              maxLines: staticText.maxLines,
              letterSpacing: staticText.trackingPercent,
              lineHeight: staticText.leadingPercent,
            }
          : null;
        const measureFitted = (
          text: string,
          size: number,
          spacing: number,
          style?: TextStyle,
        ) => {
          configureTextContext(
            context,
            scene,
            assets.fonts,
            { ...element, fontSize: size, letterSpacing: spacing },
            style,
          );
          context.textAlign = "left";
          context.textBaseline = "alphabetic";
          context.textRendering = "geometricPrecision";
          const m = context.measureText(text);
          return {
            width: m.width,
            ascent: Math.max(
              m.actualBoundingBoxAscent,
              m.fontBoundingBoxAscent ?? 0,
            ),
            descent: Math.max(
              m.actualBoundingBoxDescent,
              m.fontBoundingBoxDescent ?? 0,
            ),
            left: m.actualBoundingBoxLeft,
            right: m.actualBoundingBoxRight,
          };
        };
        const fitted = fittedSource
          ? element.textFormatting?.runs.length
            ? layoutStaticRichText(
                { ...fittedSource, textFormatting: element.textFormatting },
                measureFitted,
              )
            : layoutStaticText(fittedSource, (text, size, _bold, spacing = 0) =>
                measureFitted(text, size, spacing),
              )
          : null;
        const layout: TextLayout = fitted
          ? {
              id: element.id,
              overflow: fitted.overflow,
              lines: fitted.lines,
              fontSize: fitted.fontSize,
              shrunk: fitted.shrunk,
              reason: fitted.reason,
              scaleX: fitted.scaleX,
            }
          : layoutText(element, value, (text, style) => {
              configureTextContext(
                context,
                scene,
                assets.fonts,
                element,
                style,
              );
              return context.measureText(text).width;
            });
        if (fitted && staticText) {
          configureTextContext(context, scene, assets.fonts, {
            ...element,
            fontSize: fitted.fontSize,
            letterSpacing: (fitted.fontSize * staticText.trackingPercent) / 100,
          });
          context.textBaseline = "alphabetic";
          context.textRendering = "geometricPrecision";
        }
        const paintedElement =
          fitted && staticText
            ? {
                ...element,
                fontSize: fitted.fontSize,
                lineHeight: (fitted.fontSize * staticText.leadingPercent) / 100,
                letterSpacing:
                  (fitted.fontSize * staticText.trackingPercent) / 100,
              }
            : element;
        layouts.push(layout);
        const scaleX = layout.scaleX ?? 1;
        context.save();
        context.scale(scaleX, 1);
        for (const line of layout.lines) {
          if (!line.runs) {
            context.fillText(line.text, line.x / scaleX, line.y);
            if (stroke) context.strokeText(line.text, line.x / scaleX, line.y);
            continue;
          }
          const left =
            element.align === "center"
              ? line.x / scaleX - line.width / 2
              : element.align === "right"
                ? line.x / scaleX - line.width
                : line.x / scaleX;
          // All backgrounds first; a later span must never cover preceding glyphs.
          for (const run of line.runs)
            if (run.style.highlight) {
              context.fillStyle = run.style.highlight;
              context.fillRect(
                left + run.x,
                fitted
                  ? line.y - (run.ascent ?? paintedElement.fontSize)
                  : line.y - element.lineHeight / 2,
                run.width,
                fitted
                  ? (run.ascent ?? paintedElement.fontSize) + (run.descent ?? 0)
                  : element.lineHeight,
              );
            }
          for (const run of line.runs) {
            configureTextContext(
              context,
              scene,
              assets.fonts,
              paintedElement,
              run.style,
            );
            context.textAlign = "left";
            if (fitted) {
              context.textBaseline = "alphabetic";
              context.textRendering = "geometricPrecision";
            }
            context.fillStyle = run.style.color ?? paint;
            context.fillText(run.text, left + run.x, line.y);
            if (stroke) context.strokeText(run.text, left + run.x, line.y);
            if (run.style.underline)
              context.fillRect(
                left + run.x,
                fitted
                  ? line.y +
                      Math.max(
                        1,
                        (run.descent ?? paintedElement.fontSize * 0.2) * 0.4,
                      )
                  : line.y + element.fontSize * 0.38,
                run.width,
                Math.max(1, paintedElement.fontSize / 18),
              );
          }
        }
        context.restore();
      }
    } finally {
      if (paintBuffer) buffers.release(paintBuffer);
    }
  }
  try {
    for (const element of scene.elements)
      drawNode(context, element, { x: 0, y: 0 });
    return layouts;
  } finally {
    context.restore();
  }
}
