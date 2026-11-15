import { tr, useLocale } from "../../i18n";
import { useImageAssets } from "../assets/image-assets";
import type { GraphicImageDialogProps } from "./GraphicFieldControls";
import { GraphicImageDialogSurface } from "./GraphicImageDialogSurface";
import { graphicImages } from "./graphic-document";

export function GraphicImageDialog(props: GraphicImageDialogProps) {
  useLocale();
  const { items } = useImageAssets();
  return (
    <GraphicImageDialogSurface
      {...props}
      items={items.map((item) => ({
        id: item.id,
        name: item.title,
        source: item.imageAsset.source,
        width: item.imageAsset.width,
        height: item.imageAsset.height,
        vector: item.imageAsset.vector
          ? { ...item.imageAsset.vector, origin: "asset" as const }
          : undefined,
      }))}
      options={graphicImages}
      description={tr(
        "예시 이미지를 고르거나 PNG·JPG·WebP·SVG 파일을 불러오세요. 파일은 현재 목업 세션에서만 사용합니다. SVG는 정적 벡터로 삽입합니다.",
      )}
    />
  );
}
export {
  GraphicGridDialog,
  GraphicTemplateDialog,
} from "./GraphicLayoutDialogs";
