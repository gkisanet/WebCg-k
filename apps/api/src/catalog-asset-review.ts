import { createHash } from "node:crypto";
import {
  type CatalogAssetDisclosure,
  type CatalogRecord,
  canonicalJson,
  catalogAssetReviewSchema,
  htmlRequiredImages,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import type { AssetFiles } from "./asset-files";
import { ApiError } from "./errors";
import { validateHtmlFonts, validateHtmlImages } from "./html-assets";
import type { WorkspaceScope } from "./workspaces";

/** Read only trusted immutable output files. Private originals are never projected. */
export async function reviewCatalogAssets(
  client: PoolClient,
  scope: WorkspaceScope,
  source: CatalogRecord,
  purpose: "publication" | "share",
  files?: AssetFiles,
) {
  const doc = source.value.kind === "html" ? source.value.document : undefined;
  const images = htmlRequiredImages(doc ?? { values: {} });
  if (images.length && !files) throw new ApiError(503, "asset_unavailable");
  const records = [
    ...(await validateHtmlFonts(
      client,
      scope,
      doc?.fonts ?? [],
      files,
      "private",
    )),
    ...(await validateHtmlImages(client, scope, images, "private", { files })),
  ];
  const unique = new Map(
    records.map((a) => [canonicalJson([a.id, a.revision]), a]),
  );
  const assets = [...unique.values()]
    .sort((a, b) => a.id.localeCompare(b.id) || a.revision - b.revision)
    .map((a) => ({
      id: a.id,
      revision: a.revision,
      kind: a.kind,
      name: a.metadata?.title ?? a.name,
      sha256: a.sha256,
      byteLength: a.byteLength,
      workspaceUsable: a.access.workspaceUsable,
      ...(a.kind === "font" ? { license: a.license } : {}),
    }));
  const candidateDigest = createHash("sha256")
    .update(
      canonicalJson({
        workspaceId: scope.workspaceId,
        source,
        purpose,
        assets,
      }),
    )
    .digest("hex");
  return catalogAssetReviewSchema.parse({
    workspaceId: scope.workspaceId,
    sourceId: source.id,
    sourceRevision: source.revision,
    title: source.value.title,
    purpose,
    candidateDigest,
    assets,
  });
}

export function checkCatalogAssetDisclosure(
  review: Awaited<ReturnType<typeof reviewCatalogAssets>>,
  disclosure: CatalogAssetDisclosure | undefined,
) {
  if (!disclosure && review.assets.some((a) => !a.workspaceUsable))
    throw new ApiError(
      409,
      review.purpose === "publication"
        ? "publication_confirmation_required"
        : "share_confirmation_required",
    );
  if (disclosure && disclosure.candidateDigest !== review.candidateDigest)
    throw new ApiError(
      409,
      review.purpose === "publication"
        ? "publication_candidate_changed"
        : "share_candidate_changed",
    );
}

export async function grantCatalogAssets(
  client: PoolClient,
  scope: WorkspaceScope,
  review: Awaited<ReturnType<typeof reviewCatalogAssets>>,
  target:
    | { kind: "publication"; id: string; revision: number }
    | { kind: "snapshot"; id: string },
) {
  for (const asset of review.assets) {
    if (target.kind === "publication")
      await client.query(
        "INSERT INTO v2_authoring.html_publication_assets(workspace_id,publication_id,publication_revision,asset_id,asset_revision,sha256) VALUES($1,$2,$3,$4,$5,$6)",
        [
          scope.workspaceId,
          target.id,
          target.revision,
          asset.id,
          asset.revision,
          asset.sha256,
        ],
      );
    else
      await client.query(
        "INSERT INTO v2_authoring.catalog_snapshot_assets(workspace_id,snapshot_id,asset_id,asset_revision,sha256) VALUES($1,$2,$3,$4,$5)",
        [scope.workspaceId, target.id, asset.id, asset.revision, asset.sha256],
      );
  }
}
