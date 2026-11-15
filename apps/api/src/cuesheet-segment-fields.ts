import type { PoolClient } from "pg";
import { where } from "./operation-result-cache";

export const SEGMENT_FIELD_BATCH = 8;
export const SEGMENT_INLINE_FIELD_BYTES = 128 * 1024;
export const SEGMENT_FIELD_BATCH_BYTES =
  SEGMENT_FIELD_BATCH * SEGMENT_INLINE_FIELD_BYTES;

type Field = {
  ordinal: number;
  type: string;
  bytes: number;
  inline: boolean;
  characters: number | null;
  value: unknown;
};

/** Project the shared parent once inside PostgreSQL, never into Node. A batch
 * returns at most eight 128KiB values plus small descriptors. Larger fields
 * return only their type/length, retaining the existing bounded fallback. */
export async function readSegmentFields(
  client: PoolClient,
  args: string[],
  paths: string[][],
) {
  if (!paths.length || paths.length > SEGMENT_FIELD_BATCH)
    throw Error("cuesheet_field_batch_size");
  const parent = paths[0]?.slice(0, -1) ?? [];
  for (const path of paths) {
    if (!path.length) throw Error("cuesheet_field_batch_path");
    while (!parent.every((key, index) => path[index] === key)) parent.pop();
  }
  const rows = (
    await client.query<Field>(
      `/* cuesheet_segment_fields */
      WITH source AS MATERIALIZED (
        SELECT result #> $5::text[] AS value FROM v2_authoring.operations WHERE ${where}
      ), addresses AS (
        SELECT ordinal::int,ARRAY(SELECT jsonb_array_elements_text(path)) AS path
        FROM jsonb_array_elements($6::jsonb) WITH ORDINALITY p(path,ordinal)
      ), nodes AS MATERIALIZED (
        SELECT ordinal,value #> path AS value FROM source CROSS JOIN addresses
      ), sizes AS MATERIALIZED (
        SELECT ordinal,value,jsonb_typeof(value) AS type,octet_length(value::text) AS bytes FROM nodes
      )
      SELECT ordinal,type,bytes,bytes<=${SEGMENT_INLINE_FIELD_BYTES} AS inline,
        CASE WHEN type='string' AND bytes>${SEGMENT_INLINE_FIELD_BYTES} THEN char_length(value #>> '{}') END AS characters,
        CASE WHEN bytes<=${SEGMENT_INLINE_FIELD_BYTES} THEN value END AS value
      FROM sizes ORDER BY ordinal`,
      [
        ...args,
        parent,
        JSON.stringify(paths.map((path) => path.slice(parent.length))),
      ],
    )
  ).rows;
  if (
    rows.length !== paths.length ||
    rows.some(
      (row, index) =>
        row.ordinal !== index + 1 ||
        typeof row.type !== "string" ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes < 1 ||
        row.inline !== row.bytes <= SEGMENT_INLINE_FIELD_BYTES ||
        (!row.inline && row.value !== null),
    )
  )
    throw Error("cuesheet_field_batch_integrity");
  return rows;
}
