import {
  canonicalJson,
  type ImageAssetMetadata,
  imageAssetMetadataPatchSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { sendAssetDownload } from "./asset-download";
import type { AssetFiles } from "./asset-files";
import { AssetService } from "./assets";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  checkManagementRevision,
  ManagementOperations,
} from "./management-operations";
import { validateProgramLinks } from "./program-references";
import { findAccessibleAsset } from "./resource-access";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export const imageMetadataAction = "asset.image.metadata";

export class ImageAssetMetadataStore {
  private readonly writes: ManagementOperations;
  constructor(private readonly pool: Pool) {
    this.writes = new ManagementOperations(pool, ["asset.use", "asset.upload"]);
  }

  async patch(
    scope: WorkspaceScope,
    id: string,
    revision: number,
    key: string,
    value: unknown,
  ) {
    const request = imageAssetMetadataPatchSchema.parse(value);
    // Check current resource access even on receipt replay. A published private output
    // does not authorize editing or explicitly sharing somebody else's original.
    await this.editable(scope, id, revision);
    return this.writes.write(
      { scope, action: imageMetadataAction, key, targetId: id },
      { revision, ...request },
      async (client) => {
        await client.query(
          "SELECT id FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE",
          [scope.workspaceId, id, revision],
        );
        await assertResourceActive(client, scope.workspaceId, "image", id);
        const asset = await findAccessibleAsset(client, scope, id, revision);
        if (
          asset?.kind !== "image" ||
          !asset.metadata ||
          (asset.access.scope !== "workspace" &&
            asset.access.ownerActorId !== scope.actorId)
        )
          throw new ApiError(404, "not_found");
        const locked = await client.query<{ revision: number }>(
          `SELECT revision::float8 FROM v2_authoring.image_asset_metadata
           WHERE workspace_id=$1 AND asset_id=$2 AND asset_revision=$3 FOR UPDATE`,
          [scope.workspaceId, id, revision],
        );
        const currentRevision = locked.rows[0]?.revision;
        if (currentRevision === undefined) throw new ApiError(404, "not_found");
        checkManagementRevision(currentRevision, request.expectedRevision);
        const { changes } = request;
        if (changes.programId)
          await validateProgramLinks(client, scope.workspaceId, [
            changes.programId,
          ]);
        const refreshed = await findAccessibleAsset(
          client,
          scope,
          id,
          revision,
        );
        const before = refreshed?.metadata;
        if (!before) throw new ApiError(404, "not_found");
        if (changes.scope === "private" && before.scope === "workspace")
          throw new ApiError(400, "invalid_request");
        const next = { ...before, ...changes };
        const changed = Object.keys(changes).filter(
          (key) =>
            canonicalJson(before[key as keyof ImageAssetMetadata]) !==
            canonicalJson(next[key as keyof ImageAssetMetadata]),
        );
        if (changes.scope === "workspace" && before.scope !== "workspace") {
          await client.query(
            `INSERT INTO v2_authoring.image_asset_workspace_grants(workspace_id,asset_id,asset_revision,actor_id)
             VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
            [scope.workspaceId, id, revision, scope.actorId],
          );
        }
        if (changed.length)
          await client.query(
            `UPDATE v2_authoring.image_asset_metadata SET revision=revision+1,title=$4,program_id=$5,
           description=$6,updated_at=now() WHERE workspace_id=$1 AND asset_id=$2 AND asset_revision=$3`,
            [
              scope.workspaceId,
              id,
              revision,
              next.title,
              next.programId,
              next.description,
            ],
          );
        const current = await findAccessibleAsset(client, scope, id, revision);
        if (!current) throw new ApiError(404, "not_found");
        return {
          result: current,
          beforeRevision: currentRevision,
          afterRevision: currentRevision + (changed.length ? 1 : 0),
          changedSections: changed.map((field) => `image.metadata.${field}`),
        };
      },
    );
  }

  private editable(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use", "asset.upload"]);
      const asset = await findAccessibleAsset(client, scope, id, revision);
      if (
        asset?.kind !== "image" ||
        !asset.metadata ||
        (asset.access.scope !== "workspace" &&
          asset.access.ownerActorId !== scope.actorId)
      )
        throw new ApiError(404, "not_found");
      return asset;
    });
  }

  async operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use", "asset.upload"]);
      const previous = await client.query<{
        result: { id: string; revision: number };
      }>(
        `SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
        [scope.workspaceId, scope.actorId, imageMetadataAction, key],
      );
      const result = previous.rows[0]?.result;
      if (!result) return { status: "unknown" as const };
      const current = await findAccessibleAsset(
        client,
        scope,
        result.id,
        result.revision,
      );
      if (
        current?.kind !== "image" ||
        !current.metadata ||
        (current.access.scope !== "workspace" &&
          current.access.ownerActorId !== scope.actorId)
      )
        throw new ApiError(404, "not_found");
      return {
        status: "committed" as const,
        action: imageMetadataAction,
        key,
        result: previous.rows[0]?.result,
      };
    });
  }
}

export function registerAssetMetadataRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  const store = new ImageAssetMetadataStore(pool);
  const assets = files ? new AssetService(pool, files) : null;
  const base =
    "/api/v2/workspaces/:workspaceId/assets/:assetId/revisions/:assetRevision";
  const params = z.strictObject({
    workspaceId: resourceId,
    assetId: resourceId,
    assetRevision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  });
  app.patch(`${base}/metadata`, async (request) => {
    const { workspaceId, assetId, assetRevision } = params.parse(
      request.params,
    );
    return store.patch(
      { workspaceId, actorId: request.actorId },
      assetId,
      assetRevision,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.get(`${base}/original`, async (request, reply) => {
    if (!assets) throw new ApiError(503, "asset_unavailable");
    const { workspaceId, assetId, assetRevision } = params.parse(
      request.params,
    );
    return sendAssetDownload(reply, (signal) =>
      assets.download(
        { workspaceId, actorId: request.actorId },
        assetId,
        assetRevision,
        true,
        signal,
      ),
    );
  });
  app.post(`${base}/derivatives`, async (request, reply) => {
    if (!assets) throw new ApiError(503, "asset_unavailable");
    const { workspaceId, assetId, assetRevision } = params.parse(
      request.params,
    );
    return reply
      .code(201)
      .send(
        await assets.prepareDerivative(
          { workspaceId, actorId: request.actorId },
          assetId,
          assetRevision,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  return store;
}
