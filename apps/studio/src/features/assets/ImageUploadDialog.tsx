import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import { ImageUploadDialogSurface } from "./ImageUploadDialogSurface";
import { type ImageItem, useImageAssets } from "./image-assets";
import type { ImageAssetData } from "./image-quality";

export {
  ImageUploadDialogSurface,
  type ImageUploadDraft,
} from "./ImageUploadDialogSurface";

export function ImageUploadDialog({
  onCreated,
}: {
  onCreated: (item: ImageItem) => void;
}) {
  const { person, workspace } = useMock();
  const { data } = usePrograms();
  const assets = useImageAssets();
  return (
    <ImageUploadDialogSurface
      draftKey={`${person.id}:${workspace.id}`}
      canUpload={assets.canUpload}
      programs={data.programs}
      onUpload={(draft) => {
        if (!draft.image) return;
        const image: ImageAssetData = {
          ...draft.image,
          ownerId: person.id,
          scope: draft.scope,
          description: draft.description,
        };
        const item = assets.add(draft.title.trim(), draft.program, image);
        if (!item) throw new Error("이미지를 등록할 수 없습니다.");
        onCreated(item);
      }}
    />
  );
}
