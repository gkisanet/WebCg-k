import { createHash } from "node:crypto";
import {
  canonicalJson,
  createProgramRequest,
  type ProgramSlot,
  productionSearchQuery,
  type programActionSchema,
  saveProgramSchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
import type { z } from "zod";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { checkedProgram, checkedProgramResult } from "./production-integrity";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import { authorize, validateAssignee, type WorkspaceScope } from "./workspaces";

export { programActionSchema } from "@webcg/contracts";
export const searchQuery = productionSearchQuery;
export interface Program {
  id: string;
  workspaceId: string;
  title: string;
  revision: number;
  updatedAt: string;
  slots: ProgramSlot[];
  assigneeActorId: string | null;
}
const projection = `id, workspace_id AS "workspaceId", title,
  revision::float8 AS revision, updated_at AS "updatedAt", slots,
  assignee_actor_id AS "assigneeActorId"`;
type ProgramRow = Omit<Program, "updatedAt"> & { updatedAt: Date };
const record = (row: ProgramRow, workspaceId: string, id?: string): Program =>
  checkedProgram(
    {
      ...row,
      updatedAt: row.updatedAt.toISOString(),
    },
    workspaceId,
    id,
  );

export class ProgramStore {
  constructor(private readonly pool: Pool) {}

  list(
    scope: WorkspaceScope,
    after: string | undefined,
    limit: number,
    q?: string,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query<ProgramRow>(
        `SELECT ${projection} FROM v2_authoring.programs
         WHERE workspace_id = $1 AND ($2::text IS NULL OR id COLLATE "C" > $2)
           AND ${activeResourceSql("program", "programs.workspace_id", "programs.id")}
           AND ($4::text IS NULL OR strpos(lower(title), lower($4)) > 0 OR strpos(lower(id), lower($4)) > 0)
         ORDER BY id COLLATE "C" LIMIT $3`,
        [scope.workspaceId, after ?? null, limit + 1, q || null],
      );
      const items = result.rows
        .slice(0, limit)
        .map((row) => record(row, scope.workspaceId));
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
      const result = await client.query<ProgramRow>(
        `SELECT ${projection} FROM v2_authoring.programs WHERE workspace_id = $1 AND id = $2`,
        [scope.workspaceId, id],
      );
      if (!result.rows[0]) throw new ApiError(404, "not_found");
      await assertResourceActive(client, scope.workspaceId, "program", id);
      return { program: record(result.rows[0], scope.workspaceId, id) };
    });
  }

  operation(
    scope: WorkspaceScope,
    key: string,
    action: z.infer<typeof programActionSchema> = "program.create",
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      const result = await client.query<{
        result: { program: Program };
        target_id: string | null;
        after_revision: number | null;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
        [scope.workspaceId, scope.actorId, action, key],
      );
      const row = result.rows[0];
      if (row && (!row.target_id || row.after_revision === null))
        throw Error("program_receipt_audit_missing");
      return row
        ? {
            status: "committed" as const,
            action,
            key,
            result: checkedProgramResult(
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
    const request = createProgramRequest.parse(value);
    const identity = [scope.workspaceId, scope.actorId, "program.create", key];
    const hash = createHash("sha256")
      .update(canonicalJson(request))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const previous = await client.query<{
        request_hash: string;
        result: { program: Program };
      }>(
        `SELECT request_hash, result FROM v2_authoring.operations
         WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4`,
        identity,
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return checkedProgramResult(
          previous.rows[0].result,
          scope.workspaceId,
          request.id,
          1,
        );
      }
      const inserted = await client.query<ProgramRow>(
        `INSERT INTO v2_authoring.programs(workspace_id, id, title, slots, assignee_actor_id)
         VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${projection}`,
        [
          scope.workspaceId,
          request.id,
          request.title,
          JSON.stringify(request.slots ?? []),
          scope.actorId,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error("program insert returned no row");
      const result = { program: record(row, scope.workspaceId, row.id) };
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id,
          before_revision, after_revision, changed_sections)
         VALUES ($1, $2, $3, $4, $5, NULL, 1, ARRAY['created'])`,
        [...identity, request.id],
      );
      return result;
    });
  }

  save(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = saveProgramSchema.parse(value);
    const identity = [scope.workspaceId, scope.actorId, "program.save", key];
    const hash = createHash("sha256")
      .update(canonicalJson({ id, ...request }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "draft.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const previous = await client.query<{
        request_hash: string;
        result: { program: Program };
      }>(
        `SELECT request_hash, result FROM v2_authoring.operations
         WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
        identity,
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return checkedProgramResult(
          previous.rows[0].result,
          scope.workspaceId,
          id,
          request.expectedRevision + 1,
        );
      }
      const existing = await client.query<ProgramRow>(
        `SELECT ${projection} FROM v2_authoring.programs WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
        [scope.workspaceId, id],
      );
      const current = existing.rows[0];
      if (!current) throw new ApiError(404, "not_found");
      record(current, scope.workspaceId, id);
      await assertResourceActive(client, scope.workspaceId, "program", id);
      if (
        current.revision !== request.expectedRevision ||
        current.revision === Number.MAX_SAFE_INTEGER
      )
        throw new ApiError(409, "revision_conflict", current.revision);
      const nextIds = new Set(request.slots.map((slot) => slot.id));
      const assignee =
        request.assigneeActorId === undefined
          ? current.assigneeActorId
          : request.assigneeActorId;
      if (assignee !== null && assignee !== current.assigneeActorId)
        await validateAssignee(client, scope.workspaceId, assignee);
      const removed = current.slots
        .filter((slot) => !nextIds.has(slot.id))
        .map((slot) => slot.id);
      if (removed.length) {
        const referenced = await client.query(
          `SELECT 1 FROM (
            SELECT mappings || pending_mappings AS mappings FROM v2_authoring.program_designs WHERE workspace_id=$1 AND program_id=$2
            UNION ALL
            SELECT document->'mappings' FROM v2_authoring.program_design_releases WHERE workspace_id=$1 AND program_id=$2
          ) designs CROSS JOIN LATERAL jsonb_array_elements(designs.mappings) entry
          WHERE entry->>'key' = ANY($3::text[]) LIMIT 1`,
          [scope.workspaceId, id, removed],
        );
        if (referenced.rowCount) throw new ApiError(409, "program_slot_in_use");
      }
      const updated = await client.query<ProgramRow>(
        `UPDATE v2_authoring.programs SET title=$3, slots=$4::jsonb, assignee_actor_id=$5, revision=revision+1, updated_at=now()
         WHERE workspace_id=$1 AND id=$2 RETURNING ${projection}`,
        [
          scope.workspaceId,
          id,
          request.title,
          JSON.stringify(request.slots),
          assignee,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new Error("program update returned no row");
      const result = { program: record(row, scope.workspaceId, row.id) };
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections)
         VALUES ($1,$2,$3,$4,$5,$6,$7,ARRAY['title','slots','assigneeActorId'])`,
        [...identity, id, current.revision, row.revision],
      );
      return result;
    });
  }
}
