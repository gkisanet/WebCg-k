import type { SvgSource } from "@webcg/contracts";

export type ImageAssetData = {
  source: string;
  fileName: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  ownerId: string;
  scope: "private" | "workspace";
  description: string;
  example?: boolean;
  vector?: SvgSource;
  originalSource?: string;
  outputPixels?: { width: number; height: number };
};

// Compare original dimensions against the fixed HD canvas, before editor cropping.
export const HD_IMAGE_SIZE = { width: 1920, height: 1080 } as const;
export function imageQuality(source: { width: number; height: number }) {
  const margin = Math.min(
    source.width / HD_IMAGE_SIZE.width,
    source.height / HD_IMAGE_SIZE.height,
  );
  const level = margin >= 2 ? "roomy" : margin >= 1 ? "sufficient" : "small";
  return {
    level,
    sufficient: margin >= 1,
    differentAspect: Math.abs(source.width / source.height - 16 / 9) > 0.01,
    label:
      level === "roomy"
        ? "HD 여유 있음"
        : level === "sufficient"
          ? "HD 충분"
          : "HD 크기 확인",
    title:
      level === "roomy"
        ? "HD 기준 크기에 여유가 있습니다"
        : level === "sufficient"
          ? "HD 전체 화면에 충분합니다"
          : "HD 전체 화면에는 작습니다",
    description:
      level === "roomy"
        ? "HD 화면보다 가로·세로가 모두 2배 이상 큽니다. 크롭할 때 활용할 수 있는 픽셀이 더 많습니다."
        : level === "sufficient"
          ? "원본을 확대하지 않고 HD 화면을 채울 수 있습니다. 많이 크롭하거나 확대하면 해상도가 부족해질 수 있습니다."
          : "화면 전체를 채우면 사진이 확대되어 흐려질 수 있습니다. 작은 영역의 사진으로는 사용할 수 있습니다.",
  };
}
export function imageResolutionLabel(image: {
  width: number;
  height: number;
  mime?: string;
}) {
  if (image.mime === "image/svg+xml") return "SVG 벡터";
  return imageQuality(image).label;
}
export const imageBytes = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
