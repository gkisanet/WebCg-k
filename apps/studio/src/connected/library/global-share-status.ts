import {
  type GlobalResourceKind,
  globalSharePageSchema,
} from "@webcg/contracts";
import { useEffect, useSyncExternalStore } from "react";
import type { GraphicApi } from "../../services/api";
import { useWorkspaceApi } from "../context";

type Status = {
  active: ReadonlySet<string>;
  listeners: Set<() => void>;
  version: number;
  checked: Map<string, { version: number; active: boolean }>;
};
const stores = new WeakMap<GraphicApi, Map<GlobalResourceKind, Status>>();
const key = (id: string, revision: number) => JSON.stringify([id, revision]);
function statusFor(api: GraphicApi, kind: GlobalResourceKind) {
  let kinds = stores.get(api);
  if (!kinds) {
    kinds = new Map();
    stores.set(api, kinds);
  }
  let status = kinds.get(kind);
  if (!status) {
    status = {
      active: new Set(),
      listeners: new Set(),
      version: 0,
      checked: new Map(),
    };
    kinds.set(kind, status);
  }
  return status;
}
function replace(status: Status, active: ReadonlySet<string>) {
  status.active = active;
  for (const listener of status.listeners) listener();
}
export function recordGlobalShareStatus(
  api: GraphicApi,
  kind: GlobalResourceKind,
  id: string,
  revision: number,
  active: boolean,
) {
  const status = statusFor(api, kind),
    source = key(id, revision);
  status.version += 1;
  status.checked.set(source, { version: status.version, active });
  if (status.active.has(source) === active) return;
  const next = new Set(status.active);
  if (active) next.add(source);
  else next.delete(source);
  replace(status, next);
}

/** Read collection statuses together instead of making a request for each card. */
export function useGlobalShareStatus(kind: GlobalResourceKind) {
  const api = useWorkspaceApi(),
    status = statusFor(api, kind);
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const active = useSyncExternalStore(
    (listener) => {
      status.listeners.add(listener);
      return () => status.listeners.delete(listener);
    },
    () => status.active,
  );
  useEffect(() => {
    const abort = new AbortController();
    if (!api.allowed("graphic.share") || !api.allowed("asset.use")) {
      replace(status, new Set());
      return;
    }
    void (async () => {
      const initial = status.version,
        next = new Set<string>(),
        seen = new Set<string>();
      let after: string | null = null;
      do {
        const page = globalSharePageSchema.parse(
          await api.request(
            `/global-shares?kind=${kind}&managed=1&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          ),
        );
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        for (const item of page.items)
          if (item.active && item.management)
            next.add(key(item.management.id, item.management.revision));
        after = page.nextCursor;
        if (after && seen.has(after)) throw Error("invalid_cursor");
        if (after) seen.add(after);
      } while (after);
      // Detail reads and completed writes take precedence over an older list response.
      for (const [source, checked] of status.checked) {
        if (checked.version <= initial) continue;
        if (checked.active) next.add(source);
        else next.delete(source);
      }
      replace(status, next);
    })().catch(() => {
      // Keep the source access label when global status is unavailable.
    });
    return () => abort.abort();
  }, [api, auth, kind, status]);
  return (id: string, revision: number) => active.has(key(id, revision));
}
