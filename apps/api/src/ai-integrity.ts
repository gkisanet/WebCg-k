import { createHash } from "node:crypto";
import {
  aiApiSchemas,
  aiDraftBodySchema,
  aiDraftResponseSchema,
  aiProofreadBodySchema,
  aiProofreadResponseSchema,
  canonicalJson,
} from "@webcg/contracts";

export type AiJournalRow = {
  request_id: string;
  feature: string;
  model_id: string;
  request_hash: string;
  status: string;
  result: unknown;
  usage: unknown;
  started_at: Date;
  finished_at: Date | null;
};
function fail(): never {
  throw Error("cue_ai_stored_integrity");
}
const hash = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
export function aiStoredResult(row: AiJournalRow) {
  try {
    if (!/^[a-f0-9]{64}$/.test(row.request_hash)) fail();
    const stored = row.result;
    const wrapped = !!stored && typeof stored === "object" && "kind" in stored;
    let request: unknown,
      response: unknown = stored;
    if (wrapped) {
      const envelope = stored as Record<string, unknown>;
      if (
        envelope.kind !== "cue-ai-result" ||
        envelope.version !== 1 ||
        Object.keys(envelope).sort().join() !== "kind,request,response,version"
      )
        fail();
      request = envelope.request;
      response = envelope.response;
      if (hash(request) !== row.request_hash) fail();
    }
    if (row.feature === "proofread") {
      const value = aiProofreadResponseSchema.parse(response);
      if (wrapped) {
        if (
          !request ||
          typeof request !== "object" ||
          !("body" in request) ||
          !("id" in request) ||
          typeof request.id !== "string" ||
          request.id.length < 1 ||
          request.id.length > 160 ||
          Object.keys(request).sort().join() !== "body,id"
        )
          fail();
        const body = aiProofreadBodySchema.parse(request.body);
        if (
          body.requestId !== row.request_id ||
          body.modelId !== row.model_id ||
          body.expectedRevision !== value.baseRevision
        )
          fail();
      }
      if (
        value.input.requestId !== row.request_id ||
        value.input.modelId !== row.model_id ||
        canonicalJson(value.usage) !== canonicalJson(row.usage)
      )
        fail();
      return value;
    }
    if (row.feature !== "cuesheet") fail();
    const value = aiDraftResponseSchema.parse(response);
    const original = {
      requestId: value.input.requestId,
      modelId: value.input.modelId,
      source: value.input.source,
      brief: value.input.brief,
      templates: value.templates,
    };
    if (
      value.input.requestId !== row.request_id ||
      value.input.modelId !== row.model_id ||
      canonicalJson(value.usage) !== canonicalJson(row.usage) ||
      hash(original) !== row.request_hash
    )
      fail();
    if (
      wrapped &&
      canonicalJson(aiDraftBodySchema.parse(request)) !==
        canonicalJson(original)
    )
      fail();
    return value;
  } catch {
    return fail();
  }
}
export function aiJournalSummary(row: AiJournalRow) {
  try {
    const summary = {
      id: row.request_id,
      feature: row.feature,
      model: row.model_id,
      status: row.status,
      startedAt: row.started_at.toISOString(),
      finishedAt: row.finished_at?.toISOString() ?? null,
      usage: row.usage,
    };
    aiApiSchemas.Executions.parse({ items: [summary] });
    return summary;
  } catch {
    return fail();
  }
}
export function aiJournalReceipt(row: AiJournalRow) {
  aiJournalSummary(row);
  if (row.status === "success")
    return { status: "success" as const, result: aiStoredResult(row) };
  if (row.result !== null) fail();
  const parsed = aiApiSchemas.Execution.safeParse({
    status: row.status,
    result: null,
  });
  if (!parsed.success) fail();
  return parsed.data;
}
export function aiResultEnvelope(request: unknown, response: unknown) {
  return { kind: "cue-ai-result", version: 1, request, response };
}
