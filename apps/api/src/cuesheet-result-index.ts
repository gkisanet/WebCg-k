import { canonicalJson, OPERATION_RESULT_CHUNK_BYTES } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  CUESHEET_RESULT_SUFFIX,
  CUESHEET_SCAN_HEAD_BYTES,
  CUESHEET_SCAN_ITEM_BYTES,
  cuesheetResultPrefix,
} from "./cuesheet-result-parts";
import {
  readSegmentFields,
  SEGMENT_FIELD_BATCH,
  SEGMENT_FIELD_BATCH_BYTES,
} from "./cuesheet-segment-fields";
import {
  boundedJson,
  type CuesheetSegment,
  cuesheetSegmentsSchema,
  readCuesheetSegment,
  SEGMENT_ENTRY_BYTES,
} from "./cuesheet-segments";
import { ApiError } from "./errors";
import {
  type Audit,
  digest,
  type Identity,
  where,
} from "./operation-result-cache";

export const CUESHEET_INDEX_METADATA_BYTES = 8 * 1024 * 1024;
export const CUESHEET_INDEX_ENTRY_BYTES = 128 * 1024;
const chunkBytes = OPERATION_RESULT_CHUNK_BYTES;
const partsSchema = z
  .array(
    z.strictObject({
      byteLength: z
        .number()
        .int()
        .min(1)
        .max(CUESHEET_SCAN_ITEM_BYTES + 1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  )
  .min(2)
  .max(502);
export type CuesheetResultPart = z.infer<typeof partsSchema>[number];
type Index = {
  sha256: string;
  byteLength: number;
  parts: CuesheetResultPart[];
  format?: "segments-v1";
};
const proof = (args: string[], audit: Audit, index: Index) =>
  digest(Buffer.from(canonicalJson([args, audit, index])));

/** The caller holds current authorization and operation/audit row locks. Source
 * update triggers and delete cascades invalidate this verified part index. */
export async function readCuesheetResultIndex(
  client: PoolClient,
  args: string[],
  audit: Audit,
  identity: Identity,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const row = (
    await client.query<{
      format: string;
      target_id: string;
      after_revision: number;
      sha256: string;
      byte_length: number;
      parts: unknown;
      metadata_sha256: string;
      metadata_bytes: number;
    }>(
      `SELECT format,target_id,after_revision::float8 AS after_revision,sha256,byte_length::float8 AS byte_length,
    CASE WHEN octet_length(parts::text)<=CASE WHEN format='segments-v1' THEN 4194304 ELSE 131072 END THEN parts END AS parts,metadata_sha256,metadata_bytes
    FROM v2_authoring.operation_result_indexes WHERE ${where} AND expires_at>clock_timestamp()`,
      args,
    )
  ).rows[0];
  if (!row) return undefined;
  const segmented = row.format === "segments-v1";
  const parsed = segmented
    ? cuesheetSegmentsSchema.safeParse(row.parts)
    : partsSchema.safeParse(row.parts);
  if (
    !["items-v1", "segments-v1"].includes(row.format) ||
    !parsed.success ||
    row.target_id !== audit.target_id ||
    row.after_revision !== audit.after_revision ||
    !Number.isSafeInteger(row.byte_length) ||
    row.byte_length < 1 ||
    !/^[0-9a-f]{64}$/.test(row.sha256)
  )
    throw Error("operation_index_integrity");
  const index: Index = {
    sha256: row.sha256,
    byteLength: row.byte_length,
    parts: parsed.data,
    ...(segmented ? { format: "segments-v1" as const } : {}),
  };
  if (
    row.metadata_sha256 !== proof(args, audit, index) ||
    row.metadata_bytes !== Buffer.byteLength(JSON.stringify(index.parts)) ||
    index.parts.reduce((sum, part) => sum + part.byteLength, 0) !==
      index.byteLength ||
    row.metadata_bytes >
      (segmented ? SEGMENT_ENTRY_BYTES : CUESHEET_INDEX_ENTRY_BYTES) ||
    (!segmented &&
      ((index.parts[0]?.byteLength ?? Infinity) >
        CUESHEET_SCAN_HEAD_BYTES + 2048 ||
        index.parts.at(-1)?.byteLength !==
          Buffer.byteLength(CUESHEET_RESULT_SUFFIX)))
  )
    throw Error("operation_index_integrity");
  const metadata = {
    ...identity,
    status: "committed" as const,
    sha256: index.sha256,
    byteLength: index.byteLength,
  };
  if (!chunk)
    return {
      ...metadata,
      encoding: "canonical-json-utf8" as const,
      chunkBytes,
    };
  if (chunk.sha256 !== index.sha256)
    throw new ApiError(409, "operation_result_changed");
  if (
    chunk.offset < 0 ||
    chunk.offset >= index.byteLength ||
    chunk.offset % chunkBytes !== 0
  )
    throw new ApiError(400, "invalid_request");
  // Descriptors need no cache-row lock: operation/audit locks protect their
  // source bytes even if an evictor removes the rebuildable index. Taking a
  // cache-row lock before this slot would deadlock a simultaneous evictor.
  await client.query("SELECT pg_advisory_xact_lock(20261016, 54)");
  signal?.throwIfAborted();
  const end = Math.min(chunk.offset + chunkBytes, index.byteLength);
  const selected = Buffer.allocUnsafe(end - chunk.offset);
  const prefetched = new Map<number, Buffer>();
  let position = 0,
    copied = 0;
  for (let ordinal = 0; ordinal < index.parts.length; ordinal++) {
    signal?.throwIfAborted();
    const part = index.parts[ordinal];
    if (!part) throw Error("operation_index_integrity");
    const start = position;
    position += part.byteLength;
    if (position <= chunk.offset || start >= end) continue;
    let bytes: Buffer;
    if (segmented) {
      const segment = part as CuesheetSegment;
      if (
        segment.kind === "json" &&
        segment.byteLength <= SEGMENT_FIELD_BATCH_BYTES
      ) {
        if (!prefetched.has(ordinal)) {
          if (prefetched.size) throw Error("operation_index_prefetch_order");
          // Only prefetch intersecting JSON parts, bounded by both their verified
          // lengths and count. Do not retain a batch across a large string/array.
          const group: { ordinal: number; path: string[] }[] = [];
          let cursor = start,
            budget = 0;
          for (
            let next = ordinal;
            next < index.parts.length && group.length < SEGMENT_FIELD_BATCH;
            next++
          ) {
            const candidate = index.parts[next] as CuesheetSegment;
            if (
              cursor >= end ||
              (candidate.kind !== "json" && candidate.kind !== "literal")
            )
              break;
            cursor += candidate.byteLength;
            if (candidate.kind !== "json") continue;
            if (budget + candidate.byteLength > SEGMENT_FIELD_BATCH_BYTES)
              break;
            budget += candidate.byteLength;
            group.push({ ordinal: next, path: candidate.path });
          }
          const fields = await readSegmentFields(
            client,
            args,
            group.map((entry) => entry.path),
          );
          let loadedBytes = 0;
          for (const [offset, entry] of group.entries()) {
            signal?.throwIfAborted();
            const field = fields[offset];
            if (!field) throw Error("operation_index_prefetch_integrity");
            const value = field.inline
              ? field.value
              : await boundedJson(client, args, entry.path);
            const buffer = Buffer.from(canonicalJson(value));
            loadedBytes += buffer.length;
            if (loadedBytes > SEGMENT_FIELD_BATCH_BYTES)
              throw Error("operation_index_prefetch_size");
            prefetched.set(entry.ordinal, buffer);
          }
        }
        const value = prefetched.get(ordinal);
        if (!value) throw Error("operation_index_prefetch_integrity");
        bytes = value;
        prefetched.delete(ordinal);
      } else bytes = await readCuesheetSegment(client, args, segment);
    } else {
      let text: string;
      if (ordinal === 0) {
        const row = (
          await client.query<{ head: unknown }>(
            `SELECT result->'cuesheet' AS head FROM v2_authoring.operations WHERE ${where}`,
            args,
          )
        ).rows[0];
        if (!row) throw Error("operation_receipt_missing");
        text = cuesheetResultPrefix(identity, row.head);
      } else if (ordinal === index.parts.length - 1)
        text = CUESHEET_RESULT_SUFFIX;
      else {
        const row = (
          await client.query<{ item: unknown }>(
            `SELECT result->'items'->$5::int AS item FROM v2_authoring.operations WHERE ${where}`,
            [...args, ordinal - 1],
          )
        ).rows[0];
        if (!row || row.item === null) throw Error("operation_receipt_missing");
        text = `${ordinal > 1 ? "," : ""}${canonicalJson(row.item)}`;
      }
      bytes = Buffer.from(text);
    }
    if (bytes.length !== part.byteLength || digest(bytes) !== part.sha256)
      throw Error("operation_index_part_integrity");
    const from = Math.max(start, chunk.offset),
      to = Math.min(position, end);
    bytes.copy(selected, from - chunk.offset, from - start, to - start);
    copied += to - from;
  }
  signal?.throwIfAborted();
  if (copied !== selected.length) throw Error("operation_result_window");
  return {
    ...metadata,
    encoding: "base64" as const,
    offset: chunk.offset,
    nextOffset: end < index.byteLength ? end : null,
    data: selected.toString("base64"),
  };
}

/** The shared DB builder lock is held. Store only bounded descriptors, never the
 * head/item bodies; expiry/capacity eviction leaves operation/audit untouched. */
export async function saveCuesheetResultIndex(
  client: PoolClient,
  args: string[],
  audit: Audit,
  index: Index,
  signal?: AbortSignal,
) {
  const json = JSON.stringify(index.parts),
    bytes = Buffer.byteLength(json);
  if (bytes > (index.format ? SEGMENT_ENTRY_BYTES : CUESHEET_INDEX_ENTRY_BYTES))
    throw Error("operation_index_size");
  signal?.throwIfAborted();
  await client.query(
    `DELETE FROM v2_authoring.operation_result_indexes WHERE ${where}`,
    args,
  );
  await client.query(
    "DELETE FROM v2_authoring.operation_result_indexes WHERE expires_at<=clock_timestamp()",
  );
  const summary = (
    await client.query(
      "SELECT coalesce(sum(metadata_bytes),0)::float8 AS bytes,count(*)::int AS count FROM v2_authoring.operation_result_indexes",
    )
  ).rows[0];
  let total = Number(summary.bytes),
    count = Number(summary.count);
  while (total + bytes > CUESHEET_INDEX_METADATA_BYTES || count >= 256) {
    signal?.throwIfAborted();
    const removed = (
      await client.query<{
        metadata_bytes: number;
      }>(`DELETE FROM v2_authoring.operation_result_indexes
      WHERE (workspace_id,actor_id,action,key)=(SELECT workspace_id,actor_id,action,key FROM v2_authoring.operation_result_indexes
        ORDER BY created_at,workspace_id,actor_id,action,key LIMIT 1) RETURNING metadata_bytes`)
    ).rows[0];
    if (!removed) throw Error("operation_index_capacity");
    total -= removed.metadata_bytes;
    count--;
  }
  await client.query(
    `INSERT INTO v2_authoring.operation_result_indexes
    (workspace_id,actor_id,action,key,target_id,after_revision,sha256,byte_length,parts,metadata_sha256,metadata_bytes,expires_at,format)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+interval '30 minutes',$12)`,
    [
      ...args,
      audit.target_id,
      audit.after_revision,
      index.sha256,
      index.byteLength,
      json,
      proof(args, audit, index),
      bytes,
      index.format ?? "items-v1",
    ],
  );
  signal?.throwIfAborted();
}
