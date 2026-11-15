import { ApiError } from "./errors";

export type Authenticate = (
  token: string,
) => Promise<{ id: string; label?: string } | null>;

/** Verify with the configured Auth server each request; never decode client claims as authority. */
export function supabaseAuthentication(
  origin: string,
  publicKey: string,
  fetcher: typeof fetch = fetch,
  allowLocal = false,
): Authenticate {
  const url = parseAuthOrigin(origin, allowLocal);
  if (!publicKey)
    throw new Error(
      "An explicit HTTPS Auth origin and public key are required",
    );
  return async (token) => {
    try {
      const response = await fetcher(new URL("/auth/v1/user", url), {
        headers: { Authorization: `Bearer ${token}`, apikey: publicKey },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new Error("Auth service unavailable");
      const user: unknown = await response.json();
      if (
        !user ||
        typeof user !== "object" ||
        !("id" in user) ||
        typeof user.id !== "string" ||
        user.id.length < 1 ||
        user.id.length > 160
      )
        throw new Error("Invalid Auth response");
      const email =
        "email" in user && typeof user.email === "string"
          ? user.email.slice(0, 160)
          : undefined;
      return { id: user.id, ...(email ? { label: email } : {}) };
    } catch {
      throw new ApiError(503, "auth_unavailable");
    }
  };
}

import { parseAuthOrigin } from "../../auth-origin";
