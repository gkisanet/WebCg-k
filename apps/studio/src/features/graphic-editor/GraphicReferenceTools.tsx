import { Eye, ImagePlus, Pipette, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicImagePreview } from "./GraphicImageSource";
import type { GraphicDocument } from "./graphic-document";
import { averageImageColor } from "./graphic-production";

type Reference = NonNullable<
  NonNullable<GraphicDocument["authoring"]>["reference"]
>;
export function GraphicReferenceTools({
  reference,
  board,
  editable,
  onChoose,
  onChange,
  onSample,
  canSample,
  onEditEnd,
}: {
  reference?: Reference;
  board: RefObject<HTMLDivElement | null>;
  editable: boolean;
  onChoose: () => void;
  onChange: (reference: Reference | undefined, batch?: string) => void;
  onSample: (color: string) => void;
  canSample: boolean;
  onEditEnd?: () => void;
}) {
  useLocale();
  const [mounted, setMounted] = useState(false),
    [compare, setCompare] = useState(false),
    [sampling, setSampling] = useState(false),
    [sampleSize, setSampleSize] = useState(5),
    [error, setError] = useState("");
  const sampleButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setMounted(true);
  }, []);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSampling(false);
        setCompare(false);
        return;
      }
      if (
        e.code !== "Backslash" ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        !reference
      )
        return;
      if (
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true],[role=dialog]",
        )
      )
        return;
      e.preventDefault();
      setCompare(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Backslash") setCompare(false);
    };
    const blur = () => {
      setCompare(false);
      setSampling(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [reference]);
  useEffect(() => {
    if (!canSample) setSampling(false);
  }, [canSample]);
  return (
    <fieldset
      className="ga-reference-tools"
      data-active={Boolean(reference)}
      aria-label={tr("참고 화면 비교")}
    >
      <Button variant="quiet" size="xs" disabled={!editable} onClick={onChoose}>
        <ImagePlus size={13} />
        {reference ? tr("참고 이미지 변경") : tr("참고 이미지")}
      </Button>
      {reference && (
        <>
          <Button
            variant="quiet"
            size="xs"
            aria-label={tr("참고 화면 표시")}
            aria-pressed={reference.visible}
            disabled={!editable}
            onClick={() =>
              onChange({ ...reference, visible: !reference.visible })
            }
          >
            <Eye size={13} />
            {tr("겹쳐 보기")}
          </Button>
          <input
            aria-label={tr("참고 이미지 투명도")}
            type="range"
            min={0}
            max={100}
            value={reference.opacity}
            disabled={!editable}
            onChange={(e) =>
              onChange(
                { ...reference, opacity: Number(e.target.value) },
                "reference-opacity",
              )
            }
            onPointerUp={onEditEnd}
            onBlur={onEditEnd}
          />
          <Button
            variant="quiet"
            size="xs"
            aria-label={tr("원본만 보기")}
            aria-pressed={compare}
            onClick={() => setCompare((v) => !v)}
            title={tr("원본만 보기 · 역슬래시 키를 누르는 동안 비교")}
          >
            {tr("원본")}
          </Button>
          <Button
            ref={sampleButton}
            variant="quiet"
            size="xs"
            aria-label={tr("참고 이미지 색상 추출")}
            aria-pressed={sampling}
            disabled={!canSample}
            onClick={() => {
              setSampling((v) => !v);
              setError("");
            }}
          >
            <Pipette size={13} />
            {tr("색상 추출")}
          </Button>
          <select
            aria-label={tr("색상 추출 범위")}
            value={sampleSize}
            onChange={(e) => setSampleSize(Number(e.target.value))}
          >
            <option value={1}>1px</option>
            <option value={3}>{tr("3×3 평균")}</option>
            <option value={5}>{tr("5×5 평균")}</option>
          </select>
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("참고 이미지 제거")}
            disabled={!editable}
            onClick={() => {
              setSampling(false);
              setCompare(false);
              onChange(undefined);
            }}
          >
            <X size={13} />
          </Button>
          {mounted &&
            board.current &&
            createPortal(
              <GraphicImagePreview
                className="ga-reference-image"
                source={reference.source}
                alt={tr("제작 참고: {{value0}}", { value0: reference.name })}
                draggable={false}
                style={{
                  opacity:
                    sampling || compare
                      ? 1
                      : reference.visible
                        ? reference.opacity / 100
                        : 0,
                  pointerEvents: sampling ? "auto" : "none",
                  cursor: sampling ? "crosshair" : undefined,
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!sampling || !canSample) return;
                  try {
                    const image = e.currentTarget,
                      rect = image.getBoundingClientRect();
                    if (!image.naturalWidth)
                      throw Error("참고 이미지가 아직 준비되지 않았습니다.");
                    const x = Math.max(
                        0,
                        Math.min(
                          image.naturalWidth - 1,
                          Math.floor(
                            ((e.clientX - rect.left) / rect.width) *
                              image.naturalWidth,
                          ),
                        ),
                      ),
                      y = Math.max(
                        0,
                        Math.min(
                          image.naturalHeight - 1,
                          Math.floor(
                            ((e.clientY - rect.top) / rect.height) *
                              image.naturalHeight,
                          ),
                        ),
                      );
                    const left = Math.max(0, x - Math.floor(sampleSize / 2)),
                      top = Math.max(0, y - Math.floor(sampleSize / 2));
                    const width = Math.min(
                        sampleSize,
                        image.naturalWidth - left,
                      ),
                      height = Math.min(sampleSize, image.naturalHeight - top);
                    const canvas = document.createElement("canvas");
                    canvas.width = width;
                    canvas.height = height;
                    const context = canvas.getContext("2d");
                    if (!context)
                      throw Error("색상 측정을 준비하지 못했습니다.");
                    context.drawImage(
                      image,
                      left,
                      top,
                      width,
                      height,
                      0,
                      0,
                      width,
                      height,
                    );
                    onSample(
                      averageImageColor(
                        context.getImageData(0, 0, width, height).data,
                      ),
                    );
                    setSampling(false);
                    sampleButton.current?.focus();
                  } catch {
                    setSampling(false);
                    setError(
                      "참고 이미지의 픽셀을 읽지 못했습니다. 이미지를 다시 선택하세요.",
                    );
                  }
                }}
              />,
              board.current,
            )}
        </>
      )}
      {error && <span role="alert">{tr(error)}</span>}
    </fieldset>
  );
}
