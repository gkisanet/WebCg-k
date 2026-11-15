import { createHash } from "node:crypto";
import {
  applyGraphicDraftEdit,
  canonicalJson,
  type GraphicDraft,
  inspectGraphicDraft,
  nativeCreateRequestSchema,
  nativeDraftActionSchema,
  nativeDraftRecordSchema,
  nativeRevisionRequestSchema,
  nativeSaveRequestSchema,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { checkedNativeDraft } from "./authoring-integrity";
import { transaction } from "./db";
import { ApiError } from "./errors";
import {
  checkedDraftSummary,
  draftSummarySql,
  NATIVE_SUMMARY_BYTES,
  type NativeSummaryRow,
} from "./native-summary";
import { bindCreatedGraphic } from "./program-draft-bindings";
import { validateProgramLinks } from "./program-references";
import {
  type AccessRow,
  type ResourceAccess,
  readAccessibleDraft,
  type ScopeFilter,
} from "./resource-access";
import { activeResourceSql } from "./resource-lifecycle-state";
import {
  recordResourceCreation,
  snapshotResourceSource,
} from "./resource-provenance";
import {
  authorize as authorizeWorkspace,
  type WorkspaceScope,
} from "./workspaces";

export const resourceId = z.string().min(1).max(160);
export const operationKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const actionSchema = nativeDraftActionSchema;
export type Action = z.infer<typeof actionSchema>;
export const expectedRevision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
export const createRequest = nativeCreateRequestSchema;
export const saveRequest = nativeSaveRequestSchema;
export const archiveRequest = nativeRevisionRequestSchema;
export interface DraftRecord {
  draft: GraphicDraft;
  archived: boolean;
  access: ResourceAccess;
}
function checkedStoredDraft(value: unknown, workspaceId: string, id?: string) {
  const parsed = nativeDraftRecordSchema
    .omit({ access: true })
    .safeParse(value);
  if (!parsed.success) throw Error("native_draft_receipt_integrity");
  checkedNativeDraft(parsed.data.draft, workspaceId, id);
  return parsed.data;
}
type Capability = "draft.read" | "draft.edit";
type Scope = WorkspaceScope;
interface Command extends Scope {
  action: Action;
  key: string;
  targetId: string;
}

async function authorize(
  client: PoolClient,
  scope: Scope,
  capability: Capability,
) {
  await authorizeWorkspace(client, scope, ["draft.read", capability]);
}

export class DraftStore {
  constructor(private readonly pool: Pool) {}

  get(scope: Scope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, "draft.read");
      return readAccessibleDraft(client, scope, id);
    });
  }

  designUsage(scope: Scope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, "draft.read");
      const { draft, archived } = await readAccessibleDraft(client, scope, id);
      if (archived) throw new ApiError(404, "not_found");
      // The graphic's tags do not limit where another theme uses it. One SQL
      // snapshot includes current, pending and every immutable historical release.
      const result = await client.query<{ program_id: string }>(
        `SELECT program_id FROM (
          SELECT d.program_id FROM v2_authoring.program_designs d
          WHERE d.workspace_id=$1 AND (
            EXISTS (SELECT 1 FROM jsonb_array_elements(d.mappings) entry
                    WHERE entry->>'graphicId'=$2)
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(d.pending_mappings) entry
                       WHERE entry->>'graphicId'=$2)
          )
          UNION
          SELECT r.program_id FROM v2_authoring.program_design_releases r
          WHERE r.workspace_id=$1 AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(r.document->'mappings') entry
            WHERE entry->>'graphicId'=$2
          )
        ) used_programs ORDER BY program_id COLLATE "C"`,
        [scope.workspaceId, draft.graphicId],
      );
      const programIds = result.rows.map((row) => row.program_id);
      return {
        graphicId: draft.graphicId,
        inUse: programIds.length > 0,
        programIds,
      };
    });
  }

  list(
    scope: Scope,
    after: string | undefined,
    limit: number,
    filter: ScopeFilter = "all",
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, "draft.read");
      const result = await client.query<
        NativeSummaryRow & AccessRow & { graphic_id: string; updated_at: Date }
      >(
        `WITH heads AS MATERIALIZED (
          SELECT id,graphic_id,revision::float8 AS revision,document->>'workspaceId' AS document_workspace_id,
            ${draftSummarySql} AS head,updated_at,access_scope,owner_actor_id
          FROM v2_authoring.drafts
          WHERE workspace_id = $1 AND NOT archived AND ($2::text IS NULL OR id COLLATE "C" > $2)
          AND ${activeResourceSql("graphic", "drafts.workspace_id", "drafts.id")}
          AND (access_scope = 'workspace' OR owner_actor_id = $4)
          AND ($5 = 'all' OR access_scope = $5)
          ORDER BY id COLLATE "C" LIMIT $3
        ) SELECT id,graphic_id,revision,document_workspace_id,updated_at,access_scope,owner_actor_id,
          CASE WHEN octet_length(head::text)<=${NATIVE_SUMMARY_BYTES} THEN head ELSE NULL END AS head
          FROM heads ORDER BY id COLLATE "C"`,
        [scope.workspaceId, after ?? null, limit + 1, scope.actorId, filter],
      );
      const summaries = result.rows.map((row) =>
        checkedDraftSummary(row, scope.workspaceId),
      );
      const items = summaries.slice(0, limit);
      return {
        items,
        nextCursor:
          result.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  inspect(scope: Scope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, "draft.read");
      const { draft, archived } = await readAccessibleDraft(client, scope, id);
      if (archived) throw new ApiError(404, "not_found");
      if (draft.revision !== revision)
        throw new ApiError(409, "revision_conflict", draft.revision);
      return {
        draftId: id,
        revision,
        kind: "structural-only" as const,
        diagnostics: inspectGraphicDraft(draft),
      };
    });
  }

  operation(scope: Scope, action: Action, key: string) {
    return transaction(this.pool, (client) =>
      this.readOperation(client, scope, action, key),
    );
  }
  async readOperation(
    client: PoolClient,
    scope: Scope,
    action: Action,
    key: string,
  ) {
    await authorize(client, scope, "draft.edit");
    const result = await client.query<{ result: DraftRecord }>(
      `SELECT result FROM v2_authoring.operations
       WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
      [scope.workspaceId, scope.actorId, action, key],
    );
    const row = result.rows[0];
    if (row) checkedStoredDraft(row.result, scope.workspaceId);
    // Unknown includes requests never received, still in flight or rolled back; not proof of failure.
    return row
      ? {
          status: "committed" as const,
          action,
          key,
          result: {
            ...row.result,
            access: (
              await readAccessibleDraft(
                client,
                scope,
                row.result.draft.id,
                false,
                true,
              )
            ).access,
          },
        }
      : { status: "unknown" as const };
  }

  history(scope: Scope, id: string, after: string, limit: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, "draft.read");
      await readAccessibleDraft(client, scope, id);
      const result = await client.query(
        `SELECT id::text, actor_id AS "actorId", action, before_revision::float8 AS "beforeRevision",
         after_revision::float8 AS "afterRevision", changed_sections AS "changedSections", created_at AS "createdAt"
         FROM v2_authoring.audit WHERE workspace_id = $1 AND target_id = $2 AND id > $3::bigint
         AND action IN ('draft.create', 'draft.save', 'draft.archive', 'publication.copy')
         ORDER BY id LIMIT $4`,
        [scope.workspaceId, id, after, limit + 1],
      );
      const items = result.rows
        .slice(0, limit)
        .map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
      return {
        items,
        nextCursor:
          result.rows.length > limit ? String(items.at(-1)?.id) : null,
      };
    });
  }

  create(scope: Scope, key: string, value: unknown) {
    const request = createRequest.parse(value);
    const { draft } = request;
    if (
      draft.workspaceId !== scope.workspaceId ||
      draft.revision !== 1 ||
      draft.basePublication !== null
    )
      throw new ApiError(400, "invalid_request");
    return this.write(
      { ...scope, key, action: "draft.create", targetId: draft.id },
      request,
      async (client) => {
        await validateProgramLinks(
          client,
          scope.workspaceId,
          draft.metadata.programIds,
        );
        if (request.designBinding)
          await bindCreatedGraphic(
            client,
            scope,
            key,
            draft,
            request.designBinding,
          );
        await client.query(
          `INSERT INTO v2_authoring.drafts(workspace_id, id, graphic_id, revision, document, access_scope, owner_actor_id)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
          [
            scope.workspaceId,
            draft.id,
            draft.graphicId,
            draft.revision,
            JSON.stringify(draft),
            request.access?.scope ?? "workspace",
            scope.actorId,
          ],
        );
        let source = null;
        if (request.source) {
          const original = await readAccessibleDraft(
            client,
            scope,
            request.source.id,
          );
          if (original.draft.revision !== request.source.revision)
            throw new ApiError(409, "revision_conflict");
          source = await snapshotResourceSource(client, {
            workspaceId: scope.workspaceId,
            kind: "graphic",
            id: original.draft.id,
            revision: original.draft.revision,
            title: original.draft.metadata.title,
            description: "",
          });
        }
        await recordResourceCreation(
          client,
          scope,
          "graphic",
          draft.id,
          source,
        );
        return {
          result: {
            draft,
            archived: false,
            access: {
              scope: request.access?.scope ?? "workspace",
              ownerActorId: scope.actorId,
            },
          },
          beforeRevision: null,
          changedSections: ["created"],
        };
      },
    );
  }

  save(scope: Scope, id: string, key: string, value: unknown) {
    const request = saveRequest.parse(value);
    if (
      request.draft.workspaceId !== scope.workspaceId ||
      request.draft.id !== id ||
      request.draft.revision !== request.expectedRevision
    )
      throw new ApiError(400, "invalid_request");
    return this.write(
      { ...scope, key, action: "draft.save", targetId: id },
      request,
      async (client) => {
        const current = await readAccessibleDraft(client, scope, id, true);
        this.checkRevision(current, request.expectedRevision);
        if (
          current.draft.graphicId !== request.draft.graphicId ||
          current.draft.scene.id !== request.draft.scene.id ||
          canonicalJson(current.draft.basePublication) !==
            canonicalJson(request.draft.basePublication)
        )
          throw new ApiError(409, "identity_conflict");
        const draft = applyGraphicDraftEdit(
          current.draft,
          request.draft,
          request.expectedRevision,
        );
        await validateProgramLinks(
          client,
          scope.workspaceId,
          draft.metadata.programIds,
          current.draft.metadata.programIds,
        );
        await client.query(
          `UPDATE v2_authoring.drafts SET document = $3::jsonb, revision = $4, updated_at = now()
         WHERE workspace_id = $1 AND id = $2`,
          [scope.workspaceId, id, JSON.stringify(draft), draft.revision],
        );
        const changedSections = (
          [
            "metadata",
            "scene",
            "editorSource",
            "form",
            "elementMetadata",
            "exposedProperties",
          ] as const
        ).filter(
          (section) =>
            canonicalJson(current.draft[section]) !==
            canonicalJson(draft[section]),
        );
        return {
          result: { draft, archived: false, access: current.access },
          beforeRevision: current.draft.revision,
          changedSections,
        };
      },
    );
  }

  archive(scope: Scope, id: string, key: string, value: unknown) {
    const request = archiveRequest.parse(value);
    return this.write(
      { ...scope, key, action: "draft.archive", targetId: id },
      request,
      async (client) => {
        const current = await readAccessibleDraft(client, scope, id, true);
        this.checkRevision(current, request.expectedRevision);
        const draft = applyGraphicDraftEdit(
          current.draft,
          current.draft,
          request.expectedRevision,
        );
        await client.query(
          `UPDATE v2_authoring.drafts SET document = $3::jsonb, revision = $4, archived = true, updated_at = now()
         WHERE workspace_id = $1 AND id = $2`,
          [scope.workspaceId, id, JSON.stringify(draft), draft.revision],
        );
        await client.query(
          `INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'graphic',$2,1,now(),$3) ON CONFLICT(workspace_id,kind,resource_id) DO UPDATE SET revision=v2_authoring.resource_lifecycle.revision+1,archived_at=now(),actor_id=EXCLUDED.actor_id`,
          [scope.workspaceId, id, scope.actorId],
        );
        return {
          result: { draft, archived: true, access: current.access },
          beforeRevision: current.draft.revision,
          changedSections: ["archived"],
        };
      },
    );
  }

  private checkRevision(current: DraftRecord, expected: number) {
    if (current.archived) throw new ApiError(404, "not_found");
    if (
      current.draft.revision !== expected ||
      expected === Number.MAX_SAFE_INTEGER
    )
      throw new ApiError(409, "revision_conflict", current.draft.revision);
  }

  private write(
    command: Command,
    payload: unknown,
    change: (client: PoolClient) => Promise<{
      result: DraftRecord;
      beforeRevision: number | null;
      changedSections: string[];
    }>,
  ) {
    const hash = createHash("sha256")
      .update(canonicalJson({ targetId: command.targetId, payload }))
      .digest("hex");
    const identity = [
      command.workspaceId,
      command.actorId,
      command.action,
      command.key,
    ];
    return transaction(this.pool, async (client) => {
      await authorize(client, command, "draft.edit");
      // Serializes identical retries across API processes, including first creation when no row exists.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: DraftRecord;
      }>(
        `SELECT request_hash, result FROM v2_authoring.operations
         WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
        identity,
      );
      if (prior.rows[0]) {
        checkedStoredDraft(prior.rows[0].result, command.workspaceId);
        const current = await readAccessibleDraft(
          client,
          command,
          prior.rows[0].result.draft.id,
          false,
          true,
        );
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        checkedStoredDraft(
          prior.rows[0].result,
          command.workspaceId,
          command.targetId,
        );
        return { ...prior.rows[0].result, access: current.access };
      }
      const changed = await change(client);
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          ...identity,
          hash,
          JSON.stringify({
            draft: changed.result.draft,
            archived: changed.result.archived,
          }),
        ],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id, before_revision, after_revision, changed_sections)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          ...identity,
          command.targetId,
          changed.beforeRevision,
          changed.result.draft.revision,
          changed.changedSections,
        ],
      );
      return changed.result;
    });
  }
}
