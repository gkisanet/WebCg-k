import { createHash } from "node:crypto";
import {
  type bundleActionSchema,
  bundleCreateRequestSchema,
  bundleGetQuerySchema,
  bundleListQuerySchema,
  bundleMappingMatches,
  bundleOpenDraftRequestSchema,
  bundlePublishDraftRequestSchema,
  bundleReleaseQuerySchema,
  bundleSaveDraftRequestSchema,
  canonicalJson,
  type GraphicBundle,
  type GraphicBundleDraft,
  htmlRequiredImages,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicBundle,
  parseGraphicBundleDraft,
  type parseGraphicPublication,
  resolveHtmlCuesheetUsage,
  validateGraphicUsage,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { checkedNativePublication } from "./authoring-integrity";
import { transaction } from "./db";
import {
  checkBundleOperation,
  checkedBundle,
  checkedBundleDraft,
  checkedDesignHtmlPublication,
  checkedDesignRelease,
} from "./design-library-integrity";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { validateHtmlImages } from "./html-assets";
import { validateProgramLinks } from "./program-references";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import { recordResourceCreation } from "./resource-provenance";
import { validateUsageAssets } from "./usage-assets";
import { authorize, type WorkspaceScope } from "./workspaces";

export { bundleActionSchema } from "@webcg/contracts";

type BundleAction = z.infer<typeof bundleActionSchema>;
const createRequest = bundleCreateRequestSchema,
  openDraftRequest = bundleOpenDraftRequestSchema,
  saveDraftRequest = bundleSaveDraftRequestSchema,
  publishDraftRequest = bundlePublishDraftRequestSchema;
const params = z.object({ workspaceId: resourceId, bundleId: resourceId });
function isPublishing(action: BundleAction) {
  return action === "bundle.publish" || action === "bundle.release.publish";
}
function checkRevision(current: number, expected: number | null) {
  if (current !== expected || current === Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict", current);
}
async function now(client: PoolClient) {
  const result = await client.query<{ now: Date }>("SELECT now() AS now");
  if (!result.rows[0]) throw new Error("database_time_missing");
  return result.rows[0].now.toISOString();
}
async function readRelease(
  client: PoolClient,
  workspaceId: string,
  id: string,
  revision?: number,
): Promise<GraphicBundle> {
  const result = await client.query<{ document: unknown; revision: number }>(
    `SELECT document,revision::float8 AS revision FROM v2_authoring.graphic_bundles WHERE workspace_id=$1 AND id=$2
     AND ($3::bigint IS NULL OR revision=$3) ORDER BY revision DESC LIMIT 1`,
    [workspaceId, id, revision ?? null],
  );
  if (!result.rows[0]) throw new ApiError(404, "not_found");
  return checkedBundle(
    result.rows[0].document,
    workspaceId,
    id,
    result.rows[0].revision,
  );
}
async function readDraft(
  client: PoolClient,
  workspaceId: string,
  id: string,
  lock = false,
): Promise<GraphicBundleDraft | null> {
  const result = await client.query<{
    document: unknown;
    revision: number;
    source_revision: number;
  }>(
    `SELECT document,revision::float8 AS revision,source_revision::float8 AS source_revision FROM v2_authoring.graphic_bundle_drafts WHERE workspace_id=$1 AND id=$2 ${lock ? "FOR UPDATE" : ""}`,
    [workspaceId, id],
  );
  const row = result.rows[0];
  if (!row) return null;
  const draft = checkedBundleDraft(row.document, workspaceId, id, row.revision);
  if (draft.sourceRevision !== row.source_revision)
    throw Error("bundle_draft_source_integrity");
  return draft;
}
async function writeDraft(client: PoolClient, draft: GraphicBundleDraft) {
  await client.query(
    `INSERT INTO v2_authoring.graphic_bundle_drafts(workspace_id,id,revision,source_revision,document,updated_at)
     VALUES($1,$2,$3,$4,$5::jsonb,$6)
     ON CONFLICT(workspace_id,id) DO UPDATE SET revision=EXCLUDED.revision,source_revision=EXCLUDED.source_revision,document=EXCLUDED.document,updated_at=EXCLUDED.updated_at`,
    [
      draft.workspaceId,
      draft.id,
      draft.revision,
      draft.sourceRevision,
      JSON.stringify(draft),
      draft.updatedAt,
    ],
  );
}
async function writeRelease(client: PoolClient, bundle: GraphicBundle) {
  await client.query(
    "INSERT INTO v2_authoring.graphic_bundles(workspace_id,id,revision,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
    [
      bundle.workspaceId,
      bundle.id,
      bundle.revision,
      JSON.stringify(bundle),
      bundle.createdAt,
    ],
  );
}
/** Bundles are reusable templates: required values may remain absent, while every
 * provided value, fixed publication, role binding and asset must stay valid. */
async function validateContents(
  client: PoolClient,
  scope: WorkspaceScope,
  bundle: GraphicBundle | GraphicBundleDraft,
) {
  await validateProgramLinks(
    client,
    scope.workspaceId,
    bundle.programId ? [bundle.programId] : [],
  );
  if (bundle.designRef) {
    const result = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2 AND design_id=$3 AND revision=$4",
      [
        scope.workspaceId,
        bundle.programId,
        bundle.designRef.id,
        bundle.designRef.revision,
      ],
    );
    if (!result.rows[0]) throw new ApiError(422, "publication_missing");
    const design = checkedDesignRelease(
      result.rows[0].document,
      bundle.programId as string,
      bundle.designRef.id,
      bundle.designRef.revision,
    );
    for (const [itemId, slot] of Object.entries(bundle.slotKeys)) {
      const item = bundle.items.find((item) => item.id === itemId);
      const mapping = design.mappings.find((mapping) => mapping.key === slot);
      if (!item || !mapping || !bundleMappingMatches(item, mapping))
        throw new ApiError(422, "usage_invalid");
    }
  }
  const publications = new Map<
    string,
    ReturnType<typeof parseGraphicPublication>
  >();
  for (const item of bundle.items) {
    if (isCuesheetSection(item)) continue;
    if (isCuesheetHtml(item)) {
      const row = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
        [scope.workspaceId, item.ref.id, item.ref.revision],
      );
      if (!row.rows[0]) throw new ApiError(422, "publication_missing");
      const publication = checkedDesignHtmlPublication(
        row.rows[0].document,
        scope.workspaceId,
        item.ref.id,
        item.ref.revision,
      );
      let resolved: ReturnType<typeof resolveHtmlCuesheetUsage>;
      try {
        resolved = resolveHtmlCuesheetUsage(publication, item);
      } catch {
        throw new ApiError(422, "usage_invalid");
      }
      await validateHtmlImages(
        client,
        scope,
        htmlRequiredImages(resolved.document, resolved.values),
        "workspace",
      );
      continue;
    }
    const ref = item.instance.definitionRef,
      key = canonicalJson(ref);
    let publication = publications.get(key);
    if (!publication) {
      const result = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
        [scope.workspaceId, ref.id, ref.revision],
      );
      if (!result.rows[0]) throw new ApiError(422, "publication_missing");
      publication = checkedNativePublication(
        result.rows[0].document,
        scope.workspaceId,
        ref.id,
        ref.revision,
      );
      publications.set(key, publication);
    }
    try {
      validateGraphicUsage(publication, item);
    } catch {
      throw new ApiError(422, "usage_invalid");
    }
    await validateUsageAssets(client, scope, publication, item);
  }
}

export class BundleStore {
  constructor(private readonly pool: Pool) {}
  operation(scope: WorkspaceScope, action: BundleAction, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        isPublishing(action) ? "graphic.publish" : "draft.edit",
      ]);
      const result = await client.query<{
        result: unknown;
        target_id: string;
        after_revision: number;
      }>(
        "SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4",
        [scope.workspaceId, scope.actorId, action, key],
      );
      if (result.rows[0])
        checkBundleOperation(
          result.rows[0].result,
          action,
          scope.workspaceId,
          result.rows[0].target_id,
          result.rows[0].after_revision,
        );
      return result.rows[0]
        ? {
            status: "committed" as const,
            action,
            key,
            result: result.rows[0].result,
          }
        : { status: "unknown" as const };
    });
  }
  private mutate<T>(
    scope: WorkspaceScope,
    action: BundleAction,
    key: string,
    id: string,
    body: unknown,
    work: (client: PoolClient) => Promise<{
      result: T;
      before: number | null;
      after: number;
      changed: string[];
    }>,
  ) {
    const identity = [scope.workspaceId, scope.actorId, action, key];
    const hash = createHash("sha256").update(canonicalJson(body)).digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        isPublishing(action) ? "graphic.publish" : "draft.edit",
      ]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const previous = await client.query<{
        request_hash: string;
        result: T;
        target_id: string;
        after_revision: number;
      }>(
        "SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4",
        identity,
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (previous.rows[0].target_id !== id)
          throw Error("bundle_receipt_target");
        checkBundleOperation(
          previous.rows[0].result,
          action,
          scope.workspaceId,
          id,
          previous.rows[0].after_revision,
        );
        return previous.rows[0].result;
      }
      // Serialize all draft/open/publication actions for this logical bundle, including first creation.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson([scope.workspaceId, "graphic-bundle", id])],
      );
      await assertResourceActive(client, scope.workspaceId, "bundle", id);
      const { result, before, after, changed } = await work(client);
      checkBundleOperation(result, action, scope.workspaceId, id, after);
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [...identity, id, before, after, changed],
      );
      return result;
    });
  }
  create(scope: WorkspaceScope, key: string, value: unknown) {
    const body = createRequest.parse(value);
    return this.mutate(
      scope,
      "bundle.publish",
      key,
      body.id,
      body,
      async (client) => {
        const exists = await client.query<{ revision: number }>(
          "SELECT revision::float8 AS revision FROM v2_authoring.graphic_bundles WHERE workspace_id=$1 AND id=$2 ORDER BY revision DESC LIMIT 1",
          [scope.workspaceId, body.id],
        );
        if (exists.rows[0])
          throw new ApiError(409, "revision_conflict", exists.rows[0].revision);
        const bundle = parseGraphicBundle({
          ...body,
          schemaVersion: 1,
          workspaceId: scope.workspaceId,
          revision: 1,
          createdAt: await now(client),
        });
        await validateContents(client, scope, bundle);
        await writeRelease(client, bundle);
        await recordResourceCreation(client, scope, "bundle", bundle.id);
        return {
          result: { bundle },
          before: null,
          after: 1,
          changed: ["published"],
        };
      },
    );
  }
  openDraft(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const body = openDraftRequest.parse(value);
    return this.mutate(
      scope,
      "bundle.draft.open",
      key,
      id,
      { id, ...body },
      async (client) => {
        const current = await readDraft(client, scope.workspaceId, id, true);
        if (current) checkRevision(current.revision, body.expectedRevision);
        else if (body.expectedRevision !== null)
          throw new ApiError(409, "revision_conflict");
        const source = await readRelease(
          client,
          scope.workspaceId,
          id,
          body.sourceRevision,
        );
        const { createdAt: _createdAt, ...contents } = source;
        const draft = parseGraphicBundleDraft({
          ...contents,
          revision: (current?.revision ?? 0) + 1,
          sourceRevision: source.revision,
          updatedAt: await now(client),
        });
        await validateContents(client, scope, draft);
        await writeDraft(client, draft);
        return {
          result: { draft },
          before: current?.revision ?? null,
          after: draft.revision,
          changed: ["draftOpened", "sourceRevision"],
        };
      },
    );
  }
  saveDraft(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const body = saveDraftRequest.parse(value);
    return this.mutate(
      scope,
      "bundle.draft.save",
      key,
      id,
      { id, ...body },
      async (client) => {
        const current = await readDraft(client, scope.workspaceId, id, true);
        if (!current) throw new ApiError(404, "not_found");
        checkRevision(current.revision, body.expectedRevision);
        const draft = parseGraphicBundleDraft({
          ...current,
          title: body.title,
          items: body.items,
          slotKeys: body.slotKeys,
          revision: current.revision + 1,
          updatedAt: await now(client),
        });
        await validateContents(client, scope, draft);
        await writeDraft(client, draft);
        return {
          result: { draft },
          before: current.revision,
          after: draft.revision,
          changed: ["title", "items", "slotKeys"],
        };
      },
    );
  }
  publishDraft(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const body = publishDraftRequest.parse(value);
    return this.mutate(
      scope,
      "bundle.release.publish",
      key,
      id,
      { id, ...body },
      async (client) => {
        const current = await readDraft(client, scope.workspaceId, id, true);
        if (!current) throw new ApiError(404, "not_found");
        checkRevision(current.revision, body.expectedDraftRevision);
        const latest = await readRelease(client, scope.workspaceId, id);
        if (latest.revision === Number.MAX_SAFE_INTEGER)
          throw new ApiError(409, "revision_conflict", latest.revision);
        await validateContents(client, scope, current);
        const {
          sourceRevision: _sourceRevision,
          updatedAt: _updatedAt,
          ...contents
        } = current;
        const time = await now(client);
        const bundle = parseGraphicBundle({
          ...contents,
          revision: latest.revision + 1,
          createdAt: time,
        });
        await writeRelease(client, bundle);
        const draft = parseGraphicBundleDraft({
          ...current,
          revision: current.revision + 1,
          sourceRevision: bundle.revision,
          updatedAt: time,
        });
        await writeDraft(client, draft);
        return {
          result: { bundle, draft },
          before: latest.revision,
          after: bundle.revision,
          changed: ["published", "draftRevision", "sourceRevision"],
        };
      },
    );
  }
}

export function registerBundleRoutes(app: FastifyInstance, pool: Pool) {
  const store = new BundleStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/bundles";
  app.get(base, async (request) => {
    const { workspaceId } = params
      .pick({ workspaceId: true })
      .parse(request.params);
    const query = bundleListQuerySchema.parse(request.query);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      const rows = await client.query<{
        document: unknown;
        id: string;
        revision: number;
      }>(
        `SELECT document,id,revision FROM (SELECT DISTINCT ON (id COLLATE "C") id,revision::float8 AS revision,document FROM v2_authoring.graphic_bundles WHERE workspace_id=$1 ORDER BY id COLLATE "C",revision DESC) latest
         WHERE ${activeResourceSql("bundle", "$1", "latest.id")} AND ($2::text IS NULL OR id COLLATE "C" > $2) AND ($3::text IS NULL OR document->>'programId'=$3)
         AND ($4::text IS NULL OR strpos(lower(document->>'title'),lower($4))>0 OR strpos(lower(id),lower($4))>0)
         ORDER BY id COLLATE "C" LIMIT $5`,
        [
          workspaceId,
          query.after ?? null,
          query.programId ?? null,
          query.q || null,
          query.limit + 1,
        ],
      );
      const items = rows.rows
        .slice(0, query.limit)
        .map((row) =>
          checkedBundle(row.document, workspaceId, row.id, row.revision),
        );
      return {
        items,
        nextCursor:
          rows.rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  });
  app.get(`${base}/:bundleId`, async (request) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    const query = bundleGetQuerySchema.parse(request.query);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      if (query.revision === undefined)
        await assertResourceActive(client, workspaceId, "bundle", bundleId);
      return {
        bundle: await readRelease(
          client,
          workspaceId,
          bundleId,
          query.revision,
        ),
      };
    });
  });
  app.get(`${base}/:bundleId/releases`, async (request) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    const query = bundleReleaseQuerySchema.parse(request.query);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      await readRelease(client, workspaceId, bundleId);
      const rows = await client.query<{
        document: unknown;
        id: string;
        revision: number;
      }>(
        "SELECT document,id,revision::float8 AS revision FROM v2_authoring.graphic_bundles WHERE workspace_id=$1 AND id=$2 AND ($3::bigint IS NULL OR revision<$3) ORDER BY revision DESC LIMIT $4",
        [workspaceId, bundleId, query.after ?? null, query.limit + 1],
      );
      const items = rows.rows
        .slice(0, query.limit)
        .map((row) =>
          checkedBundle(row.document, workspaceId, row.id, row.revision),
        );
      return {
        items,
        nextCursor:
          rows.rows.length > query.limit
            ? String(items.at(-1)?.revision)
            : null,
      };
    });
  });
  app.get(`${base}/:bundleId/draft`, async (request) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      await assertResourceActive(client, workspaceId, "bundle", bundleId);
      const draft = await readDraft(client, workspaceId, bundleId);
      if (!draft) throw new ApiError(404, "not_found");
      return { draft };
    });
  });
  app.post(base, async (request, reply) => {
    const { workspaceId } = params
      .pick({ workspaceId: true })
      .parse(request.params);
    return reply
      .code(201)
      .send(
        await store.create(
          { workspaceId, actorId: request.actorId },
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  app.post(`${base}/:bundleId/draft`, async (request) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    return store.openDraft(
      { workspaceId, actorId: request.actorId },
      bundleId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.put(`${base}/:bundleId/draft`, async (request) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    return store.saveDraft(
      { workspaceId, actorId: request.actorId },
      bundleId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/:bundleId/releases`, async (request, reply) => {
    const { workspaceId, bundleId } = params.parse(request.params);
    return reply
      .code(201)
      .send(
        await store.publishDraft(
          { workspaceId, actorId: request.actorId },
          bundleId,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  return store;
}
