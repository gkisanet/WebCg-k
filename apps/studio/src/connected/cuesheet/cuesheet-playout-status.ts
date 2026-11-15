import {
  type CuesheetPlayoutSessionSummary,
  PLAYOUT_OBSERVATION_TTL_MS,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";

export type TimedCuesheetPlayoutSession = {
  session: CuesheetPlayoutSessionSummary;
  cuesheetRevision: number;
  serverNowMs: number;
  receivedAtMs: number;
  roundTripMs: number;
};
export type CuesheetPlayoutBadge = {
  label: string;
  description: string;
  confirmed: boolean;
};

/** Pages have separate observation times. All pages must succeed before a poll
 * replaces the previous list; partial pagination never makes old output fresh. */
export async function readCuesheetPlayoutStatus(
  api: Pick<GraphicApi, "workspace" | "cuesheetPlayoutStatus">,
  cuesheetId: string,
  signal: AbortSignal,
  now: () => number = () => performance.now(),
): Promise<TimedCuesheetPlayoutSession[]> {
  const sessions: TimedCuesheetPlayoutSession[] = [];
  const cursors = new Set<string>();
  const seen = new Set<string>();
  let after: string | null = null;
  do {
    signal.throwIfAborted();
    const startedAtMs = now();
    const page = await api.cuesheetPlayoutStatus(cuesheetId, after, signal);
    const receivedAtMs = now();
    signal.throwIfAborted();
    if (
      page.workspaceId !== api.workspace ||
      page.cuesheetId !== cuesheetId ||
      !Number.isFinite(startedAtMs) ||
      !Number.isFinite(receivedAtMs) ||
      receivedAtMs < startedAtMs
    )
      throw new Error("invalid_cuesheet_playout_page");
    for (const session of page.sessions) {
      if (
        session.identity.workspaceId !== api.workspace ||
        session.identity.kind !== "rehearsal" ||
        session.identity.projectId !== session.project.id ||
        seen.has(session.identity.sessionId)
      )
        throw new Error("invalid_cuesheet_playout_session");
      seen.add(session.identity.sessionId);
      sessions.push({
        session,
        cuesheetRevision: page.cuesheetRevision,
        serverNowMs: page.serverNowMs,
        receivedAtMs,
        roundTripMs: receivedAtMs - startedAtMs,
      });
    }
    after = page.nextCursor;
    if (after) {
      if (
        cursors.has(after) ||
        after !== page.sessions.at(-1)?.identity.sessionId
      )
        throw new Error("invalid_cuesheet_playout_cursor");
      cursors.add(after);
    }
  } while (after);
  return sessions;
}

/** Use the complete RTT as an upper bound for transport delay, then age each
 * page with a monotonic clock. The browser's wall clock never grants freshness. */
export function confirmedCuesheetPlayout(
  observation: TimedCuesheetPlayoutSession,
  nowMs: number,
  paused = false,
) {
  const confirmedAtMs = observation.session.confirmation.lastConfirmedAtMs;
  if (
    paused ||
    observation.session.confirmation.state !== "confirmed" ||
    confirmedAtMs === null ||
    observation.serverNowMs < confirmedAtMs ||
    !Number.isFinite(nowMs) ||
    nowMs < observation.receivedAtMs
  )
    return false;
  return (
    observation.serverNowMs -
      confirmedAtMs +
      observation.roundTripMs +
      (nowMs - observation.receivedAtMs) <=
    PLAYOUT_OBSERVATION_TTL_MS
  );
}

export function cuesheetPlayoutBadges(
  observations: TimedCuesheetPlayoutSession[],
  nowMs: number,
  paused = false,
): Record<string, CuesheetPlayoutBadge> {
  const bySource = new Map<
    string,
    { confirmed: Set<string>; unconfirmed: Set<string>; changed: boolean }
  >();
  for (const observation of observations) {
    const confirmed = confirmedCuesheetPlayout(observation, nowMs, paused);
    for (const layer of observation.session.observed.layers) {
      if (!layer.sourcePresent) continue;
      let item = bySource.get(layer.sourceItemId);
      if (!item) {
        item = { confirmed: new Set(), unconfirmed: new Set(), changed: false };
        bySource.set(layer.sourceItemId, item);
      }
      item[confirmed ? "confirmed" : "unconfirmed"].add(
        observation.session.identity.projectId,
      );
      item.changed ||= layer.sourceChanged;
    }
  }
  return Object.fromEntries(
    [...bySource].map(([id, item]) => {
      const confirmed = item.confirmed.size;
      const unconfirmed = item.unconfirmed.size;
      return [
        id,
        {
          label: confirmed
            ? `리허설 ${confirmed}${unconfirmed ? ` · 확인 중단 ${unconfirmed}` : ""}${item.changed ? " · 수정 미반영" : ""}`
            : `확인 중단${unconfirmed > 1 ? ` ${unconfirmed}` : ""}${item.changed ? " · 수정 미반영" : ""}`,
          description: `리허설 프로젝트 ${confirmed}개에서 출력 확인${unconfirmed ? `, ${unconfirmed}개는 마지막 관측 내용이며 현재 확인 중단` : ""}${item.changed ? ", 큐시트 수정 미반영" : ""}`,
          confirmed: confirmed > 0,
        },
      ];
    }),
  );
}

export function cuesheetPlayoutConfirmationLabel(
  observation: TimedCuesheetPlayoutSession,
  nowMs: number,
  paused = false,
) {
  if (confirmedCuesheetPlayout(observation, nowMs, paused))
    return observation.session.observed.layers.length
      ? "리허설 출력 확인"
      : "이 큐시트 항목 출력 없음";
  if (paused) return "확인 중단 · 출력 상태를 다시 확인해 주세요";
  switch (observation.session.confirmation.reason) {
    case "renderer_not_connected":
      return "출력 화면이 연결되지 않음";
    case "renderer_authority_unavailable":
      return "확인 중단 · 출력 연결 권한 확인 필요";
    case "reconciliation_required":
      return "확인 중단 · 적용 결과 확인 필요";
    case "restoring":
      return "확인 중단 · 출력 화면 복구 중";
    case "never_confirmed":
      return "확인 중단 · 첫 화면 확인 대기";
    case "clock_mismatch":
      return "확인 중단 · 서버 시각 확인 필요";
    default:
      return "확인 중단 · 마지막 확인이 오래됨";
  }
}
