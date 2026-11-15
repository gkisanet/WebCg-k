import {
  playoutRendererCredentialSchema,
  playoutRendererSyncSchema,
} from "@webcg/contracts";

const base = "/api/v2/playout-renderer";
export class TransportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super("output_transport_failed");
  }
}
export const retryableTransport = (error: unknown) =>
  error instanceof TransportError
    ? [408, 425, 429].includes(error.status) || error.status >= 500
    : error instanceof TypeError ||
      error instanceof DOMException ||
      error instanceof SyntaxError;
export const rendererRetryDelay = (attempt: number) =>
  Math.min(5000, 250 * 2 ** Math.min(attempt, 5));

/** An online/foreground event wakes the retry without creating another loop. */
export function waitForRendererRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      window.removeEventListener("online", done);
      document.removeEventListener("visibilitychange", visible);
      resolve();
    };
    const visible = () => {
      if (!document.hidden) done();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    window.addEventListener("online", done, { once: true });
    document.addEventListener("visibilitychange", visible);
    if (signal.aborted) done();
  });
}

export async function request(
  path: string,
  token: string | null,
  body?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([
      AbortSignal.timeout(8000),
      ...(signal ? [signal] : []),
    ]),
  });
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw new TransportError(
      response.status,
      typeof value?.error?.code === "string"
        ? value.error.code
        : "output_transport_failed",
    );
  }
  return response.json();
}

/**
 * Know the next secret before rotation. If the committed response is lost,
 * authenticate that candidate rather than replaying a consumed bootstrap or
 * taking over another renderer. The server still checks the original authority.
 */
export async function requestRendererBinding(options: {
  path: "/redeem" | "/reboot" | "/invalid";
  token: string | null;
  body: Record<string, unknown>;
  signal: AbortSignal;
  beforeAttempt?: () => void;
  onRetry: () => void;
}) {
  const candidate = Array.from(
    crypto.getRandomValues(new Uint8Array(32)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  let legacy = false;
  let attempt = 0;
  while (!options.signal.aborted) {
    options.beforeAttempt?.();
    try {
      return playoutRendererCredentialSchema.parse(
        await request(
          options.path,
          options.token,
          {
            ...options.body,
            ...(legacy ? {} : { nextRendererToken: candidate }),
          },
          options.signal,
        ),
      );
    } catch (error) {
      if (options.signal.aborted) throw error;
      // Rolling upgrades: older APIs reject the optional field before binding.
      if (!legacy && error instanceof TransportError && error.status === 400) {
        legacy = true;
        continue;
      }
      if (
        !legacy &&
        (retryableTransport(error) ||
          (error instanceof TransportError &&
            [401, 409].includes(error.status)))
      ) {
        try {
          const sync = playoutRendererSyncSchema.parse(
            await request("/sync", candidate, undefined, options.signal),
          );
          if (sync.credentialExpiresAtMs === undefined)
            throw new Error("output_credential_expiry_missing");
          return playoutRendererCredentialSchema.parse({
            rendererToken: candidate,
            expiresAtMs: sync.credentialExpiresAtMs,
            session: sync.session,
          });
        } catch (probeError) {
          if (options.signal.aborted) throw probeError;
          if (
            !retryableTransport(probeError) &&
            !(probeError instanceof TransportError && probeError.status === 401)
          )
            throw probeError;
          // An uncertain probe can still recover a committed rotation later.
          if (!retryableTransport(error) && !retryableTransport(probeError))
            throw error;
        }
      } else if (!retryableTransport(error)) throw error;
      options.onRetry();
      await waitForRendererRetry(rendererRetryDelay(attempt++), options.signal);
    }
  }
  throw options.signal.reason;
}
