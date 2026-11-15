import {
  canonicalJson,
  cuesheetItemSchema,
  MAX_CUESHEET_ITEMS,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { type Audit, type Identity, where } from "./operation-result-cache";
import { checkedCueHead } from "./production-integrity";
import type { WorkspaceScope } from "./workspaces";

export async function cuesheetResultBounds(client: PoolClient, args: string[]) {
  // Do not serialize the aggregate just to measure it, or expand the same item
  // array separately for count/max/sum. Return at most 501 small size descriptors.
  const row = (
    await client.query<{
      head_bytes: number | null;
      keys: string[];
      item_sizes: number[];
    }>(
      `SELECT octet_length((result->'cuesheet')::text) AS head_bytes,
    ARRAY(SELECT key FROM jsonb_object_keys(result) key ORDER BY key COLLATE "C") AS keys,
    ARRAY(SELECT octet_length(value::text) FROM jsonb_array_elements(result->'items') value LIMIT 501) AS item_sizes
    FROM v2_authoring.operations WHERE ${where}`,
      args,
    )
  ).rows[0];
  if (
    !row ||
    row.head_bytes === null ||
    row.keys.length !== 2 ||
    row.keys[0] !== "cuesheet" ||
    row.keys[1] !== "items" ||
    row.item_sizes.length > MAX_CUESHEET_ITEMS
  )
    throw Error("cuesheet_record_integrity");
  // JSONB separators/envelope fit within this conservative fixed allowance.
  // This remains a 120 MiB cache-input budget, not a new recovery rejection.
  return {
    head_bytes: row.head_bytes,
    item_count: row.item_sizes.length,
    item_bytes: Math.max(0, ...row.item_sizes),
    bytes:
      row.head_bytes +
      row.item_sizes.reduce((sum, bytes) => sum + bytes, 0) +
      row.item_sizes.length * 2 +
      64,
  };
}

/** Caller locks operation/audit and checks per-part sizes before calling. No full
 * receipt is retained. Preserve raw JSON and all original scope/hierarchy checks. */
export async function visitCuesheetResult(
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  append: (text: string) => Promise<void>,
  signal?: AbortSignal,
  onProgress?: (items: number) => Promise<void>,
) {
  const head = (
    await client.query<{ head: unknown }>(
      `SELECT result->'cuesheet' AS head FROM v2_authoring.operations WHERE ${where}`,
      args,
    )
  ).rows[0]?.head;
  checkedCueHead(
    head,
    scope.workspaceId,
    audit.target_id,
    audit.after_revision,
  );
  await append(cuesheetResultPrefix(identity, head));
  // PostgreSQL may materialize/spill this SRF. FETCH 1 bounds Node/pg row transfer;
  // this is not a claim that PostgreSQL TOAST/work_mem or disk work is constant.
  await client.query(
    `DECLARE operation_items NO SCROLL CURSOR FOR
    SELECT value AS item FROM v2_authoring.operations o,
      LATERAL jsonb_array_elements(o.result->'items') WITH ORDINALITY AS items(value,position)
    WHERE ${where} ORDER BY position`,
    args,
  );
  const parents = new Map<string, string | null>();
  for (;;) {
    signal?.throwIfAborted();
    const row = (
      await client.query<{ item: unknown }>(
        "FETCH FORWARD 1 FROM operation_items",
      )
    ).rows[0];
    if (!row) break;
    const item = cuesheetItemSchema.safeParse(row.item);
    if (
      !item.success ||
      item.data.workspaceId !== scope.workspaceId ||
      item.data.cuesheetId !== audit.target_id ||
      parents.has(item.data.id)
    )
      throw Error("cuesheet_item_integrity");
    if (parents.size >= MAX_CUESHEET_ITEMS) throw Error("cuesheet_item_count");
    await append(`${parents.size ? "," : ""}${canonicalJson(row.item)}`);
    parents.set(item.data.id, item.data.parentId);
    await onProgress?.(parents.size);
  }
  await client.query("CLOSE operation_items");
  for (const [id, parent] of parents) {
    const seen = new Set([id]);
    let next = parent;
    while (next !== null) {
      if (seen.has(next) || !parents.has(next))
        throw Error("cuesheet_item_hierarchy");
      seen.add(next);
      next = parents.get(next) ?? null;
    }
  }
  await append(CUESHEET_RESULT_SUFFIX);
}

export const cuesheetResultPrefix = (identity: Identity, head: unknown) =>
  `{"action":${JSON.stringify(identity.action)},"key":${JSON.stringify(identity.key)},"result":{"cuesheet":${canonicalJson(head)},"items":[`;
export const CUESHEET_RESULT_SUFFIX = ']},"status":"committed"}';

export const CUESHEET_SCAN_HEAD_BYTES = 8 * 1024 * 1024;
export const CUESHEET_SCAN_ITEM_BYTES = 64 * 1024 * 1024;
