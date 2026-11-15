import {
  type CatalogRecord,
  canonicalJson,
  HTML_OUTPUT_RUNTIME_VERSION,
  HTML_VALIDATION_METHOD,
  type HtmlValidationInput,
  htmlPluginSchema,
  htmlRequiredImages,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { type AssetFiles, sha256 } from "./asset-files";
import { reviewCatalogAssets } from "./catalog-asset-review";
import { ApiError } from "./errors";
import type { WorkspaceScope } from "./workspaces";

export async function htmlValidationCandidate(
  client: PoolClient,
  scope: WorkspaceScope,
  source: CatalogRecord,
  programId: string | null,
  files?: AssetFiles,
  withBytes = false,
) {
  const document = htmlPluginSchema.parse(source.value).document;
  if (!document?.html.trim() || source.sharedFrom)
    throw new ApiError(400, "invalid_request");
  if (Buffer.byteLength(canonicalJson(document)) > 2 * 1024 * 1024)
    throw new ApiError(413, "payload_too_large");
  const review = await reviewCatalogAssets(
    client,
    scope,
    source,
    "publication",
    files,
  );
  const identities = review.assets.map(
    ({ id, revision, sha256, byteLength }) => ({
      id,
      revision,
      sha256,
      byteLength,
    }),
  );
  if (identities.reduce((n, a) => n + a.byteLength, 0) > 32 * 1024 * 1024)
    throw new ApiError(413, "payload_too_large");
  const digest = sha256(
    Buffer.from(
      canonicalJson({
        workspaceId: scope.workspaceId,
        sourceId: source.id,
        sourceRevision: source.revision,
        value: source.value,
        programId,
        identities,
        method: HTML_VALIDATION_METHOD,
        runtime: HTML_OUTPUT_RUNTIME_VERSION,
        testValues: document.values,
      }),
    ),
  );
  const input: HtmlValidationInput = {
    document,
    assets: [],
    method: HTML_VALIDATION_METHOD,
    runtimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
  };
  if (withBytes)
    for (const asset of identities) {
      if (!files) throw new ApiError(503, "asset_unavailable");
      const bytes = await files.read(asset.sha256, asset.byteLength);
      if (bytes.length !== asset.byteLength || sha256(bytes) !== asset.sha256)
        throw new ApiError(503, "asset_unavailable");
      const ref = document.fonts?.find(
        (f) => f.font.id === asset.id && f.font.revision === asset.revision,
      )?.font;
      const image = htmlRequiredImages(document).find(
        (i) => i.asset.id === asset.id && i.asset.revision === asset.revision,
      );
      const mime = (
        await client.query<{ mime: string }>(
          "SELECT document->>'mimeType' AS mime FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3",
          [scope.workspaceId, asset.id, asset.revision],
        )
      ).rows[0]?.mime;
      const url = ref?.url ?? image?.asset.url;
      if (!url || !mime) throw new ApiError(503, "asset_unavailable");
      input.assets.push({
        url,
        mimeType: mime,
        bytes: bytes.toString("base64"),
      });
    }
  return { digest, input };
}

export async function assertHtmlValidation(
  client: PoolClient,
  scope: WorkspaceScope,
  source: CatalogRecord,
  programId: string | null,
  id: string | undefined,
  files?: AssetFiles,
) {
  if (!id) throw new ApiError(409, "html_validation_required");
  const result = await client.query<{
    status: string;
    candidate_digest: string;
    source_id: string;
    source_revision: string;
    method: string;
    runtime_version: number;
  }>(
    "SELECT status,candidate_digest,source_id,source_revision,method,runtime_version FROM v2_authoring.html_validations WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR SHARE",
    [scope.workspaceId, scope.actorId, id],
  );
  const row = result.rows[0];
  if (row?.status !== "passed")
    throw new ApiError(409, "html_validation_required");
  const { digest } = await htmlValidationCandidate(
    client,
    scope,
    source,
    programId,
    files,
  );
  if (
    row.source_id !== source.id ||
    Number(row.source_revision) !== source.revision ||
    row.candidate_digest !== digest ||
    row.method !== HTML_VALIDATION_METHOD ||
    row.runtime_version !== HTML_OUTPUT_RUNTIME_VERSION
  )
    throw new ApiError(409, "html_validation_stale");
}
