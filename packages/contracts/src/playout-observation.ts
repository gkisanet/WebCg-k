import { z } from "zod";
import type { PlayoutExecutionSession } from "./playout-execution";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const PLAYOUT_OBSERVATION_TTL_MS = 10_000;
export const playoutObservationConfirmationSchema = z.strictObject({
  state: z.enum(["confirmed", "unconfirmed", "unconnected"]),
  reason: z
    .enum([
      "renderer_not_connected",
      "renderer_authority_unavailable",
      "reconciliation_required",
      "restoring",
      "never_confirmed",
      "clock_mismatch",
      "stale",
    ])
    .nullable(),
  lastConfirmedAtMs: counter.nullable(),
});
export type PlayoutObservationConfirmation = z.infer<
  typeof playoutObservationConfirmationSchema
>;

/** Qualification/credential validity is supplied by the server's same read snapshot.
 * A lease is command authority; its expiry does not prove that output stopped. */
export function playoutObservationConfirmation(
  session: PlayoutExecutionSession,
  serverNowMs: number,
  rendererAuthorized: boolean,
): PlayoutObservationConfirmation {
  counter.parse(serverNowMs);
  const lastConfirmedAtMs = session.observed.confirmedAtMs;
  if (!session.renderer)
    return {
      state: "unconnected",
      reason: "renderer_not_connected",
      lastConfirmedAtMs,
    };
  let reason: PlayoutObservationConfirmation["reason"] = null;
  if (!rendererAuthorized) reason = "renderer_authority_unavailable";
  else if (session.reconciliationRequired) reason = "reconciliation_required";
  else if (
    !session.renderer.restored ||
    session.observed.bootId !== session.renderer.bootId
  )
    reason = "restoring";
  else if (lastConfirmedAtMs === null) reason = "never_confirmed";
  else if (serverNowMs < lastConfirmedAtMs) reason = "clock_mismatch";
  else if (serverNowMs - lastConfirmedAtMs > PLAYOUT_OBSERVATION_TTL_MS)
    reason = "stale";
  return {
    state: reason ? "unconfirmed" : "confirmed",
    reason,
    lastConfirmedAtMs,
  };
}
