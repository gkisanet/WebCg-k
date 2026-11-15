import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { readProductPreferences } from "../../features/playout/workspace/product-layout";
import { WorkspaceApi } from "../context";
import {
  createWorkPreferenceStore,
  type PreferenceScope,
  type PreferenceSection,
  type WorkPreferences,
  workPreferenceKey,
} from "./work-preferences";

type Store<K extends PreferenceSection> = ReturnType<
  typeof createWorkPreferenceStore<K>
>;
// The key contains the section, so a cached store always has that section's shape.
const stores = new Map<string, unknown>();
function getStore<K extends PreferenceSection>(
  section: K,
  scope: PreferenceScope,
): Store<K> {
  const key = workPreferenceKey(section, scope);
  let store = stores.get(key) as Store<K> | undefined;
  if (!store) {
    let storage: Storage | null = null;
    try {
      storage = localStorage;
    } catch {
      /* Editing remains available. */
    }
    store = createWorkPreferenceStore(
      section,
      scope,
      storage,
      section === "playout"
        ? () => readProductPreferences(key.replace(/:panels:v2$/, ""))
        : undefined,
    );
    stores.set(key, store);
  }
  return store as Store<K>;
}
export function useWorkPreference<K extends PreferenceSection>(
  section: K,
  options: {
    scope?: PreferenceScope;
    legacy?: () => Partial<WorkPreferences[K]> | undefined;
  } = {},
) {
  const api = useContext(WorkspaceApi);
  const owner = options.scope?.owner ?? api?.owner ?? "reference";
  const workspace = options.scope?.workspace ?? api?.workspace ?? "reference";
  const store = useMemo(
    () => getStore(section, { owner, workspace }),
    [section, owner, workspace],
  );
  const state = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const legacy = useRef(options.legacy);
  legacy.current = options.legacy;
  useEffect(() => {
    // Another tab may have changed this section while its screens were unmounted.
    if (!store.snapshot().unavailable) store.refresh();
    store.adopt(legacy.current?.());
  }, [store]);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key === store.key) store.refresh();
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [store]);
  return {
    value: state.value,
    set: store.set,
    patch: store.patch,
    reset: store.reset,
    unavailable: state.unavailable,
  };
}
