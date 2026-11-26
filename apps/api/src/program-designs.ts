import { createHash } from "node:crypto";
import {
  canonicalJson,
  createProgramDesignSchema,
  designDefaultResultSchema,
  designReleaseQuerySchema,
  type GraphicPublication,
  type HtmlGraphicPublication,
  type PendingProgramDesignMapping,
  type ProgramDesignCatalog,
  type ProgramDesignMapping,
  type ProgramDesignReference,
  type ProgramDesignRelease,
  type ProgramDesignVersion,
  type ProgramSlot,
  type programDesignActionSchema,
  programDesignConnectionIssues,
  programDesignInputIssues,
  programSlotSchemaIssues,
  publishProgramDesignSchema,
  saveProgramDesignSchema,
  setProgramDesignDefaultSchema,
  validateHtmlProgramDesignFieldBindings,
  validateProgramDesignFieldBindings,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { checkedNativePublication } from "./authoring-integrity";
import { transaction } from "./db";
import {
  checkDesignOperation,
  checkedDesignHtmlPublication,
  checkedDesignRelease,
  checkedDesignVersion,
} from "./design-library-integrity";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { designDraftProjection } from "./program-draft-bindings";
import { readAccessibleDraft } from "./resource-access";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export { programDesignActionSchema } from "@webcg/contracts";

type Action = z.infer<typeof programDesignActionSchema>;
const projection = designDraftProjection;

/** Caller owns authorization/transaction. FOR SHARE orders cue creation against a default change. */
export async function readProgramDefaultDesign(
  client: PoolClient,
  workspaceId: string,
  programId: string,
): Promise<ProgramDesignReference | null> {
  return (await readProgram(client, workspaceId, programId)).defaultDesign;
}
async function readProgram(
  client: PoolClient,
  workspaceId: string,
  programId: string,
  update = false,
) {
  const result = await client.query<{
    revision: number;
    designId: string | null;
    designRevision: number | null;
  }>(
    `SELECT revision::float8 AS revision, default_design_id AS "designId",
     default_design_revision::float8 AS "designRevision" FROM v2_authoring.programs
     WHERE workspace_id = $1 AND id = $2 FOR ${update ? "UPDATE" : "SHARE"}`,
    [workspaceId, programId],
  );
  const row = result.rows[0];
  if (!row) throw new ApiError(404, "not_found");
  await assertResourceActive(client, workspaceId, "program", programId);
  if ((row.designId === null) !== (row.designRevision === null))
    throw Error("program_default_identity");
  const value = {
    programRevision: row.revision,
    defaultDesign:
      row.designId !== null && row.designRevision !== null
        ? { id: row.designId, revision: row.designRevision }
        : null,
  };
  if (!designDefaultResultSchema.safeParse(value).success)
    throw Error("program_default_integrity");
  return value;
}
function checkRevision(current: number, expected: number) {
  if (current !== expected || current === Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict", current);
}
async function validateMappings(
  client: PoolClient,
  workspaceId: string,
  mappings: ProgramDesignMapping[],
) {
  // Central program mappings intentionally permit any explicit same-workspace publication.
  // Graphic metadata tags are discovery hints, not ownership or publication authority.
  for (const mapping of mappings) {
    if (mapping.kind === "html") {
      const result = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
        [workspaceId, mapping.graphicId, mapping.revision],
      );
      if (!result.rows[0]) throw new ApiError(400, "publication_missing");
      const publication = checkedDesignHtmlPublication(
        result.rows[0].document,
        workspaceId,
        mapping.graphicId,
        mapping.revision,
      );
      try {
        validateHtmlProgramDesignFieldBindings(mapping, publication);
      } catch {
        throw new ApiError(400, "invalid_request");
      }
      continue;
    }
    const result = await client.query<{ document: unknown }>(
      `SELECT document FROM v2_authoring.publications WHERE workspace_id = $1 AND graphic_id = $2 AND revision = $3`,
      [workspaceId, mapping.graphicId, mapping.revision],
    );
    if (!result.rows[0]) throw new ApiError(400, "publication_missing");
    const publication = checkedNativePublication(
      result.rows[0].document,
      workspaceId,
      mapping.graphicId,
      mapping.revision,
    );
    try {
      validateProgramDesignFieldBindings(mapping, publication);
    } catch {
      throw new ApiError(400, "invalid_request");
    }
    if (
      mapping.variantId &&
      !publication.definition.variants.some(
        (variant) => variant.id === mapping.variantId,
      )
    )
      throw new ApiError(400, "invalid_request");
  }
}

/** Earliest immutable publication establishes each role's form automatically. */
async function inputChecks(
  client: PoolClient,
  workspaceId: string,
  programId: string,
  mappings: ProgramDesignMapping[],
) {
  const [releases, programRow] = await Promise.all([
    client.query<{ mapping: ProgramDesignMapping }>(
      `SELECT DISTINCT ON (m->>'key') m AS mapping FROM v2_authoring.program_design_releases r CROSS JOIN LATERAL jsonb_array_elements(r.document->'mappings') m WHERE workspace_id=$1 AND program_id=$2 ORDER BY m->>'key', created_at, design_id COLLATE "C", revision`,
      [workspaceId, programId],
    ),
    client.query<{ slots: ProgramSlot[] }>(
      `SELECT slots FROM v2_authoring.programs WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, programId],
    ),
  ]);
  const slots = programRow.rows[0]?.slots ?? [];
  const cache = new Map<string, GraphicPublication | HtmlGraphicPublication>();
  async function publication(m: ProgramDesignMapping) {
    const key = `${m.kind ?? "scene"}:${m.graphicId}:${m.revision}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const html = m.kind === "html";
    const result = await client.query<{ document: unknown }>(
      html
        ? "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3"
        : "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
      [workspaceId, m.graphicId, m.revision],
    );
    if (!result.rows[0]) throw new ApiError(400, "publication_missing");
    const value = html
      ? checkedDesignHtmlPublication(
          result.rows[0].document,
          workspaceId,
          m.graphicId,
          m.revision,
        )
      : checkedNativePublication(
          result.rows[0].document,
          workspaceId,
          m.graphicId,
          m.revision,
        );
    cache.set(key, value);
    return value;
  }
  const checks = [];
  for (const mapping of mappings) {
    const target = await publication(mapping);
    const baseline = releases.rows.find(
      (r) => r.mapping.key === mapping.key,
    )?.mapping;
    const messages = programDesignConnectionIssues(target, mapping);
    if (baseline)
      messages.push(
        ...programDesignInputIssues(
          await publication(baseline),
          target,
          baseline,
          mapping,
        ),
      );
    else {
      const slot = slots.find((s) => s.id === mapping.key);
      if (slot?.fields?.length)
        messages.push(...programSlotSchemaIssues(target, mapping, slot.fields));
    }
    checks.push({ key: mapping.key, messages });
  }
  return checks;
}

async function validatePendingMappings(
  client: PoolClient,
  scope: WorkspaceScope,
  programId: string,
  mappings: ProgramDesignMapping[],
  pending: PendingProgramDesignMapping[],
) {
  if (
    mappings.length + pending.length > 500 ||
    new Set([...mappings, ...pending].map((entry) => entry.key)).size !==
      mappings.length + pending.length
  )
    throw new ApiError(400, "invalid_request");
  const program = await client.query<{ slots: { id: string }[] }>(
    `SELECT slots FROM v2_authoring.programs WHERE workspace_id=$1 AND id=$2`,
    [scope.workspaceId, programId],
  );
  for (const entry of pending) {
    if (entry.kind === "html" || entry.htmlStep !== undefined)
      throw new ApiError(400, "invalid_request");
    if (!program.rows[0]?.slots.some((slot) => slot.id === entry.key))
      throw new ApiError(400, "invalid_request");
    const selected = await client.query<{ id: string }>(
      `SELECT id FROM v2_authoring.drafts WHERE workspace_id=$1 AND graphic_id=$2`,
      [scope.workspaceId, entry.graphicId],
    );
    if (!selected.rows[0]) throw new ApiError(400, "graphic_draft_missing");
    const record = await readAccessibleDraft(
      client,
      scope,
      selected.rows[0].id,
    );
    if (record.archived) throw new ApiError(400, "graphic_draft_missing");
    if (
      entry.variantId ||
      Object.keys(entry.fieldBindings ?? {}).some(
        (field) =>
          !record.draft.scene.fields.some(
            (candidate) => candidate.id === field,
          ),
      )
    )
      throw new ApiError(400, "invalid_request");
  }
}

export class ProgramDesignStore {
  constructor(private readonly pool: Pool) {}

  list(
    scope: WorkspaceScope,
    programId: string,
  ): Promise<ProgramDesignCatalog> {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const program = await readProgram(client, scope.workspaceId, programId);
      const versions = await client.query<ProgramDesignVersion>(
        `SELECT ${projection} FROM v2_authoring.program_designs WHERE workspace_id = $1 AND program_id = $2 ORDER BY id COLLATE "C"`,
        [scope.workspaceId, programId],
      );
      const checkedVersions = versions.rows.map((row) =>
        checkedDesignVersion(row, programId),
      );
      const checks = await inputChecks(
        client,
        scope.workspaceId,
        programId,
        checkedVersions.flatMap((version) => version.mappings),
      );
      let offset = 0;
      const checked = checkedVersions.map((version) => {
        const inputIssues = checks.slice(
          offset,
          offset + version.mappings.length,
        );
        offset += version.mappings.length;
        return { ...version, inputIssues };
      });
      return { ...program, versions: checked };
    });
  }

  release(
    scope: WorkspaceScope,
    programId: string,
    designId: string,
    revision: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<{ document: ProgramDesignRelease }>(
        `SELECT document FROM v2_authoring.program_design_releases WHERE workspace_id = $1 AND program_id = $2 AND design_id = $3 AND revision = $4`,
        [scope.workspaceId, programId, designId, revision],
      );
      if (!result.rows[0]) throw new ApiError(404, "not_found");
      return {
        design: checkedDesignRelease(
          result.rows[0].document,
          programId,
          designId,
          revision,
        ),
      };
    });
  }

  releases(
    scope: WorkspaceScope,
    programId: string,
    designId: string,
    before: number | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      await readProgram(client, scope.workspaceId, programId);
      const exists = await client.query(
        "SELECT 1 FROM v2_authoring.program_designs WHERE workspace_id=$1 AND program_id=$2 AND id=$3",
        [scope.workspaceId, programId, designId],
      );
      if (!exists.rowCount) throw new ApiError(404, "not_found");
      const result = await client.query<{
        document: ProgramDesignRelease;
        revision: number;
      }>(
        "SELECT document,revision::float8 AS revision FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2 AND design_id=$3 AND ($4::bigint IS NULL OR revision<$4) ORDER BY revision DESC LIMIT $5",
        [scope.workspaceId, programId, designId, before ?? null, limit + 1],
      );
      const items = result.rows
        .slice(0, limit)
        .map((r) =>
          checkedDesignRelease(r.document, programId, designId, r.revision),
        );
      return {
        items,
        nextCursor:
          result.rows.length > limit ? (items.at(-1)?.revision ?? null) : null,
      };
    });
  }

  operation(scope: WorkspaceScope, action: Action, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        action === "program.design.publish" ? "graphic.publish" : "draft.edit",
      ]);
      const previous = await client.query<{
        result: unknown;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        [scope.workspaceId, scope.actorId, action, key],
      );
      if (previous.rows[0])
        checkDesignOperation(
          previous.rows[0].result,
          action,
          previous.rows[0].target_id,
          previous.rows[0].after_revision,
        );
      return previous.rows[0]
        ? {
            status: "committed" as const,
            action,
            key,
            result: previous.rows[0].result,
          }
        : { status: "unknown" as const };
    });
  }

  private mutate<T>(
    scope: WorkspaceScope,
    action: Action,
    key: string,
    body: unknown,
    target: string,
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
        action === "program.design.publish" ? "graphic.publish" : "draft.edit",
      ]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const previous = await client.query<{
        request_hash: string;
        result: T;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        identity,
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (previous.rows[0].target_id !== target)
          throw Error("design_receipt_target");
        checkDesignOperation(
          previous.rows[0].result,
          action,
          target,
          previous.rows[0].after_revision,
          (body as { programId: string }).programId,
        );
        return previous.rows[0].result;
      }
      const { result, before, after, changed } = await work(client);
      checkDesignOperation(
        result,
        action,
        target,
        after,
        (body as { programId: string }).programId,
      );
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [...identity, target, before, after, changed],
      );
      return result;
    });
  }

  create(
    scope: WorkspaceScope,
    programId: string,
    key: string,
    value: unknown,
  ) {
    const request = createProgramDesignSchema.parse(value);
    return this.mutate(
      scope,
      "program.design.create",
      key,
      { programId, ...request },
      request.id,
      async (client) => {
        await readProgram(client, scope.workspaceId, programId);
        const result = await client.query<ProgramDesignVersion>(
          `INSERT INTO v2_authoring.program_designs(workspace_id,program_id,id,title) VALUES ($1,$2,$3,$4) RETURNING ${projection}`,
          [scope.workspaceId, programId, request.id, request.title],
        );
        return {
          result: { design: result.rows[0] as ProgramDesignVersion },
          before: null,
          after: 1,
          changed: ["created"],
        };
      },
    );
  }

  save(
    scope: WorkspaceScope,
    programId: string,
    designId: string,
    key: string,
    value: unknown,
  ) {
    const request = saveProgramDesignSchema.parse(value);
    return this.mutate(
      scope,
      "program.design.save",
      key,
      { programId, designId, ...request },
      designId,
      async (client) => {
        await readProgram(client, scope.workspaceId, programId);
        const current = await this.lockDesign(
          client,
          scope,
          programId,
          designId,
        );
        checkRevision(current.revision, request.expectedRevision);
        await validateMappings(client, scope.workspaceId, request.mappings);
        const pending =
          request.pendingMappings ?? current.pendingMappings ?? [];
        await validatePendingMappings(
          client,
          scope,
          programId,
          request.mappings,
          pending,
        );
        const updated = await client.query<ProgramDesignVersion>(
          `UPDATE v2_authoring.program_designs SET title=$4, mappings=$5::jsonb, pending_mappings=$6::jsonb, revision=revision+1 WHERE workspace_id=$1 AND program_id=$2 AND id=$3 RETURNING ${projection}`,
          [
            scope.workspaceId,
            programId,
            designId,
            request.title,
            JSON.stringify(request.mappings),
            JSON.stringify(pending),
          ],
        );
        return {
          result: {
            design: {
              ...(updated.rows[0] as ProgramDesignVersion),
              inputIssues: await inputChecks(
                client,
                scope.workspaceId,
                programId,
                request.mappings,
              ),
            },
          },
          before: current.revision,
          after: current.revision + 1,
          changed: ["title", "mappings"],
        };
      },
    );
  }

  publish(
    scope: WorkspaceScope,
    programId: string,
    designId: string,
    key: string,
    value: unknown,
  ) {
    const request = publishProgramDesignSchema.parse(value);
    return this.mutate(
      scope,
      "program.design.publish",
      key,
      { programId, designId, ...request },
      designId,
      async (client) => {
        await readProgram(client, scope.workspaceId, programId, true);
        const current = await this.lockDesign(
          client,
          scope,
          programId,
          designId,
        );
        checkRevision(current.revision, request.expectedRevision);
        if (!current.mappings.length || current.pendingMappings?.length)
          throw new ApiError(400, "publication_blocked");
        await validateMappings(client, scope.workspaceId, current.mappings);
        const checks = await inputChecks(
          client,
          scope.workspaceId,
          programId,
          current.mappings,
        );
        if (checks.some((row) => row.messages.length))
          throw new ApiError(422, "publication_blocked");
        const release: ProgramDesignRelease = {
          id: designId,
          programId,
          title: current.title,
          revision: (current.publishedRevision ?? 0) + 1,
          mappings: current.mappings,
        };
        if (release.revision > Number.MAX_SAFE_INTEGER)
          throw new ApiError(409, "revision_conflict", current.revision);
        await client.query(
          `INSERT INTO v2_authoring.program_design_releases(workspace_id,program_id,design_id,revision,document,actor_id,created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,GREATEST(clock_timestamp(), (SELECT max(created_at) + interval '1 microsecond' FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2)))`,
          [
            scope.workspaceId,
            programId,
            designId,
            release.revision,
            JSON.stringify(release),
            scope.actorId,
          ],
        );
        const updated = await client.query<ProgramDesignVersion>(
          `UPDATE v2_authoring.program_designs SET published_revision=$4, revision=revision+1 WHERE workspace_id=$1 AND program_id=$2 AND id=$3 RETURNING ${projection}`,
          [scope.workspaceId, programId, designId, release.revision],
        );
        return {
          result: {
            design: {
              ...(updated.rows[0] as ProgramDesignVersion),
              inputIssues: checks,
            },
            release,
          },
          before: current.revision,
          after: current.revision + 1,
          changed: ["published"],
        };
      },
    );
  }

  setDefault(
    scope: WorkspaceScope,
    programId: string,
    key: string,
    value: unknown,
  ) {
    const request = setProgramDesignDefaultSchema.parse(value);
    return this.mutate(
      scope,
      "program.design.default",
      key,
      { programId, ...request },
      programId,
      async (client) => {
        const current = await readProgram(
          client,
          scope.workspaceId,
          programId,
          true,
        );
        checkRevision(current.programRevision, request.expectedRevision);
        if (request.design) {
          const found = await client.query(
            `SELECT 1 FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2 AND design_id=$3 AND revision=$4`,
            [
              scope.workspaceId,
              programId,
              request.design.id,
              request.design.revision,
            ],
          );
          if (!found.rows[0]) throw new ApiError(400, "publication_missing");
        }
        await client.query(
          `UPDATE v2_authoring.programs SET default_design_id=$3, default_design_revision=$4, revision=revision+1, updated_at=now() WHERE workspace_id=$1 AND id=$2`,
          [
            scope.workspaceId,
            programId,
            request.design?.id ?? null,
            request.design?.revision ?? null,
          ],
        );
        return {
          result: {
            defaultDesign: request.design,
            programRevision: current.programRevision + 1,
          },
          before: current.programRevision,
          after: current.programRevision + 1,
          changed: ["defaultDesign"],
        };
      },
    );
  }

  private async lockDesign(
    client: PoolClient,
    scope: WorkspaceScope,
    programId: string,
    designId: string,
  ) {
    const result = await client.query<ProgramDesignVersion>(
      `SELECT ${projection} FROM v2_authoring.program_designs WHERE workspace_id=$1 AND program_id=$2 AND id=$3 FOR UPDATE`,
      [scope.workspaceId, programId, designId],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    return checkedDesignVersion(result.rows[0], programId, designId);
  }
}

export function registerProgramDesignRoutes(app: FastifyInstance, pool: Pool) {
  const store = new ProgramDesignStore(pool);
  const params = z.object({ workspaceId: resourceId, programId: resourceId });
  const designParams = params.extend({ designId: resourceId });
  const base = "/api/v2/workspaces/:workspaceId/programs/:programId";
  app.get(`${base}/designs`, async (request) => {
    const { workspaceId, programId } = params.parse(request.params);
    return store.list({ workspaceId, actorId: request.actorId }, programId);
  });
  app.get(`${base}/designs/:designId/releases`, async (request) => {
    const { workspaceId, programId, designId } = designParams.parse(
      request.params,
    );
    const { before, limit } = designReleaseQuerySchema.parse(request.query);
    return store.releases(
      { workspaceId, actorId: request.actorId },
      programId,
      designId,
      before,
      limit,
    );
  });
  app.get(`${base}/designs/:designId/releases/:revision`, async (request) => {
    const { workspaceId, programId, designId, revision } = designParams
      .extend({
        revision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      })
      .parse(request.params);
    return store.release(
      { workspaceId, actorId: request.actorId },
      programId,
      designId,
      revision,
    );
  });
  app.post(`${base}/designs`, async (request, reply) => {
    const { workspaceId, programId } = params.parse(request.params);
    return reply
      .code(201)
      .send(
        await store.create(
          { workspaceId, actorId: request.actorId },
          programId,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  app.put(`${base}/designs/:designId`, async (request) => {
    const { workspaceId, programId, designId } = designParams.parse(
      request.params,
    );
    return store.save(
      { workspaceId, actorId: request.actorId },
      programId,
      designId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/designs/:designId/releases`, async (request, reply) => {
    const { workspaceId, programId, designId } = designParams.parse(
      request.params,
    );
    return reply
      .code(201)
      .send(
        await store.publish(
          { workspaceId, actorId: request.actorId },
          programId,
          designId,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  app.put(`${base}/design-default`, async (request) => {
    const { workspaceId, programId } = params.parse(request.params);
    return store.setDefault(
      { workspaceId, actorId: request.actorId },
      programId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
