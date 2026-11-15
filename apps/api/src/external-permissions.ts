import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { StoredAsset } from "./assets";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";

export const externalPermissionRequest = z
  .strictObject({
    workspaceId: resourceId,
    assetId: resourceId,
    assetRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedPermissionRevision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    allowPreview: z.boolean(),
    allowTransfer: z.boolean(),
    allowReshare: z.boolean(),
    basis: z.string().trim().min(1).max(2000),
    approvedBy: resourceId,
  })
  .refine(
    (v) =>
      (!v.allowTransfer || v.allowPreview) &&
      (!v.allowReshare || v.allowTransfer),
  );

export interface ExternalPermission {
  revision: number;
  sha256: string;
  allowPreview: boolean;
  allowTransfer: boolean;
  allowReshare: boolean;
}

/** Lock the asset row before calling: administration and sharing use that same lock. */
export async function readExternalPermission(
  client: PoolClient,
  workspaceId: string,
  assetId: string,
  revision: number,
) {
  const result = await client.query<ExternalPermission>(
    `SELECT revision::float8, sha256, allow_preview AS "allowPreview",
      allow_transfer AS "allowTransfer", allow_reshare AS "allowReshare"
     FROM v2_authoring.asset_external_permissions
     WHERE workspace_id = $1 AND asset_id = $2 AND asset_revision = $3
     ORDER BY revision DESC LIMIT 1`,
    [workspaceId, assetId, revision],
  );
  return result.rows[0] ?? null;
}

/** Trusted operator entry point only. Never registered as an authoring HTTP route. */
export function recordExternalPermission(pool: Pool, value: unknown) {
  const request = externalPermissionRequest.parse(value);
  return transaction(pool, async (client) => {
    const identity = [
      request.workspaceId,
      request.assetId,
      request.assetRevision,
    ];
    const asset = await client.query<{ document: StoredAsset }>(
      `SELECT document FROM v2_authoring.assets
       WHERE workspace_id = $1 AND id = $2 AND revision = $3 FOR UPDATE`,
      identity,
    );
    if (!asset.rows[0]) throw new ApiError(404, "not_found");
    if (asset.rows[0].document.sha256 !== request.sha256)
      throw new ApiError(422, "share_blocked");
    const prior = await readExternalPermission(
      client,
      request.workspaceId,
      request.assetId,
      request.assetRevision,
    );
    if ((prior?.revision ?? 0) !== request.expectedPermissionRevision)
      throw new ApiError(409, "revision_conflict", prior?.revision ?? 0);
    const revision = request.expectedPermissionRevision + 1;
    await client.query(
      `INSERT INTO v2_authoring.asset_external_permissions
       (workspace_id, asset_id, asset_revision, revision, sha256, allow_preview, allow_transfer, allow_reshare, basis, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        ...identity,
        revision,
        request.sha256,
        request.allowPreview,
        request.allowTransfer,
        request.allowReshare,
        request.basis,
        request.approvedBy,
      ],
    );
    return { revision };
  });
}

export async function graphicOrigin(
  client: PoolClient,
  workspaceId: string,
  graphicId: string,
) {
  const result = await client.query<{
    allow_reshare: boolean;
    permission_snapshot: unknown;
  }>(
    `SELECT allow_reshare, permission_snapshot FROM v2_authoring.graphic_origins
     WHERE workspace_id = $1 AND graphic_id = $2`,
    [workspaceId, graphicId],
  );
  return result.rows[0] ?? null;
}

export async function assertAssetReshare(
  client: PoolClient,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const origin = await client.query<{ allow_reshare: boolean }>(
    `SELECT allow_reshare FROM v2_authoring.asset_origins
     WHERE workspace_id = $1 AND asset_id = $2 AND asset_revision = $3
     UNION ALL SELECT allow_reshare FROM v2_authoring.global_resource_origins
     WHERE workspace_id=$1 AND resource_id=$2 AND kind IN ('image','font')`,
    [workspaceId, id, revision],
  );
  if (origin.rows.some((row) => row.allow_reshare === false))
    throw new ApiError(422, "share_blocked");
}
