import { createHash } from "node:crypto";
import {
  canonicalJson,
  graphicPublicationSchema,
  gridGuideSchema,
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { resourceId } from "./config";
import { McpFailure } from "./errors";

const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const page = {
  after: resourceId.optional(),
  limit: z.number().int().min(1).max(50).default(12),
};
const scope = { workspaceId: resourceId };
const kind = z.enum(["native", "html"]);
export const contextInput = z.strictObject({ after: resourceId.optional() });
export const gridsInput = z.strictObject({ ...scope, ...page });
export const gridInput = z.strictObject({
  ...scope,
  gridId: resourceId,
  expectedRevision: revision.optional(),
  selectedIds: z.array(resourceId).min(1).max(4096).optional(),
  mode: z.enum(["combined", "separate"]).default("combined"),
});
export const graphicsInput = z.strictObject({
  ...scope,
  ...page,
  kind,
  q: z.string().max(160).optional(),
  programId: resourceId.optional(),
});
export const contractInput = z.strictObject({
  ...scope,
  kind,
  id: resourceId,
  revision,
});
const gridSummary = z.object({
  id: resourceId,
  workspaceId: resourceId,
  revision,
  title: z.string(),
  kind: z.literal("grid"),
  width: z.number(),
  height: z.number(),
  updatedAt: z.string(),
});
const nativeSummary = z.object({
  graphicId: resourceId,
  revision,
  metadata: graphicPublicationSchema.shape.metadata,
  width: z.number(),
  height: z.number(),
  fieldCount: z.number(),
  createdAt: z.string(),
});
const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item).max(50), nextCursor: resourceId.nullable() });

export async function listGrids(
  api: WebCgApi,
  input: z.infer<typeof gridsInput>,
  signal?: AbortSignal,
) {
  const { workspaceId, ...query } = input;
  const result = pageOf(gridSummary).parse(
    await api.get(workspaceId, ["catalog", "grid"], query, signal),
  );
  if (result.items.some((item) => item.workspaceId !== workspaceId))
    throw new McpFailure("invalid_response");
  return result;
}

export async function gridContext(
  api: WebCgApi,
  input: z.infer<typeof gridInput>,
  signal?: AbortSignal,
) {
  const record = z
    .object({
      id: resourceId,
      workspaceId: resourceId,
      revision,
      value: gridGuideSchema,
    })
    .parse(
      await api.get(
        input.workspaceId,
        ["catalog", "grid", input.gridId],
        {},
        signal,
      ),
    );
  if (record.id !== input.gridId || record.workspaceId !== input.workspaceId)
    throw new McpFailure("invalid_response");
  if (
    input.expectedRevision !== undefined &&
    input.expectedRevision !== record.revision
  )
    throw new McpFailure("revision_conflict");
  const value = record.value;
  // Legacy guides use the same stable row/column IDs and geometry as Studio workbenchGrid.
  const cells =
    value.document?.root.cells ??
    Array.from({ length: value.columns * value.rows }, (_, index) => {
      const column = index % value.columns,
        row = Math.floor(index / value.columns);
      const x = column / value.columns,
        y = row / value.rows;
      return {
        id: `row-${row + 1}-column-${column + 1}`,
        name: `${row + 1}행 ${column + 1}열`,
        kind: "area" as const,
        x,
        y,
        width: (column + 1) / value.columns - x,
        height: (row + 1) / value.rows - y,
      };
    });
  const selectedIds = input.selectedIds ?? cells.map((cell) => cell.id);
  const known = new Set(cells.map((cell) => cell.id));
  if (
    new Set(selectedIds).size !== selectedIds.length ||
    selectedIds.some((id) => !known.has(id))
  )
    throw new McpFailure("invalid_selection");
  const geometry = {
    width: value.document?.width ?? value.width,
    height: value.document?.height ?? value.height,
    safePercent: value.document?.safe ?? value.safePercent,
    cells,
  };
  const grid = {
    width: geometry.width,
    height: geometry.height,
    root: { kind: "layout" as const, cells },
    safe: geometry.safePercent,
    showSafe: value.document?.showSafe ?? true,
    guide: value.document?.guide ?? 0,
    reference: null,
  };
  return {
    workspaceId: record.workspaceId,
    gridId: record.id,
    revision: record.revision,
    title: value.title,
    snapshotHash: createHash("sha256")
      .update(canonicalJson(geometry))
      .digest("hex"),
    width: geometry.width,
    height: geometry.height,
    safePercent: geometry.safePercent,
    coordinateSystem: "normalized_0_1",
    selectedIds,
    mode: input.mode,
    cells: cells.filter((cell) => selectedIds.includes(cell.id)),
    layout: {
      sourceId: record.id,
      sourceTitle: value.title,
      sourceSignature: JSON.stringify(grid),
      sourceDraft: false,
      grid,
      selectedIds,
      mode: input.mode,
    },
  };
}

export async function listGraphics(
  api: WebCgApi,
  input: z.infer<typeof graphicsInput>,
  signal?: AbortSignal,
) {
  const { workspaceId, kind, ...query } = input;
  const raw = await api.get(
    workspaceId,
    [kind === "html" ? "html-publications" : "publications"],
    query,
    signal,
  );
  if (kind === "html") {
    const result = pageOf(htmlPublicationSummarySchema).parse(raw);
    if (result.items.some((item) => item.workspaceId !== workspaceId))
      throw new McpFailure("invalid_response");
    return { kind, ...result };
  }
  return { kind, ...pageOf(nativeSummary).parse(raw) };
}

export async function graphicContract(
  api: WebCgApi,
  input: z.infer<typeof contractInput>,
  signal?: AbortSignal,
) {
  const raw = await api.get(
    input.workspaceId,
    [
      input.kind === "html" ? "html-publications" : "publications",
      input.id,
      "revisions",
      String(input.revision),
    ],
    {},
    signal,
  );
  if (input.kind === "html") {
    const publication = htmlPublicationSchema.parse(raw);
    if (
      publication.workspaceId !== input.workspaceId ||
      publication.id !== input.id ||
      publication.revision !== input.revision
    )
      throw new McpFailure("invalid_response");
    const { document } = publication;
    return {
      ...input,
      title: publication.title,
      width: document.layout.grid.width,
      height: document.layout.grid.height,
      fields: document.fields,
      defaults: document.values,
      steps: document.steps,
      assets: {
        fonts: (document.fonts ?? []).map(({ font }) => ({
          id: font.id,
          revision: font.revision,
        })),
        images: document.fields
          .filter((field) => field.type === "image")
          .map((field) => ({
            fieldKey: field.key,
            value: document.values[field.key] ?? null,
          })),
      },
      layout: {
        sourceId: document.layout.sourceId,
        selectedIds: document.layout.selectedIds,
        mode: document.layout.mode,
      },
    };
  }
  const publication = graphicPublicationSchema.parse(raw);
  const { definition } = publication;
  if (
    publication.workspaceId !== input.workspaceId ||
    definition.id !== input.id ||
    definition.revision !== input.revision
  )
    throw new McpFailure("invalid_response");
  return {
    ...input,
    title: publication.metadata.title,
    width: definition.base.width,
    height: definition.base.height,
    fields: definition.base.fields,
    form: publication.form,
    defaults: Object.fromEntries(
      definition.base.fields
        .filter((field) => field.default !== undefined)
        .map((field) => [field.id, field.default]),
    ),
    steps: (definition.editorSource?.document.motion?.steps ?? []).map(
      ({ id, name }) => ({ id, label: name }),
    ),
    exposedProperties: definition.exposedProperties,
    editorExposedProperties: definition.editorExposedProperties ?? [],
    assets: {
      images: definition.base.assets.map(({ id, revision }) => ({
        id,
        revision,
      })),
      fonts: definition.base.fonts.map(({ id, revision }) => ({
        id,
        revision,
      })),
      families: definition.base.assetFamilies,
    },
  };
}
