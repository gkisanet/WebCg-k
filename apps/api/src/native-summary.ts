import { authoringApiSchemas } from "@webcg/contracts";
import { type AccessRow, resourceAccess } from "./resource-access";

/** Valid summary fields (128 program IDs, 160 UTF-16 units each) fit well below
 * this bound, even with JSON escaping. Oversized persisted metadata is corrupt. */
export const NATIVE_SUMMARY_BYTES = 256 * 1024;
/** Trusted SQL expressions only; source documents never cross the pg boundary. */
export const draftSummarySql = `jsonb_build_object(
  'id',document->'id','graphicId',document->'graphicId',
  'revision',document->'revision','metadata',document->'metadata')`;
export const publicationSummarySql = `jsonb_build_object(
  'graphicId',document#>'{definition,id}','revision',document#>'{definition,revision}',
  'metadata',document->'metadata','sourceDraft',document->'sourceDraft',
  'fieldCount',CASE WHEN jsonb_typeof(document#>'{definition,base,fields}')='array'
    THEN jsonb_array_length(document#>'{definition,base,fields}') ELSE NULL END,
  'width',document#>'{definition,base,width}','height',document#>'{definition,base,height}')`;
export type NativeSummaryRow = {
  head: unknown;
  document_workspace_id: string;
  id: string;
  revision: number;
};
export function checkedDraftSummary(
  row: NativeSummaryRow & AccessRow & { graphic_id: string; updated_at: Date },
  workspaceId: string,
) {
  const parsed = authoringApiSchemas.DraftPage.shape.items.element.safeParse({
    ...(row.head && typeof row.head === "object" ? row.head : {}),
    access: resourceAccess(row),
    updatedAt: row.updated_at.toISOString(),
  });
  if (
    !parsed.success ||
    row.document_workspace_id !== workspaceId ||
    parsed.data.id !== row.id ||
    parsed.data.graphicId !== row.graphic_id ||
    parsed.data.revision !== row.revision
  )
    throw Error("draft_summary_integrity");
  return parsed.data;
}
export function checkedPublicationSummary(
  row: NativeSummaryRow & {
    source_draft_id: string;
    source_draft_revision: number;
    created_at: Date;
    source_draft_accessible: boolean;
  },
  workspaceId: string,
) {
  const parsed =
    authoringApiSchemas.PublicationPage.shape.items.element.safeParse({
      ...(row.head && typeof row.head === "object" ? row.head : {}),
      sourceDraftAccessible: row.source_draft_accessible,
      createdAt: row.created_at.toISOString(),
    });
  if (
    !parsed.success ||
    row.document_workspace_id !== workspaceId ||
    parsed.data.graphicId !== row.id ||
    parsed.data.revision !== row.revision ||
    parsed.data.sourceDraft.id !== row.source_draft_id ||
    parsed.data.sourceDraft.revision !== row.source_draft_revision
  )
    throw Error("publication_summary_integrity");
  return parsed.data;
}
