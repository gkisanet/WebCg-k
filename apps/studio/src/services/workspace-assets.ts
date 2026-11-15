import type { AssetFetcher } from "@webcg/scene";

/** Explicit transport for API-backed previews. Public/foreign URLs must not receive credentials. */
export function workspaceAssetFetcher(options: {
  apiOrigin: string;
  workspaceId: string;
  accessToken: () => Promise<string | null>;
  fetch?: typeof fetch;
}): AssetFetcher {
  const origin = new URL(options.apiOrigin);
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (origin.protocol !== "https:" &&
      !(
        origin.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
      ))
  )
    throw new Error("Invalid private asset API origin");
  const prefix = `/api/v2/workspaces/${encodeURIComponent(options.workspaceId)}/assets/`;
  return async (value, init) => {
    const url = new URL(value, origin);
    const suffix = url.pathname.slice(prefix.length);
    if (
      url.origin !== origin.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith(prefix) ||
      !/^[a-zA-Z0-9_-]+\/revisions\/[1-9][0-9]*\/content$/.test(suffix)
    )
      throw new Error("Asset transport scope mismatch");
    const token = await options.accessToken();
    if (!token || /\s/.test(token))
      throw new Error("Asset authentication required");
    init.signal.throwIfAborted();
    return (options.fetch ?? fetch)(url, {
      signal: init.signal,
      headers: { Authorization: `Bearer ${token}` },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
  };
}
