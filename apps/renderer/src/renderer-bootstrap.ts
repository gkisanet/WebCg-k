/** Kept independent of rendering/contracts so a reload during their import is safe. */
export const RENDERER_CREDENTIAL_KEY = "webcg:renderer:rehearsal";
export const RENDERER_PENDING_BOOTSTRAP_KEY =
  "webcg:renderer:pending-bootstrap";
export const RENDERER_BOOTSTRAP_GUARD_KEY = "__webcgRendererBootstrapPending";
export const PENDING_BOOTSTRAP_TTL_MS = 30_000;

export type BootstrapStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;
export type BootstrapHistory = Pick<History, "state" | "replaceState">;
export type PendingRendererBootstrap = {
  version: 1;
  token: string;
  bootId: string;
  createdAtMs: number;
  expiresAtMs: number;
  scope: string;
};
export type RendererStartup =
  | { kind: "bootstrap"; pending: PendingRendererBootstrap }
  | { kind: "credential" }
  | { kind: "blocked" };

function guardValue(history: BootstrapHistory): unknown {
  const state: unknown = history.state;
  if (
    typeof state !== "object" ||
    state === null ||
    !Object.hasOwn(state, RENDERER_BOOTSTRAP_GUARD_KEY)
  )
    return undefined;
  return Reflect.get(state, RENDERER_BOOTSTRAP_GUARD_KEY);
}

function hasGuard(history: BootstrapHistory) {
  const state: unknown = history.state;
  return (
    typeof state === "object" &&
    state !== null &&
    Object.hasOwn(state, RENDERER_BOOTSTRAP_GUARD_KEY)
  );
}

function setGuard(
  history: BootstrapHistory,
  address: string | undefined,
  pending: true | string | false,
) {
  const state: unknown = history.state;
  const next =
    typeof state === "object" && state !== null && !Array.isArray(state)
      ? { ...state }
      : {};
  if (pending !== false)
    Object.assign(next, { [RENDERER_BOOTSTRAP_GUARD_KEY]: pending });
  else Reflect.deleteProperty(next, RENDERER_BOOTSTRAP_GUARD_KEY);
  history.replaceState(next, "", address);
}

function clearRecords(storage: BootstrapStorage | null) {
  if (!storage) return false;
  let cleared = true;
  for (const key of [RENDERER_CREDENTIAL_KEY, RENDERER_PENDING_BOOTSTRAP_KEY]) {
    try {
      storage.removeItem(key);
      if (storage.getItem(key) !== null) cleared = false;
    } catch {
      cleared = false;
    }
  }
  return cleared;
}

export function parsePendingRendererBootstrap(
  raw: string,
  scope: string,
  nowMs: number,
): PendingRendererBootstrap | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return null;
    const record = value as Record<string, unknown>;
    const fields = [
      "version",
      "token",
      "bootId",
      "createdAtMs",
      "expiresAtMs",
      "scope",
    ];
    if (
      Object.keys(record).length !== fields.length ||
      fields.some((key) => !Object.hasOwn(record, key)) ||
      record.version !== 1 ||
      typeof record.token !== "string" ||
      record.token.length < 32 ||
      record.token.length > 256 ||
      typeof record.bootId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        record.bootId,
      ) ||
      record.scope !== scope ||
      !Number.isSafeInteger(nowMs) ||
      nowMs < 0 ||
      typeof record.createdAtMs !== "number" ||
      !Number.isSafeInteger(record.createdAtMs) ||
      record.createdAtMs < 0 ||
      record.createdAtMs > nowMs ||
      typeof record.expiresAtMs !== "number" ||
      !Number.isSafeInteger(record.expiresAtMs) ||
      record.expiresAtMs <= record.createdAtMs ||
      record.expiresAtMs - record.createdAtMs > PENDING_BOOTSTRAP_TTL_MS ||
      nowMs >= record.expiresAtMs
    )
      return null;
    return record as PendingRendererBootstrap;
  } catch {
    return null;
  }
}

/** A pending token is never an alternative credential on a general navigation. */
export function prepareRendererStartup(options: {
  storage: BootstrapStorage | null;
  history: BootstrapHistory;
  fragment: URLSearchParams;
  scope: string;
  address: string;
  navigationType: string | undefined;
  nowMs: number;
  createBootId: () => string;
}): RendererStartup {
  const { storage, history, fragment, scope, address, navigationType, nowMs } =
    options;
  const newLink = fragment.has("bootstrap");
  const prepare = (): RendererStartup => {
    try {
      // The tokenless marker survives even if all storage operations fail.
      if (newLink) setGuard(history, undefined, true);
      else history.replaceState(history.state, "", address);
      if (!storage) return { kind: "blocked" };
      if (newLink) {
        if (!clearRecords(storage)) return { kind: "blocked" };
        const tokens = fragment.getAll("bootstrap");
        if (tokens.length !== 1) return { kind: "blocked" };
        const candidate = {
          version: 1,
          token: tokens[0],
          bootId: options.createBootId(),
          createdAtMs: nowMs,
          expiresAtMs: nowMs + PENDING_BOOTSTRAP_TTL_MS,
          scope,
        };
        const pending = parsePendingRendererBootstrap(
          JSON.stringify(candidate),
          scope,
          nowMs,
        );
        if (!pending) return { kind: "blocked" };
        const serialized = JSON.stringify(pending);
        storage.setItem(RENDERER_PENDING_BOOTSTRAP_KEY, serialized);
        if (storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY) !== serialized)
          throw new Error("output_bootstrap_storage_failed");
        setGuard(history, undefined, pending.bootId);
        return { kind: "bootstrap", pending };
      }
      const raw = storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY);
      if (raw !== null) {
        const intent = guardValue(history);
        setGuard(history, address, true);
        const pending = parsePendingRendererBootstrap(raw, scope, nowMs);
        if (
          !pending ||
          intent !== pending.bootId ||
          navigationType !== "reload" ||
          storage.getItem(RENDERER_CREDENTIAL_KEY) !== null
        ) {
          clearRecords(storage);
          return { kind: "blocked" };
        }
        setGuard(history, address, pending.bootId);
        return { kind: "bootstrap", pending };
      }
      if (hasGuard(history)) {
        clearRecords(storage);
        return { kind: "blocked" };
      }
      return { kind: "credential" };
    } catch {
      clearRecords(storage);
      return { kind: "blocked" };
    }
  };
  const result = prepare();
  // Saving the lightweight pending record precedes removal of the fragment.
  // Even a failed save must remove the secret; the tokenless guard remains.
  try {
    history.replaceState(history.state, "", address);
  } catch {
    clearRecords(storage);
    return { kind: "blocked" };
  }
  return result;
}

export function assertCurrentRendererBootstrap(
  storage: BootstrapStorage,
  pending: PendingRendererBootstrap,
  nowMs: number,
) {
  const raw = storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY);
  const current =
    raw === null
      ? null
      : parsePendingRendererBootstrap(raw, pending.scope, nowMs);
  if (
    !current ||
    JSON.stringify(current) !== JSON.stringify(pending) ||
    storage.getItem(RENDERER_CREDENTIAL_KEY) !== null
  )
    throw new Error("output_bootstrap_unavailable");
}

/** Exact compare prevents an old page's timer/response from clearing a newer link. */
export function discardRendererBootstrap(
  storage: BootstrapStorage,
  pending: PendingRendererBootstrap,
  history: BootstrapHistory,
) {
  if (
    storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY) === JSON.stringify(pending)
  ) {
    setGuard(history, undefined, true);
    storage.removeItem(RENDERER_CREDENTIAL_KEY);
    storage.removeItem(RENDERER_PENDING_BOOTSTRAP_KEY);
  }
}

export function completeRendererBootstrap(options: {
  storage: BootstrapStorage;
  history: BootstrapHistory;
  address: string;
  pending: PendingRendererBootstrap;
  credential: string;
  nowMs: number;
}) {
  const { storage, history, address, pending, credential, nowMs } = options;
  assertCurrentRendererBootstrap(storage, pending, nowMs);
  if (guardValue(history) !== pending.bootId)
    throw new Error("output_bootstrap_intent_changed");
  storage.setItem(RENDERER_CREDENTIAL_KEY, credential);
  if (storage.getItem(RENDERER_CREDENTIAL_KEY) !== credential)
    throw new Error("output_credential_storage_failed");
  storage.removeItem(RENDERER_PENDING_BOOTSTRAP_KEY);
  if (storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY) !== null)
    throw new Error("output_bootstrap_cleanup_failed");
  // If this fails, next reload retains the guard and blocks the partial commit.
  setGuard(history, address, false);
}
