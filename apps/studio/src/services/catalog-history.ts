import {
  type CatalogRecord,
  catalogApiSchemas,
  type HtmlGraphicPublication,
} from "@webcg/contracts";
import type { GraphicApi } from "./api";

type HistoryApi = Pick<GraphicApi, "workspace" | "request">;
type Page<T> = {
  items: T[];
  nextCursor: number | null;
  throughRevision: number;
};

/** Publish the result only after every page succeeds; never treat partial history as complete. */
async function history<T>(
  api: HistoryApi,
  path: string,
  signal: AbortSignal,
  parse: (value: unknown) => Page<T>,
  revision: (item: T) => number,
): Promise<T[]> {
  const items: T[] = [];
  let after = 0;
  let through: number | undefined;
  for (;;) {
    signal.throwIfAborted();
    const query = new URLSearchParams({ limit: "100", after: String(after) });
    if (through !== undefined) query.set("through", String(through));
    const page = parse(await api.request(`${path}/page?${query}`, { signal }));
    signal.throwIfAborted();
    if (through !== undefined && through !== page.throughRevision)
      throw new Error("invalid_response");
    through = page.throughRevision;
    if (through < after) throw new Error("invalid_response");
    for (const item of page.items) {
      const current = revision(item);
      if (current <= after || current > through)
        throw new Error("invalid_response");
      after = current;
    }
    items.push(...page.items);
    if (page.nextCursor === null) {
      if (after !== through) throw new Error("invalid_response");
      return items;
    }
    if (!page.items.length || page.nextCursor !== after || after >= through)
      throw new Error("invalid_response");
  }
}

export function catalogPublications(
  api: HistoryApi,
  id: string,
  signal: AbortSignal,
): Promise<HtmlGraphicPublication[]> {
  return history(
    api,
    `/catalog/html/${encodeURIComponent(id)}/publications`,
    signal,
    (value) => catalogApiSchemas.SourcePublicationsPage.parse(value),
    (item) => {
      if (item.workspaceId !== api.workspace || item.id !== id)
        throw new Error("invalid_response");
      return item.revision;
    },
  );
}

export function catalogShares(
  api: HistoryApi,
  kind: CatalogRecord["value"]["kind"],
  id: string,
  signal: AbortSignal,
): Promise<CatalogRecord[]> {
  return history(
    api,
    `/catalog/${kind}/${encodeURIComponent(id)}/shares`,
    signal,
    (value) => catalogApiSchemas.SharesPage.parse(value),
    (item) => {
      if (
        item.workspaceId !== api.workspace ||
        item.sharedFrom.id !== id ||
        item.value.kind !== kind ||
        item.access.scope !== "workspace" ||
        item.revision !== 1
      )
        throw new Error("invalid_response");
      return item.sharedFrom.revision;
    },
  );
}
