import { Download } from "lucide-react";
import type { ReactNode } from "react";
import { DetailHint } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { type ImageAssetData, imageBytes, imageQuality } from "./image-quality";
import "./image-assets.css";

export function ImageResolutionGuide({
  image,
}: {
  image?: Pick<ImageAssetData, "source" | "width" | "height"> & {
    mime?: string;
  };
}) {
  useLocale();
  const vector = image?.mime === "image/svg+xml";
  const quality = image && !vector ? imageQuality(image) : null;
  return (
    <section
      className="image-resolution-guide"
      aria-label={tr("HD 해상도 안내")}
    >
      <div>
        <h3>{vector ? tr("SVG 벡터 안내") : tr("HD 기준 해상도 안내")}</h3>
        <p className="image-guide-note">
          {vector
            ? tr("편집기에서 배치한 크기에 맞춰 출력합니다.")
            : tr("방송 화면 1920 × 1080px · 16:9")}
        </p>
      </div>
      {image && (
        <figure className="image-guide-original">
          <div className="image-original-preview">
            <img src={image.source} alt={tr("원본 이미지 미리보기")} />
          </div>
          <figcaption>
            {vector ? tr("벡터 기준 크기") : tr("원본")} {image.width} ×{" "}
            {image.height}
            {vector ? "" : "px"}
          </figcaption>
        </figure>
      )}
      <div
        className="image-hd-assessment"
        aria-live="polite"
        data-quality={
          vector
            ? "vector"
            : quality
              ? quality.sufficient
                ? "ok"
                : "low"
              : "guide"
        }
      >
        <strong>
          {vector
            ? tr("확대 가능한 SVG 벡터입니다")
            : (quality?.title ?? tr("사진을 선택하면 크기를 확인합니다"))}
        </strong>
        <p>
          {vector
            ? tr(
                "도형·그라데이션·그룹으로 구성된 정적 SVG를 가져옵니다. 지원하지 않는 표현은 파일 선택 시 안내합니다.",
              )
            : (quality?.description ??
              tr(
                "전체 화면용 사진은 1920 × 1080px 이상을 권장합니다. 더 큰 원본을 올리면 크롭할 때 여유가 있습니다.",
              ))}
        </p>
      </div>
      {quality?.differentAspect && (
        <p className="image-guide-note">
          {tr(
            "HD 화면과 비율이 다릅니다. 화면을 채우면 일부가 잘리고, 사진 전체를 보이면 여백이 생길 수 있습니다.",
          )}
        </p>
      )}
      <p className="image-guide-note">
        {vector
          ? tr("이동·크기·회전은 그래픽 에디터에서 조절합니다.")
          : tr(
              "크롭·확대·배치는 그래픽 에디터에서 조절합니다. 이 안내는 원본의 픽셀 크기를 기준으로 하며 사진의 선명도를 보장하지는 않습니다.",
            )}
      </p>
    </section>
  );
}

export function ImageAssetDetails({
  image,
  children,
  download,
  scopeLabel,
}: {
  image: ImageAssetData;
  children?: ReactNode;
  download?: ReactNode;
  scopeLabel?: string;
}) {
  useLocale();
  const vector = image.mime === "image/svg+xml";
  return (
    <>
      <section
        className="resource-detail-section image-file-details"
        aria-label={tr("이미지 파일 정보")}
      >
        <div className="detail-row">
          <h3>{tr("원본 파일")}</h3>
          {children}
        </div>
        <dl>
          <div>
            <dt>{vector ? tr("벡터 기준 크기") : tr("원본 해상도")}</dt>
            <dd>
              {image.width} × {image.height}
              {vector ? "" : "px"}
            </dd>
          </div>
          <div>
            <dt>{tr("형식·용량")}</dt>
            <dd>
              {vector ? "SVG" : image.mime.replace("image/", "").toUpperCase()}{" "}
              · {imageBytes(image.bytes)}
            </dd>
          </div>
          {vector && image.outputPixels && (
            <div>
              <dt>{tr("출력 이미지")}</dt>
              <dd>
                PNG · {image.outputPixels.width} × {image.outputPixels.height}px
              </dd>
            </div>
          )}
          <div>
            <dt>{tr("파일명")}</dt>
            <dd>{image.fileName}</dd>
          </div>
        </dl>
        {download ?? (
          <Button asChild variant="outline" size="sm">
            <a
              href={image.originalSource ?? image.source}
              download={image.fileName}
            >
              <Download size={14} />
              {tr("원본 다운로드")}
            </a>
          </Button>
        )}
      </section>
      <section className="resource-detail-section image-asset-brief">
        <div className="detail-row">
          <span>{tr("공유")}</span>
          <span>
            {scopeLabel ??
              (image.scope === "private"
                ? tr("나만 보기")
                : tr("워크스페이스 공유"))}
          </span>
        </div>
        <div className="detail-row">
          <span className="detail-label">
            {tr("설명")}{" "}
            <DetailHint label={tr("자산 설명")}>
              {image.description || tr("등록된 설명이 없습니다.")}
            </DetailHint>
          </span>
        </div>
        <div className="detail-row">
          <span className="detail-label">
            {vector ? "SVG" : tr("해상도")}{" "}
            <DetailHint label={tr("해상도 안내")}>
              {vector
                ? tr("벡터 원본에서 배치 크기에 맞는 출력 이미지를 준비합니다.")
                : tr(
                    "{{value0}} HD 1920 × 1080 기준입니다. 크롭·확대·배치는 그래픽 에디터에서 조절합니다.",
                    { value0: imageQuality(image).description },
                  )}
            </DetailHint>
          </span>
          <span>{vector ? tr("SVG 벡터") : imageQuality(image).label}</span>
        </div>
      </section>
    </>
  );
}
