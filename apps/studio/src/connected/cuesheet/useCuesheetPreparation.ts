import { canonicalJson } from "@webcg/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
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
  const key = canonicalJson([...new Set(ids)].sort());
  const draftKey = draft ? canonicalJson(draft) : "";
  const [state, setState] = useState<{
    api: GraphicApi;
    auth: typeof auth;
    key: string;
    draftKey: string;
    rows: Map<string, Receipt>;
  } | null>(null);
  useEffect(() => {
    const requested = JSON.parse(key) as string[];
    if (!api.allowed() || !requested.length) return;
    const abort = new AbortController();
    let running = false;
    const read = async () => {
      if (running || abort.signal.aborted) return;
      running = true;
      const rows = new Map<string, Receipt>();
      const publish = () => {
        if (!abort.signal.aborted)
          setState({ api, auth, key, draftKey, rows: new Map(rows) });
      };
      publish();
      let index = 0;
      const worker = async () => {
        while (index < requested.length && !abort.signal.aborted) {
          const id = requested[index++];
          if (!id) continue;
          try {
            for (let attempt = 0; attempt < 2; attempt++) {
              const source = await preparationSource(api, id, abort.signal);
              rows.set(id, {
                status: "확인 중",
                ready: 0,
                total: source.items.filter(
                  (i) => !("kind" in i && i.kind === "section"),
                ).length,
                complete: false,
              });
              publish();
              try {
                const result = await prepareCuesheet(
                  api,
                  source,
                  abort.signal,
                  draft,
                );
                rows.set(id, { ...result, result });
                break;
              } catch (e) {
                if (!(e instanceof PreparationChanged) || attempt > 0) throw e;
              }
            }
          } catch (e) {
            if (abort.signal.aborted) return;
            const denied =
              e instanceof RequestError && [401, 403].includes(e.status);
            rows.set(id, {
              status: denied
                ? "접근 권한 확인 필요"
                : e instanceof Error && /최신 저장본|다시 확인/.test(e.message)
                  ? e.message
                  : "연결 확인 필요",
              ready: 0,
              total: rows.get(id)?.total ?? 0,
              complete: false,
            });
            if (denied) void api.session.refreshAccess().catch(() => {});
          }
          publish();
        }
      };
      try {
        await Promise.all([worker(), worker()]);
      } finally {
        running = false;
      }
    };
    const delay = setTimeout(() => void read(), 300);
    const timer = setInterval(() => void read(), 30000);
    const focus = () => {
      if (document.visibilityState === "visible") void read();
    };
    window.addEventListener("focus", focus);
    return () => {
      abort.abort();
      clearTimeout(delay);
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [api, auth, key, draftKey, draft]);
  return state?.api === api &&
    state.auth === auth &&
    state.key === key &&
    state.draftKey === draftKey &&
    api.allowed()
    ? state.rows
    : new Map<string, Receipt>();
}
