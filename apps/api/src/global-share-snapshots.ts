import { randomUUID } from "node:crypto";
import {
  catalogResourceSchema,
  type GlobalResourceKind,
  type GraphicPublication,
  type ResourceSource,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import type { AssetFiles } from "./asset-files";
import { checkedAssetBytes, checkedStoredAsset } from "./asset-integrity";
import type { StoredAsset } from "./assets";
import { checkedNativePublication } from "./authoring-integrity";
import { reviewCatalogAssets } from "./catalog-asset-review";
import { ApiError } from "./errors";
import {
  assertAssetReshare,
  graphicOrigin,
  readExternalPermission,
} from "./external-permissions";
import { publicationAssets } from "./publication-assets";
import { findAccessibleAsset } from "./resource-access";
import { assertResourceActive } from "./resource-lifecycle-state";
import { snapshotResourceSource } from "./resource-provenance";
import type { WorkspaceScope } from "./workspaces";

export type ReleaseSource = {
  kind: GlobalResourceKind;
  id: string;
  revision: number;
  title: string;
  description: string;
  payload: unknown;
  attribution: ResourceSource | null;
  assets: StoredAsset[];
};
export type ShareState = {
  id: string | null;
  revision: number;
  active: boolean;
  allowFork: boolean;
  allowReshare: boolean;
};

/** Only the published render scene crosses workspaces. Private editor history and raw originals do not. */
export function publicationPayload(publication: GraphicPublication) {
  return {
    scene: publication.definition.base,
    form: publication.form.map((row) => ({ ...row, semanticId: null })),
    elementMetadata: publication.elementMetadata,
    exposedProperties: publication.definition.exposedProperties,
  };
}
export async function assertGlobalReshare(
  client: PoolClient,
  workspaceId: string,
  kind: string,
  id: string,
) {
  const row = await client.query<{ allow_reshare: boolean }>(
    "SELECT allow_reshare FROM v2_authoring.global_resource_origins WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3",
    [workspaceId, kind, id],
  );
  if (row.rows[0]?.allow_reshare === false)
    throw new ApiError(422, "share_blocked");
}
export async function releaseSource(
  client: PoolClient,
  scope: WorkspaceScope,
  kind: GlobalResourceKind,
  id: string,
  revision: number,
  files?: AssetFiles,
): Promise<ReleaseSource> {
  let title: string,
    description = "",
    payload: unknown,
    attribution: ResourceSource | null = null;
  let dependencies: { id: string; revision: number }[] = [];
  if (kind === "graphic") {
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
      [scope.workspaceId, id, revision],
    );
    if (!row.rows[0]) throw new ApiError(404, "not_found");
    const publication = checkedNativePublication(
      row.rows[0].document,
      scope.workspaceId,
      id,
      revision,
    );
    if (
      (await graphicOrigin(client, scope.workspaceId, id))?.allow_reshare ===
      false
    )
      throw new ApiError(422, "share_blocked");
    await assertGlobalReshare(
      client,
      scope.workspaceId,
      "graphic",
      publication.sourceDraft.id,
    );
    title = publication.metadata.title;
    payload = publicationPayload(publication);
    dependencies = await publicationAssets(client, scope, publication, files);
    attribution = await snapshotResourceSource(client, {
      workspaceId: scope.workspaceId,
      kind,
      id: publication.sourceDraft.id,
      revision,
      title,
      description,
    });
  } else if (kind === "grid" || kind === "html") {
    const row = await client.query<{ document: unknown; revision: string }>(
      "SELECT document,revision FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id=$2 AND kind=$3 AND (access_scope='workspace' OR owner_actor_id=$4) FOR SHARE",
      [scope.workspaceId, id, kind, scope.actorId],
    );
    if (!row.rows[0]) throw new ApiError(404, "not_found");
    await assertResourceActive(client, scope.workspaceId, kind, id);
    if (Number(row.rows[0].revision) !== revision)
      throw new ApiError(
        409,
        "revision_conflict",
        Number(row.rows[0].revision),
      );
    await assertGlobalReshare(client, scope.workspaceId, kind, id);
    const value = catalogResourceSchema.parse(row.rows[0].document);
    title = value.title;
    description = value.description;
    const review = await reviewCatalogAssets(
      client,
      scope,
      {
        workspaceId: scope.workspaceId,
        id,
        revision,
        value,
        access: { scope: "private", ownerActorId: scope.actorId },
        updatedAt: new Date(0).toISOString(),
      },
      "share",
      files,
    );
    dependencies = review.assets;
    const clean = structuredClone(value);
    clean.programId = null;
    if (clean.kind === "html" && clean.document) {
      clean.document.layout.sourceId = null;
      clean.document.layout.sourceTitle = "";
      clean.document.layout.sourceSignature = "";
      clean.document.layout.sourceDraft = false;
    }
    payload = clean;
    attribution = await snapshotResourceSource(client, {
      workspaceId: scope.workspaceId,
      kind,
      id,
      revision,
      title,
      description,
    });
  } else {
    const asset = await findAccessibleAsset(client, scope, id, revision);
    if (
      !asset ||
      asset.kind !== kind ||
      (asset.access.scope !== "workspace" &&
        asset.access.ownerActorId !== scope.actorId)
    )
      throw new ApiError(404, "not_found");
    await assertResourceActive(client, scope.workspaceId, kind, id);
    await assertGlobalReshare(client, scope.workspaceId, kind, id);
    title = asset.metadata?.title ?? asset.name;
    description = asset.metadata?.description ?? "";
    dependencies = [asset];
    payload = { kind };
    if (kind === "image")
      attribution = await snapshotResourceSource(client, {
        workspaceId: scope.workspaceId,
        kind,
        id,
        revision,
        title,
        description,
      });
  }
  const assets: StoredAsset[] = [];
  for (const ref of [...dependencies].sort((a, b) =>
    a.id.localeCompare(b.id),
  )) {
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE",
      [scope.workspaceId, ref.id, ref.revision],
    );
    if (!row.rows[0]) throw new ApiError(422, "share_blocked");
    const asset = checkedStoredAsset(row.rows[0].document, scope.workspaceId);
    await assertAssetReshare(
      client,
      scope.workspaceId,
      asset.id,
      asset.revision,
    );
    if (!files) throw new ApiError(503, "asset_unavailable");
    await checkedAssetBytes(files, asset);
    if (asset.kind === "image") {
      delete asset.original;
      delete asset.vector;
      delete asset.derivedFrom;
    }
    if (asset.kind === "font") delete asset.registeredKey;
    assets.push(asset);
  }
  return {
    kind,
    id,
    revision,
    title,
    description,
    payload,
    attribution,
    assets,
  };
}
export async function assetPermissions(
  client: PoolClient,
  scope: WorkspaceScope,
  source: ReleaseSource,
  settings: Pick<ShareState, "allowFork" | "allowReshare">,
) {
  const assets = [];
  for (const asset of source.assets) {
    await client.query(
      "SELECT 1 FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE",
      [scope.workspaceId, asset.id, asset.revision],
    );
    const permission = await readExternalPermission(
      client,
      scope.workspaceId,
      asset.id,
      asset.revision,
    );
    const allowed =
      !!permission &&
      permission.sha256 === asset.sha256 &&
      permission.allowPreview &&
      (!settings.allowFork || permission.allowTransfer) &&
      (!settings.allowReshare || permission.allowReshare);
    assets.push({
      id: asset.id,
      revision: asset.revision,
      name: asset.name,
      sha256: asset.sha256,
      byteLength: asset.byteLength,
      permissionRevision: permission?.revision ?? 0,
      allowed,
    });
  }
  return assets;
}
/** Caller holds the source share lock and has verified current permissions and bytes. */
export async function retainGlobalRelease(
  client: PoolClient,
  scope: WorkspaceScope,
  source: ReleaseSource,
  state: ShareState,
) {
  if (!state.id) throw Error("global_share_identity");
  await client.query(
    `INSERT INTO v2_authoring.global_resource_shares
    (id,source_workspace_id,kind,source_id,source_revision,revision,active,allow_fork,allow_reshare,title,description,creator_label,payload,attribution)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb)
    ON CONFLICT(id) DO UPDATE SET revision=EXCLUDED.revision,active=EXCLUDED.active,allow_fork=EXCLUDED.allow_fork,allow_reshare=EXCLUDED.allow_reshare,updated_at=now()`,
    [
      state.id,
      scope.workspaceId,
      source.kind,
      source.id,
      source.revision,
      state.revision,
      state.active,
      state.allowFork,
      state.allowReshare,
      source.title,
      source.description,
      source.attribution?.creator?.label ?? null,
      JSON.stringify(source.payload),
      JSON.stringify(source.attribution),
    ],
  );
  for (const asset of source.assets) {
    // Serialize with content GC even if a source catalog is later purged.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      JSON.stringify(["asset-content", asset.sha256]),
    ]);
    await client.query(
      `INSERT INTO v2_authoring.global_resource_files(share_id,asset_key,source_asset_id,source_asset_revision,sha256,document)
      VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(share_id,source_asset_id,source_asset_revision) DO NOTHING`,
      [
        state.id,
        randomUUID(),
        asset.id,
        asset.revision,
        asset.sha256,
        JSON.stringify(asset),
      ],
    );
  }
}
