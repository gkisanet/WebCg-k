import { createClient } from "@supabase/supabase-js";
import { LOCAL_AUTH_ORIGIN, parseAuthOrigin } from "../../../auth-origin";

export function authConfig(url?: string, key?: string, allowLocal = false) {
  if (!url && !key) return null;
  if (!url || !key) throw new Error("Auth configuration incomplete");
  const origin = parseAuthOrigin(url, allowLocal);
  let localAnon = false;
  if (allowLocal && origin.origin === LOCAL_AUTH_ORIGIN) {
    try {
      const parts = key.split(".");
      const claims = JSON.parse(
        atob((parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
      );
      localAnon = parts.length === 3 && claims.role === "anon";
    } catch {
      /* Not a public local key. Never accept service_role or user tokens as configuration. */
    }
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && !localAnon)
    throw new Error(
      "Use an explicit HTTPS v2 Auth origin and publishable key only",
    );
  return {
    url: origin.origin,
    key,
    storageKey: `webcg-v2:${origin.host}:auth`,
  };
}

export function createAuthClient(
  config: NonNullable<ReturnType<typeof authConfig>>,
) {
  if (
    config.url === LOCAL_AUTH_ORIGIN &&
    !["localhost", "127.0.0.1"].includes(location.hostname)
  )
    throw new Error("Local Auth is only available from a loopback Studio page");
  return createClient(config.url, config.key, {
    auth: {
      storageKey: config.storageKey,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: "pkce",
    },
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          redirect: "error",
          cache: "no-store",
          signal: init?.signal ?? AbortSignal.timeout(10000),
        }),
    },
  }).auth;
}
