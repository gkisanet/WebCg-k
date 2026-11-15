import { canonicalJson } from "@webcg/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  buildPgmWatchFrame,
  confirmedPgmObservation,
  pgmWatchIdentityKey,
  type TimedPgmDetail,
  type TimedPgmSummary,
} from "../../features/playout/pgm-watch-model";
import { type GraphicApi, RequestError } from "../../services/api";

/** Cards fetch only their four visible observed documents. Metadata-only users
 * never request a document, and no command/credential/lease endpoint is used. */
export function useHomePgmFrame(
  api: GraphicApi,
  target: TimedPgmSummary,
  nowMs: number,
  paused: boolean,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const key = canonicalJson(target.summary);
  const allowed = api.allowed() && api.allowed("asset.use");
  const [state, setState] = useState<{
    api: GraphicApi;
    auth: typeof auth;
    identity: string;
    value: TimedPgmDetail | null;
    error: string;
  } | null>(null);
  const identity = pgmWatchIdentityKey(target.summary.identity);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    const source = JSON.parse(key) as TimedPgmSummary["summary"];
    const start = performance.now();
    void api
      .playoutMonitorDetail(source.identity.sessionId, controller.signal)
      .then((detail) => {
        const received = performance.now();
        if (controller.signal.aborted || api.session.snapshot() !== auth)
          return;
        if (
          pgmWatchIdentityKey(detail.observation.identity) !== identity ||
          detail.observation.project.outlet !== source.project.outlet
        )
          throw Error("Home monitor identity mismatch");
        setState({
          api,
          auth,
          identity,
          value: {
            detail,
            serverNowMs: detail.serverNowMs,
            receivedAtMs: received,
            roundTripMs: received - start,
          },
          error: "",
        });
      })
      .catch((error) => {
        if (controller.signal.aborted || api.session.snapshot() !== auth)
          return;
        const denied =
          error instanceof RequestError && [401, 403].includes(error.status);
        setState((previous) => ({
          api,
          auth,
          identity,
          value:
            !denied &&
            previous?.api === api &&
            previous.auth === auth &&
            previous.identity === identity
              ? previous.value
              : null,
          error: denied
            ? "출력 자료 접근 권한을 확인하세요."
            : "출력 화면 확인이 중단되었습니다.",
        }));
        if (denied) void api.session.refreshAccess().catch(() => {});
      });
    return () => controller.abort();
  }, [api, auth, key, identity, allowed]);
  const visible =
    allowed &&
    state?.api === api &&
    state.auth === auth &&
    state.identity === identity
      ? state
      : null;
  const result = useMemo(() => {
    if (!visible?.value) return { frame: null, error: "" };
    try {
      return {
        frame: buildPgmWatchFrame([visible.value], {
          workspaceId: api.workspace,
          outlet: target.summary.project.outlet,
          nowMs: performance.now(),
          expectedIdentities: [target.summary.identity],
        }),
        error: "",
      };
    } catch {
      return { frame: null, error: "확인된 출력 자료를 재현하지 못했습니다." };
    }
  }, [
    api.workspace,
    visible?.value,
    target.summary.identity,
    target.summary.project.outlet,
  ]);
  const value = visible?.value;
  const confirmed =
    !!value &&
    !visible?.error &&
    !result.error &&
    value.detail.observation.observed.hash === target.summary.observed.hash &&
    value.detail.observation.observed.sequence ===
      target.summary.observed.sequence &&
    value.detail.observation.observed.bootId ===
      target.summary.observed.bootId &&
    confirmedPgmObservation(target, nowMs, paused) &&
    confirmedPgmObservation(value, nowMs, paused);
  return {
    frame: result.frame,
    confirmed,
    message:
      visible?.error || result.error || "확인된 출력 자료를 준비하고 있습니다.",
  };
}
