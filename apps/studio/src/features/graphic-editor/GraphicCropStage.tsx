import { useRef } from "react";
import { tr, useLocale } from "../../i18n";
import { useGraphicImageSource } from "./GraphicImageSource";
import {
  type CropCorner,
  type GraphicImageCrop,
  type ImageSize,
  moveCrop,
  resizeCrop,
} from "./graphic-image";

export function GraphicCropStage({
  source,
  size,
  crop,
  ratio,
  onChange,
  onApply,
}: {
  source: string;
  size: ImageSize;
  crop: GraphicImageCrop;
  ratio?: number;
  onChange: (crop: GraphicImageCrop) => void;
  onApply: () => void;
}) {
  useLocale();
  const image = useGraphicImageSource(source);
  const stage = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    crop: GraphicImageCrop;
    mode: CropCorner | "move";
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const change = (
    mode: CropCorner | "move",
    before: GraphicImageCrop,
    dx: number,
    dy: number,
  ) =>
    mode === "move"
      ? moveCrop(before, dx, dy)
      : resizeCrop(before, mode, dx, dy, ratio);
  const interactions = (mode: CropCorner | "move") => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      const box = stage.current?.getBoundingClientRect();
      if (event.button !== 0 || !box) return;
      event.preventDefault();
      event.currentTarget.focus();
      gesture.current = {
        crop,
        mode,
        x: event.clientX,
        y: event.clientY,
        width: box.width,
        height: box.height,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
      const g = gesture.current;
      if (g)
        onChange(
          change(
            g.mode,
            g.crop,
            (event.clientX - g.x) / g.width,
            (event.clientY - g.y) / g.height,
          ),
        );
    },
    onPointerUp: () => {
      gesture.current = null;
    },
    onLostPointerCapture: () => {
      gesture.current = null;
    },
    onPointerCancel: () => {
      if (gesture.current) onChange(gesture.current.crop);
      gesture.current = null;
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        onApply();
        return;
      }
      const direction = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      }[event.key];
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 10 : 1;
      onChange(
        change(
          mode,
          crop,
          ((direction[0] ?? 0) * step) / size.width,
          ((direction[1] ?? 0) * step) / size.height,
        ),
      );
    },
  });
  const rect = {
    left: `${crop.x * 100}%`,
    top: `${crop.y * 100}%`,
    width: `${crop.width * 100}%`,
    height: `${crop.height * 100}%`,
  };
  return (
    <div className="gi-crop-viewport">
      <div
        ref={stage}
        className="gi-crop-stage"
        style={
          {
            "--image-ratio": size.width / size.height,
            aspectRatio: size.width / size.height,
          } as React.CSSProperties
        }
      >
        <img
          src={image.source || undefined}
          alt={tr("크롭할 원본 이미지")}
          draggable={false}
        />
        <div className="gi-crop-mask">
          <div style={rect} />
        </div>
        <button
          type="button"
          aria-label={tr("크롭 영역 이동")}
          className="gi-crop-move"
          style={rect}
          {...interactions("move")}
        >
          <span className="gi-crop-thirds" aria-hidden="true" />
        </button>
        {(["nw", "ne", "sw", "se"] as const).map((corner) => (
          <button
            type="button"
            key={corner}
            className={`gi-crop-handle gi-crop-${corner}`}
            aria-label={tr("크롭 {{value0}} 모서리", {
              value0: {
                nw: "왼쪽 위",
                ne: "오른쪽 위",
                sw: "왼쪽 아래",
                se: "오른쪽 아래",
              }[corner],
            })}
            style={{
              left: `${(crop.x + (corner.includes("e") ? crop.width : 0)) * 100}%`,
              top: `${(crop.y + (corner.includes("s") ? crop.height : 0)) * 100}%`,
            }}
            {...interactions(corner)}
          />
        ))}
      </div>
    </div>
  );
}
