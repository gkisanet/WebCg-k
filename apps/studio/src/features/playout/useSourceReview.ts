import {
  canonicalJson,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutProject,
  type PlayoutSourceReviewResponse,
} from "@webcg/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type GraphicApi, RequestError } from "../../services/api";
import type { SessionState } from "../../services/session";

type ReviewState = {
  scope: string;
  auth: SessionState;
  response: PlayoutSourceReviewResponse | null;
  startedAtMs: number;
  receivedAtMs: number;
  busy: boolean;
  paused: boolean;
  error: string;
};
const empty = (scope: string, auth: SessionState): ReviewState => ({
  scope,
  auth,
  response: null,
  startedAtMs: 0,
  receivedAtMs: 0,
  busy: false,
  paused: false,
  error: "",
});

/** One read-only comparison for the badge and dock, even when the dock is hidden.
 * No cue mutation, acknowledgement, project application or execution command. */
export function useSourceReview(
  api: GraphicApi,
  project: PlayoutProject | null,
  sequenceId: string | null,
  refreshKey: string,
  blocked: boolean,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const projectId = project?.id;
  const cuesheetId = project?.source.cuesheetId;
  const revision = project?.revision;
  const scope = canonicalJson([
    api.owner,
    api.workspace,
    projectId ?? null,
    cuesheetId ?? null,
    sequenceId,
  ]);
  const denied = useRef<{ scope: string; auth: SessionState } | null>(null);
  const allowed =
    !!projectId &&
    !!sequenceId &&
    project?.workspaceId === api.workspace &&
    api.allowed() &&
    !(denied.current?.scope === scope && denied.current.auth === auth);
  const [load, setLoad] = useState(() => empty(scope, auth));
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => performance.now());
  const generation = useRef(0);
  useEffect(() => {
    void revision;
    void refreshKey;
    void attempt;
    const ticket = ++generation.current;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!allowed || !projectId || !sequenceId) {
      setLoad(empty(scope, auth));
      return () => abort.abort();
    }
    const active = () =>
      !abort.signal.aborted &&
      document.visibilityState !== "hidden" &&
      generation.current === ticket &&
      api.session.snapshot() === auth &&
      api.allowed() &&
      !(denied.current?.scope === scope && denied.current.auth === auth);
    async function poll() {
      if (!active()) return;
      if (blocked) {
        setLoad((previous) => ({ ...previous, busy: false, paused: true }));
        return;
      }
      const startedAtMs = performance.now();
      setLoad((previous) => ({
        ...(previous.scope === scope && previous.auth === auth
          ? previous
          : empty(scope, auth)),
        busy: true,
      }));
      try {
        const next = await api.playoutSourceReview(
          projectId as string,
          sequenceId as string,
          AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        );
        const receivedAtMs = performance.now();
        if (!active()) return;
        if (
          next.review.cuesheetId !== cuesheetId ||
          !Number.isFinite(startedAtMs) ||
          receivedAtMs < startedAtMs
        )
          throw new Error("invalid_source_review_scope");
        setLoad({
          scope,
          auth,
          response: next,
          startedAtMs,
          receivedAtMs,
          busy: false,
          paused: false,
          error: "",
        });
        setNowMs(receivedAtMs);
      } catch (reason) {
        if (
          abort.signal.aborted ||
          generation.current !== ticket ||
          api.session.snapshot() !== auth
        )
          return;
        if (
          !api.allowed() ||
          (reason instanceof RequestError && [401, 403].includes(reason.status))
        ) {
          denied.current = { scope, auth };
          setLoad(empty(scope, auth));
          if (reason instanceof RequestError && reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
          return;
        }
        setLoad((previous) => ({
          ...(previous.scope === scope && previous.auth === auth
            ? previous
            : empty(scope, auth)),
          busy: false,
          paused: true,
          error:
            "변경 비교를 확인하지 못했습니다. 마지막 비교와 선택은 유지하며 반영을 잠시 멈춥니다.",
        }));
      } finally {
        if (active()) timer = setTimeout(() => void poll(), 3_000);
      }
    }
    void poll();
    return () => {
      generation.current++;
      abort.abort();
      clearTimeout(timer);
    };
  }, [
    api,
    projectId,
    cuesheetId,
    revision,
    sequenceId,
    scope,
    allowed,
    auth,
    refreshKey,
    attempt,
    blocked,
  ]);
  useEffect(() => {
    if (!allowed) return;
    const timer = setInterval(() => setNowMs(performance.now()), 1_000);
    const resume = () => {
      generation.current++;
      setLoad((previous) =>
        previous.scope === scope && previous.auth === auth
          ? { ...previous, busy: false, paused: true }
          : empty(scope, auth),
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
  }, [allowed, scope, auth]);
  const current =
    allowed && load.scope === scope && load.auth === auth
      ? load
      : empty(scope, auth);
  const response = current.response;
  const fresh =
    !!response &&
    !blocked &&
    !current.paused &&
    nowMs >= current.receivedAtMs &&
    current.receivedAtMs -
      current.startedAtMs +
      (nowMs - current.receivedAtMs) <=
      PLAYOUT_OBSERVATION_TTL_MS;
  return {
    scope,
    auth,
    allowed,
    current,
    nowMs,
    fresh,
    refresh: () => {
      if (allowed) setAttempt((value) => value + 1);
      else if (api.allowed()) {
        const ticket = generation.current;
        void api.session
          .refreshAccess()
          .then(() => {
            if (generation.current !== ticket || !api.allowed()) return;
            denied.current = null;
            setAttempt((value) => value + 1);
          })
          .catch(() => {});
      }
    },
  };
}
export type SourceReviewWatch = ReturnType<typeof useSourceReview>;
