import { createHash } from "node:crypto";
import {
  type CatalogRecord,
  type CatalogResource,
  type CatalogSummary,
  canonicalJson,
  catalogApiSchemas,
  catalogHistoryQuerySchema,
  catalogKindSchema,
  catalogOperationActionSchema,
  catalogPageQuerySchema,
  catalogReceiptSchema,
  catalogRecordSchema,
  catalogReviewQuerySchema,
  createCatalogRequestSchema,
  htmlLibraryQuerySchema,
  htmlPluginSchema,
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
  htmlRequiredImages,
  htmlRevisionsQuerySchema,
  publishHtmlRequestSchema,
  saveCatalogRequestSchema,
  shareCatalogRequestSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AssetFiles } from "./asset-files";
import {
  checkCatalogAssetDisclosure,
  grantCatalogAssets,
  reviewCatalogAssets,
} from "./catalog-asset-review";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { validateHtmlFonts, validateHtmlImages } from "./html-assets";
import { assertHtmlValidation } from "./html-validation-candidate";
import type { HtmlValidationService } from "./html-validations";
import { checkedJsonPage, storedPageWindow } from "./json-page-budget";
import {
  checkManagementRevision,
  ManagementOperations,
} from "./management-operations";
import { validateProgramLinks } from "./program-references";
import { type AccessRow, resourceAccess } from "./resource-access";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import {
  recordResourceCreation,
  snapshotResourceSource,
} from "./resource-provenance";
import { authorize, type WorkspaceScope } from "./workspaces";

export const catalogActionSchema = catalogOperationActionSchema;
type Action = z.infer<typeof catalogActionSchema>;
type Row = AccessRow & {
  id: string;
  revision: string;
  document: CatalogResource;
  updated_at: Date;
  shared_source_id: string | null;
  shared_source_revision: string | null;
};
const kindSchema = catalogKindSchema;
const createRequest = createCatalogRequestSchema;
const saveRequest = saveCatalogRequestSchema;
const checkedRecord = (value: unknown, workspaceId: string): CatalogRecord => {
  const result = catalogRecordSchema.safeParse(value);
  if (!result.success || result.data.workspaceId !== workspaceId)
    throw Error("catalog_record_integrity");
  return result.data;
};
const checkedPublication = (
  value: unknown,
  workspaceId: string,
  id?: string,
  revision?: number,
) => {
  const result = htmlPublicationSchema.safeParse(value);
  if (
    !result.success ||
    result.data.workspaceId !== workspaceId ||
    (id !== undefined && result.data.id !== id) ||
    (revision !== undefined && result.data.revision !== revision)
  )
    throw Error("catalog_publication_integrity");
  return result.data;
};
const record = (workspaceId: string, row: Row): CatalogRecord =>
  checkedRecord(
    {
      id: row.id,
      workspaceId,
      revision: Number(row.revision),
      value: row.document,
      access: resourceAccess(row),
      updatedAt: row.updated_at.toISOString(),
      ...(row.shared_source_id
        ? {
            sharedFrom: {
              id: row.shared_source_id,
              revision: Number(row.shared_source_revision),
            },
          }
        : {}),
    },
    workspaceId,
  );

export class CatalogStore {
  validation?: HtmlValidationService;
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}
  htmlPublication(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
        [scope.workspaceId, id, revision],
      );
      if (!rows.rows[0]) throw new ApiError(404, "not_found");
      return checkedPublication(
        rows.rows[0].document,
        scope.workspaceId,
        id,
        revision,
      );
    });
  }
  htmlLibrary(
    scope: WorkspaceScope,
    query: z.infer<typeof htmlLibraryQuerySchema>,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<{
        id: string;
        revision: string | number;
        document: Record<string, unknown>;
        width: number;
        height: number;
        field_count: number;
        step_count: number;
      }>(
        `SELECT id, revision, document-'document' AS document,
          (document->'document'->'layout'->'grid'->>'width')::int AS width,
          (document->'document'->'layout'->'grid'->>'height')::int AS height,
          jsonb_array_length(document->'document'->'fields') AS field_count,
          jsonb_array_length(document->'document'->'steps') AS step_count
         FROM (SELECT DISTINCT ON (id) id,document,revision FROM v2_authoring.html_catalog_publications
           WHERE workspace_id=$1 ORDER BY id,revision DESC) latest
         WHERE ${activeResourceSql("html", "$1", "latest.id")} AND ($2::text IS NULL OR id COLLATE "C">$2) AND strpos(lower(document->>'title'),lower($3))>0
           AND CASE WHEN $6='common' THEN document->>'programId' IS NULL
             WHEN $6='program' THEN (document->>'programId'=$4 OR document->>'programId' IS NULL)
             WHEN $6='all' THEN true
             ELSE ($4::text IS NULL OR document->>'programId'=$4) END
         ORDER BY id COLLATE "C" LIMIT $5`,
        [
          scope.workspaceId,
          query.after ?? null,
          query.q,
          query.programId ?? null,
          query.limit + 1,
          query.programScope ?? null,
        ],
      );
      const items = rows.rows.slice(0, query.limit).map((row) => {
        const parsed = htmlPublicationSummarySchema.safeParse({
          ...row.document,
          width: row.width,
          height: row.height,
          fieldCount: row.field_count,
          stepCount: row.step_count,
        });
        if (
          !parsed.success ||
          parsed.data.workspaceId !== scope.workspaceId ||
          parsed.data.id !== row.id ||
          parsed.data.revision !== Number(row.revision)
        )
          throw Error("catalog_publication_integrity");
        return parsed.data;
      });
      return {
        items,
        nextCursor:
          rows.rows.length > query.limit
            ? (rows.rows[query.limit - 1]?.id ?? null)
            : null,
      };
    });
  }
  htmlPublicationRevisions(
    scope: WorkspaceScope,
    id: string,
    before: number | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await authorize(client, scope, ["draft.read"]);
      const exists = await client.query(
        "SELECT 1 FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 LIMIT 1",
        [scope.workspaceId, id],
      );
      if (!exists.rowCount) throw new ApiError(404, "not_found");
      const sizes = await client.query<{
        revision: string | number;
        bytes: number;
      }>(
        "SELECT revision,octet_length(document::text) AS bytes FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND ($3::bigint IS NULL OR revision<$3) ORDER BY revision DESC LIMIT $4",
        [scope.workspaceId, id, before ?? null, limit + 1],
      );
      const window = storedPageWindow(sizes.rows, limit);
      const rows = await client.query<{
        document: unknown;
        revision: string | number;
      }>(
        "SELECT document,revision FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND ($3::bigint IS NULL OR revision<$3) AND revision=ANY($5::bigint[]) ORDER BY revision DESC LIMIT $4",
        [
          scope.workspaceId,
          id,
          before ?? null,
          limit + 1,
          window.selected.map((row) => row.revision),
        ],
      );
      if (rows.rows.length !== window.selected.length)
        throw Error("catalog_publication_integrity");
      const checked = rows.rows.map((r) =>
        checkedPublication(
          r.document,
          scope.workspaceId,
          id,
          Number(r.revision),
        ),
      );
      const items = checked.slice(0, window.count);
      return checkedJsonPage({
        items,
        nextCursor: window.hasMore ? (items.at(-1)?.revision ?? null) : null,
      });
    });
  }
  /** Internal transaction reader; callers must authorize workspace access first. */
  async read(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ) {
    const result = await client.query<Row>(
      `SELECT id,revision,document,access_scope,owner_actor_id,updated_at,shared_source_id,shared_source_revision
      FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id=$2
      AND (access_scope='workspace' OR owner_actor_id=$3) ${lock ? "FOR UPDATE" : "FOR SHARE"}`,
      [scope.workspaceId, id, scope.actorId],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    await assertResourceActive(
      client,
      scope.workspaceId,
      result.rows[0].document.kind,
      id,
    );
    return record(scope.workspaceId, result.rows[0]);
  }
  list(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    after: string | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<
        Omit<Row, "document"> & {
          kind: CatalogResource["kind"];
          title: string;
          width: number;
          height: number;
        }
      >(
        `SELECT id,revision,access_scope,owner_actor_id,updated_at,kind,shared_source_id,shared_source_revision, document->>'title' AS title,
          (document->>'width')::int AS width,(document->>'height')::int AS height
         FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND kind=$2
         AND ${activeResourceSql("catalog_resources.kind", "catalog_resources.workspace_id", "catalog_resources.id", true)}
         AND (access_scope='workspace' OR owner_actor_id=$3) AND ($4::text IS NULL OR id COLLATE "C" > $4)
         ORDER BY id COLLATE "C" LIMIT $5`,
        [scope.workspaceId, kind, scope.actorId, after ?? null, limit + 1],
      );
      const items: CatalogSummary[] = result.rows
        .slice(0, limit)
        .map((row) => ({
          id: row.id,
          workspaceId: scope.workspaceId,
          revision: Number(row.revision),
          kind: row.kind,
          title: row.title,
          width: row.width,
          height: row.height,
          access: resourceAccess(row),
          updatedAt: row.updated_at.toISOString(),
          ...(row.shared_source_id
            ? {
                sharedFrom: {
                  id: row.shared_source_id,
                  revision: Number(row.shared_source_revision),
                },
              }
            : {}),
        }));
      return {
        items,
        nextCursor:
          result.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }
  get(scope: WorkspaceScope, kind: CatalogResource["kind"], id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await this.read(client, scope, id);
      if (result.value.kind !== kind) throw new ApiError(404, "not_found");
      return result;
    });
  }
  async publications(scope: WorkspaceScope, id: string) {
    const page = await this.catalogHistory(
      scope,
      id,
      null,
      { after: 0, limit: 100 },
      true,
    );
    return catalogApiSchemas.Publications.parse({ items: page.items });
  }
  async publicationsPage(
    scope: WorkspaceScope,
    id: string,
    query: z.infer<typeof catalogHistoryQuerySchema>,
  ) {
    return catalogApiSchemas.SourcePublicationsPage.parse(
      await this.catalogHistory(scope, id, null, query),
    );
  }
  async shares(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    id: string,
  ) {
    const page = await this.catalogHistory(
      scope,
      id,
      kind,
      { after: 0, limit: 100 },
      true,
    );
    return catalogApiSchemas.Shares.parse({ items: page.items });
  }
  async sharesPage(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    id: string,
    query: z.infer<typeof catalogHistoryQuerySchema>,
  ) {
    return catalogApiSchemas.SharesPage.parse(
      await this.catalogHistory(scope, id, kind, query),
    );
  }
  private catalogHistory(
    scope: WorkspaceScope,
    id: string,
    kind: CatalogResource["kind"] | null,
    query: z.infer<typeof catalogHistoryQuerySchema>,
    legacy = false,
  ) {
    return transaction(this.pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await authorize(client, scope, ["draft.read"]);
      if (kind && (await this.read(client, scope, id)).value.kind !== kind)
        throw new ApiError(404, "not_found");
      // These SQL identifiers are fixed server constants, never request input.
      const table = kind ? "catalog_resources" : "html_catalog_publications";
      const source = kind ? "shared_source_id" : "id";
      const cursor = kind ? "shared_source_revision" : "revision";
      const upper = await client.query<{ revision: string }>(
        `SELECT COALESCE(MAX(${cursor}),0) AS revision FROM v2_authoring.${table} WHERE workspace_id=$1 AND ${source}=$2`,
        [scope.workspaceId, id],
      );
      const maximum = Number(upper.rows[0]?.revision);
      if (!Number.isSafeInteger(maximum) || maximum < 0)
        throw Error("catalog_history_integrity");
      const throughRevision = query.through ?? maximum;
      if (throughRevision > maximum || query.after > throughRevision)
        throw new ApiError(400, "invalid_request");
      const sizes = await client.query<{ revision: string; bytes: string }>(
        `SELECT ${cursor} AS revision,octet_length(${kind ? "row_to_json(t)::text" : "document::text"}) AS bytes
         FROM v2_authoring.${table} t WHERE workspace_id=$1 AND ${source}=$2
         AND ${cursor}>$3 AND ${cursor}<=$4 ORDER BY ${cursor} LIMIT $5`,
        [scope.workspaceId, id, query.after, throughRevision, query.limit + 1],
      );
      const window = storedPageWindow(sizes.rows, query.limit);
      // The old endpoint promises the complete list: reject before materializing documents.
      if (legacy && window.hasMore)
        throw new ApiError(413, "payload_too_large");
      const rows = await client.query<Row>(
        `SELECT * FROM v2_authoring.${table} WHERE workspace_id=$1 AND ${source}=$2
         AND ${cursor}=ANY($3::bigint[]) ORDER BY ${cursor}`,
        [scope.workspaceId, id, window.selected.map((r) => r.revision)],
      );
      if (rows.rows.length !== window.selected.length)
        throw Error("catalog_history_integrity");
      const checked = rows.rows.map((row, i) => {
        const expected = Number(window.selected[i]?.revision);
        if (!kind)
          return checkedPublication(
            row.document,
            scope.workspaceId,
            id,
            expected,
          );
        const copy = record(scope.workspaceId, row);
        if (
          copy.value.kind !== kind ||
          copy.sharedFrom?.id !== id ||
          copy.sharedFrom.revision !== expected ||
          copy.access.scope !== "workspace" ||
          copy.revision !== 1
        )
          throw Error("catalog_share_integrity");
        return copy;
      });
      return checkedJsonPage({
        items: checked.slice(0, window.count),
        nextCursor: window.hasMore
          ? Number(window.selected[window.count - 1]?.revision)
          : null,
        throughRevision,
      });
    });
  }
  async share(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    id: string,
    key: string,
    input: unknown,
  ) {
    const request = shareCatalogRequestSchema.parse(input);
    // Replays also require current access to the authoring source.
    await this.get(scope, kind, id);
    return new ManagementOperations(this.pool, [
      "draft.read",
      "draft.edit",
      ...(request.disclosure ? ["asset.use" as const] : []),
    ]).write(
      { scope, action: "catalog.share", key, targetId: id },
      { kind, ...request },
      async (client) => {
        const source = await this.read(client, scope, id, true);
        if (source.value.kind !== kind || source.sharedFrom)
          throw new ApiError(400, "invalid_request");
        checkManagementRevision(source.revision, request.expectedRevision);
        const review = await reviewCatalogAssets(
          client,
          scope,
          source,
          "share",
          this.files,
        );
        checkCatalogAssetDisclosure(review, request.disclosure);
        const prior = await client.query<Row>(
          "SELECT * FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND shared_source_id=$2 AND shared_source_revision=$3",
          [scope.workspaceId, id, source.revision],
        );
        if (prior.rows[0])
          return {
            result: record(scope.workspaceId, prior.rows[0]),
            beforeRevision: source.revision,
            afterRevision: source.revision,
            changedSections: [],
          };
        await client.query(
          `INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id,shared_source_id,shared_source_revision)
           VALUES($1,$2,$3,1,$4::jsonb,'workspace',$5,$6,$7)`,
          [
            scope.workspaceId,
            request.id,
            kind,
            JSON.stringify(source.value),
            scope.actorId,
            id,
            source.revision,
          ],
        );
        await recordResourceCreation(
          client,
          scope,
          kind,
          request.id,
          await snapshotResourceSource(client, {
            workspaceId: scope.workspaceId,
            kind,
            id,
            revision: source.revision,
            title: source.value.title,
            description: source.value.description,
          }),
        );
        await grantCatalogAssets(client, scope, review, {
          kind: "snapshot",
          id: request.id,
        });
        return {
          result: await this.read(client, scope, request.id),
          beforeRevision: source.revision,
          afterRevision: source.revision,
          changedSections: [
            "workspace.snapshot",
            ...(review.assets.length ? ["assets.workspace_use"] : []),
          ],
        };
      },
    );
  }
  async publish(
    scope: WorkspaceScope,
    id: string,
    key: string,
    input: unknown,
  ) {
    const request = publishHtmlRequestSchema.parse(input);
    // Receipt replay must also respect current access to the private source.
    await this.get(scope, "html", id);
    let validationId = request.validationId;
    // Old API callers still receive execution validation; the original operation hash stays stable.
    const receipt = await this.operation(scope, "catalog.html.publish", key);
    if (receipt.status !== "committed" && !validationId) {
      if (!this.validation)
        throw new ApiError(503, "html_validation_unavailable");
      validationId = await this.validation.ensure(
        scope,
        id,
        {
          expectedRevision: request.expectedRevision,
          programId: request.programId,
        },
        key,
      );
    }
    return new ManagementOperations(this.pool, [
      "draft.read",
      "graphic.publish",
      ...(request.disclosure ? ["asset.use" as const] : []),
    ]).write(
      { scope, action: "catalog.html.publish", key, targetId: id },
      request,
      async (client) => {
        const source = await this.read(client, scope, id, true);
        if (source.sharedFrom) throw new ApiError(403, "forbidden");
        checkManagementRevision(source.revision, request.expectedRevision);
        const value = htmlPluginSchema.parse(source.value);
        if (!value.document?.html.trim())
          throw new ApiError(400, "invalid_request");
        if (request.programId)
          await validateProgramLinks(client, scope.workspaceId, [
            request.programId,
          ]);
        const prior = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND source_revision=$3",
          [scope.workspaceId, id, source.revision],
        );
        if (prior.rows[0]) throw new ApiError(409, "revision_conflict");
        const latest = await client.query<{ revision: number; now: Date }>(
          "SELECT COALESCE(MAX(revision),0)::float8 AS revision, clock_timestamp() AS now FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id],
        );
        const revision = (latest.rows[0]?.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision))
          throw new ApiError(409, "revision_conflict");
        const review = await reviewCatalogAssets(
          client,
          scope,
          source,
          "publication",
          this.files,
        );
        checkCatalogAssetDisclosure(review, request.disclosure);
        await assertHtmlValidation(
          client,
          scope,
          source,
          request.programId,
          validationId,
          this.files,
        );
        const publication = {
          id,
          workspaceId: scope.workspaceId,
          revision,
          sourceVersion: source.revision,
          validationId,
          programId: request.programId,
          title: value.title,
          document: value.document,
          createdAt: latest.rows[0]?.now.toISOString(),
        };
        await client.query(
          "INSERT INTO v2_authoring.html_catalog_publications(workspace_id,id,revision,source_revision,document) VALUES($1,$2,$3,$4,$5::jsonb)",
          [
            scope.workspaceId,
            id,
            revision,
            source.revision,
            JSON.stringify(publication),
          ],
        );
        await grantCatalogAssets(client, scope, review, {
          kind: "publication",
          id,
          revision,
        });
        return {
          result: publication,
          beforeRevision: revision - 1,
          afterRevision: revision,
          changedSections: [
            "html.publication",
            ...(review.assets.length ? ["assets.workspace_use"] : []),
          ],
        };
      },
    );
  }
  assetReview(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    id: string,
    expected: number,
    purpose: "publication" | "share",
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        purpose === "publication" ? "graphic.publish" : "draft.edit",
      ]);
      const source = await this.read(client, scope, id);
      if (source.value.kind !== kind) throw new ApiError(404, "not_found");
      if (source.sharedFrom || (purpose === "publication" && kind !== "html"))
        throw new ApiError(403, "forbidden");
      checkManagementRevision(source.revision, expected);
      return reviewCatalogAssets(client, scope, source, purpose, this.files);
    });
  }
  operation(scope: WorkspaceScope, action: Action, key: string) {
    return transaction(this.pool, (client) =>
      this.readOperation(client, scope, action, key),
    );
  }
  async readOperation(
    client: PoolClient,
    scope: WorkspaceScope,
    action: Action,
    key: string,
    onAssets?: (required: boolean) => void,
  ) {
    await authorize(client, scope, [
      "draft.read",
      action === "catalog.html.publish" ? "graphic.publish" : "draft.edit",
    ]);
    const prior = await client.query<{
      result: CatalogRecord | ReturnType<typeof htmlPublicationSchema.parse>;
    }>(
      "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
      [scope.workspaceId, scope.actorId, action, key],
    );
    const previous = prior.rows[0];
    if (!previous) return { status: "unknown" as const };
    const checked = catalogReceiptSchema.safeParse({
      status: "committed",
      action,
      key,
      result: previous.result,
    });
    if (
      !checked.success ||
      checked.data.status !== "committed" ||
      checked.data.result.workspaceId !== scope.workspaceId
    )
      throw Error("catalog_receipt_integrity");
    const value = checked.data.result;
    const sourceId =
      action === "catalog.share" && "sharedFrom" in value
        ? value.sharedFrom?.id
        : value.id;
    if (!sourceId) throw new ApiError(503, "asset_unavailable");
    const source = await this.read(client, scope, sourceId);
    const document =
      "document" in value
        ? value.document
        : value.value.kind === "html"
          ? value.value.document
          : undefined;
    const required = !!(
      document?.fonts?.length ||
      htmlRequiredImages(document ?? { values: {} }).length
    );
    onAssets?.(required);
    if (required) await authorize(client, scope, ["asset.use"]);
    void source;
    return checked.data;
  }

  write(
    scope: WorkspaceScope,
    kind: CatalogResource["kind"],
    id: string | null,
    key: string,
    value: unknown,
  ) {
    const request =
      id === null ? createRequest.parse(value) : saveRequest.parse(value);
    if (request.value.kind !== kind) throw new ApiError(400, "invalid_request");
    const target = id ?? (request as z.infer<typeof createRequest>).id;
    const action: Action = id === null ? "catalog.create" : "catalog.save";
    const identity = [scope.workspaceId, scope.actorId, action, key];
    const hash = createHash("sha256")
      .update(canonicalJson({ kind, target, request }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      if (request.value.programId)
        await validateProgramLinks(client, scope.workspaceId, [
          request.value.programId,
        ]);
      const size =
        request.value.kind === "grid"
          ? request.value.document
          : request.value.document?.layout.grid;
      if (
        size &&
        (size.width !== request.value.width ||
          size.height !== request.value.height)
      )
        throw new ApiError(400, "invalid_request");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: CatalogRecord;
      }>(
        `SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
        identity,
      );
      if (prior.rows[0]) {
        const result = checkedRecord(prior.rows[0].result, scope.workspaceId);
        await this.read(client, scope, result.id);
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (result.id !== target || result.value.kind !== kind)
          throw Error("catalog_receipt_integrity");
        return result;
      }
      let before: number | null = null;
      const existingSource =
        "id" in request ? null : await this.read(client, scope, target, true);
      if (request.value.kind === "html") {
        await validateHtmlFonts(
          client,
          scope,
          request.value.document?.fonts ?? [],
          this.files,
          "id" in request
            ? request.scope
            : (existingSource?.access.scope ?? "workspace"),
        );
        await validateHtmlImages(
          client,
          scope,
          htmlRequiredImages(request.value.document ?? { values: {} }),
          "id" in request
            ? request.scope
            : (existingSource?.access.scope ?? "workspace"),
          { files: this.files },
        );
      }
      if ("id" in request) {
        await client.query(
          `INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id)
          VALUES($1,$2,$3,1,$4::jsonb,$5,$6)`,
          [
            scope.workspaceId,
            target,
            kind,
            JSON.stringify(request.value),
            request.scope,
            scope.actorId,
          ],
        );
        let source = null;
        if (request.source) {
          const original = await this.read(client, scope, request.source.id);
          if (original.value.kind !== kind)
            throw new ApiError(404, "not_found");
          checkManagementRevision(original.revision, request.source.revision);
          source = await snapshotResourceSource(client, {
            workspaceId: scope.workspaceId,
            kind,
            id: original.id,
            revision: original.revision,
            title: original.value.title,
            description: original.value.description,
          });
        }
        await recordResourceCreation(client, scope, kind, target, source);
      } else {
        const current = existingSource;
        if (!current) throw new ApiError(404, "not_found");
        if (current.sharedFrom) throw new ApiError(403, "forbidden");
        if (current.value.kind !== kind) throw new ApiError(404, "not_found");
        if (
          current.revision !== request.expectedRevision ||
          current.revision === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(409, "revision_conflict", current.revision);
        before = current.revision;
        await client.query(
          `UPDATE v2_authoring.catalog_resources SET document=$3::jsonb,revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, target, JSON.stringify(request.value)],
        );
      }
      const result = await this.read(client, scope, target);
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ...identity,
          target,
          before,
          result.revision,
          [id === null ? "created" : "content"],
        ],
      );
      return result;
    });
  }
}
export function registerCatalogRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  const store = new CatalogStore(pool, files);
  const libraryBase = "/api/v2/workspaces/:workspaceId/html-publications";
  app.get(libraryBase, (request) => {
    const p = z.object({ workspaceId: resourceId }).parse(request.params);
    const q = htmlLibraryQuerySchema.parse(request.query);
    return store.htmlLibrary(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      q,
    );
  });
  app.get(`${libraryBase}/:id/revisions/:revision`, (request) => {
    const p = z
      .object({
        workspaceId: resourceId,
        id: resourceId,
        revision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      })
      .parse(request.params);
    return store.htmlPublication(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.id,
      p.revision,
    );
  });
  app.get(`${libraryBase}/:id/revisions`, (request) => {
    const p = z
      .object({ workspaceId: resourceId, id: resourceId })
      .parse(request.params);
    const q = htmlRevisionsQuerySchema.parse(request.query);
    return store.htmlPublicationRevisions(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.id,
      q.before,
      q.limit,
    );
  });
  const base = "/api/v2/workspaces/:workspaceId/catalog/:kind";
  const params = z.object({ workspaceId: resourceId, kind: kindSchema });
  app.get(base, (request) => {
    const p = params.parse(request.params);
    const q = catalogPageQuerySchema.parse(request.query);
    return store.list(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      q.after,
      q.limit,
    );
  });
  app.get(`${base}/:id`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    return store.get(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
    );
  });
  app.get(`${base}/:id/publications`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    if (p.kind !== "html") throw new ApiError(404, "not_found");
    return store.publications(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.id,
    );
  });
  app.get(`${base}/:id/publications/page`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    if (p.kind !== "html") throw new ApiError(404, "not_found");
    return store.publicationsPage(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.id,
      catalogHistoryQuerySchema.parse(request.query),
    );
  });
  app.get(`${base}/:id/shares/page`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    return store.sharesPage(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
      catalogHistoryQuerySchema.parse(request.query),
    );
  });
  app.get(`${base}/:id/assets-review`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    const q = catalogReviewQuerySchema.parse(request.query);
    return store.assetReview(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
      q.expectedRevision,
      q.purpose,
    );
  });
  app.get(`${base}/:id/shares`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    return store.shares(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
    );
  });
  app.post(`${base}/:id/shares`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    return store.share(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/:id/publications`, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    if (p.kind !== "html") throw new ApiError(404, "not_found");
    return store.publish(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.id,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(base, { bodyLimit: 24 * 1024 * 1024 }, async (request, reply) => {
    const p = params.parse(request.params);
    return reply
      .code(201)
      .send(
        await store.write(
          { workspaceId: p.workspaceId, actorId: request.actorId },
          p.kind,
          null,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  app.put(`${base}/:id`, { bodyLimit: 24 * 1024 * 1024 }, (request) => {
    const p = params.extend({ id: resourceId }).parse(request.params);
    return store.write(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.kind,
      p.id,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
