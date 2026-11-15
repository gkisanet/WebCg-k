import { z } from "zod";
import type { htmlDocumentSchema } from "./catalog-resources";
import type { HTML_OUTPUT_RUNTIME_VERSION } from "./playout-render-input";

export const HTML_VALIDATION_METHOD = "html-lifecycle-v1";
export const htmlValidationRequestSchema = z.strictObject({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  programId: z.string().min(1).max(160).nullable(),
});
export const htmlValidationResultSchema = z.strictObject({
  id: htmlValidationRequestSchema.shape.requestId,
  workspaceId: z.string(),
  sourceId: z.string(),
  sourceRevision: z.number().int().positive(),
  programId: htmlValidationRequestSchema.shape.programId,
  candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
  method: z.string(),
  runtimeVersion: z.number().int(),
  status: z.enum(["pending", "passed", "failed", "stale"]),
  diagnostics: z
    .array(
      z.strictObject({ phase: z.string().max(80), code: z.string().max(80) }),
    )
    .max(16),
  previewPath: z.string().nullable(),
});
export type HtmlValidationResult = z.infer<typeof htmlValidationResultSchema>;
export type HtmlValidationInput = {
  document: z.infer<typeof htmlDocumentSchema>;
  assets: { url: string; mimeType: string; bytes: string }[];
  method: typeof HTML_VALIDATION_METHOD;
  runtimeVersion: typeof HTML_OUTPUT_RUNTIME_VERSION;
};
export type HtmlValidationReport = {
  passed: boolean;
  diagnostics: HtmlValidationResult["diagnostics"];
  preview?: Uint8Array;
};
