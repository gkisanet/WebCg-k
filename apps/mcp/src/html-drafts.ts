import {
  canonicalJson,
  htmlDocumentSchema,
  htmlPluginSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { resourceId } from "./config";
import { McpFailure } from "./errors";
import { gridContext } from "./tools";

const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const operationKey = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const htmlDraftInput = z.strictObject({
  workspaceId: resourceId,
  id: resourceId,
});
export const operationInput = z.strictObject({
  workspaceId: resourceId,
  action: z.enum(["catalog.create", "catalog.save"]),
  operationKey,
});
export const saveHtmlInput = z.strictObject({
  workspaceId: resourceId,
  id: resourceId,
  action: z.enum(["create", "update"]),
  operationKey,
  expectedRevision: revision.optional(),
  scope: z.enum(["private", "workspace"]).optional(),
  sourceGridRevision: revision.optional(),
  title: htmlPluginSchema.shape.title,
  description: htmlPluginSchema.shape.description,
  programId: resourceId.nullable(),
  document: htmlDocumentSchema,
});
const recordSchema = z.object({
  id: resourceId,
  workspaceId: resourceId,
  revision,
  access: z.object({
    scope: z.enum(["private", "workspace"]),
    ownerActorId: resourceId.nullable(),
  }),
  value: htmlPluginSchema,
  updatedAt: z.string(),
  sharedFrom: z.object({ id: resourceId, revision }).optional(),
});
type RecordValue = z.infer<typeof recordSchema>;
function record(raw: unknown, workspaceId: string, id?: string) {
  const result = recordSchema.parse(raw);
  if (
    result.workspaceId !== workspaceId ||
    (id !== undefined && result.id !== id)
  )
    throw new McpFailure("invalid_response");
  return result;
}
function draft(result: RecordValue) {
  return {
    workspaceId: result.workspaceId,
    id: result.id,
    revision: result.revision,
    scope: result.access.scope,
    title: result.value.title,
    description: result.value.description,
    programId: result.value.programId ?? null,
    document: result.value.document ?? null,
    legacyHtml: result.value.document ? undefined : result.value.html,
    sharedFrom: result.sharedFrom,
    validation: "query_separately",
  };
}
export async function getHtmlDraft(
  api: WebCgApi,
  input: z.infer<typeof htmlDraftInput>,
  signal?: AbortSignal,
) {
  return draft(
    record(
      await api.get(
        input.workspaceId,
        ["catalog", "html", input.id],
        {},
        signal,
      ),
      input.workspaceId,
      input.id,
    ),
  );
}
async function receipt(
  api: WebCgApi,
  input: z.infer<typeof operationInput>,
  signal?: AbortSignal,
) {
  const value = z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("unknown") }),
      z.object({
        status: z.literal("committed"),
        action: operationInput.shape.action,
        key: operationKey,
        result: recordSchema,
      }),
    ])
    .parse(
      await api.get(
        input.workspaceId,
        ["operations", input.action, input.operationKey],
        {},
        signal,
      ),
    );
  if (value.status === "committed") {
    if (value.action !== input.action || value.key !== input.operationKey)
      throw new McpFailure("invalid_response");
    record(value.result, input.workspaceId);
  }
  return value;
}
export async function getOperation(
  api: WebCgApi,
  input: z.infer<typeof operationInput>,
  signal?: AbortSignal,
) {
  const result = await receipt(api, input, signal);
  return result.status === "unknown"
    ? {
        status: "unknown",
        action: input.action,
        operationKey: input.operationKey,
        retry: "same_key_id_and_body_only",
      }
    : {
        status: "committed",
        action: result.action,
        operationKey: result.key,
        result: draft(result.result),
      };
}

/** Match the existing Studio/runtime restriction: combined areas form a solid rectangle. */
function validateLayout(document: z.infer<typeof htmlDocumentSchema>) {
  const { layout } = document;
  const selected = layout.grid.root.cells.filter((cell) =>
    layout.selectedIds.includes(cell.id),
  );
  if (layout.mode !== "combined" || selected.length < 2) return;
  const x = Math.min(...selected.map((cell) => cell.x)),
    y = Math.min(...selected.map((cell) => cell.y));
  const right = Math.max(...selected.map((cell) => cell.x + cell.width)),
    bottom = Math.max(...selected.map((cell) => cell.y + cell.height));
  const overlap = (
    a: (typeof selected)[number],
    b: (typeof selected)[number],
  ) =>
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1e-7 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1e-7;
  if (
    selected.some((cell, i) =>
      selected.slice(i + 1).some((other) => overlap(cell, other)),
    ) ||
    Math.abs(
      selected.reduce((sum, cell) => sum + cell.width * cell.height, 0) -
        (right - x) * (bottom - y),
    ) > 1e-7 ||
    layout.grid.root.cells.some(
      (cell) =>
        !layout.selectedIds.includes(cell.id) &&
        overlap(cell, { ...cell, x, y, width: right - x, height: bottom - y }),
    )
  )
    throw new McpFailure("invalid_selection");
}

export async function saveHtmlDraft(
  api: WebCgApi,
  input: z.infer<typeof saveHtmlInput>,
  signal?: AbortSignal,
) {
  const creating = input.action === "create";
  if (
    (creating &&
      (input.scope === undefined || input.expectedRevision !== undefined)) ||
    (!creating &&
      (input.expectedRevision === undefined || input.scope !== undefined))
  )
    throw new McpFailure("invalid_request");
  validateLayout(input.document);
  const value = htmlPluginSchema.parse({
    kind: "html",
    title: input.title,
    description: input.description,
    programId: input.programId,
    width: input.document.layout.grid.width,
    height: input.document.layout.grid.height,
    html: input.document.html,
    document: input.document,
  });
  const body = creating
    ? { id: input.id, scope: input.scope, value }
    : { expectedRevision: input.expectedRevision, value };
  if (Buffer.byteLength(JSON.stringify(body)) > 2 * 1024 * 1024)
    throw new McpFailure("payload_too_large");
  const operation = {
    workspaceId: input.workspaceId,
    action: creating ? ("catalog.create" as const) : ("catalog.save" as const),
    operationKey: input.operationKey,
  };
  // A committed replay must reach the API unchanged: it validates the original request hash.
  // Do not rebase an old operation onto a newly changed grid or draft.
  const prior = await receipt(api, operation, signal);
  if (prior.status === "unknown") {
    const current = creating
      ? undefined
      : record(
          await api.get(
            input.workspaceId,
            ["catalog", "html", input.id],
            {},
            signal,
          ),
          input.workspaceId,
          input.id,
        );
    if (current?.sharedFrom) throw new McpFailure("forbidden");
    if (current && current.revision !== input.expectedRevision)
      throw new McpFailure("revision_conflict", current.revision);
    if (
      current?.value.document &&
      canonicalJson(current.value.document) !== canonicalJson(input.document) &&
      current.value.document.revision === input.document.revision
    )
      throw new McpFailure("document_revision_required");
    const unchangedLayout =
      current?.value.document &&
      canonicalJson(current.value.document.layout) ===
        canonicalJson(input.document.layout);
    if (!unchangedLayout) {
      const { layout } = input.document;
      if (!layout.sourceId || input.sourceGridRevision === undefined)
        throw new McpFailure("source_grid_required");
      const source = await gridContext(
        api,
        {
          workspaceId: input.workspaceId,
          gridId: layout.sourceId,
          expectedRevision: input.sourceGridRevision,
          selectedIds: layout.selectedIds,
          mode: layout.mode,
        },
        signal,
      );
      if (canonicalJson(source.layout) !== canonicalJson(layout))
        throw new McpFailure("grid_snapshot_mismatch");
    }
  }
  const raw = await api.saveHtml(
    input.workspaceId,
    input.id,
    input.action,
    input.operationKey,
    body,
    signal,
  );
  try {
    const saved = record(raw, input.workspaceId, input.id);
    if (
      canonicalJson(saved.value) !== canonicalJson(value) ||
      saved.revision !== (creating ? 1 : (input.expectedRevision ?? 0) + 1) ||
      (creating && saved.access.scope !== input.scope) ||
      saved.sharedFrom
    )
      throw new Error();
    return {
      status: "committed",
      action: operation.action,
      operationKey: input.operationKey,
      id: saved.id,
      workspaceId: saved.workspaceId,
      revision: saved.revision,
      scope: saved.access.scope,
      studioPath: `/html-graphics/${encodeURIComponent(saved.id)}/edit/?workspace=${encodeURIComponent(saved.workspaceId)}`,
      validation: "not_run",
    };
  } catch {
    throw new McpFailure("write_outcome_unknown");
  }
}
