import { createHash } from "node:crypto";
import {
  canonicalJson,
  type GraphicDraft,
  type GraphicPublication,
  type PendingProgramDesignMapping,
  type ProgramDesignVersion,
  validateProgramDesignFieldBindings,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import type { WorkspaceScope } from "./workspaces";

export const designDraftProjection = `id, program_id AS "programId", title,
  revision::float8 AS revision, mappings,
  pending_mappings AS "pendingMappings", published_revision::float8 AS "publishedRevision"`;

export type DraftDesignBinding = {
  programId: string;
  designId: string;
  expectedRevision: number;
  slotId: string;
};

/** The create receipt covers both the new draft and its selected pending binding.
 * A conflict rolls the draft creation back too; retry cannot create a second draft. */
export async function bindCreatedGraphic(
  client: PoolClient,
  scope: WorkspaceScope,
  key: string,
  draft: GraphicDraft,
  binding: DraftDesignBinding,
) {
  if (!draft.metadata.programIds.includes(binding.programId))
    throw new ApiError(400, "invalid_request");
  const program = await client.query<{ slots: { id: string; name: string }[] }>(
    `SELECT slots FROM v2_authoring.programs WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
    [scope.workspaceId, binding.programId],
  );
  const slot = program.rows[0]?.slots.find(
    (entry) => entry.id === binding.slotId,
  );
  if (!slot) throw new ApiError(400, "invalid_request");
  const selected = await client.query<ProgramDesignVersion>(
    `SELECT ${designDraftProjection} FROM v2_authoring.program_designs
     WHERE workspace_id=$1 AND program_id=$2 AND id=$3 FOR UPDATE`,
    [scope.workspaceId, binding.programId, binding.designId],
  );
  const current = selected.rows[0];
  if (!current) throw new ApiError(404, "not_found");
  if (
    current.revision !== binding.expectedRevision ||
    current.revision === Number.MAX_SAFE_INTEGER
  )
    throw new ApiError(409, "revision_conflict", current.revision);
  const pending = (current.pendingMappings ?? []).filter(
    (entry) => entry.key !== slot.id,
  );
  pending.push({
    key: slot.id,
    title: slot.name,
    graphicId: draft.graphicId,
    revision: null,
  });
  const mappings = current.mappings.filter((entry) => entry.key !== slot.id);
  if (pending.length + mappings.length > 500)
    throw new ApiError(400, "invalid_request");
  await client.query(
    `UPDATE v2_authoring.program_designs SET mappings=$4::jsonb,
     pending_mappings=$5::jsonb, revision=revision+1 WHERE workspace_id=$1 AND program_id=$2 AND id=$3`,
    [
      scope.workspaceId,
      binding.programId,
      binding.designId,
      JSON.stringify(mappings),
      JSON.stringify(pending),
    ],
  );
  await recordBindingEffect(
    client,
    scope,
    "program.design.bind",
    key,
    binding.programId,
    binding.designId,
    current.revision,
    draft.graphicId,
  );
}

/** Lock design rows before the graphic draft, matching a design save's order.
 * Bindings created after this lock point wait for the next publication. */
export async function lockPendingGraphicBindings(
  client: PoolClient,
  scope: WorkspaceScope,
  draftId: string,
): Promise<ProgramDesignVersion[]> {
  const draft = await client.query<{ graphic_id: string }>(
    `SELECT graphic_id FROM v2_authoring.drafts WHERE workspace_id=$1 AND id=$2`,
    [scope.workspaceId, draftId],
  );
  if (!draft.rows[0]) throw new ApiError(404, "not_found");
  const candidates = await client.query<ProgramDesignVersion>(
    `SELECT ${designDraftProjection} FROM v2_authoring.program_designs
     WHERE workspace_id=$1 AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(pending_mappings) entry WHERE entry->>'graphicId'=$2
     ) ORDER BY program_id COLLATE "C", id COLLATE "C" FOR UPDATE`,
    [scope.workspaceId, draft.rows[0].graphic_id],
  );
  return candidates.rows;
}

/** A prior draft-edit command explicitly chose "next publication". This only
 * fulfills that exact pending choice; it never republishes a theme or its default. */
export async function resolvePendingGraphicBindings(
  client: PoolClient,
  scope: WorkspaceScope,
  key: string,
  publication: GraphicPublication,
  designs: ProgramDesignVersion[],
) {
  for (const design of designs) {
    const selected = (design.pendingMappings ?? []).filter(
      (entry) => entry.graphicId === publication.definition.id,
    );
    if (!selected.length) continue;
    if (design.revision === Number.MAX_SAFE_INTEGER)
      throw new ApiError(409, "revision_conflict", design.revision);
    const replacements = selected.map((entry: PendingProgramDesignMapping) => {
      const mapping = { ...entry, revision: publication.definition.revision };
      try {
        validateProgramDesignFieldBindings(mapping, publication);
      } catch {
        throw new ApiError(409, "pending_design_incompatible");
      }
      if (
        mapping.variantId &&
        !publication.definition.variants.some(
          (variant) => variant.id === mapping.variantId,
        )
      )
        throw new ApiError(409, "pending_design_incompatible");
      return mapping;
    });
    const ids = new Set(selected.map((entry) => entry.key));
    const mappings = [
      ...design.mappings.filter((entry) => !ids.has(entry.key)),
      ...replacements,
    ];
    const pending = (design.pendingMappings ?? []).filter(
      (entry) => !ids.has(entry.key),
    );
    await client.query(
      `UPDATE v2_authoring.program_designs SET mappings=$4::jsonb,
       pending_mappings=$5::jsonb, revision=revision+1 WHERE workspace_id=$1 AND program_id=$2 AND id=$3`,
      [
        scope.workspaceId,
        design.programId,
        design.id,
        JSON.stringify(mappings),
        JSON.stringify(pending),
      ],
    );
    await recordBindingEffect(
      client,
      scope,
      "program.design.resolve",
      key,
      design.programId,
      design.id,
      design.revision,
      publication.definition.id,
    );
  }
}

/** Audit keys belong to operation receipts, and one graphic may fulfill several
 * themes. Each effect gets a deterministic receipt inside the parent transaction. */
async function recordBindingEffect(
  client: PoolClient,
  scope: WorkspaceScope,
  action: "program.design.bind" | "program.design.resolve",
  parentKey: string,
  programId: string,
  designId: string,
  before: number,
  graphicId: string,
) {
  const body = { action, parentKey, programId, designId, before, graphicId };
  const hash = createHash("sha256").update(canonicalJson(body)).digest("hex");
  const identity = [scope.workspaceId, scope.actorId, action, hash];
  await client.query(
    `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      ...identity,
      hash,
      JSON.stringify({ programId, designId, revision: before + 1 }),
    ],
  );
  await client.query(
    `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections)
     VALUES ($1,$2,$3,$4,$5,$6,$7,ARRAY['pendingBindings'])`,
    [...identity, designId, before, before + 1],
  );
}
