import { type CatalogRecord, gridGuideSchema } from "@webcg/contracts";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import type { GridDocument } from "../../features/grid/grid-model";
import type {
  ResourceAccess,
  ResourceScope,
  StoredAsset,
} from "../../services/api";

export type WorkbenchResourceContext = {
  workspaceId: string;
  ownerId: string;
};
export type WorkbenchImageAsset = {
  name: string;
  source: string;
  mimeType?: string;
};
export type WorkbenchGrid = { id: string; title: string; grid: GridDocument };

function accessible(
  access: ResourceAccess,
  context: WorkbenchResourceContext,
  workspaceUsable = false,
) {
  return (
    !!access &&
    (access.scope === "workspace" ||
      (access.scope === "private" &&
        typeof access.ownerActorId === "string" &&
        (access.ownerActorId === context.ownerId || workspaceUsable))) &&
    (access.ownerActorId === null || typeof access.ownerActorId === "string")
  );
}

/** Matches the existing image picker: a team draft accepts workspace-usable
 * outputs; a personal draft can also use its actor's own private originals.
 * programId is classification metadata, never an invented permission boundary. */
export function workbenchImageAsset(
  value: StoredAsset,
  context: WorkbenchResourceContext & { scope: ResourceScope; origin: string },
): WorkbenchImageAsset {
  if (
    value.workspaceId !== context.workspaceId ||
    value.kind !== "image" ||
    typeof value.access?.workspaceUsable !== "boolean" ||
    !accessible(value.access, context, value.access.workspaceUsable) ||
    (context.scope === "workspace" && !value.access.workspaceUsable) ||
    !Number.isSafeInteger(value.width) ||
    !Number.isSafeInteger(value.height) ||
    value.width < 1 ||
    value.height < 1 ||
    typeof value.name !== "string"
  )
    throw new Error("invalid_workbench_image");
  const target = graphicImageAssetPath(
    value.descriptor.url,
    `/api/v2/workspaces/${encodeURIComponent(context.workspaceId)}`,
    context.origin,
  );
  if (
    target.id !== value.id ||
    target.revision !== value.revision ||
    value.descriptor.id !== value.id ||
    value.descriptor.revision !== value.revision
  )
    throw new Error("invalid_workbench_image");
  return {
    name: value.metadata?.title ?? value.name,
    source: value.descriptor.url,
    ...(value.original?.mimeType === "image/svg+xml"
      ? { mimeType: "image/svg+xml" }
      : {}),
  };
}

/** Full saved guide layouts are preserved; legacy uniform guides derive cells
 * from their exact columns and rows. Guides remain
 * an editor-only aid, so an actor's readable private guide is valid for either
 * draft scope and never becomes a published graphic dependency. */
export function workbenchGrid(
  record: CatalogRecord,
  context: WorkbenchResourceContext,
): WorkbenchGrid {
  if (
    record.workspaceId !== context.workspaceId ||
    !accessible(record.access, context) ||
    typeof record.id !== "string" ||
    !record.id.trim() ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 1
  )
    throw new Error("invalid_workbench_grid");
  const value = gridGuideSchema.parse(record.value);
  if (value.document)
    return {
      id: record.id,
      title: value.title,
      grid: structuredClone(value.document),
    };
  const cells = Array.from(
    { length: value.rows * value.columns },
    (_, index) => {
      const row = Math.floor(index / value.columns),
        column = index % value.columns;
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
    },
  );
  return {
    id: record.id,
    title: value.title,
    grid: {
      width: value.width,
      height: value.height,
      root: { kind: "layout", cells },
      safe: value.safePercent,
      showSafe: true,
      guide: 0,
      reference: null,
    },
  };
}
