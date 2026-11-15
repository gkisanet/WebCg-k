import { canonicalJson } from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type GraphicApi, RequestError } from "../../services/api";
import type { SessionState } from "../../services/session";
import {
  pgmWatchIdentityKey,
  readPgmMonitorPages,
  sortPgmWatchTargets,
  type TimedPgmDetail,
  type TimedPgmSummary,
} from "./pgm-watch-model";

export type PgmWatchSelection =
  | { kind: "project"; projectId: string }
  | { kind: "composite" };
type WatchProject = { id: string; title: string; outlet: "1TV" | "2TV" };
type WatchState = {
  scope: string;
  auth: SessionState;
  summaries: TimedPgmSummary[];
  details: TimedPgmDetail[];
  fetchedSelectionKey: string;
  busy: boolean;
  refreshing: boolean;
  loaded: boolean;
  paused: boolean;
  error: string;
};
const empty = (scope: string, auth: SessionState): WatchState => ({
  scope,
  auth,
  summaries: [],
  details: [],
  fetchedSelectionKey: "",
  busy: false,
  refreshing: false,
  loaded: false,
  paused: false,
  error: "",
});

function matchingDetails(
  details: TimedPgmDetail[],
  summaries: TimedPgmSummary[],
) {
  const targets = new Set(
    summaries.map((value) => pgmWatchIdentityKey(value.summary.identity)),
  );
  return details.filter((value) =>
    targets.has(pgmWatchIdentityKey(value.detail.observation.identity)),
  );
}

function selectedTargets(
  summaries: TimedPgmSummary[],
  selection: PgmWatchSelection,
) {
  return selection.kind === "composite"
    ? summaries
    : summaries.filter(
        (value) => value.summary.project.id === selection.projectId,
      );
}

/** GET-only watch polling. Selecting a PGM tab never changes an execution
 * project, route, command, lease, renderer credential or native output window. */
export function usePgmWatch(
  api: GraphicApi,
  project: WatchProject | null,
  enabled = true,
  directoryOutlet?: "1TV" | "2TV",
  mode?: "rehearsal" | "live",
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const projectId = project?.id ?? "";
  const outlet = project?.outlet ?? directoryOutlet ?? null;
  const scope = canonicalJson([
    api.owner,
    api.workspace,
    projectId,
    outlet,
    mode,
  ]);
  const denied = useRef<{ scope: string; auth: SessionState } | null>(null);
  const allowed =
    enabled &&
    outlet !== null &&
    api.allowed() &&
    !(denied.current?.scope === scope && denied.current.auth === auth);
  const canRender = allowed && project !== null && api.allowed("asset.use");
  const [state, setState] = useState(() => empty(scope, auth));
  const [selectionState, setSelectionState] = useState<{
    scope: string;
    value: PgmWatchSelection;
  }>(() => ({ scope, value: { kind: "project", projectId } }));
  const selection = useMemo<PgmWatchSelection>(
    () =>
      selectionState.scope === scope
        ? selectionState.value
        : { kind: "project", projectId },
    [selectionState, scope, projectId],
  );
  const selectionKey = canonicalJson(selection);
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => performance.now());
  const generation = useRef(0);

  function select(value: PgmWatchSelection) {
    if (
      value.kind === "project" &&
      value.projectId !== projectId &&
      !state.summaries.some(
        (target) => target.summary.project.id === value.projectId,
      )
    )
      return;
    setSelectionState({ scope, value });
  }

  function refresh() {
    const markRefreshing = () =>
      setState((previous) => ({
        ...(previous.scope === scope && previous.auth === auth
          ? previous
          : empty(scope, auth)),
        refreshing: true,
      }));
    if (!allowed) {
      const ticket = generation.current;
      if (api.allowed())
        void api.session
          .refreshAccess()
          .then(() => {
            if (generation.current !== ticket || !api.allowed()) return;
            denied.current = null;
            markRefreshing();
            setAttempt((value) => value + 1);
          })
          .catch(() => {});
      return;
    }
    markRefreshing();
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    void attempt;
    const ticket = ++generation.current;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!allowed || outlet === null) {
      setState(empty(scope, auth));
      return () => abort.abort();
    }
    const watchOutlet = outlet;
    const currentSelection = JSON.parse(selectionKey) as PgmWatchSelection;
    const active = () =>
      !abort.signal.aborted &&
      document.visibilityState !== "hidden" &&
      generation.current === ticket &&
      api.allowed() &&
      api.session.snapshot() === auth &&
      !(denied.current?.scope === scope && denied.current.auth === auth);
    const rejectAuthority = (reason: unknown) => {
      if (
        !(reason instanceof RequestError) ||
        (reason.status !== 401 && reason.status !== 403) ||
        generation.current !== ticket ||
        api.session.snapshot() !== auth
      )
        return false;
      denied.current = { scope, auth };
      setState(empty(scope, auth));
      // Revoke the frame as soon as one parallel read is denied. Waiting for
      // other document reads could otherwise keep old private pixels visible.
      abort.abort();
      if (reason.status === 403)
        void api.session.refreshAccess().catch(() => {});
      return true;
    };
    let polling = false;
    let again = false;
    async function poll() {
      if (!active()) return;
      if (polling) {
        again = true;
        return;
      }
      polling = true;
      clearTimeout(timer);
      const signal = AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(15_000),
      ]);
      let summaries: TimedPgmSummary[] | null = null;
      setState((previous) => ({
        ...(previous.scope === scope && previous.auth === auth
          ? previous
          : empty(scope, auth)),
        busy: true,
      }));
      try {
        summaries = sortPgmWatchTargets(
          await readPgmMonitorPages(api, watchOutlet, signal),
          projectId,
          mode,
        );
        if (!active()) return;
        const targets = selectedTargets(summaries, currentSelection);
        if (
          currentSelection.kind === "project" &&
          currentSelection.projectId !== projectId &&
          targets.length === 0
        )
          setSelectionState({
            scope,
            value: { kind: "project", projectId },
          });
        const details: TimedPgmDetail[] = [];
        if (canRender) {
          // A private reconstruction has the same 16-layer bound as the output
          // runtime. Do not retrieve every large document for an invalid mix.
          if (
            currentSelection.kind === "composite" &&
            new Set(targets.map((value) => value.summary.identity.profile))
              .size > 1
          )
            throw new Error("pgm_watch_mixed_profiles");
          if (
            targets.reduce(
              (count, value) => count + value.summary.observed.layerCount,
              0,
            ) > 16
          )
            throw new Error("pgm_watch_layer_limit");
          let next = 0;
          const results = new Array<TimedPgmDetail>(targets.length);
          const workers = Array.from(
            { length: Math.min(4, targets.length) },
            async () => {
              while (next < targets.length) {
                signal.throwIfAborted();
                const index = next++;
                const target = targets[index];
                if (!target) throw new Error("invalid_pgm_watch_target");
                const startedAtMs = performance.now();
                const detail = await api
                  .playoutMonitorDetail(
                    target.summary.identity.sessionId,
                    signal,
                  )
                  .catch((reason: unknown) => {
                    rejectAuthority(reason);
                    throw reason;
                  });
                const receivedAtMs = performance.now();
                signal.throwIfAborted();
                if (
                  detail.observation.project.outlet !== watchOutlet ||
                  pgmWatchIdentityKey(detail.observation.identity) !==
                    pgmWatchIdentityKey(target.summary.identity) ||
                  receivedAtMs < startedAtMs
                )
                  throw new Error("invalid_pgm_watch_detail_target");
                results[index] = {
                  detail,
                  serverNowMs: detail.serverNowMs,
                  receivedAtMs,
                  roundTripMs: receivedAtMs - startedAtMs,
                };
              }
            },
          );
          const completed = await Promise.allSettled(workers);
          const failed = completed.find(
            (result): result is PromiseRejectedResult =>
              result.status === "rejected",
          );
          if (failed) throw failed.reason;
          details.push(...results);
        }
        if (!active()) return;
        // A detail may be newer than discovery. Replace its exact identity's
        // metadata with the detail observation; never pair its hash with an
        // earlier pending/confirmed summary or silently choose a different run.
        const replacements = new Map(
          details.map((value) => [
            pgmWatchIdentityKey(value.detail.observation.identity),
            value,
          ]),
        );
        const latest = summaries.map((value) => {
          const detail = replacements.get(
            pgmWatchIdentityKey(value.summary.identity),
          );
          return detail
            ? {
                summary: detail.detail.observation,
                serverNowMs: detail.serverNowMs,
                receivedAtMs: detail.receivedAtMs,
                roundTripMs: detail.roundTripMs,
              }
            : value;
        });
        setState({
          scope,
          auth,
          summaries: latest,
          // Keep only the selected reconstruction, not an unbounded cache of
          // every large document visited in earlier tabs.
          details,
          fetchedSelectionKey: selectionKey,
          busy: false,
          refreshing: false,
          loaded: true,
          paused: false,
          error: "",
        });
        setNowMs(performance.now());
      } catch (reason) {
        if (
          abort.signal.aborted ||
          generation.current !== ticket ||
          api.session.snapshot() !== auth
        )
          return;
        if (rejectAuthority(reason)) return;
        const authorityLost =
          !api.allowed() ||
          (reason instanceof RequestError &&
            (reason.status === 401 || reason.status === 403));
        if (authorityLost) {
          denied.current = { scope, auth: api.session.snapshot() };
          setState(empty(scope, auth));
          if (reason instanceof RequestError && reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
          return;
        }
        setState((previous) => {
          const prior =
            previous.scope === scope && previous.auth === auth
              ? previous
              : empty(scope, auth);
          return {
            ...prior,
            summaries: summaries ?? prior.summaries,
            details: canRender
              ? matchingDetails(
                  prior.details,
                  selectedTargets(
                    summaries ?? prior.summaries,
                    currentSelection,
                  ),
                )
              : [],
            busy: false,
            refreshing: false,
            paused: true,
            error:
              reason instanceof Error &&
              reason.message === "pgm_watch_mixed_profiles"
                ? "출력 해상도가 다른 프로젝트는 함께 재현할 수 없습니다. 프로젝트 탭에서 각각 확인해 주세요."
                : reason instanceof Error &&
                    reason.message === "pgm_watch_layer_limit"
                  ? "합성 그래픽이 16개를 넘습니다. 프로젝트 탭에서 각각 확인해 주세요."
                  : "PGM 확인이 중단되었습니다. 마지막 관측 자료를 유지하며 현재 출력 여부는 다시 확인해야 합니다.",
          };
        });
      } finally {
        polling = false;
        if (active()) timer = setTimeout(() => void poll(), again ? 0 : 2_500);
        again = false;
      }
    }
    void poll();
    void api.watchPlayout(abort.signal, (changes) => {
      if (!changes || changes.observation) return poll();
    });
    return () => {
      generation.current++;
      abort.abort();
      clearTimeout(timer);
    };
  }, [
    api,
    projectId,
    outlet,
    scope,
    allowed,
    canRender,
    auth,
    selectionKey,
    mode,
    attempt,
  ]);

  useEffect(() => {
    if (!allowed) return;
    const timer = setInterval(() => setNowMs(performance.now()), 1_000);
    const resume = () => {
      setState((previous) =>
        previous.scope === scope && previous.auth === auth
          ? { ...previous, paused: true }
          : empty(scope, auth),
      );
      setNowMs(performance.now());
      // Hidden/suspended browsers have no current confirmation. Abort old
      // responses immediately and request fresh data after resuming.
      generation.current++;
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

  const visible = useMemo(
    () =>
      allowed && state.scope === scope && state.auth === auth
        ? state
        : empty(scope, auth),
    [allowed, state, scope, auth],
  );
  const chosenTargets = useMemo(
    () => selectedTargets(visible.summaries, selection),
    [visible.summaries, selection],
  );
  const details = useMemo(() => {
    if (!canRender) return [];
    const selectedIdentities = new Set(
      chosenTargets.map((value) => pgmWatchIdentityKey(value.summary.identity)),
    );
    return visible.details.filter((value) =>
      selectedIdentities.has(
        pgmWatchIdentityKey(value.detail.observation.identity),
      ),
    );
  }, [canRender, visible.details, chosenTargets]);
  const detailMismatch = useMemo(() => {
    const byIdentity = new Map(
      details.map((value) => [
        pgmWatchIdentityKey(value.detail.observation.identity),
        value.detail.observation,
      ]),
    );
    return chosenTargets.some((value) => {
      const detail = byIdentity.get(
        pgmWatchIdentityKey(value.summary.identity),
      );
      return (
        !detail ||
        detail.observed.hash !== value.summary.observed.hash ||
        detail.observed.sequence !== value.summary.observed.sequence ||
        detail.observed.bootId !== value.summary.observed.bootId
      );
    });
  }, [details, chosenTargets]);
  return {
    summaries: visible.summaries,
    targets: visible.summaries,
    chosenTargets,
    details,
    selection,
    select,
    busy: visible.busy,
    refreshing: visible.refreshing,
    loaded: visible.loaded,
    paused:
      visible.paused ||
      visible.fetchedSelectionKey !== selectionKey ||
      (canRender && detailMismatch),
    error: visible.error,
    nowMs,
    allowed,
    canRender,
    refresh,
  };
}
