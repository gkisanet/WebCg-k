import { createHash } from "node:crypto";
import {
  type AiUsage,
  aiDraftBodySchema,
  aiProofreadBodySchema,
  type CueDraftRequest,
  canonicalJson,
  cueAiScope,
  cueAiTexts,
  cueDraftMessages,
  cueDraftSchema,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  parseGraphicPublication,
  proofreadMessages,
  proofreadSchema,
  validateCueDraftRequest,
  validateCueDraftResult,
  validateProofreadRequest,
  validateProofreadResult,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { AiError, type createAiGateway } from "./ai-gateway";
import {
  type AiJournalRow,
  aiJournalReceipt,
  aiJournalSummary,
  aiResultEnvelope,
  aiStoredResult,
} from "./ai-integrity";
import type { AiSettingsService } from "./ai-settings";
import { readCuesheet } from "./cuesheets";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { WorkloadAdmission } from "./workload-admission";
import { authorize, type WorkspaceScope } from "./workspaces";

type Gateway = ReturnType<typeof createAiGateway>;
export type CueAiGateway = {
  config: () => Array<{ id: string; label: string; configured: boolean }>;
  generate: (...args: Parameters<Gateway["generate"]>) => Promise<{
    proposal: unknown;
    usage: AiUsage;
  }>;
};
const scopeParams = z.object({ workspaceId: resourceId });
const proofreadBody = aiProofreadBodySchema;
const draftBody = aiDraftBodySchema;

export function registerCuesheetAi(
  app: FastifyInstance,
  pool: Pool,
  gateway?: CueAiGateway,
  settings?: AiSettingsService,
) {
  const base = "/api/v2/workspaces/:workspaceId";
  const admission = new WorkloadAdmission(pool);
  const scope = (actorId: string, params: unknown): WorkspaceScope => ({
    actorId,
    workspaceId: scopeParams.parse(params).workspaceId,
  });
  const access = (s: WorkspaceScope) =>
    transaction(pool, (client) => authorize(client, s, ["cuesheet.edit"]));
  app.get(`${base}/ai/config`, async (request) => {
    const s = scope(request.actorId, request.params);
    await access(s);
    if (settings) {
      const feature = z
        .object({
          feature: z.enum(["cuesheet", "proofread"]).default("cuesheet"),
        })
        .parse(request.query).feature;
      return settings.config(s.workspaceId, feature);
    }
    const models = gateway?.config() ?? [];
    return {
      enabled: models.some((model) => model.configured),
      defaultModelId:
        models.find(
          (model) => model.id === "glm-openrouter" && model.configured,
        )?.id ??
        models.find((model) => model.configured)?.id ??
        "",
      models,
    };
  });
  app.get(`${base}/ai/executions`, async (request) => {
    const s = scope(request.actorId, request.params);
    return transaction(pool, async (client) => {
      await authorize(client, s, ["cuesheet.edit"]);
      const result = await client.query<AiJournalRow>(
        "SELECT request_id,feature,model_id,status,started_at,finished_at,usage FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND actor_id=$2 ORDER BY started_at DESC,request_id DESC LIMIT 30",
        [s.workspaceId, s.actorId],
      );
      return { items: result.rows.map(aiJournalSummary) };
    });
  });
  app.get(`${base}/ai/executions/:requestId`, async (request) => {
    const s = scope(request.actorId, request.params);
    const id = z
      .object({ requestId: resourceId })
      .parse(request.params).requestId;
    return transaction(pool, async (client) => {
      await authorize(client, s, ["cuesheet.edit"]);
      await client.query(
        "UPDATE v2_authoring.cuesheet_ai_executions SET status='cancelled',finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending' AND started_at < now() - interval '2 minutes'",
        [s.workspaceId, s.actorId, id],
      );
      const result = await client.query<AiJournalRow>(
        "SELECT * FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
        [s.workspaceId, s.actorId, id],
      );
      return result.rows[0]
        ? aiJournalReceipt(result.rows[0])
        : { status: "unknown" };
    });
  });
  const run = async (
    s: WorkspaceScope,
    requestId: string,
    feature: "proofread" | "cuesheet",
    modelId: string,
    task: (
      signal: AbortSignal,
      reportUsage: (usage: AiUsage) => void,
    ) => Promise<{ usage: AiUsage }>,
    signal: AbortSignal,
    payload: string,
  ) => {
    await access(s);
    const hash = createHash("sha256").update(payload).digest("hex");
    const key = canonicalJson([s.workspaceId, s.actorId]);
    const receipt = await transaction(pool, async (client) => {
      await authorize(client, s, ["cuesheet.edit"]);
      // Serialize brief journal writes across API processes, never hold a
      // database transaction while waiting for an external provider.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        ["cuesheet-ai", key],
      );
      const prior = await client.query<AiJournalRow>(
        "SELECT * FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3",
        [s.workspaceId, s.actorId, requestId],
      );
      const receipt = prior.rows[0];
      if (receipt && receipt.request_hash !== hash)
        throw new ApiError(409, "cue_ai_request_used");
      if (receipt) aiJournalReceipt(receipt);
      if (receipt?.status === "success") return receipt;
      if (receipt) throw new ApiError(409, "cue_ai_request_used");
      if (
        !(
          settings
            ? (await settings.config(s.workspaceId, feature, client)).models
            : (gateway?.config() ?? [])
        ).some((model) => model.id === modelId && model.configured)
      )
        throw new ApiError(503, "cue_ai_not_configured");
      await client.query(
        "UPDATE v2_authoring.cuesheet_ai_executions SET status='cancelled',finished_at=now() WHERE workspace_id=$1 AND actor_id=$2 AND status='pending' AND started_at < now() - interval '2 minutes'",
        [s.workspaceId, s.actorId],
      );
      const running = await client.query(
        "SELECT 1 FROM v2_authoring.cuesheet_ai_executions WHERE workspace_id=$1 AND actor_id=$2 AND status='pending'",
        [s.workspaceId, s.actorId],
      );
      if (running.rowCount) throw new ApiError(429, "cue_ai_busy");
      await client.query(
        "INSERT INTO v2_authoring.cuesheet_ai_executions(workspace_id,actor_id,request_id,feature,model_id,request_hash,status) VALUES($1,$2,$3,$4,$5,$6,'pending')",
        [s.workspaceId, s.actorId, requestId, feature, modelId, hash],
      );
      return null;
    });
    if (receipt) return aiStoredResult(receipt);
    let usage: AiUsage | null = null;
    try {
      return await admission.run(
        s,
        "ai",
        async (permit) => {
          try {
            await access(s);
            const result = await task(permit.signal, (value) => {
              usage = value;
            });
            const envelope = aiResultEnvelope(JSON.parse(payload), result);
            // Validate before committing; provider proposals already passed their domain validator.
            aiStoredResult({
              request_id: requestId,
              model_id: modelId,
              feature,
              request_hash: hash,
              status: "success",
              result: envelope,
              usage: result.usage,
              started_at: new Date(),
              finished_at: new Date(),
            });
            usage = result.usage;
            await transaction(pool, async (client) => {
              await authorize(client, s, ["cuesheet.edit"]);
              await permit.assert(client);
              const updated = await client.query(
                "UPDATE v2_authoring.cuesheet_ai_executions SET status='success',finished_at=now(),result=$4::jsonb,usage=$5::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status='pending'",
                [
                  s.workspaceId,
                  s.actorId,
                  requestId,
                  JSON.stringify(envelope),
                  JSON.stringify(result.usage),
                ],
              );
              if (updated.rowCount !== 1)
                throw new ApiError(408, "cue_ai_cancelled");
              await permit.assert(client);
            });
            return result;
          } finally {
            // A provider can report consumed usage after cancellation; keep it without reviving a terminal result.
            if (permit.signal.aborted && usage)
              await pool.query(
                "UPDATE v2_authoring.cuesheet_ai_executions SET usage=CASE WHEN usage IS NULL OR usage='null'::jsonb THEN $4::jsonb ELSE usage END WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status IN ('pending','cancelled','error')",
                [s.workspaceId, s.actorId, requestId, JSON.stringify(usage)],
              );
          }
        },
        signal,
      );
    } catch (cause) {
      await pool.query(
        "UPDATE v2_authoring.cuesheet_ai_executions SET status=CASE WHEN status='pending' THEN $4 ELSE status END,finished_at=COALESCE(finished_at,now()),usage=CASE WHEN usage IS NULL OR usage='null'::jsonb THEN $5::jsonb ELSE usage END WHERE workspace_id=$1 AND actor_id=$2 AND request_id=$3 AND status IN ('pending','cancelled')",
        [
          s.workspaceId,
          s.actorId,
          requestId,
          signal.aborted ? "cancelled" : "error",
          JSON.stringify(usage),
        ],
      );
      if (cause instanceof ApiError) throw cause;
      if (signal.aborted) throw new ApiError(408, "cue_ai_cancelled");
      if (cause instanceof AiError && cause.status === 429)
        throw new ApiError(429, "cue_ai_busy");
      throw new ApiError(502, "cue_ai_invalid_response");
    }
  };
  async function publications(
    s: WorkspaceScope,
    refs: Array<{ kind: "native" | "html"; id: string; revision: number }>,
  ) {
    const native = new Map<string, GraphicPublication>(),
      html = new Map<string, HtmlGraphicPublication>();
    await transaction(pool, async (client) => {
      await authorize(client, s, ["cuesheet.edit"]);
      for (const ref of refs) {
        const key = `${ref.id}@${ref.revision}`;
        if ((ref.kind === "native" ? native : html).has(key)) continue;
        const result = await client.query<{ document: unknown }>(
          ref.kind === "native"
            ? "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3"
            : "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
          [s.workspaceId, ref.id, ref.revision],
        );
        if (!result.rows[0]) throw new ApiError(422, "publication_missing");
        if (ref.kind === "native") {
          const pub = parseGraphicPublication(result.rows[0].document);
          if (
            pub.workspaceId !== s.workspaceId ||
            pub.definition.id !== ref.id ||
            pub.definition.revision !== ref.revision
          )
            throw Error("cue_ai_publication_integrity");
          native.set(key, pub);
        } else {
          const parsed = htmlPublicationSchema.safeParse(
            result.rows[0].document,
          );
          if (!parsed.success) throw Error("cue_ai_publication_integrity");
          const pub = parsed.data;
          if (
            pub.workspaceId !== s.workspaceId ||
            pub.id !== ref.id ||
            pub.revision !== ref.revision
          )
            throw Error("cue_ai_publication_integrity");
          html.set(key, pub);
        }
      }
    });
    return { native, html };
  }
  app.post(
    `${base}/cuesheets/:cuesheetId/proofread`,
    async (request, reply) => {
      const s = scope(request.actorId, request.params),
        id = z
          .object({ cuesheetId: resourceId })
          .parse(request.params).cuesheetId,
        body = proofreadBody.parse(request.body);
      const cue = await transaction(pool, async (client) => {
        await authorize(client, s, ["cuesheet.edit"]);
        return readCuesheet(client, s.workspaceId, id);
      });
      if (cue.cuesheet.revision !== body.expectedRevision)
        throw new ApiError(409, "revision_conflict");
      let items: ReturnType<typeof cueAiScope>;
      try {
        items = cueAiScope(cue.items, body.selection ?? undefined);
      } catch {
        throw new ApiError(400, "cue_ai_input_invalid");
      }
      const refs = items.flatMap<{
        kind: "native" | "html";
        id: string;
        revision: number;
      }>((item) =>
        isCuesheetGraphic(item)
          ? [{ kind: "native" as const, ...item.instance.definitionRef }]
          : isCuesheetHtml(item)
            ? [{ kind: "html" as const, ...item.ref }]
            : [],
      );
      const pubs = await publications(s, refs),
        texts = cueAiTexts(items, pubs.native, pubs.html);
      const input = {
        requestId: body.requestId,
        modelId: body.modelId,
        texts: texts.map(({ id, label, text, maxLength }) => ({
          id,
          label,
          text,
          maxLength,
        })),
      };
      try {
        validateProofreadRequest(input);
      } catch {
        throw new ApiError(400, "cue_ai_input_invalid");
      }
      const controller = new AbortController(),
        abort = () => controller.abort();
      reply.raw.once("close", abort);
      try {
        return await run(
          s,
          body.requestId,
          "proofread",
          body.modelId,
          async (signal, reportUsage) => {
            if (!gateway && !settings)
              throw new ApiError(503, "cue_ai_not_configured");
            const generate = settings
              ? (
                  input: Parameters<CueAiGateway["generate"]>[0],
                  signal: AbortSignal,
                  _limit: number,
                  report: (usage: AiUsage) => void,
                ) =>
                  settings.generate(
                    s.workspaceId,
                    "proofread",
                    input,
                    signal,
                    report,
                  )
              : gateway?.generate;
            if (!generate) throw new ApiError(503, "cue_ai_not_configured");
            const generated = await generate(
              {
                modelId: body.modelId,
                messages: proofreadMessages(input),
                schema: proofreadSchema,
                schemaName: "broadcast_proofread",
              },
              signal,
              8000,
              reportUsage,
            );
            return {
              input,
              texts,
              baseRevision: cue.cuesheet.revision,
              result: validateProofreadResult(input, generated.proposal),
              usage: generated.usage,
            };
          },
          AbortSignal.any([controller.signal, AbortSignal.timeout(85000)]),
          canonicalJson({ id, body }),
        );
      } finally {
        reply.raw.removeListener("close", abort);
      }
    },
  );
  app.post(`${base}/ai/cuesheets`, async (request, reply) => {
    const s = scope(request.actorId, request.params),
      body = draftBody.parse(request.body),
      pubs = await publications(s, body.templates);
    const input: CueDraftRequest = {
      requestId: body.requestId,
      modelId: body.modelId,
      source: body.source,
      brief: body.brief,
      templates: body.templates.map((ref, index) => {
        const key = `${ref.id}@${ref.revision}`;
        if (ref.kind === "native") {
          const pub = pubs.native.get(key);
          if (!pub) throw new ApiError(422, "publication_missing");
          return {
            id: `template-${index + 1}`,
            title: pub.metadata.title,
            kind: "graphic" as const,
            fields: pub.definition.base.fields
              .filter((field) => field.type === "string")
              .map((field) => ({
                id: field.id,
                label: field.label,
                maxLength: 10000,
              })),
          };
        }
        const pub = pubs.html.get(key);
        if (!pub) throw new ApiError(422, "publication_missing");
        return {
          id: `template-${index + 1}`,
          title: pub.title,
          kind: "html" as const,
          fields: pub.document.fields
            .filter((field) => ["text", "multiline"].includes(field.type))
            .map((field) => ({
              id: field.id,
              label: field.label,
              maxLength: 10000,
            })),
        };
      }),
    };
    try {
      validateCueDraftRequest(input);
    } catch {
      throw new ApiError(400, "cue_ai_input_invalid");
    }
    const controller = new AbortController(),
      abort = () => controller.abort();
    reply.raw.once("close", abort);
    try {
      return await run(
        s,
        body.requestId,
        "cuesheet",
        body.modelId,
        async (signal, reportUsage) => {
          if (!gateway && !settings)
            throw new ApiError(503, "cue_ai_not_configured");
          const generate = settings
            ? (
                input: Parameters<CueAiGateway["generate"]>[0],
                signal: AbortSignal,
                _limit: number,
                report: (usage: AiUsage) => void,
              ) =>
                settings.generate(
                  s.workspaceId,
                  "cuesheet",
                  input,
                  signal,
                  report,
                )
            : gateway?.generate;
          if (!generate) throw new ApiError(503, "cue_ai_not_configured");
          const generated = await generate(
            {
              modelId: body.modelId,
              messages: cueDraftMessages(input),
              schema: cueDraftSchema,
              schemaName: "cuesheet_draft",
            },
            signal,
            16000,
            reportUsage,
          );
          return {
            input,
            result: validateCueDraftResult(input, generated.proposal),
            templates: body.templates,
            usage: generated.usage,
          };
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(85000)]),
        canonicalJson(body),
      );
    } finally {
      reply.raw.removeListener("close", abort);
    }
  });
}
