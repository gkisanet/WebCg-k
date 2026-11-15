import { createHash } from "node:crypto";
import {
  aiSvgRequestSchema,
  aiSvgResponseSchema,
  canonicalJson,
  normalizeSvg,
  svgAiMessages,
  svgAiOutputSchema,
  svgAiProposalSchema,
  svgRequestTarget,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AiSettingsService } from "./ai-settings";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { WorkloadAdmission } from "./workload-admission";
import { authorize } from "./workspaces";

export function registerSvgAi(
  app: FastifyInstance,
  pool: Pool,
  settings?: AiSettingsService,
) {
  const base = "/api/v2/workspaces/:workspaceId/ai/svg",
    admission = new WorkloadAdmission(pool);
  const scope = (actorId: string, params: unknown) => ({
    actorId,
    workspaceId: z.object({ workspaceId: resourceId }).parse(params)
      .workspaceId,
  });
  const required = ["draft.edit", "asset.use", "asset.upload"] as const;
  app.get(`${base}/config`, async (request) => {
    const s = scope(request.actorId, request.params);
    await transaction(pool, (client) => authorize(client, s, [...required]));
    if (!settings) throw new ApiError(503, "cue_ai_not_configured");
    return settings.config(s.workspaceId, "svg");
  });
  app.get(`${base}/executions/:requestId`, async (request) => {
    const s = scope(request.actorId, request.params),
      id = z.object({ requestId: resourceId }).parse(request.params).requestId;
    return transaction(pool, async (client) => {
      await authorize(client, s, [...required]);
      await client.query(
        "UPDATE v2_authoring.svg_ai_executions SET status='cancelled',finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending' AND started_at < now()-interval '3 minutes'",
        [s.workspaceId, s.actorId, id],
      );
      const row = (
        await client.query(
          "SELECT status,result FROM v2_authoring.svg_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
          [s.workspaceId, s.actorId, id],
        )
      ).rows[0];
      if (row?.status === "success")
        return {
          status: "success",
          result: aiSvgResponseSchema.parse(row.result),
        };
      return { status: row?.status ?? "unknown", result: null };
    });
  });
  app.post(`${base}/generate`, async (request, reply) => {
    const s = scope(request.actorId, request.params),
      input = aiSvgRequestSchema.parse(request.body);
    const requestId = resourceId.parse(input.requestId),
      modelId = resourceId.parse(input.modelId);
    const messages = svgAiMessages(input),
      target = svgRequestTarget(input);
    const hash = createHash("sha256")
      .update(canonicalJson(input))
      .digest("hex");
    const prior = await transaction(pool, async (client) => {
      await authorize(client, s, [...required]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [JSON.stringify(["svg-ai", s.workspaceId, s.actorId, requestId])],
      );
      const row = (
        await client.query(
          "SELECT status,request_hash,result FROM v2_authoring.svg_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
          [s.workspaceId, s.actorId, requestId],
        )
      ).rows[0];
      if (row) {
        if (row.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (row.status !== "success")
          throw new ApiError(409, "cue_ai_request_used");
        return row.result;
      }
      if (
        !settings ||
        !(await settings.config(s.workspaceId, "svg", client)).models.some(
          (model) => model.id === modelId && model.configured,
        )
      )
        throw new ApiError(503, "cue_ai_not_configured");
      await client.query(
        "INSERT INTO v2_authoring.svg_ai_executions(workspace_id,actor_id,request_id,request_hash,status) VALUES($1,$2,$3,$4,'pending')",
        [s.workspaceId, s.actorId, requestId, hash],
      );
      return null;
    });
    if (prior) return aiSvgResponseSchema.parse(prior);
    const controller = new AbortController(),
      abort = () => controller.abort();
    reply.raw.once("close", abort);
    const timeout = setTimeout(abort, 120000);
    let usage: unknown = null;
    try {
      return await admission.run(
        s,
        "ai",
        async (permit) => {
          await transaction(pool, (client) =>
            authorize(client, s, [...required]),
          );
          if (!settings) throw new ApiError(503, "cue_ai_not_configured");
          const result = await settings.generate(
            s.workspaceId,
            "svg",
            {
              modelId,
              messages,
              schema: svgAiOutputSchema,
              schemaName: "svg_graphic",
            },
            permit.signal,
            (value) => {
              usage = value;
            },
          );
          const proposal = svgAiProposalSchema.parse(result.proposal);
          const normalized = normalizeSvg(proposal.svg, target);
          const response = aiSvgResponseSchema.parse({
            requestId,
            baseRevision: input.baseRevision,
            svg: normalized.svg,
            reply: proposal.reply,
            model: result.model,
            provider: result.provider,
            usage: result.usage,
          });
          permit.signal.throwIfAborted();
          return transaction(pool, async (client) => {
            await authorize(client, s, [...required]);
            await permit.assert(client);
            const stored = await client.query(
              "UPDATE v2_authoring.svg_ai_executions SET status='success',result=$4::jsonb,usage=$5::jsonb,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending' RETURNING request_id",
              [
                s.workspaceId,
                s.actorId,
                requestId,
                JSON.stringify(response),
                JSON.stringify(usage),
              ],
            );
            if (stored.rowCount !== 1)
              throw new ApiError(408, "cue_ai_cancelled");
            await permit.assert(client);
            return response;
          });
        },
        controller.signal,
      );
    } catch (error) {
      await pool.query(
        "UPDATE v2_authoring.svg_ai_executions SET status=$4,usage=$5::jsonb,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending'",
        [
          s.workspaceId,
          s.actorId,
          requestId,
          controller.signal.aborted ? "cancelled" : "error",
          JSON.stringify(usage),
        ],
      );
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        controller.signal.aborted ? 408 : 502,
        controller.signal.aborted
          ? "cue_ai_cancelled"
          : "cue_ai_invalid_response",
      );
    } finally {
      clearTimeout(timeout);
      reply.raw.off("close", abort);
    }
  });
}
