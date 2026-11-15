import {
  canonicalJson,
  type HtmlFontBinding,
  type HtmlImageValue,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { type AssetFiles, sha256 } from "./asset-files";
import { ApiError } from "./errors";
import { type AssetRecord, findAccessibleAsset } from "./resource-access";
import { authorize, type WorkspaceScope } from "./workspaces";

/** Metadata-only preflight. Callers preparing output must verify the immutable bytes
 * after all descriptors and the aggregate byte budget have been accepted. */
export async function readHtmlFonts(
  client: PoolClient,
  scope: WorkspaceScope,
  bindings: readonly HtmlFontBinding[],
  audience: "private" | "workspace",
) {
  const records: AssetRecord[] = [];
  if (bindings.length) await authorize(client, scope, ["asset.use"]);
  for (const binding of [...bindings].sort((a, b) =>
    a.font.id.localeCompare(b.font.id),
  )) {
    const asset = await findAccessibleAsset(
      client,
      scope,
      binding.font.id,
      binding.font.revision,
      audience === "workspace" ? "workspace" : "personal",
    );
    if (
      asset?.kind !== "font" ||
      canonicalJson(asset.descriptor) !== canonicalJson(binding.font) ||
      asset.sha256 !== binding.sha256 ||
      asset.byteLength !== binding.byteLength
    )
      throw new ApiError(422, "publication_blocked");
    records.push(asset);
  }
  return records;
}

/** Only trusted immutable files are retained; no caller URL is fetched on the server. */
export async function validateHtmlFonts(
  client: PoolClient,
  scope: WorkspaceScope,
  bindings: readonly HtmlFontBinding[],
  files: AssetFiles | undefined,
  audience: "private" | "workspace",
) {
  const records = await readHtmlFonts(client, scope, bindings, audience);
  for (const asset of records) {
    if (!files) throw new ApiError(503, "asset_unavailable");
    const bytes = await files.read(asset.sha256, asset.byteLength).catch(() => {
      throw new ApiError(503, "asset_unavailable");
    });
    if (bytes.length !== asset.byteLength || sha256(bytes) !== asset.sha256)
      throw new ApiError(422, "publication_blocked");
  }
  return records;
}

/** Editorial/project saves check identity/access; output/catalog additionally check bytes. */
export async function validateHtmlImages(
  client: PoolClient,
  scope: WorkspaceScope,
  images: readonly HtmlImageValue[],
  audience: "private" | "workspace",
  options: { readOnly?: boolean; files?: AssetFiles } = {},
) {
  const records: AssetRecord[] = [];
  if (!images.length) return records;
  if (options.readOnly) {
    const member = (
      await client.query<{ capabilities: string[] }>(
        "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0];
    if (!member?.capabilities?.includes("asset.use"))
      throw new ApiError(403, "forbidden");
  } else await authorize(client, scope, ["asset.use"]);
  for (const image of [...images].sort((a, b) =>
    a.asset.id.localeCompare(b.asset.id),
  )) {
    const asset = await findAccessibleAsset(
      client,
      scope,
      image.asset.id,
      image.asset.revision,
      audience === "workspace" ? "workspace" : "personal",
      options,
    );
    if (
      asset?.kind !== "image" ||
      canonicalJson(asset.descriptor) !== canonicalJson(image.asset) ||
      asset.sha256 !== image.sha256 ||
      asset.byteLength !== image.byteLength ||
      asset.width !== image.width ||
      asset.height !== image.height
    )
      throw new ApiError(422, "usage_invalid");
    if (options.files) {
      const bytes = await options.files
        .read(asset.sha256, asset.byteLength)
        .catch(() => {
          throw new ApiError(503, "asset_unavailable");
        });
      if (bytes.length !== image.byteLength || sha256(bytes) !== image.sha256)
        throw new ApiError(422, "usage_invalid");
    }
    records.push(asset);
  }
  return records;
}
