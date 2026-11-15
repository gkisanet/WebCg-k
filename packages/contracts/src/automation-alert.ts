import { z } from "zod";
import { htmlValuesSchema } from "./html-assets";
import { id, revision } from "./values";

const externalId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) =>
    [...value].every(
      (char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127,
    ),
  );
const version = revision.min(1);
export const alertReferenceSchema = z.strictObject({
  source: id.regex(/^[A-Za-z0-9_-]+$/),
  eventId: externalId,
  version,
});
/** A normalized provider message, not a claim that a real provider was authenticated. */
export const ingestAlertSchema = alertReferenceSchema
  .extend({
    messageId: externalId,
    kind: z.enum(["initial", "correction", "cancel"]),
    referencesVersion: version.nullable(),
    issuedAt: z.string().datetime(),
    effectiveAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    mode: z.enum(["actual", "exercise", "test"]),
    regions: z.array(externalId).max(200),
    title: z.string().min(1).max(160),
    inputs: htmlValuesSchema,
    raw: z
      .string()
      .min(1)
      .max(128 * 1024),
  })
  .refine((v) => Date.parse(v.expiresAt) > Date.parse(v.effectiveAt), {
    message: "expiresAt must follow effectiveAt",
  })
  .refine(
    (v) =>
      v.kind === "initial"
        ? v.referencesVersion === null && v.version === 1
        : v.referencesVersion !== null && v.referencesVersion < v.version,
    {
      message:
        "initial must be version 1; correction/cancel must reference an earlier normalized provider version",
    },
  );
export const alertSnapshotSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  message: ingestAlertSchema,
  rawHash: z.string().regex(/^[a-f0-9]{64}$/),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  receivedAt: z.string().datetime(),
});
export const alertStateSchema = z.strictObject({
  snapshot: alertSnapshotSchema,
  latestVersion: version,
  cancelledVersion: version.nullable(),
  state: z.enum(["active", "scheduled", "expired", "cancelled", "superseded"]),
  serverNowMs: revision,
});
export type AlertReference = z.infer<typeof alertReferenceSchema>;
export type AlertSnapshot = z.infer<typeof alertSnapshotSchema>;
