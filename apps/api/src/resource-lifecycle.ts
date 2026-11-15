import { createHash, randomUUID } from "node:crypto";
import {
  type Capability,
  canonicalJson,
  type ManagedResourceKind,
  managedResourceKindSchema,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  type ResourceLifecycleStatus,
  resourceLifecycleActionSchema,
  resourceLifecyclePageQuerySchema,
  resourceLifecycleRequestSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AssetFiles } from "./asset-files";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { checkedLifecycleStatus } from "./lifecycle-integrity";
import { ManagementOperations } from "./management-operations";
import { activeResourceSql } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export const lifecycleCapabilities = (
  kind: ManagedResourceKind,
): Capability[] =>
  kind === "image"
    ? ["asset.use", "asset.upload"]
    : kind === "font"
      ? ["asset.use", "font.register"]
      : kind === "cuesheet"
        ? ["draft.read", "cuesheet.edit"]
        : kind === "project"
          ? ["draft.read", "playout.edit"]
          : ["draft.read", "draft.edit"];
const tables = {
  graphic: "drafts",
  image: "assets",
  font: "assets",
  grid: "catalog_resources",
  html: "catalog_resources",
  bundle: "graphic_bundles",
  cuesheet: "cuesheets",
  program: "programs",
  project: "playout_preparations",
} as const;
const restrictedKind = (kind: ManagedResourceKind) =>
  ["graphic", "image", "font", "grid", "html"].includes(kind);
const sourceAccess = (kind: ManagedResourceKind, actor: string) =>
  restrictedKind(kind)
    ? `(r.access_scope='workspace' OR r.owner_actor_id=${actor}${kind === "image" ? " OR EXISTS (SELECT 1 FROM v2_authoring.image_asset_workspace_grants g WHERE g.workspace_id=r.workspace_id AND g.asset_id=r.id AND g.asset_revision=r.revision)" : ""})`
    : "TRUE";
const kindFilter = (kind: ManagedResourceKind) =>
  ["image", "font", "grid", "html"].includes(kind)
    ? `AND r.kind='${kind}'`
    : "";
type Head = {
  title: string;
  revision: number;
  access_scope: string;
  owner_actor_id: string | null;
};

export class ResourceLifecycle {
  private sweepCursor: {
    archivedAt: string;
    workspace: string;
    kind: string;
    id: string;
  } | null = null;
  private sweepWorkspace: string | undefined;
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}
  private async head(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
    lock = false,
  ): Promise<Head> {
    const restricted = restrictedKind(kind);
    const title =
      kind === "program"
        ? "title"
        : kind === "graphic"
          ? "document#>>'{metadata,title}'"
          : kind === "image"
            ? "COALESCE((SELECT title FROM v2_authoring.image_asset_metadata m WHERE m.workspace_id=r.workspace_id AND m.asset_id=r.id),document->>'name')"
            : kind === "font"
              ? "document->>'name'"
              : "document->>'title'";
    const rows = await client.query<Head>(
      `SELECT ${title} AS title, revision::float8 AS revision,
        ${restricted ? "access_scope,owner_actor_id" : "'workspace' AS access_scope,NULL AS owner_actor_id"}
       FROM v2_authoring.${tables[kind]} r WHERE workspace_id=$1 AND id=$2
       AND ${sourceAccess(kind, "$3")}
       ${kindFilter(kind)}
       ORDER BY revision DESC LIMIT 1 ${lock ? "FOR UPDATE OF r" : ""}`,
      restricted
        ? [scope.workspaceId, id, scope.actorId]
        : [scope.workspaceId, id],
    );
    if (!rows.rows[0]) throw new ApiError(404, "not_found");
    const head = rows.rows[0];
    if (
      typeof head.title !== "string" ||
      !Number.isSafeInteger(head.revision) ||
      head.revision < 1
    )
      throw Error("resource_head_integrity");
    return head;
  }
  private async state(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
  ) {
    const rows = await client.query<{
      revision: number;
      archived_at: Date | null;
      deletion_requested_at: Date | null;
      purged_at: Date | null;
    }>(
      "SELECT revision::float8 AS revision,archived_at,deletion_requested_at,purged_at FROM v2_authoring.resource_lifecycle WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3",
      [scope.workspaceId, kind, id],
    );
    const archived = rows.rows[0]?.archived_at;
    const deletion = rows.rows[0]?.deletion_requested_at;
    return {
      lifecycleRevision: rows.rows[0]?.revision ?? 0,
      archivedAt: archived?.toISOString() ?? null,
      deletionRequestedAt: deletion?.toISOString() ?? null,
      purgeAfter: deletion
        ? new Date(
            deletion.getTime() + RESOURCE_ARCHIVE_RETENTION_DAYS * 86400000,
          ).toISOString()
        : null,
      purgedAt: rows.rows[0]?.purged_at?.toISOString() ?? null,
    };
  }
  private async canDelete(
    client: PoolClient,
    scope: WorkspaceScope,
    head: Head,
  ) {
    if (head.access_scope === "private")
      return head.owner_actor_id === scope.actorId;
    return !!(
      await client.query(
        "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1 AND owner_actor_id=$2",
        [scope.workspaceId, scope.actorId],
      )
    ).rowCount;
  }
  private async blocked(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
    lock = false,
  ) {
    if (kind === "program") {
      const found = await client.query(
        `SELECT 1 FROM v2_authoring.cuesheets c WHERE workspace_id=$1 AND document->>'programId'=$2 AND ${activeResourceSql("cuesheet", "c.workspace_id", "c.id")}
         UNION ALL SELECT 1 FROM v2_authoring.drafts d WHERE workspace_id=$1 AND (document#>'{metadata,programIds}') ? $2 AND NOT archived AND ${activeResourceSql("graphic", "d.workspace_id", "d.id")}
         UNION ALL SELECT 1 FROM v2_authoring.catalog_resources c WHERE workspace_id=$1 AND document->>'programId'=$2 AND ${activeResourceSql("c.kind", "c.workspace_id", "c.id", true)}
         UNION ALL SELECT 1 FROM v2_authoring.playout_preparations p WHERE workspace_id=$1 AND document->>'programId'=$2 AND ${activeResourceSql("project", "p.workspace_id", "p.id")}
         UNION ALL SELECT 1 FROM v2_authoring.graphic_bundles b WHERE workspace_id=$1 AND document->>'programId'=$2 AND ${activeResourceSql("bundle", "b.workspace_id", "b.id")}
         UNION ALL SELECT 1 FROM v2_authoring.image_asset_metadata m JOIN v2_authoring.assets a ON a.workspace_id=m.workspace_id AND a.id=m.asset_id AND a.revision=m.asset_revision WHERE m.workspace_id=$1 AND m.program_id=$2 AND ${activeResourceSql("image", "a.workspace_id", "a.id")} LIMIT 1`,
        [scope.workspaceId, id],
      );
      if (found.rowCount)
        return "연결된 자료를 먼저 아카이브로 이동하거나 다른 프로그램으로 옮겨 주세요.";
    }
    if (kind === "cuesheet") {
      const projects = await client.query(
        `SELECT 1 FROM v2_authoring.playout_preparations p WHERE workspace_id=$1 AND document#>>'{source,cuesheetId}'=$2 AND ${activeResourceSql("project", "p.workspace_id", "p.id")} LIMIT 1`,
        [scope.workspaceId, id],
      );
      if (projects.rowCount)
        return "연결된 송출 프로젝트를 먼저 아카이브로 이동해 주세요.";
    }
    if (kind === "project" || kind === "cuesheet") {
      const sessions = await client.query<{
        document: {
          lease?: { expiresAtMs?: number };
          desired?: { snapshot?: { paintOrder?: string[] } };
          observed?: { snapshot?: { paintOrder?: string[] } };
          pendingCommandId?: string | null;
          reconciliationRequired?: boolean;
        };
      }>(
        // Retired sessions retain their last observation for history, but their
        // renderer credentials and execution authority have already been fenced.
        `SELECT s.document FROM v2_authoring.playout_sessions s WHERE s.workspace_id=$1 AND NOT s.retired
         AND ${kind === "project" ? "s.project_id=$2" : "s.project_id IN (SELECT id FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND document#>>'{source,cuesheetId}'=$2)"}
         ${lock ? "FOR UPDATE OF s" : ""}`,
        [scope.workspaceId, id],
      );
      if (
        sessions.rows.some(
          ({ document: s }) =>
            (s.lease?.expiresAtMs ?? 0) > Date.now() ||
            s.desired?.snapshot?.paintOrder?.length ||
            s.observed?.snapshot?.paintOrder?.length ||
            s.pendingCommandId ||
            s.reconciliationRequired,
        )
      )
        return "실행 중인 송출을 종료하고 조작권을 해제한 뒤 삭제해 주세요.";
    }
    return null;
  }
  inspect(scope: WorkspaceScope, kind: ManagedResourceKind, id: string) {
    return transaction(
      this.pool,
      async (client): Promise<ResourceLifecycleStatus> => {
        await authorize(client, scope, lifecycleCapabilities(kind));
        const head = await this.head(client, scope, kind, id);
        const state = await this.state(client, scope, kind, id);
        if (state.purgedAt) throw new ApiError(404, "not_found");
        return checkedLifecycleStatus(
          {
            kind,
            id,
            title: head.title,
            revision: head.revision,
            ...state,
            canDelete: await this.canDelete(client, scope, head),
            blockedReason: await this.blocked(client, scope, kind, id),
          },
          kind,
          id,
        );
      },
    );
  }
  list(
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    after: string | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, lifecycleCapabilities(kind));
      const rows = await client.query<{
        resource_id: string;
        revision: number;
        archived_at: Date;
      }>(
        `SELECT l.resource_id,l.revision::float8 AS revision,l.archived_at FROM v2_authoring.resource_lifecycle l
         WHERE l.workspace_id=$1 AND l.kind=$2 AND l.archived_at IS NOT NULL AND l.purged_at IS NULL
         AND ($3::text IS NULL OR l.resource_id COLLATE "C">$3)
         AND EXISTS (SELECT 1 FROM v2_authoring.${tables[kind]} r WHERE r.workspace_id=l.workspace_id AND r.id=l.resource_id ${kindFilter(kind)} AND ${sourceAccess(kind, "$5")})
         ORDER BY l.resource_id COLLATE "C" LIMIT $4`,
        [
          scope.workspaceId,
          kind,
          after ?? null,
          limit + 1,
          ...(restrictedKind(kind) ? [scope.actorId] : []),
        ],
      );
      const items: ResourceLifecycleStatus[] = [];
      for (const row of rows.rows.slice(0, limit)) {
        try {
          const head = await this.head(client, scope, kind, row.resource_id);
          items.push(
            checkedLifecycleStatus(
              {
                kind,
                id: row.resource_id,
                title: head.title,
                revision: head.revision,
                ...(await this.state(client, scope, kind, row.resource_id)),
                canDelete: await this.canDelete(client, scope, head),
                blockedReason: null,
              },
              kind,
              row.resource_id,
            ),
          );
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404)) throw error;
        }
      }
      return {
        items,
        nextCursor:
          rows.rows.length > limit
            ? (rows.rows[limit - 1]?.resource_id ?? null)
            : null,
      };
    });
  }
  operation(
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    action: "archive" | "trash" | "restore" | "purge",
    key: string,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, lifecycleCapabilities(kind));
      const fullAction = `resource.${kind}.${action}`;
      const rows = await client.query<{
        result: unknown;
        target_id: string | null;
      }>(
        `SELECT o.result,a.target_id FROM v2_authoring.operations o
         LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        [scope.workspaceId, scope.actorId, fullAction, key],
      );
      const row = rows.rows[0];
      if (!row) return { status: "unknown" as const };
      if (!row.target_id) throw Error("resource_receipt_audit_missing");
      return {
        status: "committed" as const,
        action: fullAction,
        key,
        result: checkedLifecycleStatus(row.result, kind, row.target_id, action),
      };
    });
  }
  async change(
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
    action: "archive" | "trash" | "restore" | "purge",
    key: string,
    value: unknown,
  ) {
    const body = resourceLifecycleRequestSchema.parse(value);
    const result = await new ManagementOperations(
      this.pool,
      lifecycleCapabilities(kind),
    ).write<ResourceLifecycleStatus>(
      { scope, action: `resource.${kind}.${action}`, key, targetId: id },
      body,
      async (client) => {
        if (kind === "project" || kind === "bundle")
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
            [
              canonicalJson(
                kind === "project"
                  ? ["playout-session", scope.workspaceId, id]
                  : [scope.workspaceId, "graphic-bundle", id],
              ),
            ],
          );
        const head = await this.head(client, scope, kind, id, true);
        const state = await this.state(client, scope, kind, id);
        if (state.purgedAt) throw new ApiError(404, "not_found");
        if (
          head.revision !== body.expectedRevision ||
          state.lifecycleRevision !== body.lifecycleRevision ||
          state.lifecycleRevision === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(409, "revision_conflict", head.revision);
        if (
          action === "archive"
            ? state.archivedAt !== null && state.deletionRequestedAt === null
            : action === "trash"
              ? state.deletionRequestedAt !== null
              : state.archivedAt === null ||
                (action === "purge" && !state.deletionRequestedAt)
        )
          throw new ApiError(409, "revision_conflict", head.revision);
        if (
          (action === "trash" || action === "purge") &&
          !(await this.canDelete(client, scope, head))
        )
          throw new ApiError(403, "forbidden");
        if (
          action !== "restore" &&
          (await this.blocked(client, scope, kind, id, true))
        )
          throw new ApiError(409, "resource_in_use");
        if (action === "purge") {
          const result = await this.purge(client, scope, kind, id, head, state);
          return {
            result,
            beforeRevision: state.lifecycleRevision,
            afterRevision: result.lifecycleRevision,
            changedSections: ["purgedAt"],
          };
        }
        await client.query(
          `INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id,deletion_requested_at)
           VALUES($1,$2,$3,$4,${action === "restore" ? "NULL" : "now()"},$5,${action === "trash" ? "now()" : "NULL"})
           ON CONFLICT(workspace_id,kind,resource_id) DO UPDATE SET revision=EXCLUDED.revision,archived_at=EXCLUDED.archived_at,actor_id=EXCLUDED.actor_id,deletion_requested_at=EXCLUDED.deletion_requested_at RETURNING archived_at`,
          [
            scope.workspaceId,
            kind,
            id,
            state.lifecycleRevision + 1,
            scope.actorId,
          ],
        );
        if (kind === "graphic" && action === "restore")
          await client.query(
            "UPDATE v2_authoring.drafts SET archived=false WHERE workspace_id=$1 AND id=$2 AND archived",
            [scope.workspaceId, id],
          );
        const result: ResourceLifecycleStatus = {
          kind,
          id,
          title: head.title,
          revision: head.revision,
          ...(await this.state(client, scope, kind, id)),
          canDelete: await this.canDelete(client, scope, head),
          blockedReason: null,
        };
        return {
          result,
          beforeRevision: state.lifecycleRevision || null,
          afterRevision: result.lifecycleRevision,
          changedSections: ["archivedAt"],
        };
      },
    );
    checkedLifecycleStatus(result, kind, id, action);
    if (action === "purge")
      await this.cleanupFiles().catch(() => {
        /* Queue remains for maintenance retry. */
      });
    return result;
  }
  private async purge(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
    head: Head,
    state: Awaited<ReturnType<ResourceLifecycle["state"]>>,
  ) {
    const result = await client.query<{ purged_at: Date }>(
      "UPDATE v2_authoring.resource_lifecycle SET purged_at=now(),revision=revision+1,actor_id=$4 WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3 AND purged_at IS NULL RETURNING purged_at",
      [scope.workspaceId, kind, id, scope.actorId],
    );
    // Keep fixed publications, granted content and audit dependencies. Only unreferenced
    // mutable rows can be physically removed; a tombstone permanently reserves the ID.
    if (await this.unreferenced(client, scope, kind, id)) {
      await client.query("SAVEPOINT resource_purge");
      try {
        const content =
          kind === "image" || kind === "font"
            ? await client.query<{
                document: { sha256: string; original?: { sha256: string } };
              }>(
                "SELECT document FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2",
                [scope.workspaceId, id],
              )
            : null;
        if (kind === "image")
          await client.query(
            "DELETE FROM v2_authoring.image_asset_metadata WHERE workspace_id=$1 AND asset_id=$2",
            [scope.workspaceId, id],
          );
        if (kind === "graphic")
          await client.query(
            "DELETE FROM v2_authoring.graphic_resource_metadata WHERE workspace_id=$1 AND draft_id=$2",
            [scope.workspaceId, id],
          );
        await client.query(
          `DELETE FROM v2_authoring.${tables[kind]} WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, id],
        );
        for (const row of content?.rows ?? [])
          for (const digest of new Set(
            [row.document.sha256, row.document.original?.sha256].filter(
              (value): value is string => !!value,
            ),
          ))
            await client.query(
              "INSERT INTO v2_authoring.asset_garbage_collection(sha256) VALUES($1) ON CONFLICT DO NOTHING",
              [digest],
            );
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT resource_purge");
        const code = (error as { code?: string }).code;
        if (code !== "23503" && code !== "P0001") throw error;
      }
      await client.query("RELEASE SAVEPOINT resource_purge");
    }
    return {
      kind,
      id,
      title: head.title,
      revision: head.revision,
      ...state,
      lifecycleRevision: state.lifecycleRevision + 1,
      purgedAt: result.rows[0]?.purged_at.toISOString() ?? null,
      blockedReason: null,
    } satisfies ResourceLifecycleStatus;
  }
  private async unreferenced(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: ManagedResourceKind,
    id: string,
  ) {
    if (kind === "image" || kind === "font") {
      const permissions = await client.query(
        "SELECT 1 FROM v2_authoring.asset_external_permissions WHERE workspace_id=$1 AND asset_id=$2 LIMIT 1",
        [scope.workspaceId, id],
      );
      if (permissions.rowCount) return false;
    }
    const source =
      kind === "graphic"
        ? await client.query<{ graphic_id: string }>(
            "SELECT graphic_id FROM v2_authoring.drafts WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, id],
          )
        : null;
    for (const table of [
      "assets",
      "drafts",
      "catalog_resources",
      "cuesheet_items",
      "playout_preparations",
      "publications",
      "html_catalog_publications",
      "graphic_bundles",
      "graphic_bundle_drafts",
      "program_design_releases",
      "program_designs",
    ]) {
      const document =
        table === "program_designs"
          ? "mappings || pending_mappings"
          : "document";
      const own =
        table === tables[kind] &&
        ![
          "publications",
          "program_designs",
          "program_design_releases",
        ].includes(table)
          ? "AND id<>$2"
          : "";
      const rows = await client.query(
        `SELECT 1 FROM v2_authoring.${table} WHERE workspace_id=$1 ${own}
         AND (jsonb_path_exists(${document}, '$.** ? (@ == $target)',jsonb_build_object('target',$2::text))
         OR ($3::text IS NOT NULL AND jsonb_path_exists(${document}, '$.** ? (@ == $target)',jsonb_build_object('target',$3::text)))
         OR ($4::text IS NOT NULL AND strpos((${document})::text,$4)>0)) LIMIT 1`,
        [
          scope.workspaceId,
          id,
          source?.rows[0]?.graphic_id ?? null,
          kind === "image" || kind === "font"
            ? `/api/v2/workspaces/${encodeURIComponent(scope.workspaceId)}/assets/${encodeURIComponent(id)}/revisions/`
            : null,
        ],
      );
      if (rows.rowCount) return false;
    }
    return true;
  }
  /** Trusted maintenance path; archive attribution is used only for private ownership. */
  async sweep(limit = 100, workspaceId?: string) {
    if (this.sweepWorkspace !== workspaceId) {
      this.sweepCursor = null;
      this.sweepWorkspace = workspaceId;
    }
    const due = await this.pool.query<{
      workspace_id: string;
      kind: ManagedResourceKind;
      resource_id: string;
      actor_id: string;
      cursor_time: string;
    }>(
      `SELECT workspace_id,kind,resource_id,actor_id,deletion_requested_at::text AS cursor_time FROM v2_authoring.resource_lifecycle WHERE deletion_requested_at <= now()-($1::int * interval '1 day') AND purged_at IS NULL AND ($7::text IS NULL OR workspace_id=$7) AND ($3::timestamptz IS NULL OR (deletion_requested_at,workspace_id COLLATE "C",kind COLLATE "C",resource_id COLLATE "C")>($3::timestamptz,$4::text COLLATE "C",$5::text COLLATE "C",$6::text COLLATE "C")) ORDER BY deletion_requested_at,workspace_id COLLATE "C",kind COLLATE "C",resource_id COLLATE "C" LIMIT $2`,
      [
        RESOURCE_ARCHIVE_RETENTION_DAYS,
        limit,
        this.sweepCursor?.archivedAt ?? null,
        this.sweepCursor?.workspace ?? null,
        this.sweepCursor?.kind ?? null,
        this.sweepCursor?.id ?? null,
        workspaceId ?? null,
      ],
    );
    const last = due.rows.at(-1);
    this.sweepCursor =
      last && due.rows.length === limit
        ? {
            // Preserve PostgreSQL microseconds; Date would revisit this row.
            archivedAt: last.cursor_time,
            workspace: last.workspace_id,
            kind: last.kind,
            id: last.resource_id,
          }
        : null;
    let purged = 0,
      failed = 0;
    for (const row of due.rows)
      await transaction(this.pool, async (client) => {
        // Closed workspaces preserve their data; serialize maintenance against closure.
        if (
          !(
            await client.query(
              "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1 AND lifecycle_state='active' FOR SHARE",
              [row.workspace_id],
            )
          ).rowCount
        )
          return;
        const scope = { workspaceId: row.workspace_id, actorId: row.actor_id };
        if (row.kind === "project" || row.kind === "bundle")
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
            [
              canonicalJson(
                row.kind === "project"
                  ? ["playout-session", scope.workspaceId, row.resource_id]
                  : [scope.workspaceId, "graphic-bundle", row.resource_id],
              ),
            ],
          );
        const current = await this.state(
          client,
          scope,
          row.kind,
          row.resource_id,
        );
        if (current.purgedAt || !current.deletionRequestedAt) return;
        const head = await this.head(
          client,
          scope,
          row.kind,
          row.resource_id,
          true,
        );
        const state = await this.state(
          client,
          scope,
          row.kind,
          row.resource_id,
        );
        if (
          !state.archivedAt ||
          !state.deletionRequestedAt ||
          state.purgedAt ||
          Date.parse(state.purgeAfter ?? "") > Date.now() ||
          (await this.blocked(client, scope, row.kind, row.resource_id, true))
        )
          return;
        const result = await this.purge(
          client,
          scope,
          row.kind,
          row.resource_id,
          head,
          state,
        );
        const action = `resource.${row.kind}.auto-purge`,
          key = randomUUID();
        await client.query(
          "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,'system.archive',$2,$3,$4,$5::jsonb)",
          [
            scope.workspaceId,
            action,
            key,
            createHash("sha256")
              .update(
                canonicalJson({
                  id: row.resource_id,
                  lifecycleRevision: state.lifecycleRevision,
                }),
              )
              .digest("hex"),
            JSON.stringify(result),
          ],
        );
        await client.query(
          "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,'system.archive',$2,$3,$4,$5,$6,$7)",
          [
            scope.workspaceId,
            action,
            key,
            row.resource_id,
            state.lifecycleRevision,
            result.lifecycleRevision,
            ["purgedAt"],
          ],
        );
        purged++;
      }).catch((error) => {
        if (!(error instanceof ApiError && error.status === 404)) failed++;
      });
    const files = await this.cleanupFiles();
    return { purged, failed: failed + files.failed };
  }
  /** The same digest locks are held while upload bytes and their references commit. */
  async cleanupFiles(limit = 100) {
    if (!this.files?.remove) return { failed: 0 };
    const files = this.files;
    const queued = await this.pool.query<{ sha256: string }>(
      "SELECT sha256 FROM v2_authoring.asset_garbage_collection ORDER BY queued_at LIMIT $1",
      [limit],
    );
    let failed = 0;
    for (const { sha256: digest } of queued.rows)
      await transaction(this.pool, async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["asset-content", digest])],
        );
        const refs = await client.query(
          "SELECT 1 FROM v2_authoring.assets WHERE document->>'sha256'=$1 OR document#>>'{original,sha256}'=$1 UNION ALL SELECT 1 FROM v2_authoring.global_resource_files WHERE sha256=$1 LIMIT 1",
          [digest],
        );
        if (!refs.rowCount) await files.remove?.(digest);
        await client.query(
          "DELETE FROM v2_authoring.asset_garbage_collection WHERE sha256=$1",
          [digest],
        );
      }).catch(() => {
        failed++;
      });
    return { failed };
  }
}

export function registerResourceLifecycleRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  const store = new ResourceLifecycle(pool, files);
  const base = "/api/v2/workspaces/:workspaceId/resources";
  const params = z.object({
    workspaceId: resourceId,
    kind: managedResourceKindSchema,
    resourceId,
  });
  const scope = (workspaceId: string, actorId: string) => ({
    workspaceId,
    actorId,
  });
  app.get(`${base}/:kind/trash`, async (request) => {
    const { workspaceId, kind } = params
      .omit({ resourceId: true })
      .parse(request.params);
    const { after, limit } = resourceLifecyclePageQuerySchema.parse(
      request.query,
    );
    return store.list(scope(workspaceId, request.actorId), kind, after, limit);
  });
  app.get(`${base}/:kind/:resourceId/lifecycle`, async (request) => {
    const { workspaceId, kind, resourceId: id } = params.parse(request.params);
    return store.inspect(scope(workspaceId, request.actorId), kind, id);
  });
  app.get(`${base}/:kind/operations/:action/:key`, async (request) => {
    const { workspaceId, kind, action, key } = params
      .omit({ resourceId: true })
      .extend({
        action: resourceLifecycleActionSchema,
        key: operationKey,
      })
      .parse(request.params);
    return store.operation(
      scope(workspaceId, request.actorId),
      kind,
      action,
      key,
    );
  });
  for (const action of ["archive", "trash", "restore", "purge"] as const)
    app.post(`${base}/:kind/:resourceId/${action}`, async (request) => {
      const {
        workspaceId,
        kind,
        resourceId: id,
      } = params.parse(request.params);
      return store.change(
        scope(workspaceId, request.actorId),
        kind,
        id,
        action,
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
      );
    });
}
