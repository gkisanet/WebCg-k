import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type GraphicApi, RequestError } from "../../services/api";
import type { SessionState } from "../../services/session";
import {
  readCuesheetPlayoutStatus,
  type TimedCuesheetPlayoutSession,
} from "./cuesheet-playout-status";

type ObservationState = {
  scope: string;
  observations: TimedCuesheetPlayoutSession[];
  loaded: boolean;
  refreshing: boolean;
  paused: boolean;
  error: string;
};
const empty = (scope: string): ObservationState => ({
  scope,
  observations: [],
  loaded: false,
  refreshing: false,
  paused: false,
  error: "",
});

/** Independent read-only polling. It never updates the open cuesheet or drafts. */
export function useCuesheetPlayoutStatus(
  api: GraphicApi,
  cuesheetId: string,
  enabled: boolean,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const scope = JSON.stringify([api.owner, api.workspace, cuesheetId]);
  const denied = useRef<{ scope: string; auth: SessionState } | null>(null);
  const allowed =
    enabled &&
    api.allowed() &&
    !(denied.current?.scope === scope && denied.current.auth === auth);
  const [state, setState] = useState(() => empty(scope));
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => performance.now());
  const generation = useRef(0);

  function refresh() {
    if (!allowed) {
      const ticket = generation.current;
      if (api.allowed())
        void api.session
          .refreshAccess()
          .then(() => {
            if (generation.current !== ticket || !api.allowed()) return;
            denied.current = null;
            setAttempt((value) => value + 1);
          })
          .catch(() => {});
      return;
    }
    setState((previous) => ({
      ...(previous.scope === scope ? previous : empty(scope)),
      refreshing: true,
    }));
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    void attempt;
    const ticket = ++generation.current;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!allowed) {
      setState(empty(scope));
      return () => abort.abort();
    }
    const active = () =>
      !abort.signal.aborted &&
      generation.current === ticket &&
      api.allowed() &&
      api.session.snapshot() === auth &&
      !(denied.current?.scope === scope && denied.current.auth === auth);
    async function poll() {
      if (!active()) return;
      try {
        const observations = await readCuesheetPlayoutStatus(
          api,
          cuesheetId,
          AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        );
        if (!active()) return;
        setState({
          scope,
          observations,
          loaded: true,
          refreshing: false,
          paused: false,
          error: "",
        });
        setNowMs(performance.now());
      } catch (reason) {
        if (abort.signal.aborted || generation.current !== ticket) return;
        const authorityLost =
          !api.allowed() ||
          (reason instanceof RequestError &&
            (reason.status === 401 || reason.status === 403));
        if (authorityLost) {
          denied.current = { scope, auth: api.session.snapshot() };
          setState(empty(scope));
          if (reason instanceof RequestError && reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
          return;
        }
        setState((previous) => ({
          ...(previous.scope === scope ? previous : empty(scope)),
          refreshing: false,
          paused: true,
          error:
            "리허설 출력 확인이 중단되었습니다. 마지막 관측 내용은 유지하며 현재 출력 여부는 다시 확인해야 합니다.",
        }));
      } finally {
        if (active()) timer = setTimeout(() => void poll(), 2_500);
      }
    }
    void poll();
    return () => {
      generation.current++;
      abort.abort();
      clearTimeout(timer);
    };
  }, [api, cuesheetId, scope, allowed, auth, attempt]);

  useEffect(() => {
    if (!allowed) return;
    const timer = setInterval(() => setNowMs(performance.now()), 1_000);
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      // A suspended browser can pause monotonic timers. Require a new response
      // after visibility/focus recovery rather than granting stale freshness.
      setState((previous) =>
        previous.scope === scope ? { ...previous, paused: true } : empty(scope),
      );
      setNowMs(performance.now());
      setAttempt((value) => value + 1);
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
    };
  }, [allowed, scope]);

  const visible = allowed && state.scope === scope ? state : empty(scope);
  return {
    ...visible,
    nowMs,
    allowed,
    canRefresh: enabled && api.allowed(),
    refresh,
  };
}
