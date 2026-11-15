import {
  graphicDraftSchema,
  graphicPublicationSchema,
  nativePublicationRecordSchema,
} from "@webcg/contracts";

export function checkedNativeDraft(
  value: unknown,
  workspaceId: string,
  id?: string,
) {
  const parsed = graphicDraftSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.workspaceId !== workspaceId ||
    (id !== undefined && parsed.data.id !== id)
  )
    throw Error("native_draft_integrity");
  return parsed.data;
}
export function checkedNativePublication(
  value: unknown,
  workspaceId: string,
  graphicId: string,
  revision: number,
) {
  const parsed = graphicPublicationSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.workspaceId !== workspaceId ||
    parsed.data.definition.id !== graphicId ||
    parsed.data.definition.revision !== revision
  )
    throw Error("native_publication_integrity");
  return parsed.data;
}
export function checkedNativePublicationRecord(
  value: unknown,
  workspaceId: string,
  draftId?: string,
) {
  const parsed = nativePublicationRecordSchema.safeParse(value);
  if (!parsed.success) throw Error("native_publication_receipt_integrity");
  const { draft, publication } = parsed.data;
  if (
    draft.workspaceId !== workspaceId ||
    publication.workspaceId !== workspaceId ||
    (draftId !== undefined && draft.id !== draftId) ||
    publication.sourceDraft.id !== draft.id ||
    publication.sourceDraft.revision + 1 !== draft.revision ||
    publication.definition.id !== draft.graphicId ||
    draft.basePublication?.id !== publication.definition.id ||
    draft.basePublication.revision !== publication.definition.revision
  )
    throw Error("native_publication_receipt_identity");
  return parsed.data;
}
