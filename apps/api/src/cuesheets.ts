import { createHash, randomUUID } from "node:crypto";
import type { CuesheetFieldVersions } from "@webcg/contracts";
import {
  bundleMappingMatches,
  type CuesheetItem,
  canonicalJson,
  createCuesheetRequest,
  type cuesheetActionSchema,
  cuesheetAirDateSchema,
  cuesheetBasicInfoRequestSchema,
  cuesheetItemContent,
  cuesheetItemSchema,
  cuesheetScheduleSchema,
  cuesheetStructure,
  duplicateCuesheetRequest,
  type GraphicPublication,
  htmlRequiredImages,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  type ProgramDesignRelease,
  parseGraphicPublication,
  resolveHtmlCuesheetUsage,
  saveCuesheetItemsSchema,
  saveCuesheetRequest,
  validateGraphicUsage,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { eventItemValue } from "./automation-event-values";
import { mergeGraphicFields, persistedFieldVersions } from "./cuesheet-fields";
import { monotonicCuesheetItemRevisions } from "./cuesheet-item-identities";
import { trackSectionChanges } from "./cuesheet-workflow";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { validateHtmlImages } from "./html-assets";
import { deliverPlayoutSourceChange } from "./playout-source-notifications";
import { checkedCueHead, checkedCueRecord } from "./production-integrity";
import { validateProgramLinks } from "./program-references";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import { validateUsageAssets } from "./usage-assets";
import { authorize, validateAssignee, type WorkspaceScope } from "./workspaces";

export {
  createCuesheetRequest,
  cuesheetActionSchema,
  duplicateCuesheetRequest,
  MAX_CUESHEET_ITEMS,
  saveCuesheetRequest,
} from "@webcg/contracts";
export const airDateValue = cuesheetAirDateSchema;
type CuesheetAction = z.infer<typeof cuesheetActionSchema>;
export interface Cuesheet {
  structureRevision?: number;
  fieldVersions?: CuesheetFieldVersions;
  schemaVersion: 1;
  workspaceId: string;
  id: string;
  revision: number;
  title: string;
  airDate: string | null;
  airTime?: string | null;
  assigneeActorId?: string | null;
  programId: string | null;
  designRef?: { id: string; revision: number } | null;
  designExcludedItemIds?: string[];
  designSourceRefs?: Record<
    string,
    { programId: string; design: { id: string; revision: number } } | null
  >;
}
export interface CuesheetRecord {
  cuesheet: Cuesheet;
  /** Array order is the stored order; the item contract carries no position. */
  items: CuesheetItem[];
}

/** Sections group following roots by array order; parentId is only for graphic nesting. */
function initialCuesheetItems(
  cuesheet: Pick<Cuesheet, "id" | "workspaceId">,
  items: CuesheetItem[],
): CuesheetItem[] {
  if (items.some(isCuesheetSection)) return items;
  return [
    {
      schemaVersion: 1,
      kind: "section",
      workspaceId: cuesheet.workspaceId,
      cuesheetId: cuesheet.id,
      id: randomUUID(),
      revision: 1,
      title: "기본 섹션",
      parentId: null,
    },
    ...items,
  ];
}

export async function readCuesheet(
  client: PoolClient,
  workspaceId: string,
  id: string,
  lock = false,
): Promise<CuesheetRecord> {
  const head = await client.query<{ document: Cuesheet; revision: number }>(
    `SELECT document,revision::float8 AS revision FROM v2_authoring.cuesheets
     WHERE workspace_id = $1 AND id = $2 ${lock ? "FOR UPDATE" : "FOR SHARE"}`,
    [workspaceId, id],
  );
  const cuesheet = head.rows[0]?.document;
  if (!cuesheet) throw new ApiError(404, "not_found");
  checkedCueHead(cuesheet, workspaceId, id, head.rows[0]?.revision);
  await assertResourceActive(client, workspaceId, "cuesheet", id);
  const items = await client.query<{ document: CuesheetItem; id: string }>(
    `SELECT document,id FROM v2_authoring.cuesheet_items
     WHERE workspace_id = $1 AND cuesheet_id = $2 ORDER BY position`,
    [workspaceId, id],
  );
  return checkedCueRecord(
    {
      cuesheet: {
        ...cuesheet,
        assigneeActorId: cuesheet.assigneeActorId ?? null,
        airTime: cuesheet.airTime ?? null,
      },
      items: items.rows.map((row) => {
        if (row.document.id !== row.id) throw Error("cuesheet_row_identity");
        return row.document;
      }),
    },
    workspaceId,
    id,
  );
}

/** undefined means legacy excluded provenance is unknown, not identity. */
export function cuesheetItemDesignSource(
  cuesheet: Cuesheet,
  itemId: string,
): NonNullable<Cuesheet["designSourceRefs"]>[string] | undefined {
  if (Object.hasOwn(cuesheet.designSourceRefs ?? {}, itemId))
    return cuesheet.designSourceRefs?.[itemId];
  if (cuesheet.designExcludedItemIds?.includes(itemId)) return undefined;
  return cuesheet.programId && cuesheet.designRef
    ? { programId: cuesheet.programId, design: cuesheet.designRef }
    : null;
}

/** Items reference published revisions only, and the whole set is replaced atomically. */
export class CuesheetStore {
  constructor(
    private readonly pool: Pool,
    private readonly beforeWrite?: (client: PoolClient) => Promise<void>,
  ) {}

  /** `date` narrows to one broadcast day; paging stays on the stable id cursor so a
   *  cuesheet cannot be skipped while the list is being walked. */
  list(
    scope: WorkspaceScope,
    after: string | undefined,
    limit: number,
    date?: string,
    filters: {
      q?: string | undefined;
      programId?: string | undefined;
      assigneeActorId?: string | undefined;
    } = {},
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<{
        document: Cuesheet;
        id: string;
        revision: number;
        updated_at: Date;
        items: number;
      }>(
        `SELECT c.document, c.id,c.revision::float8 AS revision,c.updated_at,
           (SELECT count(*)::int FROM v2_authoring.cuesheet_items i
            WHERE i.workspace_id = c.workspace_id AND i.cuesheet_id = c.id) AS items
         FROM v2_authoring.cuesheets c
         WHERE c.workspace_id = $1 AND ($2::text IS NULL OR c.id COLLATE "C" > $2)
           AND ${activeResourceSql("cuesheet", "c.workspace_id", "c.id")}
           AND ($4::text IS NULL OR c.document->>'airDate' = $4)
           AND ($5::text IS NULL OR strpos(lower(c.document->>'title'), lower($5)) > 0 OR strpos(lower(c.id), lower($5)) > 0)
           AND ($6::text IS NULL OR c.document->>'programId' = $6)
           AND ($7::text IS NULL OR c.document->>'assigneeActorId' = $7)
         ORDER BY c.id COLLATE "C" LIMIT $3`,
        [
          scope.workspaceId,
          after ?? null,
          limit + 1,
          date ?? null,
          filters.q || null,
          filters.programId ?? null,
          filters.assigneeActorId ?? null,
        ],
      );
      const items = result.rows.slice(0, limit).map((row) => {
        checkedCueHead(row.document, scope.workspaceId, row.id, row.revision);
        return {
          id: row.document.id,
          title: row.document.title,
          revision: row.document.revision,
          airDate: row.document.airDate ?? null,
          airTime: row.document.airTime ?? null,
          assigneeActorId: row.document.assigneeActorId ?? null,
          programId: row.document.programId ?? null,
          itemCount: row.items,
          updatedAt: row.updated_at.toISOString(),
        };
      });
      return {
        items,
        nextCursor:
          result.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return readCuesheet(client, scope.workspaceId, id);
    });
  }

  /** Which items depend on a published revision. Used before any destructive change. */
  usage(scope: WorkspaceScope, graphicId: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<{
        cuesheet_id: string;
        id: string;
        graphic_revision: string;
        title: string;
      }>(
        `SELECT cuesheet_id, id, graphic_revision::text, document->>'title' AS title
         FROM v2_authoring.cuesheet_items
         WHERE workspace_id = $1 AND graphic_id = $2
         ORDER BY cuesheet_id COLLATE "C", position`,
        [scope.workspaceId, graphicId],
      );
      return {
        graphicId,
        items: result.rows.map((row) => ({
          cuesheetId: row.cuesheet_id,
          itemId: row.id,
          revision: Number(row.graphic_revision),
          title: row.title,
        })),
      };
    });
  }

  operation(scope: WorkspaceScope, action: CuesheetAction, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
      const result = await client.query<{
        result: CuesheetRecord;
        target_id: string | null;
        after_revision: number | null;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
        [scope.workspaceId, scope.actorId, action, key],
      );
      const row = result.rows[0];
      if (row && (!row.target_id || row.after_revision === null))
        throw Error("cuesheet_receipt_audit_missing");
      return row
        ? {
            status: "committed" as const,
            action,
            key,
            result: checkedCueRecord(
              row.result,
              scope.workspaceId,
              row.target_id as string,
              row.after_revision as number,
            ),
          }
        : { status: "unknown" as const };
    });
  }

  create(scope: WorkspaceScope, key: string, value: unknown) {
    const request = createCuesheetRequest.parse(value);
    cuesheetScheduleSchema.parse({
      airDate: request.airDate,
      airTime: request.airTime ?? null,
    });
    const cuesheet: Cuesheet = {
      schemaVersion: 1,
      workspaceId: scope.workspaceId,
      id: request.id,
      revision: 1,
      title: request.title,
      airDate: request.airDate,
      airTime: request.airTime ?? null,
      assigneeActorId: scope.actorId,
      programId: request.programId ?? null,
    };
    return this.write(
      { scope, action: "cuesheet.create", key, targetId: request.id },
      request,
      async (client) => {
        await validateProgramLinks(
          client,
          scope.workspaceId,
          cuesheet.programId ? [cuesheet.programId] : [],
        );
        cuesheet.designRef = null;
        await client.query(
          `INSERT INTO v2_authoring.cuesheets(workspace_id, id, revision, document)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [scope.workspaceId, cuesheet.id, 1, JSON.stringify(cuesheet)],
        );
        // All creation entry points, including MCP automation, start with a section.
        // Keep the original request as the idempotency hash input.
        const items = initialCuesheetItems(cuesheet, request.items ?? []);
        if (request.items) {
          const saved = await this.persistSave(
            client,
            scope,
            cuesheet.id,
            { cuesheet, items: [] },
            {
              expectedRevision: 1,
              title: request.title,
              airDate: request.airDate,
              airTime: request.airTime,
              programId: request.programId,
              items: saveCuesheetRequest.shape.items.parse(items),
              itemDesignSources: request.itemDesignSources,
            },
          );
          return {
            ...saved,
            beforeRevision: null,
            changedSections: ["created", "items"],
          };
        }
        const section = items[0];
        if (!section || !isCuesheetSection(section))
          throw Error("cuesheet_initial_section_missing");
        await client.query(
          `INSERT INTO v2_authoring.cuesheet_items(workspace_id, cuesheet_id, id, position,
             parent_id, kind, document)
           VALUES ($1, $2, $3, 0, NULL, 'section', $4::jsonb)`,
          [scope.workspaceId, cuesheet.id, section.id, JSON.stringify(section)],
        );
        await trackSectionChanges(client, scope, cuesheet.id, [], items);
        return {
          result: { cuesheet, items },
          beforeRevision: null,
          changedSections: ["created", "items"],
        };
      },
    );
  }

  /** Append under the existing source lock; preserve concurrent manual edits. */
  append(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = z.strictObject({ item: cuesheetItemSchema }).parse(value);
    return this.write(
      { scope, action: "cuesheet.append", key, targetId: id },
      request,
      async (client) => {
        const current = await readCuesheet(client, scope.workspaceId, id, true);
        if (current.items.some((item) => item.id === request.item.id))
          throw new ApiError(409, "already_exists");
        const next = saveCuesheetRequest.parse({
          expectedRevision: current.cuesheet.revision,
          title: current.cuesheet.title,
          airDate: current.cuesheet.airDate,
          airTime: current.cuesheet.airTime,
          programId: current.cuesheet.programId,
          items: [...current.items, request.item],
        });
        return this.persistSave(client, scope, id, current, next);
      },
    );
  }

  /** Patch/remove one event item under the same source lock and normal validators. */
  applyEvent(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = z
      .strictObject({
        itemId: resourceId,
        expectedValue: z.string(),
        replacement: cuesheetItemSchema.nullable(),
      })
      .parse(value);
    return this.write(
      { scope, action: "cuesheet.event.apply", key, targetId: id },
      request,
      async (client) => {
        const current = await readCuesheet(client, scope.workspaceId, id, true);
        const item = current.items.find((i) => i.id === request.itemId);
        if (
          !item ||
          eventItemValue(item) !== request.expectedValue ||
          (request.replacement && request.replacement.id !== item.id)
        )
          throw new ApiError(409, "revision_conflict");
        const next = saveCuesheetRequest.parse({
          expectedRevision: current.cuesheet.revision,
          title: current.cuesheet.title,
          airDate: current.cuesheet.airDate,
          airTime: current.cuesheet.airTime,
          programId: current.cuesheet.programId,
          items: current.items.flatMap((i) =>
            i.id !== item.id
              ? [i]
              : request.replacement
                ? [
                    {
                      ...request.replacement,
                      parentId: item.parentId,
                      revision: item.revision,
                    },
                  ]
                : [],
          ),
        });
        return this.persistSave(client, scope, id, current, next);
      },
    );
  }

  saveItems(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    return this.save(scope, id, key, value, true);
  }

  basicInfo(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = cuesheetBasicInfoRequestSchema.parse(value);
    return this.write(
      { scope, action: "cuesheet.basic-info", key, targetId: id },
      request,
      async (client) => {
        const current = await readCuesheet(client, scope.workspaceId, id, true);
        if (
          current.cuesheet.revision !== request.expectedRevision ||
          request.expectedRevision === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(
            409,
            "revision_conflict",
            current.cuesheet.revision,
          );
        if (request.changes.assigneeActorId != null)
          await validateAssignee(
            client,
            scope.workspaceId,
            request.changes.assigneeActorId,
          );
        const cuesheet: Cuesheet = {
          ...current.cuesheet,
          ...request.changes,
          revision: current.cuesheet.revision + 1,
        };
        cuesheetScheduleSchema.parse({
          airDate: cuesheet.airDate,
          airTime: cuesheet.airTime ?? null,
        });
        const scheduleOrTitleChanged =
          cuesheet.title !== current.cuesheet.title ||
          cuesheet.airDate !== current.cuesheet.airDate ||
          cuesheet.airTime !== current.cuesheet.airTime;
        cuesheet.structureRevision = scheduleOrTitleChanged
          ? nextItemRevision(current.cuesheet.structureRevision ?? 1)
          : (current.cuesheet.structureRevision ?? 1);
        await client.query(
          `UPDATE v2_authoring.cuesheets SET document=$3::jsonb, revision=$4, updated_at=now()
           WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, id, JSON.stringify(cuesheet), cuesheet.revision],
        );
        await deliverPlayoutSourceChange(
          client,
          scope.workspaceId,
          id,
          cuesheet.revision,
        );
        return {
          result: { cuesheet, items: current.items },
          beforeRevision: current.cuesheet.revision,
          changedSections: Object.keys(request.changes).map(
            (field) => `basic-info.${field}`,
          ),
        };
      },
    );
  }

  save(
    scope: WorkspaceScope,
    id: string,
    key: string,
    value: unknown,
    partial = false,
  ) {
    const full = partial ? null : saveCuesheetRequest.parse(value);
    const patch = partial ? saveCuesheetItemsSchema.parse(value) : null;
    return this.write(
      {
        scope,
        action: partial ? "cuesheet.items.save" : "cuesheet.save",
        key,
        targetId: id,
      },
      patch ?? full,
      async (client) => {
        const current = await readCuesheet(client, scope.workspaceId, id, true);
        let request = full;
        if (patch) {
          if (
            (current.cuesheet.structureRevision ?? 1) !==
            patch.expectedStructureRevision
          )
            throw new ApiError(
              409,
              "revision_conflict",
              current.cuesheet.revision,
            );
          const replacements = new Map<string, CuesheetItem>();
          for (const { item, expectedRevision, fields } of patch.changes) {
            const old = current.items.find((entry) => entry.id === item.id);
            if (
              !old ||
              isCuesheetSection(old) ||
              isCuesheetHtml(old) !== isCuesheetHtml(item) ||
              (isCuesheetHtml(old) &&
                isCuesheetHtml(item) &&
                canonicalJson(old.ref) !== canonicalJson(item.ref)) ||
              (fields
                ? old.revision < expectedRevision
                : old.revision !== expectedRevision) ||
              old.parentId !== item.parentId
            )
              throw new ApiError(
                409,
                "revision_conflict",
                current.cuesheet.revision,
              );
            replacements.set(
              item.id,
              fields && isCuesheetGraphic(old) && isCuesheetGraphic(item)
                ? mergeGraphicFields(
                    old,
                    item,
                    fields,
                    current.cuesheet.fieldVersions,
                  )
                : item,
            );
          }
          request = {
            expectedRevision: current.cuesheet.revision,
            title: current.cuesheet.title,
            airDate: current.cuesheet.airDate,
            programId: current.cuesheet.programId,
            items: current.items.map(
              (item) => replacements.get(item.id) ?? item,
            ),
          };
        }
        if (!request) throw new ApiError(400, "invalid_request");
        return this.persistSave(client, scope, id, current, request);
      },
    );
  }

  private async persistSave(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    current: CuesheetRecord,
    request: z.infer<typeof saveCuesheetRequest>,
  ) {
    if (
      current.cuesheet.revision !== request.expectedRevision ||
      request.expectedRevision === Number.MAX_SAFE_INTEGER
    )
      throw new ApiError(409, "revision_conflict", current.cuesheet.revision);
    for (const item of request.items)
      if (item.workspaceId !== scope.workspaceId || item.cuesheetId !== id)
        throw new ApiError(400, "invalid_request");
    const graphics = new Set(
      request.items.filter((item) => !isCuesheetSection(item)).map((i) => i.id),
    );
    for (const item of request.items)
      if (item.parentId !== null && !graphics.has(item.parentId))
        throw new ApiError(400, "invalid_request");
    checkParentCycles(request.items);
    request = {
      ...request,
      items: await monotonicCuesheetItemRevisions(
        client,
        scope.workspaceId,
        id,
        current.items,
        persistedItemRevisions(current.items, ordered(request.items)),
        current.cuesheet.revision,
      ),
    };
    // Every graphic item must match the exact published revision it names.
    const publications = new Map<string, GraphicPublication>();
    for (const item of request.items) {
      if (isCuesheetSection(item)) continue;
      if (isCuesheetHtml(item)) {
        const row = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
          [scope.workspaceId, item.ref.id, item.ref.revision],
        );
        if (!row.rows[0]) throw new ApiError(422, "publication_missing");
        try {
          const resolved = resolveHtmlCuesheetUsage(row.rows[0].document, item);
          await validateHtmlImages(
            client,
            scope,
            htmlRequiredImages(resolved.document, resolved.values),
            "workspace",
          );
        } catch {
          throw new ApiError(422, "usage_invalid");
        }
        continue;
      }
      const { id: graphicId, revision } = item.instance.definitionRef;
      const cacheKey = `${graphicId}@${revision}`;
      let publication = publications.get(cacheKey);
      if (!publication) {
        const row = await client.query<{ document: unknown }>(
          `SELECT document FROM v2_authoring.publications
               WHERE workspace_id = $1 AND graphic_id = $2 AND revision = $3`,
          [scope.workspaceId, graphicId, revision],
        );
        if (!row.rows[0]) throw new ApiError(422, "publication_missing");
        publication = parseGraphicPublication(row.rows[0].document);
        publications.set(cacheKey, publication);
      }
      try {
        validateGraphicUsage(publication, item);
      } catch {
        throw new ApiError(422, "usage_invalid");
      }
      await validateUsageAssets(client, scope, publication, item);
    }
    const cuesheet: Cuesheet = {
      ...current.cuesheet,
      revision: current.cuesheet.revision + 1,
      title: request.title,
      airDate: request.airDate,
      airTime:
        request.airTime === undefined
          ? (current.cuesheet.airTime ?? null)
          : request.airTime,
      programId:
        request.programId === undefined
          ? (current.cuesheet.programId ?? null)
          : request.programId,
    };
    cuesheetScheduleSchema.parse({
      airDate: cuesheet.airDate,
      airTime: cuesheet.airTime ?? null,
    });
    cuesheet.fieldVersions = persistedFieldVersions(
      current.cuesheet.fieldVersions,
      current.items,
      request.items,
    );
    const structuralChange =
      cuesheetStructure(current.items) !== cuesheetStructure(request.items) ||
      cuesheet.title !== current.cuesheet.title ||
      cuesheet.airDate !== current.cuesheet.airDate ||
      cuesheet.airTime !== current.cuesheet.airTime ||
      cuesheet.programId !== (current.cuesheet.programId ?? null);
    cuesheet.structureRevision = structuralChange
      ? nextItemRevision(current.cuesheet.structureRevision ?? 1)
      : (current.cuesheet.structureRevision ?? 1);
    await validateProgramLinks(
      client,
      scope.workspaceId,
      cuesheet.programId ? [cuesheet.programId] : [],
    );
    if (cuesheet.programId !== (current.cuesheet.programId ?? null))
      cuesheet.designRef = null;
    const retained = new Set(
      request.items
        .filter((item) => !isCuesheetSection(item))
        .map((item) => item.id),
    );
    cuesheet.designExcludedItemIds = (
      current.cuesheet.designExcludedItemIds ?? []
    ).filter((itemId) => retained.has(itemId));
    const programChanged =
      cuesheet.programId !== (current.cuesheet.programId ?? null);
    cuesheet.designSourceRefs = Object.fromEntries(
      current.items.flatMap((item) => {
        if (isCuesheetSection(item) || !retained.has(item.id)) return [];
        if (
          !programChanged &&
          !Object.hasOwn(current.cuesheet.designSourceRefs ?? {}, item.id)
        )
          return [];
        const source = cuesheetItemDesignSource(current.cuesheet, item.id);
        return source === undefined ? [] : [[item.id, source]];
      }),
    );
    const originalIds = new Set(current.items.map((item) => item.id));
    const requestedItems = new Map(
      request.items.map((item) => [item.id, item]),
    );
    const sourceRefs = new Map(Object.entries(cuesheet.designSourceRefs));
    const sourceReleases = new Map<string, ProgramDesignRelease>();
    for (const [itemId, source] of Object.entries(
      request.itemDesignSources ?? {},
    )) {
      const item = requestedItems.get(itemId);
      if (!item || isCuesheetSection(item) || originalIds.has(itemId))
        throw new ApiError(400, "invalid_request");
      if (source === "unknown") {
        cuesheet.designExcludedItemIds.push(itemId);
        sourceRefs.delete(itemId);
        continue;
      }
      if (source !== null) {
        if (isCuesheetSection(item)) throw new ApiError(400, "invalid_request");
        const sourceKey = canonicalJson(source);
        let release = sourceReleases.get(sourceKey);
        if (!release) {
          const result = await client.query<{
            document: ProgramDesignRelease;
          }>(
            `SELECT document FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2 AND design_id=$3 AND revision=$4`,
            [
              scope.workspaceId,
              source.programId,
              source.design.id,
              source.design.revision,
            ],
          );
          release = result.rows[0]?.document;
          if (!release) throw new ApiError(400, "invalid_request");
          sourceReleases.set(sourceKey, release);
        }
        if (
          !release.mappings.some((mapping) =>
            bundleMappingMatches(item, mapping),
          )
        )
          throw new ApiError(400, "invalid_request");
      }
      sourceRefs.set(itemId, source);
    }
    cuesheet.designSourceRefs = Object.fromEntries(sourceRefs);
    await client.query(
      `UPDATE v2_authoring.cuesheets SET document = $3::jsonb, revision = $4, updated_at = now()
           WHERE workspace_id = $1 AND id = $2`,
      [scope.workspaceId, id, JSON.stringify(cuesheet), cuesheet.revision],
    );
    // Replace the whole set: a partial item state is never observable.
    await client.query(
      `DELETE FROM v2_authoring.cuesheet_items WHERE workspace_id = $1 AND cuesheet_id = $2`,
      [scope.workspaceId, id],
    );
    // Parents are inserted before children so the self-referencing key holds.
    const storedItems = ordered(request.items);
    for (const [position, item] of storedItems.entries())
      await client.query(
        `INSERT INTO v2_authoring.cuesheet_items(workspace_id, cuesheet_id, id, position,
               parent_id, kind, graphic_id, graphic_revision, document, html_id, html_revision)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [
          scope.workspaceId,
          id,
          item.id,
          position,
          item.parentId,
          isCuesheetSection(item)
            ? "section"
            : isCuesheetHtml(item)
              ? "html"
              : "graphic",
          isCuesheetGraphic(item) ? item.instance.definitionRef.id : null,
          isCuesheetGraphic(item) ? item.instance.definitionRef.revision : null,
          JSON.stringify(item),
          isCuesheetHtml(item) ? item.ref.id : null,
          isCuesheetHtml(item) ? item.ref.revision : null,
        ],
      );
    await deliverPlayoutSourceChange(
      client,
      scope.workspaceId,
      id,
      cuesheet.revision,
    );
    await trackSectionChanges(client, scope, id, current.items, request.items);
    const changedSections = [
      ...(current.cuesheet.title !== cuesheet.title ? ["title"] : []),
      ...(current.cuesheet.airDate !== cuesheet.airDate ? ["airDate"] : []),
      ...((current.cuesheet.programId ?? null) !== cuesheet.programId
        ? ["programId"]
        : []),
      ...(canonicalJson(current.items) !== canonicalJson(storedItems)
        ? ["items", ...itemChanges(current.items, storedItems)]
        : []),
    ];
    return {
      result: { cuesheet, items: request.items },
      beforeRevision: current.cuesheet.revision,
      changedSections: changedSections.length ? changedSections : ["saved"],
    };
  }

  /** A new episode from an existing one. Items keep the exact published revisions they
   *  pinned; only their own IDs are reissued, so the copy is independent from the first
   *  save. One transaction: a half-copied episode is never observable. */
  duplicate(scope: WorkspaceScope, key: string, value: unknown) {
    const request = duplicateCuesheetRequest.parse(value);
    cuesheetScheduleSchema.parse({
      airDate: request.airDate,
      airTime: request.airTime ?? null,
    });
    if (request.id === request.sourceId)
      throw new ApiError(400, "invalid_request");
    const cuesheet: Cuesheet = {
      schemaVersion: 1,
      workspaceId: scope.workspaceId,
      id: request.id,
      revision: 1,
      title: request.title,
      airDate: request.airDate,
      airTime: request.airTime ?? null,
      assigneeActorId: scope.actorId,
      programId: request.programId ?? null,
    };
    return this.write(
      { scope, action: "cuesheet.duplicate", key, targetId: request.id },
      request,
      async (client) => {
        const source = await readCuesheet(
          client,
          scope.workspaceId,
          request.sourceId,
          true,
        );
        if (
          request.sourceRevision !== undefined &&
          source.cuesheet.revision !== request.sourceRevision
        )
          throw new ApiError(409, "revision_conflict");
        if (request.programId === undefined)
          cuesheet.programId = source.cuesheet.programId ?? null;
        await validateProgramLinks(
          client,
          scope.workspaceId,
          cuesheet.programId ? [cuesheet.programId] : [],
        );
        cuesheet.designRef =
          cuesheet.programId === (source.cuesheet.programId ?? null)
            ? (source.cuesheet.designRef ?? null)
            : null;
        const ids = new Map(
          source.items.map((item) => [item.id, randomUUID() as string]),
        );
        cuesheet.designExcludedItemIds = (
          source.cuesheet.designExcludedItemIds ?? []
        ).flatMap((id) => (ids.get(id) ? [ids.get(id) as string] : []));
        const programChanged =
          cuesheet.programId !== (source.cuesheet.programId ?? null);
        cuesheet.designSourceRefs = Object.fromEntries(
          source.items.flatMap((item) => {
            if (
              isCuesheetSection(item) ||
              (!programChanged &&
                !Object.hasOwn(source.cuesheet.designSourceRefs ?? {}, item.id))
            )
              return [];
            const provenance = cuesheetItemDesignSource(
              source.cuesheet,
              item.id,
            );
            return provenance === undefined
              ? []
              : [[ids.get(item.id) as string, provenance]];
          }),
        );
        const items = source.items.map((item) => {
          const next = structuredClone(item);
          next.cuesheetId = cuesheet.id;
          next.id = ids.get(item.id) ?? next.id;
          if (next.parentId)
            next.parentId = ids.get(next.parentId) ?? next.parentId;
          if (isCuesheetGraphic(next)) next.instance.id = next.id;
          return next;
        });
        await client.query(
          `INSERT INTO v2_authoring.cuesheets(workspace_id, id, revision, document)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [scope.workspaceId, cuesheet.id, 1, JSON.stringify(cuesheet)],
        );
        for (const [position, item] of ordered(items).entries())
          await client.query(
            `INSERT INTO v2_authoring.cuesheet_items(workspace_id, cuesheet_id, id, position,
               parent_id, kind, graphic_id, graphic_revision, document, html_id, html_revision)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
            [
              scope.workspaceId,
              cuesheet.id,
              item.id,
              position,
              item.parentId,
              isCuesheetSection(item)
                ? "section"
                : isCuesheetHtml(item)
                  ? "html"
                  : "graphic",
              isCuesheetGraphic(item) ? item.instance.definitionRef.id : null,
              isCuesheetGraphic(item)
                ? item.instance.definitionRef.revision
                : null,
              JSON.stringify(item),
              isCuesheetHtml(item) ? item.ref.id : null,
              isCuesheetHtml(item) ? item.ref.revision : null,
            ],
          );
        await trackSectionChanges(client, scope, request.id, [], items);
        return {
          result: { cuesheet, items },
          beforeRevision: null,
          changedSections: ["copied"],
        };
      },
    );
  }

  private write(
    command: {
      scope: WorkspaceScope;
      action: CuesheetAction;
      key: string;
      targetId: string;
    },
    payload: unknown,
    change: (client: PoolClient) => Promise<{
      result: CuesheetRecord;
      beforeRevision: number | null;
      changedSections: string[];
    }>,
  ) {
    const hash = createHash("sha256")
      .update(canonicalJson({ targetId: command.targetId, payload }))
      .digest("hex");
    const identity = [
      command.scope.workspaceId,
      command.scope.actorId,
      command.action,
      command.key,
    ];
    return transaction(this.pool, async (client) => {
      await authorize(client, command.scope, ["draft.read", "cuesheet.edit"]);
      await this.beforeWrite?.(client);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: CuesheetRecord;
        target_id: string | null;
        after_revision: number | null;
      }>(
        `SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision
         FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id = $1 AND o.actor_id = $2 AND o.action = $3 AND o.key = $4`,
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (
          prior.rows[0].target_id !== command.targetId ||
          prior.rows[0].after_revision === null
        )
          throw Error("cuesheet_receipt_integrity");
        return checkedCueRecord(
          prior.rows[0].result,
          command.scope.workspaceId,
          command.targetId,
          prior.rows[0].after_revision,
        );
      }
      const changed = await change(client);
      checkedCueRecord(
        changed.result,
        command.scope.workspaceId,
        command.targetId,
      );
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [...identity, hash, JSON.stringify(changed.result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id,
           before_revision, after_revision, changed_sections)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          ...identity,
          command.targetId,
          changed.beforeRevision,
          changed.result.cuesheet.revision,
          changed.changedSections,
        ],
      );
      return changed.result;
    });
  }
}

/** Audit property paths identify the changed items without retaining their contents.
 * IDs use JSON Pointer escaping; revision-only saves stay distinguishable from data edits. */
function itemChanges(before: CuesheetItem[], after: CuesheetItem[]): string[] {
  const previous = new Map(
    before.map((item, position) => [item.id, { item, position }]),
  );
  const changes: string[] = [];
  const prefix = (id: string) =>
    `items/${id.replaceAll("~", "~0").replaceAll("/", "~1")}`;
  for (const [position, item] of after.entries()) {
    const old = previous.get(item.id);
    const path = prefix(item.id);
    if (!old) {
      changes.push(`${path}/added`);
      continue;
    }
    previous.delete(item.id);
    if (position !== old.position) changes.push(`${path}/position`);
    for (const field of ["title", "parentId", "revision"] as const)
      if (old.item[field] !== item[field]) changes.push(`${path}/${field}`);
    if (isCuesheetSection(old.item) !== isCuesheetSection(item)) {
      changes.push(`${path}/kind`);
      continue;
    }
    if (isCuesheetSection(old.item) || isCuesheetSection(item)) continue;
    if (isCuesheetHtml(old.item) || isCuesheetHtml(item)) {
      if (isCuesheetHtml(old.item) && isCuesheetHtml(item)) {
        for (const key of ["ref", "htmlInputs", "htmlStep"] as const)
          if (canonicalJson(old.item[key]) !== canonicalJson(item[key]))
            changes.push(`${path}/${key}`);
      } else changes.push(`${path}/kind`);
      continue;
    }
    for (const field of [
      "definitionRef",
      "variantId",
      "overrides",
      "editorOverrides",
    ] as const)
      if (
        canonicalJson(old.item.instance[field]) !==
        canonicalJson(item.instance[field])
      )
        changes.push(`${path}/${field}`);
    if (old.item.instance.id !== item.instance.id)
      changes.push(`${path}/instanceId`);
    if (old.item.instance.revision !== item.instance.revision)
      changes.push(`${path}/instanceRevision`);
    if (canonicalJson(old.item.data.values) !== canonicalJson(item.data.values))
      changes.push(`${path}/data`);
    if (old.item.data.revision !== item.data.revision)
      changes.push(`${path}/dataRevision`);
  }
  for (const id of previous.keys()) changes.push(`${prefix(id)}/removed`);
  return changes;
}

/** Parents first, preserving the caller's order within each level. */
function ordered(items: CuesheetItem[]): CuesheetItem[] {
  const remaining = [...items];
  const placed = new Set<string>();
  const result: CuesheetItem[] = [];
  while (remaining.length) {
    const index = remaining.findIndex(
      (item) => item.parentId === null || placed.has(item.parentId),
    );
    if (index === -1) throw new ApiError(400, "invalid_request");
    const [item] = remaining.splice(index, 1);
    if (!item) break;
    placed.add(item.id);
    result.push(item);
  }
  return result;
}
function checkParentCycles(items: CuesheetItem[]) {
  const parents = new Map(items.map((item) => [item.id, item.parentId]));
  for (const item of items) {
    const seen = new Set<string>([item.id]);
    let parent = item.parentId;
    while (parent) {
      if (seen.has(parent)) throw new ApiError(400, "invalid_request");
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }
}

/** Ignore client counters; identical content keeps its token, every real change advances it. */
export function persistedItemRevisions(
  before: CuesheetItem[],
  after: CuesheetItem[],
): CuesheetItem[] {
  const old = new Map(before.map((item) => [item.id, item]));
  return after.map((item) => {
    const previous = old.get(item.id);
    if (!previous) return { ...item, revision: 1 };
    if (cuesheetItemContent(previous) === cuesheetItemContent(item))
      return previous;
    return { ...item, revision: nextItemRevision(previous.revision) };
  });
}
export function nextItemRevision(value: number) {
  if (!Number.isSafeInteger(value) || value >= Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict");
  return value + 1;
}
