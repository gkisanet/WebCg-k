import { URL } from "node:url";

/** Development-server configuration, kept out of environment-neutral contracts. */
export function loopbackApiProxy(value: string | undefined) {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Explicit loopback API proxy required");
  return value;
}
