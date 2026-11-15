import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  HTML_OUTPUT_RUNTIME_VERSION,
  HTML_VALIDATION_METHOD,
  type HtmlValidationInput,
  type HtmlValidationReport,
  htmlValidationRequestSchema,
  htmlValidationResultSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { type AssetFiles, sha256 } from "./asset-files";
import type { CatalogStore } from "./catalog-resources";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { htmlValidationCandidate } from "./html-validation-candidate";
import { WorkloadAdmission } from "./workload-admission";
import { authorize, type WorkspaceScope } from "./workspaces";

export type HtmlValidator = (
  input: HtmlValidationInput,
  signal: AbortSignal,
) => Promise<HtmlValidationReport>;
type Request = z.infer<typeof htmlValidationRequestSchema>;
type Row = {
  id: string;
  source_id: string;
  source_revision: string;
  program_id: string | null;
  candidate_digest: string;
  request_hash: string;
  status: "pending" | "passed" | "failed" | "stale";
  diagnostics: HtmlValidationReport["diagnostics"];
  preview: Buffer | null;
  method: string;
  runtime_version: number;
  expired: boolean;
};

async function authorizeValidation(client: PoolClient, scope: WorkspaceScope) {
  await authorize(client, scope, ["draft.read"]);
  const caps =
    (
      await client.query<{ capabilities: string[] }>(
        "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0]?.capabilities ?? [];
  if (!caps.includes("draft.edit") && !caps.includes("graphic.publish"))
    throw new ApiError(403, "forbidden");
}

export class HtmlValidationService {
  private claims = 0;
  private tasks = new Map<
    string,
    { abort: AbortController; promise: Promise<void> }
  >();
  constructor(
    private pool: Pool,
    private catalog: CatalogStore,
    private files?: AssetFiles,
    private renderer?: HtmlValidator,
    private admission = new WorkloadAdmission(pool),
  ) {}
  async close() {
    for (const task of this.tasks.values()) task.abort.abort();
    await Promise.allSettled([...this.tasks.values()].map((t) => t.promise));
  }
  private project(scope: WorkspaceScope, row: Row) {
    const result = htmlValidationResultSchema.safeParse({
      id: row.id,
      workspaceId: scope.workspaceId,
      sourceId: row.source_id,
      sourceRevision: Number(row.source_revision),
      programId: row.program_id,
      candidateDigest: row.candidate_digest,
      method: row.method,
      runtimeVersion: row.runtime_version,
      status: row.status,
      diagnostics: row.diagnostics,
      previewPath: row.preview
        ? `/html-validations/${encodeURIComponent(row.id)}/preview`
        : null,
    });
    if (!result.success) throw Error("html_validation_integrity");
    return result.data;
  }
  async get(scope: WorkspaceScope, id: string, preview = false) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const row = (
        await client.query<Row>(
          "SELECT *,lease_until < now() AS expired FROM v2_authoring.html_validations WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [scope.workspaceId, scope.actorId, id],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "not_found");
      const source = await this.catalog.read(client, scope, row.source_id);
      if (source.revision !== Number(row.source_revision)) row.status = "stale";
      if (row.status === "passed") {
        const candidate = await htmlValidationCandidate(
          client,
          scope,
          source,
          row.program_id,
          this.files,
        );
        if (
          candidate.digest !== row.candidate_digest ||
          row.method !== HTML_VALIDATION_METHOD ||
          row.runtime_version !== HTML_OUTPUT_RUNTIME_VERSION
        )
          row.status = "stale";
      }
      if (row.status === "pending" && row.expired) {
        row.status = "failed";
        row.diagnostics = [
          { phase: "worker", code: "interrupted_retry_same_request" },
        ];
      }
      if (preview) {
        if (row.status !== "passed" || !row.preview)
          throw new ApiError(404, "not_found");
        return row.preview;
      }
      return this.project(scope, row);
    });
  }
  async start(scope: WorkspaceScope, id: string, input: unknown) {
    const request = htmlValidationRequestSchema.parse(input);
    const requestHash = sha256(Buffer.from(canonicalJson({ id, request })));
    const attempt = randomUUID();
    this.claims++;
    const claim = await transaction(this.pool, async (client) => {
      await authorizeValidation(client, scope);
      const source = await this.catalog.read(client, scope, id);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson([scope.workspaceId, scope.actorId, request.requestId])],
      );
      const previous = (
        await client.query<Row>(
          "SELECT *,lease_until < now() AS expired FROM v2_authoring.html_validations WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE",
          [scope.workspaceId, scope.actorId, request.requestId],
        )
      ).rows[0];
      if (previous && previous.request_hash !== requestHash)
        throw new ApiError(409, "idempotency_conflict");
      if (previous && (previous.status !== "pending" || !previous.expired))
        return null;
      if (source.revision !== request.expectedRevision)
        throw new ApiError(409, "revision_conflict", source.revision);
      if (!this.renderer)
        throw new ApiError(503, "html_validation_unavailable");
      await client.query("SELECT pg_advisory_xact_lock(20261016, 1)");
      const active = (
        await client.query<{ count: string }>(
          "SELECT count(*) FROM v2_authoring.html_validations WHERE status='pending' AND lease_until>now() AND workspace_id=$1",
          [scope.workspaceId],
        )
      ).rows[0];
      if (this.tasks.size + this.claims > 2 || Number(active?.count ?? 0) >= 2)
        throw new ApiError(429, "html_validation_busy");
      const candidate = await htmlValidationCandidate(
        client,
        scope,
        source,
        request.programId,
        this.files,
        true,
      );
      await client.query(
        `INSERT INTO v2_authoring.html_validations(workspace_id,actor_id,id,source_id,source_revision,request_hash,candidate_digest,program_id,method,runtime_version,status,attempt,lease_until)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,now()+interval '90 seconds')
        ON CONFLICT(workspace_id,actor_id,id) DO UPDATE SET attempt=$11,lease_until=now()+interval '90 seconds'`,
        [
          scope.workspaceId,
          scope.actorId,
          request.requestId,
          id,
          source.revision,
          requestHash,
          candidate.digest,
          request.programId,
          HTML_VALIDATION_METHOD,
          HTML_OUTPUT_RUNTIME_VERSION,
          attempt,
        ],
      );
      return candidate;
    }).finally(() => {
      this.claims--;
    });
    if (claim) {
      const abort = new AbortController();
      const promise = this.run(
        scope,
        id,
        request,
        attempt,
        claim,
        abort,
      ).finally(() => {
        this.tasks.delete(attempt);
      });
      this.tasks.set(attempt, { abort, promise });
    }
    return this.get(scope, request.requestId);
  }
  private async run(
    scope: WorkspaceScope,
    id: string,
    request: Request,
    attempt: string,
    candidate: Awaited<ReturnType<typeof htmlValidationCandidate>>,
    abort: AbortController,
  ) {
    const timer = setTimeout(() => abort.abort(), 45000);
    try {
      await this.admission.run(
        scope,
        "html",
        async (permit) => {
          let report: HtmlValidationReport;
          try {
            if (!this.renderer) throw new Error("renderer_unavailable");
            await transaction(this.pool, (client) =>
              authorizeValidation(client, scope),
            );
            report = await this.renderer(candidate.input, permit.signal);
            if (!report.passed && !report.diagnostics.length)
              report.diagnostics = [
                { phase: "runtime", code: "execution_failed" },
              ];
            if (report.preview && report.preview.byteLength > 1024 * 1024)
              throw new Error("oversize");
          } catch {
            report = {
              passed: false,
              diagnostics: [
                {
                  phase: "worker",
                  code: abort.signal.aborted
                    ? "timeout_or_interrupted"
                    : "worker_unavailable",
                },
              ],
            };
          }
          await transaction(this.pool, async (client) => {
            await permit.assert(client);
            let status = report.passed ? "passed" : "failed";
            try {
              await authorizeValidation(client, scope);
              const source = await this.catalog.read(client, scope, id);
              const current = await htmlValidationCandidate(
                client,
                scope,
                source,
                request.programId,
                this.files,
              );
              if (current.digest !== candidate.digest) status = "stale";
            } catch {
              status = "stale";
            }
            await client.query(
              "UPDATE v2_authoring.html_validations SET status=$5,diagnostics=$6::jsonb,preview=$7,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND attempt=$4 AND status='pending'",
              [
                scope.workspaceId,
                scope.actorId,
                request.requestId,
                attempt,
                status,
                JSON.stringify(report.diagnostics),
                status === "passed" && report.preview
                  ? Buffer.from(report.preview)
                  : null,
              ],
            );
            await permit.assert(client);
          });
        },
        abort.signal,
      );
    } catch (cause) {
      // Rejected admission/interruption is terminal for this attempt, not a successful validation.
      await this.pool
        .query(
          "UPDATE v2_authoring.html_validations SET status='failed',diagnostics=$5::jsonb,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND attempt=$4 AND status='pending'",
          [
            scope.workspaceId,
            scope.actorId,
            request.requestId,
            attempt,
            JSON.stringify([
              {
                phase: "worker",
                code: abort.signal.aborted
                  ? "timeout_or_interrupted"
                  : cause instanceof ApiError &&
                      cause.code === "html_validation_busy"
                    ? "capacity_busy"
                    : "worker_unavailable",
              },
            ]),
          ],
        )
        .catch(() => {});
      // A DB failure leaves the existing validation lease for recovery; an old worker cannot overwrite a terminal result.
    } finally {
      clearTimeout(timer);
    }
  }
  async ensure(
    scope: WorkspaceScope,
    id: string,
    request: { expectedRevision: number; programId: string | null },
    key: string,
  ) {
    const requestId = `publish-${sha256(Buffer.from(canonicalJson({ id, key })))}`;
    let result = await this.start(scope, id, { ...request, requestId });
    const deadline = Date.now() + 50000;
    while (
      !Buffer.isBuffer(result) &&
      result.status === "pending" &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      result = await this.get(scope, requestId);
    }
    if (Buffer.isBuffer(result) || result.status !== "passed")
      throw new ApiError(409, "html_validation_failed");
    return requestId;
  }
}
export function registerHtmlValidationRoutes(
  app: FastifyInstance,
  service: HtmlValidationService,
) {
  app.post(
    "/api/v2/workspaces/:workspaceId/catalog/html/:id/validations",
    async (request, reply) => {
      const p = z
        .object({ workspaceId: resourceId, id: resourceId })
        .parse(request.params);
      return reply
        .code(202)
        .send(
          await service.start(
            { workspaceId: p.workspaceId, actorId: request.actorId },
            p.id,
            request.body,
          ),
        );
    },
  );
  const base = "/api/v2/workspaces/:workspaceId/html-validations/:id";
  for (const preview of [false, true])
    app.get(base + (preview ? "/preview" : ""), async (request, reply) => {
      const p = z
        .object({
          workspaceId: resourceId,
          id: htmlValidationRequestSchema.shape.requestId,
        })
        .parse(request.params);
      const result = await service.get(
        { workspaceId: p.workspaceId, actorId: request.actorId },
        p.id,
        preview,
      );
      reply.header("cache-control", "no-store");
      return preview ? reply.type("image/png").send(result) : result;
    });
  app.addHook("onClose", () => service.close());
}
