import {
  confirmedPgmObservation,
  type TimedPgmSummary,
} from "../../features/playout/pgm-watch-model";

/** Command acceptance and old nonempty output are neither a new confirmed
 * output nor proof that output stopped. Never infer state from project.status. */
export function homeBroadcastRows(
  summaries: readonly TimedPgmSummary[],
  nowMs: number,
  paused: boolean,
) {
  return summaries
    .filter(({ summary: s }) => s.observed.layerCount > 0 || !!s.pending)
    .sort(
      (a, b) =>
        Number(confirmedPgmObservation(b, nowMs, paused)) -
          Number(confirmedPgmObservation(a, nowMs, paused)) ||
        (b.summary.confirmation.lastConfirmedAtMs ?? 0) -
          (a.summary.confirmation.lastConfirmedAtMs ?? 0) ||
        a.summary.identity.sessionId.localeCompare(
          b.summary.identity.sessionId,
        ),
    );
}
export function homeBroadcastCounts(
  summaries: readonly TimedPgmSummary[],
  nowMs: number,
  paused: boolean,
) {
  const rows = homeBroadcastRows(summaries, nowMs, paused);
  return {
    rows,
    confirmed: rows.filter(
      (t) =>
        t.summary.observed.layerCount > 0 &&
        confirmedPgmObservation(t, nowMs, paused),
    ).length,
    unconfirmed: summaries.filter(
      (t) =>
        (t.summary.observed.bootId !== null ||
          t.summary.observed.layerCount > 0 ||
          !!t.summary.pending) &&
        !confirmedPgmObservation(t, nowMs, paused),
    ).length,
    pending: rows.filter((t) => !!t.summary.pending).length,
  };
}
