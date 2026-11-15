import {
  graphicPublicationSchema,
  nativeMotionProgramSchema,
} from "@webcg/contracts";
import type { PublicationPreparation } from "../../services/api";

/** The reviewed candidate belongs to one exact draft snapshot. A receipt or a
 * response for an older selection must never enable the current publish button. */
export function publicationReviewMatches(
  value: PublicationPreparation | null | undefined,
  draft: {
    id: string;
    revision: number;
    title: string;
    nextPublication: number;
  },
): boolean {
  if (!value || typeof value !== "object") return false;
  if (
    value.draftId !== draft.id ||
    value.draftRevision !== draft.revision ||
    value.title !== draft.title ||
    value.publicationRevision !== draft.nextPublication ||
    !/^[a-f0-9]{64}$/.test(value.candidateDigest) ||
    !Array.isArray(value.assets)
  )
    return false;
  const seen = new Set<string>();
  if (value.motionCandidate !== undefined) {
    const result = graphicPublicationSchema.safeParse(value.motionCandidate);
    if (!result.success) return false;
    const candidate = result.data;
    const source = candidate.definition.editorSource?.document;
    if (
      candidate.sourceDraft.id !== draft.id ||
      candidate.sourceDraft.revision !== draft.revision ||
      candidate.metadata.title !== draft.title ||
      candidate.definition.revision !== draft.nextPublication ||
      !source?.motion ||
      !nativeMotionProgramSchema.safeParse({
        version: 1,
        elements: source.elements.map(({ id, hidden }) => ({ id, hidden })),
        motion: source.motion,
      }).success
    )
      return false;
  }
  return value.assets.every((asset) => {
    const key = JSON.stringify([asset.id, asset.revision]);
    if (
      typeof asset.id !== "string" ||
      !asset.id ||
      asset.id.length > 160 ||
      !Number.isSafeInteger(asset.revision) ||
      asset.revision < 1 ||
      (asset.kind !== "image" && asset.kind !== "font") ||
      typeof asset.name !== "string" ||
      !asset.name ||
      !/^[a-f0-9]{64}$/.test(asset.sha256) ||
      !Number.isSafeInteger(asset.byteLength) ||
      asset.byteLength < 1 ||
      typeof asset.workspaceUsable !== "boolean" ||
      seen.has(key)
    )
      return false;
    seen.add(key);
    return true;
  });
}
