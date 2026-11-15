import { ApiError } from "./errors";

/** Leave room below the MCP client's 32 MiB JSON limit. This is a wire budget, not a process heap quota. */
export const JSON_PAGE_BYTES = 28 * 1024 * 1024;
const ITEM_BYTES = JSON_PAGE_BYTES - 64 * 1024;

/** Size-only SQL rows, in cursor order. Fetch at most one bounded look-ahead document for integrity checks. */
export function storedPageWindow<T extends { bytes: string | number }>(
  rows: T[],
  limit: number,
) {
  let count = 0,
    total = 0;
  for (const row of rows.slice(0, limit)) {
    const bytes = Number(row.bytes);
    if (!Number.isSafeInteger(bytes) || bytes < 1)
      throw Error("page_size_integrity");
    if (bytes > ITEM_BYTES) throw new ApiError(413, "payload_too_large");
    if (total + bytes > ITEM_BYTES) break;
    total += bytes;
    count++;
  }
  const selected = rows.slice(0, count + 1);
  for (const row of selected) {
    const bytes = Number(row.bytes);
    if (!Number.isSafeInteger(bytes) || bytes < 1)
      throw Error("page_size_integrity");
    if (bytes > ITEM_BYTES) throw new ApiError(413, "payload_too_large");
  }
  return { count, selected, hasMore: rows.length > count };
}

export function checkedJsonPage<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value)) > JSON_PAGE_BYTES)
    throw new ApiError(413, "payload_too_large");
  return value;
}
