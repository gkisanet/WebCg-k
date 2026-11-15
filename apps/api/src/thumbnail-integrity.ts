import { type Thumbnail, thumbnailSchema } from "@webcg/contracts";
import { sha256 } from "./asset-files";
import type { ThumbnailEntry } from "./thumbnail-cache";

/** Validate both freshly captured and persisted media before publishing a cache entry. */
export function checkedThumbnailEntry(
  value: ThumbnailEntry,
  key: string,
): ThumbnailEntry {
  const parsed = thumbnailSchema.safeParse(value.metadata);
  if (!parsed.success) throw Error("thumbnail_metadata_integrity");
  const metadata = parsed.data;
  if (
    metadata.key !== key ||
    !Buffer.isBuffer(value.poster) ||
    value.poster.length !== metadata.poster.byteLength ||
    sha256(value.poster) !== metadata.poster.sha256 ||
    (metadata.motion === null
      ? value.motion !== null
      : !Buffer.isBuffer(value.motion) ||
        value.motion.length !== metadata.motion.byteLength ||
        sha256(value.motion) !== metadata.motion.sha256)
  )
    throw Error("thumbnail_media_integrity");
  return { metadata, poster: value.poster, motion: value.motion };
}
export function checkedThumbnailTarget(
  metadata: Thumbnail,
  target: Pick<
    Thumbnail,
    "workspaceId" | "kind" | "id" | "revision" | "width" | "height"
  >,
  key: string,
) {
  if (
    metadata.key !== key ||
    metadata.workspaceId !== target.workspaceId ||
    metadata.kind !== target.kind ||
    metadata.id !== target.id ||
    metadata.revision !== target.revision ||
    metadata.width !== target.width ||
    metadata.height !== target.height
  )
    throw Error("thumbnail_target_integrity");
}
