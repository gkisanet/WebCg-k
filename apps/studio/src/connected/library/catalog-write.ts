import {
  type CatalogRecord,
  canonicalJson,
  catalogResourceSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import type { GraphicWriteCommand } from "../../services/graphic-write";

export function validateCatalogRecord(
  api: Pick<GraphicApi, "workspace" | "owner" | "validAccess">,
  raw: CatalogRecord,
  kind: "grid" | "html",
  id?: string,
): CatalogRecord {
  const value = catalogResourceSchema.parse(raw.value);
  if (
    raw.workspaceId !== api.workspace ||
    (id !== undefined && raw.id !== id) ||
    value.kind !== kind ||
    !api.validAccess(raw.access) ||
    (raw.access.scope === "private" && raw.access.ownerActorId !== api.owner) ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 1
  )
    throw new Error("invalid_response");
  return { ...raw, value };
}

/** A receipt belongs to the submitted version, never a newer local edit. */
export function validateCatalogSave(
  api: Pick<GraphicApi, "workspace" | "owner" | "validAccess">,
  kind: "grid" | "html",
  id: string,
  raw: CatalogRecord,
  command: Readonly<GraphicWriteCommand>,
) {
  const result = validateCatalogRecord(api, raw, kind, id);
  const body = command.body as { expectedRevision?: unknown; value?: unknown };
  if (
    command.action !== "catalog.save" ||
    command.path !== `/catalog/${kind}/${encodeURIComponent(id)}` ||
    typeof body.expectedRevision !== "number" ||
    !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 1 ||
    result.revision !== body.expectedRevision + 1 ||
    canonicalJson(result.value) !==
      canonicalJson(catalogResourceSchema.parse(body.value)) ||
    result.sharedFrom
  )
    throw new Error("invalid_catalog_save_receipt");
  return result;
}
