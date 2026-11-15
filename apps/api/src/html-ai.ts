import { createHash } from "node:crypto";
import {
  aiHtmlRequestSchema,
  aiHtmlResponseSchema,
  canonicalJson,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
// Pure request/proposal validation is shared with the reviewed editor; no reference server or identity adapter.
import {
  applyHtmlAiResponse,
  htmlAiMessages,
  htmlAiResponseSchema,
} from "../../studio/src/features/html-editor/html-ai";
import type { AiSettingsService } from "./ai-settings";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { WorkloadAdmission } from "./workload-admission";
import { authorize } from "./workspaces";

function storedResult(value: unknown, id: string) {
  const result = aiHtmlResponseSchema.safeParse(value);
  if (!result.success || result.data.proposal.requestId !== id)
    throw new ApiError(503, "temporarily_unavailable");
  return result.data;
}
export function registerHtmlAi(
  app: FastifyInstance,
  pool: Pool,
  settings?: AiSettingsService,
) {
  const base = "/api/v2/workspaces/:workspaceId/ai/html";
  const admission = new WorkloadAdmission(pool);
  const scope = (actorId: string, params: unknown) => ({
    actorId,
    workspaceId: z.object({ workspaceId: resourceId }).parse(params)
      .workspaceId,
  });
  app.get(`${base}/config`, async (request) => {
    const s = scope(request.actorId, request.params);
    await transaction(pool, (client) => authorize(client, s, ["draft.edit"]));
    if (!settings) throw new ApiError(503, "cue_ai_not_configured");
    return settings.config(s.workspaceId, "html");
  });
  app.get(`${base}/executions/:requestId`, async (request) => {
    const s = scope(request.actorId, request.params),
      id = z.object({ requestId: resourceId }).parse(request.params).requestId;
    return transaction(pool, async (client) => {
      await authorize(client, s, ["draft.edit"]);
      const row = (
        await client.query(
          "SELECT status,result FROM v2_authoring.html_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
          [s.workspaceId, s.actorId, id],
        )
      ).rows[0];
      if (row?.status === "success") {
        const result = storedResult(row.result, id);
        return { status: "success", result };
      }
      return row ?? { status: "unknown", result: null };
    });
  });
  app.post(`${base}/generate`, async (request, reply) => {
    const s = scope(request.actorId, request.params);
    const input = aiHtmlRequestSchema.parse(request.body);
    const requestId = resourceId.parse(input?.requestId);
    const modelId = resourceId.parse(input?.modelId);
    let messages: ReturnType<typeof htmlAiMessages>;
    try {
      messages = htmlAiMessages(input);
    } catch {
      throw new ApiError(400, "invalid_request");
    }
    const hash = createHash("sha256")
      .update(canonicalJson(input))
      .digest("hex");
    const prior = await transaction(pool, async (client) => {
      await authorize(client, s, ["draft.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [JSON.stringify(["html-ai", s.workspaceId, s.actorId, requestId])],
      );
      const prior = (
        await client.query(
          "SELECT status,request_hash,result FROM v2_authoring.html_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
          [s.workspaceId, s.actorId, requestId],
        )
      ).rows[0];
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (prior.status !== "success")
          throw new ApiError(409, "cue_ai_request_used");
        return prior.result;
      }
      if (
        !settings ||
        !(await settings.config(s.workspaceId, "html", client)).models.some(
          (m) => m.id === modelId && m.configured,
        )
      )
        throw new ApiError(503, "cue_ai_not_configured");
      await client.query(
        "INSERT INTO v2_authoring.html_ai_executions(workspace_id,actor_id,request_id,request_hash,status) VALUES($1,$2,$3,$4,'pending')",
        [s.workspaceId, s.actorId, requestId, hash],
      );
      return null;
    });
    if (prior) {
      const result = storedResult(prior, requestId);
      try {
        applyHtmlAiResponse(input.document, result.proposal, requestId);
      } catch {
        throw new ApiError(503, "temporarily_unavailable");
      }
      return result;
    }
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
            authorize(client, s, ["draft.edit"]),
          );
          if (!settings) throw new ApiError(503, "cue_ai_not_configured");
          const result = await settings.generate(
            s.workspaceId,
            "html",
            {
              modelId,
              messages,
              schema: htmlAiResponseSchema,
              schemaName: "html_graphic_patch",
            },
            permit.signal,
            (value) => {
              usage = value;
            },
          );
          aiHtmlResponseSchema.parse(result);
          applyHtmlAiResponse(input.document, result.proposal, requestId);
          permit.signal.throwIfAborted();
          return transaction(pool, async (client) => {
            await authorize(client, s, ["draft.edit"]);
            await permit.assert(client);
            await client.query(
              "UPDATE v2_authoring.html_ai_executions SET status='success',result=$4::jsonb,usage=$5::jsonb,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending'",
              [
                s.workspaceId,
                s.actorId,
                requestId,
                JSON.stringify(result),
                JSON.stringify(usage),
              ],
            );
            await permit.assert(client);
            return result;
          });
        },
        controller.signal,
      );
    } catch (error) {
      await pool.query(
        "UPDATE v2_authoring.html_ai_executions SET status=$4,usage=$5::jsonb,finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending'",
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
