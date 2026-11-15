import { ImageAssetPickerSurface } from "../graphic-editor/GraphicImageDialogSurface";
import { useImageAssets } from "./image-assets";

export {
  ImageAssetDetails,
  ImageResolutionGuide,
} from "./ImageAssetToolsSurface";

export function ImageAssetPicker({
  onSelect,
}: {
  onSelect: (image: { name: string; source: string }) => void;
}) {
  const { items } = useImageAssets();
  return (
    <ImageAssetPickerSurface
      items={items.map((item) => ({
        id: item.id,
        name: item.title,
        source: item.imageAsset.source,
        width: item.imageAsset.width,
        height: item.imageAsset.height,
      }))}
      onSelect={onSelect}
    />
  );
}
