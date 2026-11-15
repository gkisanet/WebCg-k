import { createHash } from "node:crypto";
import {
  type CuesheetDesignChoice,
  type CuesheetDesignPlan,
  type CuesheetItem,
  canonicalJson,
  cuesheetDesignApplyRequestSchema,
  cuesheetDesignPlanRequestSchema,
  findHtmlProgramDesignSourceMapping,
  findProgramDesignSourceMapping,
  type GraphicPublication,
  type GraphicUsage,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  htmlRequiredImages,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  materializeGraphicUsage,
  type ProgramDesignMapping,
  type ProgramDesignReference,
  type ProgramDesignRelease,
  RUNTIME_VERSION,
  remapHtmlProgramDesignUsage,
  remapProgramDesignData,
  resolveHtmlCuesheetUsage,
  validateGraphicUsage,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { StoredAsset } from "./assets";
import { checkedNativePublication } from "./authoring-integrity";
import { persistedFieldVersions } from "./cuesheet-fields";
import { monotonicCuesheetItemRevisions } from "./cuesheet-item-identities";
import { trackSectionChanges } from "./cuesheet-workflow";
import {
  type Cuesheet,
  type CuesheetRecord,
  cuesheetItemDesignSource,
  nextItemRevision,
  persistedItemRevisions,
  readCuesheet,
} from "./cuesheets";
import { transaction } from "./db";
import {
  checkedDesignHtmlPublication,
  checkedDesignRelease,
} from "./design-library-integrity";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { validateHtmlImages } from "./html-assets";
import { deliverPlayoutSourceChange } from "./playout-source-notifications";
import { checkedCueRecord } from "./production-integrity";
import { workspaceAssetAccess } from "./resource-access";
import { validateUsageAssets } from "./usage-assets";
import { authorize, type WorkspaceScope } from "./workspaces";

type DesignUsage = GraphicUsage | HtmlCuesheetUsage;
const isDesignUsage = (item: CuesheetItem): item is DesignUsage =>
  isCuesheetGraphic(item) || isCuesheetHtml(item);
const designReference = (item: DesignUsage) =>
  isCuesheetHtml(item) ? item.ref : item.instance.definitionRef;
const mappingMatches = (item: DesignUsage, mapping: ProgramDesignMapping) =>
  mapping.graphicId === designReference(item).id &&
  mapping.revision === designReference(item).revision &&
  (isCuesheetHtml(item)
    ? mapping.kind === "html"
    : mapping.kind !== "html" &&
      (mapping.variantId ?? null) === item.instance.variantId);

export const cuesheetDesignActionSchema = z.literal("cuesheet.design.apply");

async function read(
  client: PoolClient,
  scope: WorkspaceScope,
  id: string,
  expected: number,
  lock: boolean,
): Promise<CuesheetRecord> {
  const current = await readCuesheet(client, scope.workspaceId, id, lock);
  if (
    current.cuesheet.revision !== expected ||
    expected === Number.MAX_SAFE_INTEGER
  )
    throw new ApiError(409, "revision_conflict", current.cuesheet.revision);
  if (!current.cuesheet.programId) throw new ApiError(400, "invalid_request");
  return current;
}
async function release(
  client: PoolClient,
  workspaceId: string,
  programId: string,
  ref: ProgramDesignReference,
): Promise<ProgramDesignRelease> {
  const result = await client.query<{ document: ProgramDesignRelease }>(
    `SELECT document FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2 AND design_id=$3 AND revision=$4`,
    [workspaceId, programId, ref.id, ref.revision],
  );
  if (!result.rows[0]) throw new ApiError(400, "publication_missing");
  return checkedDesignRelease(
    result.rows[0].document,
    programId,
    ref.id,
    ref.revision,
  );
}
async function itemSources(
  client: PoolClient,
  scope: WorkspaceScope,
  current: CuesheetRecord,
) {
  const entries: [string, ProgramDesignRelease | null][] = [];
  const issues: [string, string][] = [];
  const cache = new Map<string, ProgramDesignRelease>();
  for (const item of current.items) {
    if (isCuesheetSection(item)) continue;
    const ref = cuesheetItemDesignSource(current.cuesheet, item.id);
    if (ref === undefined) {
      issues.push([
        item.id,
        "이전에 제외된 항목의 입력 대응 출처를 확인할 수 없습니다. 이 항목을 제외하거나 원본 입력을 확인해 새 항목으로 담으세요.",
      ]);
      continue;
    }
    if (ref === null) {
      entries.push([item.id, null]);
      continue;
    }
    const key = canonicalJson(ref);
    let source = cache.get(key);
    if (!source) {
      source = await release(
        client,
        scope.workspaceId,
        ref.programId,
        ref.design,
      );
      cache.set(key, source);
    }
    entries.push([item.id, source]);
  }
  return {
    itemSourceDesigns: Object.fromEntries(entries),
    sourceIssues: Object.fromEntries(issues),
  };
}

class ThemeInputError extends ApiError {
  constructor(reason: unknown) {
    super(422, "usage_invalid");
    this.message =
      reason instanceof Error ? reason.message : "입력 연결을 확인하세요.";
  }
}
async function replaced(
  client: PoolClient,
  scope: WorkspaceScope,
  previous: ProgramDesignRelease | null,
  item: DesignUsage,
  mapping: ProgramDesignMapping,
  keep: boolean,
): Promise<DesignUsage> {
  if (isCuesheetHtml(item)) {
    if (item.revision === Number.MAX_SAFE_INTEGER || mapping.kind !== "html")
      throw new ApiError(422, "usage_invalid");
    const source = await htmlPublicationFor(client, scope, item.ref);
    const target = await htmlPublicationFor(client, scope, {
      id: mapping.graphicId,
      revision: mapping.revision,
    });
    try {
      return {
        ...remapHtmlProgramDesignUsage(
          item,
          source,
          target,
          findHtmlProgramDesignSourceMapping(item, previous, mapping),
          mapping,
        ),
        revision: item.revision + 1,
      };
    } catch (error) {
      throw new ThemeInputError(error);
    }
  }
  if (mapping.kind === "html") throw new ApiError(422, "usage_invalid");
  if (
    item.revision === Number.MAX_SAFE_INTEGER ||
    item.instance.revision === Number.MAX_SAFE_INTEGER
  )
    throw new ApiError(422, "usage_invalid");
  const sourcePublication = await publicationFor(
    client,
    scope,
    item.instance.definitionRef,
  );
  const targetPublication = await publicationFor(client, scope, {
    id: mapping.graphicId,
    revision: mapping.revision,
  });
  let data: GraphicUsage["data"];
  try {
    data = remapProgramDesignData(
      item,
      sourcePublication,
      targetPublication,
      findProgramDesignSourceMapping(item, previous, mapping),
      mapping,
    );
  } catch (error) {
    throw new ThemeInputError(error);
  }
  return {
    ...item,
    data,
    revision: item.revision + 1,
    instance: {
      ...item.instance,
      revision: item.instance.revision + 1,
      definitionRef: { id: mapping.graphicId, revision: mapping.revision },
      variantId: mapping.variantId ?? null,
      overrides: keep ? item.instance.overrides : {},
    },
  };
}
async function htmlPublicationFor(
  client: PoolClient,
  scope: WorkspaceScope,
  ref: { id: string; revision: number },
): Promise<HtmlGraphicPublication> {
  const result = await client.query<{ document: unknown }>(
    "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
    [scope.workspaceId, ref.id, ref.revision],
  );
  if (!result.rows[0]) throw new ApiError(422, "publication_missing");
  return checkedDesignHtmlPublication(
    result.rows[0].document,
    scope.workspaceId,
    ref.id,
    ref.revision,
  );
}
async function publicationFor(
  client: PoolClient,
  scope: WorkspaceScope,
  ref: { id: string; revision: number },
): Promise<GraphicPublication> {
  const result = await client.query<{ document: unknown }>(
    `SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3`,
    [scope.workspaceId, ref.id, ref.revision],
  );
  if (!result.rows[0]) throw new ApiError(422, "publication_missing");
  return checkedNativePublication(
    result.rows[0].document,
    scope.workspaceId,
    ref.id,
    ref.revision,
  );
}
async function validate(
  client: PoolClient,
  scope: WorkspaceScope,
  item: DesignUsage,
) {
  if (isCuesheetHtml(item)) {
    const publication = await htmlPublicationFor(client, scope, item.ref);
    try {
      const resolved = resolveHtmlCuesheetUsage(publication, item);
      await validateHtmlImages(
        client,
        scope,
        htmlRequiredImages(resolved.document, resolved.values),
        "workspace",
      );
    } catch {
      throw new ApiError(422, "usage_invalid");
    }
    return;
  }
  const publication = await publicationFor(
    client,
    scope,
    item.instance.definitionRef,
  );
  try {
    validateGraphicUsage(publication, item);
  } catch {
    throw new ApiError(422, "usage_invalid");
  }
  await validateUsageAssets(client, scope, publication, item);
  const assetIds = Object.values(item.data.values).flatMap((value) =>
    typeof value !== "string" && value.type === "asset" ? [value.asset.id] : [],
  );
  const assets = assetIds.length
    ? await client.query<{ document: StoredAsset }>(
        `SELECT a.document FROM v2_authoring.assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.kind='image' AND ${workspaceAssetAccess}`,
        [scope.workspaceId, assetIds],
      )
    : { rows: [] };
  try {
    materializeGraphicUsage({
      schemaVersion: 1,
      publication,
      usage: item,
      dataAssets: {
        schemaVersion: 1,
        workspaceId: scope.workspaceId,
        assets: assets.rows.flatMap((row) =>
          row.document.kind === "image" ? [row.document.descriptor] : [],
        ),
        assetFamilies: [],
      },
      output: {
        width: publication.definition.base.width,
        height: publication.definition.base.height,
        imageQuality: "allow-upscale",
      },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    });
  } catch {
    throw new ApiError(422, "usage_invalid");
  }
}
function choicesMap(
  choices: CuesheetDesignChoice[],
  items: DesignUsage[],
  complete: boolean,
) {
  const map = new Map(choices.map((choice) => [choice.itemId, choice]));
  if (
    map.size !== choices.length ||
    choices.some(
      (choice) => !items.some((item) => item.id === choice.itemId),
    ) ||
    (complete &&
      items.filter(isCuesheetGraphic).some((item) => !map.has(item.id)))
  )
    throw new ApiError(400, "invalid_request");
  return map;
}

export class CuesheetDesignStore {
  constructor(private readonly pool: Pool) {}
  plan(
    scope: WorkspaceScope,
    id: string,
    value: unknown,
  ): Promise<CuesheetDesignPlan> {
    const request = cuesheetDesignPlanRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
      const current = await read(
        client,
        scope,
        id,
        request.expectedRevision,
        false,
      );
      const programId = current.cuesheet.programId as string;
      const design = await release(
        client,
        scope.workspaceId,
        programId,
        request.design,
      );
      const previous = current.cuesheet.designRef
        ? await release(
            client,
            scope.workspaceId,
            programId,
            current.cuesheet.designRef,
          )
        : null;
      const items = current.items.filter(isDesignUsage);
      const sources = await itemSources(client, scope, current);
      const choices = choicesMap(request.choices ?? [], items, false);
      const rows: CuesheetDesignPlan["rows"] = [];
      for (const item of items) {
        const ref = designReference(item);
        const itemSource = Object.hasOwn(sources.itemSourceDesigns, item.id)
          ? (sources.itemSourceDesigns[item.id] ?? null)
          : null;
        const sourceIssue = Object.hasOwn(sources.sourceIssues, item.id)
          ? sources.sourceIssues[item.id]
          : undefined;
        const source =
          itemSource?.mappings.filter((mapping) =>
            mappingMatches(item, mapping),
          ) ?? [];
        const candidates =
          source.length === 1
            ? design.mappings.filter(
                (mapping) => mapping.key === source[0]?.key,
              )
            : source.length > 1
              ? []
              : design.mappings.filter(
                  (mapping) =>
                    mapping.graphicId === ref.id &&
                    (isCuesheetHtml(item)
                      ? mapping.kind === "html"
                      : mapping.kind !== "html"),
                );
        const suggested =
          candidates.length === 1 ? (candidates[0]?.key ?? null) : null;
        const choice = choices.get(item.id);
        const selected = choice ? choice.mappingKey : suggested;
        const mapping = design.mappings.find((entry) => entry.key === selected);
        if (selected !== null && !mapping)
          throw new ApiError(400, "invalid_request");
        let resetValid = false,
          keepValid = false;
        const issues: string[] = [];
        if (sourceIssue) issues.push(sourceIssue);
        if (mapping && !sourceIssue) {
          try {
            await validate(
              client,
              scope,
              await replaced(client, scope, itemSource, item, mapping, false),
            );
            resetValid = true;
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 422)
              throw error;
            issues.push(
              error instanceof ThemeInputError
                ? error.message
                : "새 디자인에 문구·사진을 그대로 적용할 수 없습니다. 필수 입력·필드·자산을 확인하세요.",
            );
          }
          try {
            await validate(
              client,
              scope,
              await replaced(client, scope, itemSource, item, mapping, true),
            );
            keepValid = true;
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 422)
              throw error;
            issues.push("현재 보정을 새 디자인에 유지할 수 없습니다.");
          }
        } else if (!choice)
          issues.push("대응 그래픽을 선택하거나 이 항목의 제외를 명시하세요.");
        rows.push({
          itemId: item.id,
          title: item.title,
          current: {
            graphicId: ref.id,
            revision: ref.revision,
            variantId: isCuesheetHtml(item) ? null : item.instance.variantId,
            ...(isCuesheetHtml(item)
              ? { kind: "html" as const, htmlStep: item.htmlStep }
              : {}),
          },
          suggestedMappingKey: suggested,
          selectedMappingKey: selected,
          reason: suggested
            ? "matched"
            : source.length > 1 || candidates.length > 1
              ? "ambiguous"
              : "unmapped",
          excluded: choice?.mappingKey === null,
          resetValid,
          keepValid,
          issues,
        });
      }
      return {
        cuesheetId: id,
        revision: current.cuesheet.revision,
        design,
        sourceDesign: previous,
        ...sources,
        rows,
      };
    });
  }
  apply(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = cuesheetDesignApplyRequestSchema.parse(value);
    const identity = [
      scope.workspaceId,
      scope.actorId,
      "cuesheet.design.apply",
      key,
    ];
    const hash = createHash("sha256")
      .update(canonicalJson({ id, ...request }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: CuesheetRecord;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (
          prior.rows[0].target_id !== id ||
          prior.rows[0].after_revision !== request.expectedRevision + 1
        )
          throw Error("cuesheet_design_audit_integrity");
        return checkedCueRecord(
          prior.rows[0].result,
          scope.workspaceId,
          id,
          prior.rows[0].after_revision,
        );
      }
      const current = await read(
        client,
        scope,
        id,
        request.expectedRevision,
        true,
      );
      const design = await release(
        client,
        scope.workspaceId,
        current.cuesheet.programId as string,
        request.design,
      );
      const sources = await itemSources(client, scope, current);
      const graphics = current.items.filter(isDesignUsage);
      const choices = choicesMap(request.choices, graphics, true);
      let items: CuesheetItem[] = [];
      const changed: string[] = ["designRef", "designExcludedItemIds"];
      const excluded: string[] = [];
      const sourceRefs: [
        string,
        NonNullable<Cuesheet["designSourceRefs"]>[string],
      ][] = [];
      for (const item of current.items) {
        if (!isDesignUsage(item)) {
          items.push(item);
          continue;
        }
        const choice = choices.get(item.id);
        if (!choice && !isCuesheetHtml(item))
          throw new ApiError(400, "invalid_request");
        // Older clients submitted native rows only. Missing HTML choices preserve
        // that exact item and its lineage rather than applying an inferred role.
        if (!choice || choice.mappingKey === null) {
          items.push(item);
          excluded.push(item.id);
          const originalSource = cuesheetItemDesignSource(
            current.cuesheet,
            item.id,
          );
          if (originalSource !== undefined)
            sourceRefs.push([item.id, originalSource]);
          continue;
        }
        const mapping = design.mappings.find(
          (entry) => entry.key === choice.mappingKey,
        );
        if (!mapping) throw new ApiError(400, "invalid_request");
        if (Object.hasOwn(sources.sourceIssues, item.id))
          throw new ApiError(422, "usage_invalid");
        const next = await replaced(
          client,
          scope,
          sources.itemSourceDesigns[item.id] ?? null,
          item,
          mapping,
          choice.keepOverrides,
        );
        await validate(client, scope, next);
        items.push(next);
        changed.push(
          `items/${item.id.replaceAll("~", "~0").replaceAll("/", "~1")}/design`,
        );
      }
      items = await monotonicCuesheetItemRevisions(
        client,
        scope.workspaceId,
        id,
        current.items,
        persistedItemRevisions(current.items, items),
        current.cuesheet.revision,
      );
      // Validation finishes for the whole set before any write. Existing positions and
      // hierarchy remain untouched; one revision/operation commits all choices.
      for (const item of items) {
        if (!isDesignUsage(item) || excluded.includes(item.id)) continue;
        await client.query(
          `UPDATE v2_authoring.cuesheet_items SET graphic_id=$4,graphic_revision=$5,html_id=$6,html_revision=$7,document=$8::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3`,
          [
            scope.workspaceId,
            id,
            item.id,
            isCuesheetHtml(item) ? null : item.instance.definitionRef.id,
            isCuesheetHtml(item) ? null : item.instance.definitionRef.revision,
            isCuesheetHtml(item) ? item.ref.id : null,
            isCuesheetHtml(item) ? item.ref.revision : null,
            JSON.stringify(item),
          ],
        );
      }
      const cuesheet = {
        ...current.cuesheet,
        revision: current.cuesheet.revision + 1,
        structureRevision: nextItemRevision(
          current.cuesheet.structureRevision ?? 1,
        ),
        fieldVersions: persistedFieldVersions(
          current.cuesheet.fieldVersions,
          current.items,
          items,
        ),
        designRef: request.design,
        designExcludedItemIds: excluded,
        designSourceRefs: Object.fromEntries(sourceRefs),
      };
      await client.query(
        `UPDATE v2_authoring.cuesheets SET revision=$3,document=$4::jsonb,updated_at=now() WHERE workspace_id=$1 AND id=$2`,
        [scope.workspaceId, id, cuesheet.revision, JSON.stringify(cuesheet)],
      );
      await deliverPlayoutSourceChange(
        client,
        scope.workspaceId,
        id,
        cuesheet.revision,
      );
      await trackSectionChanges(client, scope, id, current.items, items);
      const result = checkedCueRecord(
        { cuesheet, items },
        scope.workspaceId,
        id,
        request.expectedRevision + 1,
      );
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ...identity,
          id,
          current.cuesheet.revision,
          cuesheet.revision,
          changed,
        ],
      );
      return result;
    });
  }
  operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
      const result = await client.query<{
        result: CuesheetRecord;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action='cuesheet.design.apply' AND o.key=$3`,
        [scope.workspaceId, scope.actorId, key],
      );
      if (result.rows[0]) {
        if (
          !result.rows[0].target_id ||
          !Number.isSafeInteger(result.rows[0].after_revision)
        )
          throw Error("cuesheet_design_audit_integrity");
        checkedCueRecord(
          result.rows[0].result,
          scope.workspaceId,
          result.rows[0].target_id,
          result.rows[0].after_revision,
        );
      }
      return result.rows[0]
        ? {
            status: "committed" as const,
            action: "cuesheet.design.apply" as const,
            key,
            result: result.rows[0].result,
          }
        : { status: "unknown" as const };
    });
  }
}
export function registerCuesheetDesignRoutes(app: FastifyInstance, pool: Pool) {
  const store = new CuesheetDesignStore(pool);
  const params = z.object({ workspaceId: resourceId, cuesheetId: resourceId });
  const base = "/api/v2/workspaces/:workspaceId/cuesheets/:cuesheetId";
  app.post(`${base}/design-plan`, async (request) => {
    const { workspaceId, cuesheetId } = params.parse(request.params);
    return store.plan(
      { workspaceId, actorId: request.actorId, actorLabel: request.actorLabel },
      cuesheetId,
      request.body,
    );
  });
  app.post(`${base}/design-apply`, async (request) => {
    const { workspaceId, cuesheetId } = params.parse(request.params);
    return store.apply(
      { workspaceId, actorId: request.actorId, actorLabel: request.actorLabel },
      cuesheetId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
