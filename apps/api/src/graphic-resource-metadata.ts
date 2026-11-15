import { createHash } from "node:crypto";
import {
  canonicalJson,
  nativeResourceInfoRequestSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { checkManagementRevision } from "./management-operations";
import { readAccessibleDraft } from "./resource-access";
import { authorize, type WorkspaceScope } from "./workspaces";

export const graphicResourceMetadataAction = "graphic.resource.metadata";
export const graphicResourceMetadataRequest = nativeResourceInfoRequestSchema;
export interface GraphicResourceInfo {
  revision: number;
  description: string;
  updatedAt: string | null;
}
const initial = (): GraphicResourceInfo => ({
  revision: 0,
  description: "",
  updatedAt: null,
});

export class GraphicResourceMetadataStore {
  constructor(private readonly pool: Pool) {}

  private async accessible(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
  ) {
    const { archived } = await readAccessibleDraft(client, scope, id);
    if (archived) throw new ApiError(404, "not_found");
  }

  private async info(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ): Promise<GraphicResourceInfo> {
    const result = await client.query<{
      revision: number;
      description: string;
      updated_at: Date;
    }>(
      `SELECT revision::float8, description, updated_at
       FROM v2_authoring.graphic_resource_metadata
       WHERE workspace_id=$1 AND draft_id=$2 ${lock ? "FOR UPDATE" : ""}`,
      [scope.workspaceId, id],
    );
    const row = result.rows[0];
    return row
      ? {
          revision: row.revision,
          description: row.description,
          updatedAt: row.updated_at.toISOString(),
        }
      : initial();
  }

  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      await this.accessible(client, scope, id);
      return this.info(client, scope, id);
    });
  }

  put(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = graphicResourceMetadataRequest.parse(value);
    const identity = [
      scope.workspaceId,
      scope.actorId,
      graphicResourceMetadataAction,
      key,
    ];
    const fingerprint = createHash("sha256")
      .update(canonicalJson({ targetId: id, payload: request }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      // Current draft authority is checked in this transaction even on replay.
      await this.accessible(client, scope, id);
      const prior = await client.query<{
        request_hash: string;
        result: GraphicResourceInfo;
      }>(
        `SELECT request_hash,result FROM v2_authoring.operations
         WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== fingerprint)
          throw new ApiError(409, "idempotency_conflict");
        return prior.rows[0].result;
      }
      // A missing row also participates in CAS: concurrent first saves lock the
      // same resource before reading revision zero and inserting revision one.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson([graphicResourceMetadataAction, scope.workspaceId, id])],
      );
      const current = await this.info(client, scope, id, true);
      checkManagementRevision(current.revision, request.expectedRevision);
      const changed = current.description !== request.changes.description;
      if (changed && current.revision === 0)
        await client.query(
          `INSERT INTO v2_authoring.graphic_resource_metadata(workspace_id,draft_id,description)
           VALUES($1,$2,$3)`,
          [scope.workspaceId, id, request.changes.description],
        );
      else if (changed)
        await client.query(
          `UPDATE v2_authoring.graphic_resource_metadata SET description=$3,
           revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND draft_id=$2`,
          [scope.workspaceId, id, request.changes.description],
        );
      const result = await this.info(client, scope, id);
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
         VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, fingerprint, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,
         before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ...identity,
          id,
          current.revision || null,
          result.revision,
          changed ? ["graphic.resource.description"] : [],
        ],
      );
      return result;
    });
  }

  operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      const prior = await client.query<{
        result: GraphicResourceInfo;
        target_id: string;
      }>(
        `SELECT o.result,a.target_id FROM v2_authoring.operations o
         JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        [scope.workspaceId, scope.actorId, graphicResourceMetadataAction, key],
      );
      if (!prior.rows[0]) return { status: "unknown" as const };
      await this.accessible(client, scope, prior.rows[0].target_id);
      return {
        status: "committed" as const,
        action: graphicResourceMetadataAction,
        key,
        result: prior.rows[0].result,
      };
    });
  }
}

export function registerGraphicResourceMetadataRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new GraphicResourceMetadataStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/drafts/:draftId/resource-info";
  const params = z.strictObject({
    workspaceId: resourceId,
    draftId: resourceId,
  });
  app.get(base, (request) => {
    const { workspaceId, draftId } = params.parse(request.params);
    return store.get({ workspaceId, actorId: request.actorId }, draftId);
  });
  app.put(base, (request) => {
    const { workspaceId, draftId } = params.parse(request.params);
    return store.put(
      { workspaceId, actorId: request.actorId },
      draftId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
