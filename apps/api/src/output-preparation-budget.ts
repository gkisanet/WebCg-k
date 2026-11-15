import { ApiError } from "./errors";

/** Logical per-preparation budgets, not a process/DB heap or physical disk quota. */
export const outputPreparationBudget = {
  projectBytes: 8 * 1024 * 1024,
  publicationBytes: 8 * 1024 * 1024,
  publicationTotalBytes: 32 * 1024 * 1024,
  resultBytes: 1_800_000,
  assetTotalBytes: 256 * 1024 * 1024,
  runtimeMs: 30_000,
} as const;

export function storedBytes(value: unknown, limit: number) {
  const bytes = Number(value);
  if (!Number.isSafeInteger(bytes) || bytes < 1)
    throw Error("stored_size_integrity");
  if (bytes > limit) throw new ApiError(413, "payload_too_large");
  return bytes;
}

/** Exact JSON.stringify UTF-8 size for validated plain JSON, without making the
 * entire serialization. A shared object is counted per occurrence; cycles fail. */
export function jsonBytesWithin(value: unknown, limit: number): number {
  let bytes = 0;
  const parents = new Set<object>();
  const add = (length: number) => {
    bytes += length;
    if (bytes > limit) throw new ApiError(413, "payload_too_large");
  };
  const string = (text: string) => {
    if (Buffer.byteLength(text) + 2 > limit - bytes)
      throw new ApiError(413, "payload_too_large");
    add(Buffer.byteLength(JSON.stringify(text)));
  };
  const visit = (part: unknown): void => {
    if (typeof part === "string") {
      string(part);
      return;
    }
    if (part === null || part === undefined) {
      add(4);
      return;
    }
    if (typeof part === "number" || typeof part === "boolean") {
      add(Buffer.byteLength(JSON.stringify(part)));
      return;
    }
    if (typeof part !== "object") throw Error("json_budget_value");
    if (parents.has(part)) throw Error("json_budget_cycle");
    parents.add(part);
    add(2);
    let count = 0;
    if (Array.isArray(part))
      for (const item of part) {
        if (count++) add(1);
        visit(item);
      }
    else {
      if (
        Object.getPrototypeOf(part) !== Object.prototype &&
        Object.getPrototypeOf(part) !== null
      )
        throw Error("json_budget_object");
      for (const [key, item] of Object.entries(part)) {
        if (item === undefined) continue;
        if (count++) add(1);
        string(key);
        add(1);
        visit(item);
      }
    }
    parents.delete(part);
  };
  visit(value);
  return bytes;
}
