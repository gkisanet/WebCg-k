import { canonicalJson } from "@webcg/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  type CuesheetRecord,
  type GraphicApi,
  RequestError,
} from "../../services/api";
import type { PreparationResult } from "./cuesheet-preparation";
import {
  PreparationChanged,
  preparationSource,
  prepareCuesheet,
} from "./prepare-cuesheet";

type Receipt = {
  status: string;
  ready: number;
  total: number;
  complete: boolean;
  result?: PreparationResult;
};
type Authority = ReturnType<GraphicApi["session"]["snapshot"]>;
const freshnessMs = 30_000;

/** One mounted observer owns its requests and receipts. Network reads do not
 * occupy the two expensive canvas/HTML preparation slots. */
export function observeCuesheetPreparation(
  api: GraphicApi,
  auth: Authority,
  draft: CuesheetRecord | undefined,
  changed: (rows: Map<string, Receipt>) => void,
) {
  type Row = {
    abort: AbortController;
    running: boolean;
    receipt?: Receipt;
    timer?: ReturnType<typeof setTimeout>;
    expiresAt?: number;
  };
  const rows = new Map<string, Row>();
  let priority = new Map<string, number>();
  let disposed = false;
  const current = () =>
    !disposed && api.allowed() && api.session.snapshot() === auth;
  const publish = () => {
    if (current())
      changed(
        new Map(
          [...rows].flatMap(([id, row]) =>
            row.receipt ? [[id, row.receipt] as const] : [],
          ),
        ),
      );
  };
  const lane = (limit: number) => {
    const queue: Array<{ id: string; start: () => void }> = [];
    let active = 0;
    const drain = () => {
      queue.sort(
        (a, b) => (priority.get(a.id) ?? 0) - (priority.get(b.id) ?? 0),
      );
      while (active < limit && queue.length) queue.shift()?.start();
    };
    return <T>(id: string, signal: AbortSignal, work: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        const cancel = () => {
          const index = queue.indexOf(job);
          if (index >= 0) queue.splice(index, 1);
          reject(signal.reason);
        };
        const job = {
          id,
          start: () => {
            signal.removeEventListener("abort", cancel);
            if (signal.aborted || !current()) return reject(signal.reason);
            active++;
            void work()
              .then(resolve, reject)
              .finally(() => {
                active--;
                drain();
              });
          },
        };
        signal.addEventListener("abort", cancel, { once: true });
        queue.push(job);
        drain();
      });
  };
  const sourceRead = lane(6);
  const runtime = lane(2);
  const expire = (row: Row) => {
    row.receipt = {
      status: "재확인 필요",
      ready: 0,
      total: row.receipt?.total ?? 0,
      complete: false,
    };
  };
  const read = async (id: string, row: Row) => {
    const valid = () =>
      current() && rows.get(id) === row && !row.abort.signal.aborted;
    if (!valid()) return;
    // Background tabs can throttle timers; focus must still respect the age.
    if (row.expiresAt !== undefined && performance.now() >= row.expiresAt) {
      expire(row);
      publish();
    }
    if (row.running) return;
    row.running = true;
    row.receipt ??= {
      status: "확인 중",
      ready: 0,
      total: 0,
      complete: false,
    };
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const source = await sourceRead(id, row.abort.signal, () =>
          preparationSource(api, id, row.abort.signal),
        );
        if (!valid()) return;
        if (!row.receipt.result) {
          row.receipt = {
            ...row.receipt,
            total: source.items.filter(
              (i) => !("kind" in i && i.kind === "section"),
            ).length,
          };
          publish();
        }
        try {
          const result = await runtime(id, row.abort.signal, () =>
            prepareCuesheet(api, source, row.abort.signal, draft),
          );
          if (!valid()) return;
          row.receipt = { ...result, result };
          break;
        } catch (e) {
          if (!(e instanceof PreparationChanged) || attempt > 0) throw e;
        }
      }
    } catch (e) {
      if (!valid()) return;
      const denied = e instanceof RequestError && [401, 403].includes(e.status);
      row.receipt = {
        status: denied
          ? "접근 권한 확인 필요"
          : e instanceof Error && /최신 저장본|다시 확인/.test(e.message)
            ? e.message
            : "연결 확인 필요",
        ready: 0,
        total: row.receipt.total,
        complete: false,
      };
      if (denied) void api.session.refreshAccess().catch(() => {});
    } finally {
      row.running = false;
    }
    if (!valid()) return;
    publish();
    clearTimeout(row.timer);
    row.expiresAt = performance.now() + freshnessMs;
    row.timer = setTimeout(() => {
      if (!valid()) return;
      // Expiry is independent of an in-flight focus refresh. Never leave an
      // old ready receipt on screen while another row or request is stalled.
      expire(row);
      publish();
      void read(id, row);
    }, freshnessMs);
  };
  const stop = (row: Row) => {
    row.abort.abort();
    clearTimeout(row.timer);
  };
  return {
    setIds(ids: readonly string[]) {
      const wanted = new Set(ids);
      priority = new Map([...wanted].map((id, index) => [id, index]));
      for (const [id, row] of rows) {
        if (wanted.has(id)) continue;
        stop(row);
        rows.delete(id);
      }
      if (!current()) return;
      for (const id of wanted) {
        if (rows.has(id)) continue;
        const row: Row = { abort: new AbortController(), running: false };
        rows.set(id, row);
        void read(id, row);
      }
      publish();
    },
    refresh() {
      const ordered = [...rows].sort(
        ([a], [b]) => (priority.get(a) ?? 0) - (priority.get(b) ?? 0),
      );
      for (const [id, row] of ordered) void read(id, row);
    },
    dispose() {
      disposed = true;
      for (const row of rows.values()) stop(row);
      rows.clear();
    },
  };
}

/** No cross-account cache. Revalidate source, grants and actual bytes on every
 * run; a changed source cannot publish a late ready result from an older run. */
export function useCuesheetPreparation(
  api: GraphicApi,
  ids: readonly string[],
  draft?: CuesheetRecord,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const key = canonicalJson([...new Set(ids)]);
  const draftKey = draft ? canonicalJson(draft) : "";
  const observer = useRef<{
    api: GraphicApi;
    auth: Authority;
    draftKey: string;
    run: ReturnType<typeof observeCuesheetPreparation>;
  } | null>(null);
  const [state, setState] = useState<{
    api: GraphicApi;
    auth: Authority;
    draftKey: string;
    rows: Map<string, Receipt>;
  } | null>(null);
  useEffect(() => {
    const run = observeCuesheetPreparation(
      api,
      auth,
      draftKey ? (JSON.parse(draftKey) as CuesheetRecord) : undefined,
      (rows) => setState({ api, auth, draftKey, rows }),
    );
    observer.current = { api, auth, draftKey, run };
    const focus = () => {
      if (document.visibilityState === "visible") run.refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      run.dispose();
      window.removeEventListener("focus", focus);
    };
  }, [api, auth, draftKey]);
  useEffect(() => {
    const scope = observer.current;
    if (
      scope?.api === api &&
      scope.auth === auth &&
      scope.draftKey === draftKey
    )
      scope.run.setIds(JSON.parse(key) as string[]);
  }, [api, auth, key, draftKey]);
  return state?.api === api &&
    state.auth === auth &&
    state.draftKey === draftKey &&
    api.allowed()
    ? new Map(
        ids.flatMap((id) => {
          const receipt = state.rows.get(id);
          return receipt ? [[id, receipt] as const] : [];
        }),
      )
    : new Map<string, Receipt>();
}
