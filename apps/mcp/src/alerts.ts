import {
  alertReferenceSchema,
  alertSnapshotSchema,
  alertStateSchema,
  ingestAlertSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { resourceId } from "./config";
import { McpFailure } from "./errors";

const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const target = alertReferenceSchema
  .omit({ version: true })
  .extend({ workspaceId: resourceId });
export const ingestAlertInput = z.strictObject({
  workspaceId: resourceId,
  message: ingestAlertSchema,
});
export const getAlertInput = target.extend({ version: version.optional() });
export const alertHistoryInput = target.extend({
  beforeVersion: version.optional(),
  limit: z.number().int().min(1).max(10).default(5),
});
function checked(value: unknown, input: z.infer<typeof getAlertInput>) {
  const state = alertStateSchema.parse(value);
  const s = state.snapshot;
  if (
    s.workspaceId !== input.workspaceId ||
    s.message.source !== input.source ||
    s.message.eventId !== input.eventId ||
    (input.version !== undefined && s.message.version !== input.version)
  )
    throw new McpFailure("invalid_response");
  return state;
}
export async function ingestAlert(
  api: WebCgApi,
  input: z.infer<typeof ingestAlertInput>,
  signal: AbortSignal,
) {
  return checked(
    await api.automation(
      input.workspaceId,
      "alert",
      input.message.messageId,
      "alert-ingest",
      input.message,
      signal,
    ),
    { workspaceId: input.workspaceId, ...input.message },
  );
}
export async function getAlert(
  api: WebCgApi,
  input: z.infer<typeof getAlertInput>,
  signal: AbortSignal,
) {
  const { workspaceId, ...query } = input;
  return checked(
    await api.get(workspaceId, ["automation", "alerts"], query, signal),
    input,
  );
}
export async function alertHistory(
  api: WebCgApi,
  input: z.infer<typeof alertHistoryInput>,
  signal: AbortSignal,
) {
  const { workspaceId, ...query } = input;
  const result = z
    .object({
      current: alertStateSchema,
      items: z.array(alertSnapshotSchema).max(input.limit),
      nextBeforeVersion: version.nullable(),
    })
    .parse(
      await api.get(
        workspaceId,
        ["automation", "alerts", "history"],
        query,
        signal,
      ),
    );
  checked(result.current, input);
  for (const snapshot of result.items)
    checked({ ...result.current, snapshot }, input);
  return result;
}
