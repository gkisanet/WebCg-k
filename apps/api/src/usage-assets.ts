import {
  type GraphicPublication,
  type GraphicUsage,
  resolveGraphicInstanceDocument,
  sceneDocumentSchema,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import {
  assertWorkspaceAssetCatalog,
  findAccessibleAsset,
} from "./resource-access";
import { authorize, type WorkspaceScope } from "./workspaces";

/** Resolve only data dependencies; neither the publication nor the item is rewritten. */
export async function validateUsageAssets(
  client: PoolClient,
  scope: WorkspaceScope,
  publication: GraphicPublication,
  usage: GraphicUsage,
  options: { readOnly?: boolean } = {},
) {
  const sources = Object.values(usage.data.values).filter(
    (value) => typeof value !== "string",
  );
  const document = resolveGraphicInstanceDocument(
    publication.definition,
    usage.instance,
  );
  await assertWorkspaceAssetCatalog(
    client,
    scope.workspaceId,
    [...document.assets, ...document.fonts],
    "usage_invalid",
    options,
  );
  if (!sources.length) return;
  let authorized = false;
  for (const source of sources) {
    if (source.type === "family") {
      if (
        !document.assetFamilies.some(
          (family) =>
            family.id === source.family.id &&
            family.revision === source.family.revision,
        )
      )
        throw new ApiError(422, "usage_invalid");
      continue;
    }
    const existing = document.assets.find(
      (asset) => asset.id === source.asset.id,
    );
    if (existing) {
      if (existing.revision !== source.asset.revision)
        throw new ApiError(422, "usage_invalid");
      continue;
    }
    if (!authorized) {
      if (options.readOnly) {
        // Preview authorization shares its READ ONLY/RR snapshot. Successful
        // writes retain the membership lock that orders access withdrawal.
        const member = (
          await client.query<{ capabilities: string[] }>(
            "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
            [scope.workspaceId, scope.actorId],
          )
        ).rows[0];
        if (
          !Array.isArray(member?.capabilities) ||
          !member.capabilities.includes("asset.use")
        )
          throw new ApiError(403, "forbidden");
      } else await authorize(client, scope, ["asset.use"]);
      authorized = true;
    }
    const stored = await findAccessibleAsset(
      client,
      scope,
      source.asset.id,
      source.asset.revision,
      "workspace",
      options,
    );
    if (stored?.kind !== "image") throw new ApiError(422, "usage_invalid");
    document.assets.push(stored.descriptor);
  }
  // Keep partial authoring data legal, while enforcing the derived scene's catalog bounds.
  try {
    sceneDocumentSchema.parse(document);
  } catch {
    throw new ApiError(422, "usage_invalid");
  }
}
