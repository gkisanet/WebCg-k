import type { Item } from "../../model";
import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import { ImageAssetEditDialogSurface } from "./ImageAssetEditDialogSurface";
import { useImageAssets } from "./image-assets";
import type { ImageAssetData } from "./image-quality";

export {
  ImageAssetEditDialogSurface,
  type ImageInfoDraft,
} from "./ImageAssetEditDialogSurface";

export function ImageAssetEditDialog({
  item,
  image,
}: {
  item: Item;
  image: ImageAssetData;
}) {
  const assets = useImageAssets();
  const { data } = usePrograms();
  const { person, workspace } = useMock();
  return (
    <ImageAssetEditDialogSurface
      item={item}
      image={image}
      draftKey={`${person.id}:${workspace.id}:${item.id}`}
      canEdit={assets.canUpload}
      programs={data.programs}
      onSave={(draft) => {
        assets.update(
          item.id,
          { description: draft.description, scope: draft.scope },
          { title: draft.title.trim(), program: draft.program },
        );
      }}
    />
  );
}
