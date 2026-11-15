import { createHash } from "node:crypto";
import {
  canonicalJson,
  type GraphicDraft,
  type GraphicPublication,
  inspectGraphicDraft,
  nativeMotionProgramSchema,
  nativePublishRequestSchema,
  nativeRevisionRequestSchema,
  parseGraphicDraft,
  prepareGraphicPublication,
  prepareGraphicPublicationPreview,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AssetFiles } from "./asset-files";
import {
  checkedNativePublication,
  checkedNativePublicationRecord,
} from "./authoring-integrity";
import { transaction } from "./db";
import { ApiError } from "./errors";
import {
  checkedPublicationSummary,
  NATIVE_SUMMARY_BYTES,
  type NativeSummaryRow,
  publicationSummarySql,
} from "./native-summary";
import {
  lockPendingGraphicBindings,
  resolvePendingGraphicBindings,
} from "./program-draft-bindings";
import { publicationAssets } from "./publication-assets";
import {
  assertWorkspaceAssetCatalog,
  readAccessibleDraft,
} from "./resource-access";
import { activeResourceSql } from "./resource-lifecycle-state";
import { emptyImageReferences } from "./static-editor-assets";
import { authorize, type WorkspaceScope } from "./workspaces";

export const publicationActionSchema = z.enum(["publication.create"]);
type PublicationAction = z.infer<typeof publicationActionSchema>;
export const preparePublishRequest = nativeRevisionRequestSchema;
export const publishRequest = nativePublishRequestSchema;
export interface PublicationRecord {
  publication: GraphicPublication;
  /** The same draft after its baseline moved, so a client needs no second read. */
  draft: GraphicDraft;
}
export interface PublicationSummary {
  sourceDraftAccessible: boolean;
  graphicId: string;
  revision: number;
  metadata: GraphicPublication["metadata"];
  sourceDraft: GraphicPublication["sourceDraft"];
  createdAt: string;
  fieldCount: number;
  width: number;
  height: number;
}

const needsStaticAssetVerification = (draft: GraphicDraft) =>
  !!draft.editorSource || emptyImageReferences(draft.scene).size > 0;

/** Publishing is the only path allowed to move a draft's baseline. Saving refuses it. */
export class PublicationStore {
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}

  private async candidate(
    client: PoolClient,
    scope: WorkspaceScope,
    current: GraphicDraft,
    preview = false,
  ) {
    if (
      inspectGraphicDraft(current).some(
        (diagnostic) => diagnostic.severity === "error",
      )
    )
      throw new ApiError(422, "publication_blocked");
    const publication = (
      preview ? prepareGraphicPublicationPreview : prepareGraphicPublication
    )(current, current.revision, (current.basePublication?.revision ?? 0) + 1);
    const motion = publication.definition.editorSource?.document;
    if (motion?.motion?.steps.length)
      nativeMotionProgramSchema.parse({
        version: 1,
        elements: motion.elements.map(({ id, hidden }) => ({ id, hidden })),
        motion: motion.motion,
      });
    const assets = await publicationAssets(
      client,
      scope,
      publication,
      this.files,
    );
    const candidateDigest = createHash("sha256")
      .update(canonicalJson({ publication, assets }))
      .digest("hex");
    return { publication, assets, candidateDigest };
  }

  prepare(scope: WorkspaceScope, draftId: string, value: unknown) {
    const request = preparePublishRequest.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        "graphic.publish",
        "asset.use",
      ]);
      const { draft, archived, access } = await readAccessibleDraft(
        client,
        scope,
        draftId,
      );
      if (archived) throw new ApiError(404, "not_found");
      if (
        access.scope !== "private" &&
        !draft.editorSource?.document.motion?.steps.length
      )
        throw new ApiError(400, "invalid_request");
      if (
        draft.revision !== request.expectedRevision ||
        draft.revision === Number.MAX_SAFE_INTEGER
      )
        throw new ApiError(409, "revision_conflict", draft.revision);
      const candidate = await this.candidate(client, scope, draft, true);
      return {
        draftId,
        draftRevision: draft.revision,
        title: draft.metadata.title,
        publicationRevision: candidate.publication.definition.revision,
        candidateDigest: candidate.candidateDigest,
        assets: candidate.assets,
        ...(candidate.publication.definition.editorSource?.document.motion
          ?.steps.length
          ? { motionCandidate: candidate.publication }
          : {}),
      };
    });
  }

  list(
    scope: WorkspaceScope,
    after: string | undefined,
    limit: number,
    filters: { q?: string | undefined; programId?: string | undefined } = {},
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<
        NativeSummaryRow & {
          created_at: Date;
          source_draft_id: string;
          source_draft_revision: number;
          source_draft_accessible: boolean;
        }
      >(
        `WITH heads AS MATERIALIZED (
          SELECT graphic_id AS id,revision::float8 AS revision,source_draft_id,source_draft_revision::float8 AS source_draft_revision,
            document->>'workspaceId' AS document_workspace_id,${publicationSummarySql} AS head,created_at,
            EXISTS (SELECT 1 FROM v2_authoring.drafts d WHERE d.workspace_id=$1 AND d.id=latest.source_draft_id
              AND NOT d.archived AND (d.access_scope='workspace' OR d.owner_actor_id=$6)) AS source_draft_accessible
          FROM (
            SELECT DISTINCT ON (graphic_id COLLATE "C") graphic_id,revision,document,created_at,source_draft_id,source_draft_revision
            FROM v2_authoring.publications WHERE workspace_id=$1 AND ($2::text IS NULL OR graphic_id COLLATE "C">$2)
            ORDER BY graphic_id COLLATE "C",revision DESC
          ) latest
          WHERE ${activeResourceSql("graphic", "$1", "latest.source_draft_id")}
            AND ($4::text IS NULL OR strpos(lower(document->'metadata'->>'title'),lower($4))>0 OR strpos(lower(graphic_id),lower($4))>0)
            AND ($5::text IS NULL OR document->'metadata'->'programIds' ? $5)
          ORDER BY graphic_id COLLATE "C" LIMIT $3
        ) SELECT id,revision,source_draft_id,source_draft_revision,document_workspace_id,created_at,source_draft_accessible,
          CASE WHEN octet_length(head::text)<=${NATIVE_SUMMARY_BYTES} THEN head ELSE NULL END AS head
          FROM heads ORDER BY id COLLATE "C"`,
        [
          scope.workspaceId,
          after ?? null,
          limit + 1,
          filters.q || null,
          filters.programId ?? null,
          scope.actorId,
        ],
      );
      const summaries = result.rows.map((row) =>
        checkedPublicationSummary(row, scope.workspaceId),
      );
      const items = summaries.slice(0, limit);
      return {
        items,
        nextCursor:
          result.rows.length > limit ? (items.at(-1)?.graphicId ?? null) : null,
      };
    });
  }

  revisions(
    scope: WorkspaceScope,
    graphicId: string,
    after: string | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<
        NativeSummaryRow & {
          created_at: Date;
          source_draft_id: string;
          source_draft_revision: number;
          source_draft_accessible: boolean;
        }
      >(
        `WITH heads AS MATERIALIZED (
          SELECT graphic_id AS id,revision::float8 AS revision,source_draft_id,source_draft_revision::float8 AS source_draft_revision,
            document->>'workspaceId' AS document_workspace_id,${publicationSummarySql} AS head,created_at,
            EXISTS (SELECT 1 FROM v2_authoring.drafts d WHERE d.workspace_id=$1 AND d.id=p.source_draft_id
              AND NOT d.archived AND (d.access_scope='workspace' OR d.owner_actor_id=$5)) AS source_draft_accessible
          FROM v2_authoring.publications p WHERE workspace_id=$1 AND graphic_id=$2
            AND ($3::bigint IS NULL OR revision<$3::bigint)
          ORDER BY revision DESC LIMIT $4
        ) SELECT id,revision,source_draft_id,source_draft_revision,document_workspace_id,created_at,source_draft_accessible,
          CASE WHEN octet_length(head::text)<=${NATIVE_SUMMARY_BYTES} THEN head ELSE NULL END AS head
          FROM heads ORDER BY revision DESC`,
        [scope.workspaceId, graphicId, after ?? null, limit + 1, scope.actorId],
      );
      if (!result.rows.length && after === undefined)
        throw new ApiError(404, "not_found");
      const summaries = result.rows.map((row) =>
        checkedPublicationSummary(row, scope.workspaceId),
      );
      const items = summaries.slice(0, limit);
      return {
        items,
        nextCursor:
          result.rows.length > limit
            ? String(items.at(-1)?.revision ?? "")
            : null,
      };
    });
  }

  /** `revision` omitted resolves the newest published revision of that graphic. */
  get(scope: WorkspaceScope, graphicId: string, revision?: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<{
        document: unknown;
        revision: string;
      }>(
        `SELECT document, revision::text FROM v2_authoring.publications
         WHERE workspace_id = $1 AND graphic_id = $2
         AND ($3::bigint IS NULL OR revision = $3::bigint)
         ORDER BY revision DESC LIMIT 1`,
        [scope.workspaceId, graphicId, revision ?? null],
      );
      const row = result.rows[0];
      if (!row) throw new ApiError(404, "not_found");
      return checkedNativePublication(
        row.document,
        scope.workspaceId,
        graphicId,
        Number(row.revision),
      );
    });
  }

  operation(scope: WorkspaceScope, action: PublicationAction, key: string) {
    return transaction(this.pool, (client) =>
      this.readOperation(client, scope, action, key),
    );
  }
  async readOperation(
    client: PoolClient,
    scope: WorkspaceScope,
    action: PublicationAction,
    key: string,
    onAssets?: (required: boolean) => void,
  ) {
    await authorize(client, scope, ["draft.read", "graphic.publish"]);
    const result = await client.query<{ result: PublicationRecord }>(
      `SELECT result FROM v2_authoring.operations
       WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
      [scope.workspaceId, scope.actorId, action, key],
    );
    const row = result.rows[0];
    if (row) {
      checkedNativePublicationRecord(row.result, scope.workspaceId);
      const current = await readAccessibleDraft(
        client,
        scope,
        row.result.draft.id,
      );
      const required =
        current.access.scope === "private" ||
        needsStaticAssetVerification(row.result.draft);
      onAssets?.(required);
      if (required) await authorize(client, scope, ["asset.use"]);
    }
    // Unknown includes requests never received, still in flight or rolled back.
    return row
      ? { status: "committed" as const, action, key, result: row.result }
      : { status: "unknown" as const };
  }

  publish(
    scope: WorkspaceScope,
    draftId: string,
    key: string,
    value: unknown,
  ): Promise<PublicationRecord> {
    const request = publishRequest.parse(value);
    const action: PublicationAction = "publication.create";
    const hash = createHash("sha256")
      .update(canonicalJson({ targetId: draftId, payload: request }))
      .digest("hex");
    const identity = [scope.workspaceId, scope.actorId, action, key];
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "graphic.publish"]);
      // Serializes identical retries across API processes before any row exists.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: PublicationRecord;
      }>(
        `SELECT request_hash, result FROM v2_authoring.operations
         WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
        identity,
      );
      if (prior.rows[0]) {
        checkedNativePublicationRecord(prior.rows[0].result, scope.workspaceId);
        const current = await readAccessibleDraft(
          client,
          scope,
          prior.rows[0].result.draft.id,
        );
        if (
          current.access.scope === "private" ||
          needsStaticAssetVerification(prior.rows[0].result.draft)
        )
          await authorize(client, scope, ["asset.use"]);
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        checkedNativePublicationRecord(
          prior.rows[0].result,
          scope.workspaceId,
          draftId,
        );
        return prior.rows[0].result;
      }
      const pendingDesigns = await lockPendingGraphicBindings(
        client,
        scope,
        draftId,
      );
      const {
        draft: current,
        archived,
        access,
      } = await readAccessibleDraft(client, scope, draftId, true);
      if (archived) throw new ApiError(404, "not_found");
      if (access.scope === "private") {
        await authorize(client, scope, ["asset.use"]);
        if (!request.disclosure)
          throw new ApiError(409, "publication_confirmation_required");
      } else if (request.disclosure) throw new ApiError(400, "invalid_request");
      if (
        current.revision !== request.expectedRevision ||
        request.expectedRevision === Number.MAX_SAFE_INTEGER
      )
        throw new ApiError(409, "revision_conflict", current.revision);
      // Structural readiness is reported by the existing inspect route, not echoed here.
      if (
        inspectGraphicDraft(current).some(
          (diagnostic) => diagnostic.severity === "error",
        )
      )
        throw new ApiError(422, "publication_blocked");
      const before = current.basePublication?.revision ?? null;
      const revision = (before ?? 0) + 1;
      let publication: GraphicPublication;
      let dependencies: Awaited<ReturnType<typeof publicationAssets>> = [];
      if (access.scope === "private") {
        const candidate = await this.candidate(client, scope, current);
        if (candidate.candidateDigest !== request.disclosure?.candidateDigest)
          throw new ApiError(409, "publication_candidate_changed");
        publication = candidate.publication;
        dependencies = candidate.assets;
      } else {
        await assertWorkspaceAssetCatalog(
          client,
          scope.workspaceId,
          [...current.scene.assets, ...current.scene.fonts],
          "publication_blocked",
        );
        publication = prepareGraphicPublication(
          current,
          request.expectedRevision,
          revision,
        );
        if (needsStaticAssetVerification(current)) {
          await authorize(client, scope, ["asset.use"]);
          dependencies = await publicationAssets(
            client,
            scope,
            publication,
            this.files,
          );
        }
      }
      await client.query(
        `INSERT INTO v2_authoring.publications(workspace_id, graphic_id, revision,
           source_draft_id, source_draft_revision, actor_id, document)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          scope.workspaceId,
          current.graphicId,
          revision,
          current.id,
          current.revision,
          scope.actorId,
          JSON.stringify(publication),
        ],
      );
      for (const asset of dependencies) {
        await client.query(
          `INSERT INTO v2_authoring.publication_assets(workspace_id, graphic_id, graphic_revision, asset_id, asset_revision)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            scope.workspaceId,
            current.graphicId,
            revision,
            asset.id,
            asset.revision,
          ],
        );
      }
      await resolvePendingGraphicBindings(
        client,
        scope,
        key,
        publication,
        pendingDesigns,
      );
      const draft = parseGraphicDraft({
        ...current,
        revision: current.revision + 1,
        basePublication: { id: current.graphicId, revision },
      });
      await client.query(
        `UPDATE v2_authoring.drafts SET document = $3::jsonb, revision = $4, updated_at = now()
         WHERE workspace_id = $1 AND id = $2`,
        [scope.workspaceId, draftId, JSON.stringify(draft), draft.revision],
      );
      const result: PublicationRecord = { publication, draft };
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id,
           before_revision, after_revision, changed_sections)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [...identity, current.graphicId, before, revision, ["published"]],
      );
      return result;
    });
  }
}
