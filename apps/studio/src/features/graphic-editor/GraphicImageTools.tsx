import { Crop, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { GraphicArtwork } from "./GraphicArtwork";
import { GraphicCropStage } from "./GraphicCropStage";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicElement, GraphicProperty } from "./graphic-document";
import {
  fullImageCrop,
  type GraphicImageAdjust,
  type GraphicImageCrop,
  moveCrop,
  neutralImageAdjust,
  ratioCrop,
  resizeCrop,
  validImageCrop,
} from "./graphic-image";
import { useGraphicImageSize } from "./useGraphicImageSize";
import "./graphic-image.css";

type Mode = "crop" | "adjust";
export function GraphicImageTools({
  node,
  disabled,
  allowed,
  onPatch,
  beforeOpen,
}: {
  node: GraphicElement;
  disabled: boolean;
  allowed: (key: GraphicProperty) => boolean;
  onPatch: (patch: Partial<GraphicElement>) => void;
  beforeOpen: () => void;
}) {
  useLocale();
  const [mode, setMode] = useState<Mode | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <div className="ga-property-pair gi-tools">
        <Button
          variant="quiet"
          size="sm"
          className="ga-inspector-action"
          disabled={disabled || !node.source || !allowed("imageCrop")}
          onClick={(event) => {
            opener.current = event.currentTarget;
            beforeOpen();
            setMode("crop");
          }}
        >
          <Crop size={15} />
          {tr("크롭")}
          {node.imageCrop && (
            <span
              className="gi-applied"
              aria-hidden="true"
              title={tr("크롭 적용됨")}
            />
          )}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          className="ga-inspector-action"
          disabled={disabled || !node.source || !allowed("imageAdjust")}
          onClick={(event) => {
            opener.current = event.currentTarget;
            beforeOpen();
            setMode("adjust");
          }}
        >
          <SlidersHorizontal size={15} />
          {tr("색 보정")}
          {node.imageAdjust &&
            Object.values(node.imageAdjust).some(Boolean) && (
              <span
                className="gi-applied"
                aria-hidden="true"
                title={tr("색 보정 적용됨")}
              />
            )}
        </Button>
      </div>
      {mode && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setMode(null);
          }}
        >
          <ImageEditor
            key={`${node.id}:${mode}:${node.source}`}
            node={node}
            mode={mode}
            disabled={
              disabled ||
              !allowed(mode === "crop" ? "imageCrop" : "imageAdjust")
            }
            onApply={(patch) => {
              onPatch(patch);
              setMode(null);
            }}
            onCancel={() => setMode(null)}
            onRestoreFocus={() => opener.current?.focus()}
          />
        </Dialog>
      )}
    </>
  );
}

function ImageEditor({
  node,
  mode,
  disabled,
  onApply,
  onCancel,
  onRestoreFocus,
}: {
  node: GraphicElement;
  mode: Mode;
  disabled: boolean;
  onApply: (patch: Partial<GraphicElement>) => void;
  onCancel: () => void;
  onRestoreFocus: () => void;
}) {
  useLocale();
  const image = useGraphicImageSize(node.source);
  const [crop, setCrop] = useState<GraphicImageCrop | null>(
    node.imageCrop ?? null,
  );
  const [adjust, setAdjust] = useState<GraphicImageAdjust | null>(
    node.imageAdjust ?? null,
  );
  const [preset, setPreset] = useState("free");
  const [compare, setCompare] = useState(false);
  const frame = crop ?? fullImageCrop(),
    color = adjust ?? neutralImageAdjust();
  const ratio =
    preset === "frame"
      ? node.width / node.height
      : preset === "original"
        ? (image.size?.width ?? 1) / (image.size?.height ?? 1)
        : preset === "square"
          ? 1
          : preset === "wide"
            ? 16 / 9
            : undefined;
  const normalizedRatio =
    ratio && image.size
      ? (ratio * image.size.height) / image.size.width
      : undefined;
  const draftNode = {
    ...node,
    x: 0,
    y: 0,
    rotation: 0,
    hidden: false,
    imageCrop: mode === "crop" ? crop : node.imageCrop,
    imageAdjust:
      mode === "adjust" ? (compare ? null : adjust) : node.imageAdjust,
  };
  const preview = {
    width: node.width,
    height: node.height,
    groups: [],
    elements: [draftNode],
  };
  const apply = () => {
    if (disabled || image.status !== "ready" || !validImageCrop(crop)) return;
    const patch =
      mode === "crop" ? { imageCrop: crop } : { imageAdjust: adjust };
    if (
      JSON.stringify(
        patch[mode === "crop" ? "imageCrop" : "imageAdjust"] ?? null,
      ) !==
      JSON.stringify(
        node[mode === "crop" ? "imageCrop" : "imageAdjust"] ?? null,
      )
    )
      onApply(patch);
    else onCancel();
  };
  return (
    <DialogContent
      className="gi-dialog ga-inspector"
      onKeyDown={(event) => event.stopPropagation()}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onRestoreFocus();
      }}
      onEscapeKeyDown={(event) => {
        event.preventDefault();
        if (!event.isComposing) onCancel();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {mode === "crop" ? tr("이미지 크롭") : tr("이미지 색 보정")}
        </DialogTitle>
        <DialogDescription>
          {mode === "crop"
            ? tr(
                "모서리로 범위를 조절하고 안쪽을 끌어 이동하세요. 원본 사진은 유지됩니다.",
              )
            : tr(
                "밝기·대비·채도를 조절하세요. 적용 전까지 원본과 이력은 바뀌지 않습니다.",
              )}
        </DialogDescription>
      </DialogHeader>
      <div className="gi-dialog-body">
        {image.status !== "ready" ? (
          <div className="gi-image-status">
            <p role={image.status === "loading" ? "status" : "alert"}>
              {image.status === "loading"
                ? tr("이미지를 불러오는 중입니다.")
                : tr(
                    "이미지를 열 수 없습니다. 다시 불러오거나 다른 사진을 선택하세요.",
                  )}
            </p>
            {image.status === "error" && (
              <Button
                variant="quiet"
                size="sm"
                className="ga-inspector-action"
                onClick={image.retry}
              >
                {tr("이미지 다시 불러오기")}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="gi-main-preview">
              {mode === "crop" ? (
                <>
                  <GraphicCropStage
                    source={node.source}
                    size={image.size}
                    crop={frame}
                    ratio={normalizedRatio}
                    onChange={setCrop}
                    onApply={apply}
                  />
                  <p className="gi-stage-help">
                    {tr("방향키 1px · Shift 10px · Enter 적용 · Esc 취소")}
                  </p>
                </>
              ) : (
                <>
                  <div className="gi-color-preview">
                    <GraphicArtwork
                      document={preview}
                      title={
                        compare ? tr("색 보정 전") : tr("색 보정 미리보기")
                      }
                    />
                  </div>
                  <Button
                    variant="quiet"
                    size="sm"
                    className="ga-inspector-action"
                    aria-pressed={compare}
                    onClick={() => setCompare(!compare)}
                  >
                    {tr("색 보정 전 보기")}
                  </Button>
                </>
              )}
            </div>
            <div className="gi-controls">
              {mode === "crop" ? (
                <>
                  <GraphicPropertyField
                    label={tr("크롭 비율")}
                    shortLabel={tr("비율")}
                  >
                    {(control) => (
                      <select
                        {...control}
                        value={preset}
                        disabled={disabled}
                        onChange={(event) => {
                          const value = event.target.value;
                          setPreset(value);
                          const nextRatio =
                            value === "frame"
                              ? node.width / node.height
                              : value === "original"
                                ? image.size.width / image.size.height
                                : value === "square"
                                  ? 1
                                  : value === "wide"
                                    ? 16 / 9
                                    : null;
                          if (nextRatio) {
                            const next = ratioCrop(image.size, nextRatio);
                            if (validImageCrop(next)) setCrop(next);
                          }
                        }}
                      >
                        <option value="free">{tr("자유")}</option>
                        <option
                          value="frame"
                          disabled={
                            !validImageCrop(
                              ratioCrop(image.size, node.width / node.height),
                            )
                          }
                        >
                          {tr("요소 비율")}
                        </option>
                        <option value="original">{tr("원본 비율")}</option>
                        <option
                          value="square"
                          disabled={!validImageCrop(ratioCrop(image.size, 1))}
                        >
                          1:1
                        </option>
                        <option
                          value="wide"
                          disabled={
                            !validImageCrop(ratioCrop(image.size, 16 / 9))
                          }
                        >
                          16:9
                        </option>
                      </select>
                    )}
                  </GraphicPropertyField>
                  <div className="ga-property-pair">
                    {(["x", "y", "width", "height"] as const).map((key) => {
                      const horizontal = key === "x" || key === "width",
                        size = horizontal
                          ? image.size.width
                          : image.size.height;
                      const label = {
                        x: "X",
                        y: "Y",
                        width: "너비",
                        height: "높이",
                      }[key];
                      const ratio = normalizedRatio ?? 0;
                      const max =
                        key === "x"
                          ? 1 - frame.width
                          : key === "y"
                            ? 1 - frame.height
                            : key === "width"
                              ? Math.min(
                                  1 - frame.x,
                                  ratio ? (1 - frame.y) * ratio : 1,
                                )
                              : Math.min(
                                  1 - frame.y,
                                  ratio ? (1 - frame.x) / ratio : 1,
                                );
                      const min =
                        key === "x" || key === "y"
                          ? 0
                          : key === "width"
                            ? Math.max(0.01, 0.01 * ratio)
                            : Math.max(0.01, ratio ? 0.01 / ratio : 0.01);
                      return (
                        <GraphicNumber
                          key={key}
                          label={tr("크롭 {{value0}}", { value0: label })}
                          shortLabel={label}
                          unit="px"
                          disabled={disabled}
                          min={Math.round(min * size)}
                          max={Math.round(max * size)}
                          value={Math.round(frame[key] * size)}
                          onChange={(value) => {
                            const delta = value / size - frame[key];
                            setCrop(
                              key === "x" || key === "y"
                                ? moveCrop(
                                    frame,
                                    key === "x" ? delta : 0,
                                    key === "y" ? delta : 0,
                                  )
                                : resizeCrop(
                                    frame,
                                    "se",
                                    key === "width" ? delta : 0,
                                    key === "height" ? delta : 0,
                                    normalizedRatio,
                                  ),
                            );
                          }}
                        />
                      );
                    })}
                  </div>
                  <p className="ga-hint">
                    {tr(
                      "원본 {{value0}} × {{value1}}px · 잘라낸 사진은 현재 맞춤 방식으로 표시됩니다.",
                      { value0: image.size.width, value1: image.size.height },
                    )}
                  </p>
                  <div className="gi-result">
                    <span>{tr("적용 미리보기")}</span>
                    <GraphicArtwork
                      document={preview}
                      title={tr("크롭 적용 미리보기")}
                    />
                  </div>
                </>
              ) : (
                (Object.keys(color) as (keyof GraphicImageAdjust)[]).map(
                  (key) => {
                    const label = {
                      brightness: "밝기",
                      contrast: "대비",
                      saturation: "채도",
                    }[key];
                    return (
                      <div className="gi-color-control" key={key}>
                        <GraphicNumber
                          label={tr("이미지 {{value0}}", { value0: label })}
                          shortLabel={label}
                          value={color[key]}
                          min={-100}
                          max={100}
                          disabled={disabled}
                          onChange={(value) => {
                            setCompare(false);
                            setAdjust({ ...color, [key]: value });
                          }}
                        />
                        <input
                          type="range"
                          aria-label={tr("{{value0}} 조절", { value0: label })}
                          min={-100}
                          max={100}
                          value={color[key]}
                          disabled={disabled}
                          onChange={(event) => {
                            setCompare(false);
                            setAdjust({
                              ...color,
                              [key]: Number(event.target.value),
                            });
                          }}
                        />
                      </div>
                    );
                  },
                )
              )}
              <Button
                variant="quiet"
                size="sm"
                className="ga-inspector-action"
                disabled={disabled}
                onClick={() => {
                  if (mode === "crop") {
                    setCrop(null);
                    setPreset("free");
                  } else {
                    setAdjust(null);
                    setCompare(false);
                  }
                }}
              >
                <RotateCcw size={14} />
                {mode === "crop" ? tr("크롭 초기화") : tr("색 보정 초기화")}
              </Button>
            </div>
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          {tr("취소")}
        </Button>
        <Button disabled={disabled || image.status !== "ready"} onClick={apply}>
          {mode === "crop" ? tr("크롭 적용") : tr("색 보정 적용")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
