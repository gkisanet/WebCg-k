/** A deliberate local-development exception, never arbitrary cleartext Auth. */
export const LOCAL_AUTH_ORIGIN = "http://127.0.0.1:56441";
export function parseAuthOrigin(value: string, allowLocal = false) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(allowLocal && url.origin === LOCAL_AUTH_ORIGIN))
  )
    throw new Error(
      "Explicit HTTPS Auth origin required; only the isolated local origin may be opted in",
    );
  return url;
}
