import { z } from "zod";
import { validateCueDraftRequest, validateCueDraftResult } from "./ai-cuesheet";
import { aiCommandSchema, aiSettingsEnvelopeSchema } from "./ai-management";
import {
  validateProofreadRequest,
  validateProofreadResult,
} from "./ai-proofread";
import { aiSvgRequestSchema, aiSvgResponseSchema } from "./ai-svg";
import { automationApiSchemas } from "./automation-api";
import { htmlDocumentSchema } from "./catalog-resources";
import { htmlAiInputSchemaPatch } from "./html-ai-input-schema";
import { htmlValuesSchema } from "./html-assets";
import { htmlFieldSchema } from "./html-inputs";
import { canonicalJson, id, revision } from "./values";

const nonblank = (max: number) => z.string().min(1).max(max).regex(/\S/);
const draftId = nonblank(160).refine(
  (s) => !["__proto__", "constructor", "prototype"].includes(s),
);
export const aiUsageSchema = z.strictObject({
  inputTokens: revision.nullable(),
  outputTokens: revision.nullable(),
  costUsd: z.number().finite().nonnegative().nullable(),
});
export const aiProofreadBodySchema = z.strictObject({
  requestId: nonblank(100),
  modelId: nonblank(120),
  expectedRevision: revision,
  selection: id.nullable(),
});
const templateRef = z.strictObject({
  kind: z.enum(["native", "html"]),
  id,
  revision,
});
const templateRefs = z
  .array(templateRef)
  .min(1)
  .max(40)
  .refine((refs) => new Set(refs.map(canonicalJson)).size === refs.length);
export const aiDraftBodySchema = z.strictObject({
  requestId: draftId,
  modelId: draftId,
  source: nonblank(30000),
  brief: z.string().max(2000),
  templates: templateRefs,
});
const text = z.strictObject({
  id: nonblank(500),
  label: nonblank(300),
  text: nonblank(10000),
  maxLength: z.number().int().min(1).max(10000),
});
const proofreadInput = z.strictObject({
  requestId: nonblank(100),
  modelId: nonblank(120),
  texts: z.array(text).min(1).max(80),
});
const proofreadResult = z.strictObject({
  requestId: nonblank(100),
  changes: z
    .array(
      z.strictObject({
        id: nonblank(500),
        before: nonblank(10000),
        after: nonblank(10000),
        reason: nonblank(500),
      }),
    )
    .max(80),
});
export const aiProofreadResponseSchema = z
  .strictObject({
    input: proofreadInput,
    texts: z
      .array(
        text.extend({
          itemId: id,
          fieldId: id,
          kind: z.enum(["native", "html"]),
        }),
      )
      .min(1)
      .max(80),
    baseRevision: revision,
    result: proofreadResult,
    usage: aiUsageSchema,
  })
  .superRefine((value, ctx) => {
    try {
      validateProofreadRequest(value.input);
      validateProofreadResult(value.input, value.result);
      if (
        value.texts.length !== value.input.texts.length ||
        value.texts.some(
          ({ itemId, fieldId, kind, ...entry }, i) =>
            entry.id !== JSON.stringify([itemId, kind, fieldId]) ||
            canonicalJson(entry) !== canonicalJson(value.input.texts[i]),
        )
      )
        throw Error();
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "proofread_input_result_mismatch",
      });
    }
  });
const draftInput = z.strictObject({
  requestId: draftId,
  modelId: draftId,
  source: nonblank(30000),
  brief: z.string().max(2000),
  templates: z
    .array(
      z.strictObject({
        id: draftId,
        title: nonblank(160),
        kind: z.enum(["graphic", "html"]),
        fields: z
          .array(
            z.strictObject({
              id: draftId,
              label: nonblank(160),
              maxLength: z.number().int().min(1).max(10000),
            }),
          )
          .min(1)
          .max(20),
      }),
    )
    .min(1)
    .max(40),
});
const draftResult = z.strictObject({
  requestId: draftId,
  title: nonblank(160),
  sections: z
    .array(
      z.strictObject({
        id: draftId,
        title: nonblank(160),
        notes: z.string().max(2000),
        items: z
          .array(
            z.strictObject({
              id: draftId,
              parentId: draftId.nullable(),
              templateId: draftId,
              inputs: z
                .array(
                  z.strictObject({
                    fieldId: draftId,
                    text: z.string().max(10000),
                  }),
                )
                .min(1)
                .max(20),
              sourceQuote: nonblank(1000),
            }),
          )
          .min(1)
          .max(60),
      }),
    )
    .min(1)
    .max(12),
});
export const aiDraftResponseSchema = z
  .strictObject({
    input: draftInput,
    result: draftResult,
    templates: templateRefs,
    usage: aiUsageSchema,
  })
  .superRefine((value, ctx) => {
    try {
      validateCueDraftRequest(value.input);
      validateCueDraftResult(value.input, value.result);
      if (
        value.templates.length !== value.input.templates.length ||
        value.templates.some(
          (ref, i) =>
            value.input.templates[i]?.id !== `template-${i + 1}` ||
            value.input.templates[i]?.kind !==
              (ref.kind === "native" ? "graphic" : "html"),
        )
      )
        throw Error();
    } catch {
      ctx.addIssue({ code: "custom", message: "draft_input_result_mismatch" });
    }
  });
export const aiResultSchema = z.union([
  aiProofreadResponseSchema,
  aiDraftResponseSchema,
]);
const status = z.enum(["pending", "success", "error", "cancelled"]);
const execution = z
  .strictObject({
    id,
    feature: z.enum(["proofread", "cuesheet"]),
    model: id,
    status,
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
    usage: aiUsageSchema.nullable(),
  })
  .refine(
    (v) =>
      (v.status === "pending") === (v.finishedAt === null) &&
      (v.status !== "success" || v.usage !== null),
  );
const config = z
  .strictObject({
    enabled: z.boolean(),
    defaultModelId: z.string().max(160),
    models: z.array(
      z.strictObject({ id, label: nonblank(300), configured: z.boolean() }),
    ),
  })
  .refine(
    (v) =>
      new Set(v.models.map((m) => m.id)).size === v.models.length &&
      v.enabled === v.models.some((m) => m.configured) &&
      (v.defaultModelId === "" ||
        (v.enabled &&
          v.models.some((m) => m.id === v.defaultModelId && m.configured))),
  );
const htmlCodeDraft = z.strictObject({
  baseRevision: nonblank(160),
  html: z.string().max(500000),
  css: z.string().max(500000),
  js: z.string().max(500000),
  definition: z.string().max(500000),
});
export const aiHtmlRequestSchema = z.strictObject({
  requestId: nonblank(160),
  modelId: nonblank(120),
  request: nonblank(8000),
  document: htmlDocumentSchema,
  brief: z.string().max(8000),
  target: z.string().max(160),
  testValues: htmlValuesSchema,
  runtime: z.strictObject({
    step: z.string().max(160),
    error: z.string().max(8000),
    outdated: z.boolean(),
  }),
  history: z
    .array(
      z.strictObject({ revision: nonblank(160), label: z.string().max(8000) }),
    )
    .max(40),
  recent: z
    .array(
      z.strictObject({
        id: nonblank(160),
        request: z.string().max(8000),
        reply: z.string().max(8000),
        status: z.string().max(120),
        resultRevision: z.string().max(160).optional(),
      }),
    )
    .max(6),
  earlier: z
    .array(
      z.strictObject({
        id: nonblank(160),
        request: z.string().max(600),
        reply: z.string().max(240),
        status: z.string().max(120),
        shortened: z.boolean(),
      }),
    )
    .max(500),
  previousFailure: z
    .strictObject({
      reply: z.string().max(8000),
      candidate: htmlDocumentSchema.nullable(),
    })
    .nullable(),
  codeEdit: z
    .strictObject({
      language: z.enum(["html", "css", "js", "schema"]),
      draft: htmlCodeDraft.nullable(),
      diagnostics: z.array(z.string().max(2000)).max(50),
    })
    .optional(),
});
export const aiHtmlResponseSchema = z.strictObject({
  proposal: z.strictObject({
    requestId: nonblank(160),
    baseRevision: nonblank(160),
    reply: z.string().max(8000),
    patch: z.strictObject({
      html: z.string().max(500000).nullable(),
      css: z.string().max(500000).nullable(),
      js: z.string().max(500000).nullable(),
      // AI patches can edit the basic field shape; operator constraints are
      // preserved by stable ID in applyHtmlAiResponse, never generated here.
      fields: z
        .array(
          z.strictObject({
            id: htmlFieldSchema.shape.id,
            key: htmlFieldSchema.shape.key,
            label: htmlFieldSchema.shape.label,
            type: htmlFieldSchema.shape.type,
            options: htmlFieldSchema.shape.options,
          }),
        )
        .max(100)
        .nullable(),
      controls: htmlDocumentSchema.shape.controls.nullable(),
      inputSchema: htmlAiInputSchemaPatch.nullable().optional(),
      defaults: z
        .array(
          z.strictObject({
            key: nonblank(160),
            value: z.union([z.string(), z.number().finite(), z.boolean()]),
          }),
        )
        .max(100)
        .nullable(),
      steps: htmlDocumentSchema.shape.steps.max(12).nullable(),
    }),
  }),
  model: nonblank(200),
  provider: z.literal("openrouter"),
  usage: aiUsageSchema,
});
export const aiApiSchemas = {
  SvgRequest: aiSvgRequestSchema,
  SvgResponse: aiSvgResponseSchema,
  SvgExecution: z
    .strictObject({
      status: z.enum(["unknown", "pending", "success", "error", "cancelled"]),
      result: aiSvgResponseSchema.nullable(),
    })
    .refine((v) => (v.status === "success") === (v.result !== null)),
  ApiError: automationApiSchemas.ApiError,
  Config: config,
  Settings: aiSettingsEnvelopeSchema,
  SettingsBody: z.strictObject({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    command: aiCommandSchema,
  }),
  HtmlRequest: aiHtmlRequestSchema,
  HtmlResponse: aiHtmlResponseSchema,
  HtmlExecution: z
    .strictObject({
      status: z.enum(["unknown", "pending", "success", "error", "cancelled"]),
      result: aiHtmlResponseSchema.nullable(),
    })
    .refine((v) => (v.status === "success") === (v.result !== null)),
  ProofreadBody: aiProofreadBodySchema,
  DraftBody: aiDraftBodySchema,
  ProofreadResponse: aiProofreadResponseSchema,
  DraftResponse: aiDraftResponseSchema,
  Executions: z.strictObject({ items: z.array(execution).max(30) }),
  Execution: z.union([
    z.strictObject({ status: z.literal("unknown") }),
    z.strictObject({
      status: z.enum(["pending", "error", "cancelled"]),
      result: z.null(),
    }),
    z.strictObject({ status: z.literal("success"), result: aiResultSchema }),
  ]),
};
export type AiApiOperation = {
  operationId: string;
  method: "GET" | "POST";
  path: string;
  summary: string;
  body?: keyof typeof aiApiSchemas;
  response: keyof typeof aiApiSchemas;
  status: 200;
  bodyLimit: number;
  authority: string;
  recovery: string;
};
const base = "/workspaces/{workspaceId}";
const recovery =
  "Recover using GET ai/executions/{requestId}. Request IDs are actor/workspace scoped across both features. Failed/cancelled IDs cannot trigger another paid call. Proofread POST replay still requires the original cue revision; GET recovery does not. Suggestions never apply automatically.";
export const aiApiOperations: readonly AiApiOperation[] = [
  {
    operationId: "getSvgAiConfig",
    method: "GET",
    path: `${base}/ai/svg/config`,
    response: "Config",
    summary: "Read SVG task model choices",
    authority: "Current draft.edit, asset.use and asset.upload capabilities",
    recovery: "Reflects current SVG task policy. No provider call.",
  },
  {
    operationId: "generateSvgAi",
    method: "POST",
    path: `${base}/ai/svg/generate`,
    body: "SvgRequest",
    response: "SvgResponse",
    summary: "Propose a checked static SVG for the selected region",
    authority: "Current draft.edit, asset.use and asset.upload capabilities",
    recovery:
      "Actor/workspace scoped request ID. Read execution after response loss. Candidates never apply automatically. Failed/cancelled IDs never repeat a provider call.",
  },
  {
    operationId: "getSvgAiExecution",
    method: "GET",
    path: `${base}/ai/svg/executions/{requestId}`,
    response: "SvgExecution",
    summary: "Recover own SVG proposal",
    authority:
      "Current draft.edit, asset.use and asset.upload capabilities and actor ownership",
    recovery:
      "Read-only; pending older than three minutes becomes cancelled. Unknown does not authorize a paid retry.",
  },
  {
    operationId: "getAiSettings",
    method: "GET",
    path: `${base}/ai/settings`,
    response: "Settings",
    summary: "Read workspace model/key/task settings",
    authority: "Current workspace owner and membership",
    recovery:
      "Public snapshot contains masked keys only. Environment keys remain server-owned.",
  },
  {
    operationId: "saveAiSettings",
    method: "POST",
    path: `${base}/ai/settings`,
    body: "SettingsBody",
    response: "Settings",
    summary: "Change workspace model/key/task settings",
    authority: "Current workspace owner and membership",
    recovery:
      "Revision required. On response loss reload the snapshot before retrying. Secrets encrypted at rest with AES-256-GCM; audit excludes secret and request body.",
  },
  {
    operationId: "getHtmlAiConfig",
    method: "GET",
    path: `${base}/ai/html/config`,
    response: "Config",
    summary: "Read HTML task model choices",
    authority: "Current draft.edit capability",
    recovery:
      "Reflects current HTML task policy and key availability, not provider health.",
  },
  {
    operationId: "generateHtmlAi",
    method: "POST",
    path: `${base}/ai/html/generate`,
    body: "HtmlRequest",
    response: "HtmlResponse",
    summary: "Propose HTML graphic edits",
    authority: "Current draft.edit capability",
    recovery:
      "Request IDs belong to actor/workspace. Full document/context checked before provider call. Proposal is validated; never automatically saved, published or replayed after failure. Read execution result after response loss.",
  },
  {
    operationId: "getHtmlAiExecution",
    method: "GET",
    path: `${base}/ai/html/executions/{requestId}`,
    response: "HtmlExecution",
    summary: "Recover own HTML AI proposal",
    authority: "Current draft.edit capability and actor ownership",
    recovery:
      "Read-only; unknown is not proof of failure. Pending/error/cancelled requests cannot trigger another paid call.",
  },
  {
    operationId: "getCueAiConfig",
    method: "GET",
    path: `${base}/ai/config`,
    response: "Config",
    summary: "Read configured AI models",
    recovery:
      "Configuration indicates local key availability, not provider health, price approval or guaranteed service.",
  },
  {
    operationId: "listCueAiExecutions",
    method: "GET",
    path: `${base}/ai/executions`,
    response: "Executions",
    summary: "List own latest 30 AI executions",
    recovery:
      "Newest startedAt first, requestId descending as tie breaker. No cursor; listing does not cancel stale pending executions.",
  },
  {
    operationId: "getCueAiExecution",
    method: "GET",
    path: `${base}/ai/executions/{requestId}`,
    response: "Execution",
    summary: "Recover own AI result",
    recovery: `${recovery} Pending older than two minutes becomes cancelled; unknown includes requests not yet journaled.`,
  },
  {
    operationId: "proofreadCuesheet",
    method: "POST",
    path: `${base}/cuesheets/{cuesheetId}/proofread`,
    body: "ProofreadBody",
    response: "ProofreadResponse",
    summary: "Propose caption corrections from saved cue text",
    recovery,
  },
  {
    operationId: "draftAiCuesheet",
    method: "POST",
    path: `${base}/ai/cuesheets`,
    body: "DraftBody",
    response: "DraftResponse",
    summary: "Propose a cue from source and pinned templates",
    recovery,
  },
].map(
  (op) =>
    ({
      ...op,
      status: 200,
      bodyLimit: 2 * 1024 * 1024,
      authority:
        "Current cuesheet.edit capability; execution history and recovery belong to the current actor.",
      ...op,
    }) as AiApiOperation,
);
