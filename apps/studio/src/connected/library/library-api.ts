import type { GraphicApi, Page } from "../../services/api";
export async function libraryPages<T>(
  api: GraphicApi,
  path: string,
  signal?: AbortSignal,
  limit = 50,
) {
  const items: T[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  do {
    const page: Page<T> = await api.request(
      `${path}${path.includes("?") ? "&" : "?"}limit=${limit}${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      { signal },
    );
    if (
      !Array.isArray(page.items) ||
      !(page.nextCursor === null || typeof page.nextCursor === "string")
    )
      throw new Error("invalid_response");
    items.push(...page.items);
    after = page.nextCursor;
    if (after && cursors.has(after)) throw new Error("invalid_cursor");
    if (after) cursors.add(after);
  } while (after);
  return items;
}
