import { canonicalJson } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import { where } from "./operation-result-cache";

export const SEGMENT_JSON_BYTES = 1024 * 1024;
export const SEGMENT_STRING_CHARS = 262144;
export const SEGMENT_ARRAY_ITEMS = 1000;
export const SEGMENT_ENTRY_BYTES = 2 * 1024 * 1024;
export const SEGMENT_MAX_PARTS = 16384;
const path = z.array(z.string().max(160)).min(1).max(6);
const common = {
  byteLength: z
    .number()
    .int()
    .min(1)
    .max(2 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
};
export const cuesheetSegmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("literal"),
    text: z.string().max(2048),
  }),
  z.strictObject({ ...common, kind: z.literal("json"), path }),
  z.strictObject({
    ...common,
    kind: z.literal("string"),
    path,
    start: z.number().int().min(0).max(20000000),
    count: z.number().int().min(1).max(SEGMENT_STRING_CHARS),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("array"),
    path,
    start: z.number().int().min(0).max(2147483647),
    count: z.number().int().min(1).max(SEGMENT_ARRAY_ITEMS),
  }),
]);
export const cuesheetSegmentsSchema = z
  .array(cuesheetSegmentSchema)
  .min(2)
  .max(SEGMENT_MAX_PARTS);
export type CuesheetSegment = z.infer<typeof cuesheetSegmentSchema>;
export type SegmentAddress = CuesheetSegment extends infer S
  ? S extends CuesheetSegment
    ? Omit<S, "byteLength" | "sha256">
    : never
  : never;
export class SegmentUnsupported extends Error {}

export function codePointLength(text: string) {
  let length = 0;
  for (const _character of text) length++;
  return length;
}

/** Key ordering must match JSON.stringify's numeric-index enumeration as well
 * as canonicalJson's UTF-16 ordering. PostgreSQL C/UTF-8 order is not equivalent. */
export function canonicalKeys(keys: string[]) {
  return Object.keys(
    JSON.parse(canonicalJson(Object.fromEntries(keys.map((key) => [key, 0])))),
  );
}
export async function boundedJson(
  client: PoolClient,
  args: string[],
  path: string[],
) {
  const row = (
    await client.query<{ bytes: number | null; value: unknown }>(
      `WITH node AS MATERIALIZED (SELECT result #> $5::text[] AS value FROM v2_authoring.operations WHERE ${where})
    SELECT octet_length(value::text) AS bytes,CASE WHEN octet_length(value::text)<=1048576 THEN value END AS value FROM node`,
      [...args, path],
    )
  ).rows[0];
  if (!row || row.bytes === null) throw Error("cuesheet_segment_missing");
  if (row.bytes > SEGMENT_JSON_BYTES)
    throw new SegmentUnsupported("cuesheet_segment_structure");
  return row.value;
}
export async function stringWindow(
  client: PoolClient,
  args: string[],
  path: string[],
  start: number,
  count: number,
) {
  const row = (
    await client.query<{ text: string | null }>(
      `SELECT substring(result #>> $5::text[] FROM $6::int+1 FOR $7::int) AS text FROM v2_authoring.operations WHERE ${where}`,
      [...args, path, start, count],
    )
  ).rows[0];
  if (!row || typeof row.text !== "string")
    throw Error("cuesheet_segment_string");
  return row.text;
}
export async function arrayWindow(
  client: PoolClient,
  args: string[],
  path: string[],
  start: number,
  count: number,
) {
  const row = (
    await client.query<{ value: unknown }>(
      `WITH block AS MATERIALIZED (
    SELECT jsonb_agg(value ORDER BY ordinal) AS value FROM v2_authoring.operations o,
      LATERAL jsonb_array_elements(o.result #> $5::text[]) WITH ORDINALITY e(value,ordinal)
    WHERE ${where} AND ordinal>$6::int AND ordinal<=$6::int+$7::int)
    SELECT CASE WHEN octet_length(value::text)<=1048576 THEN value END AS value FROM block`,
      [...args, path, start, count],
    )
  ).rows[0];
  if (!row || !Array.isArray(row.value) || row.value.length !== count)
    throw Error("cuesheet_segment_array");
  return row.value;
}
export async function readCuesheetSegment(
  client: PoolClient,
  args: string[],
  segment: SegmentAddress,
) {
  if (segment.kind === "literal") return Buffer.from(segment.text);
  if (segment.kind === "json")
    return Buffer.from(
      canonicalJson(await boundedJson(client, args, segment.path)),
    );
  if (segment.kind === "array")
    return Buffer.from(
      canonicalJson(
        await arrayWindow(
          client,
          args,
          segment.path,
          segment.start,
          segment.count,
        ),
      ).slice(1, -1),
    );
  // PostgreSQL character windows never split a Unicode code point. Escaping each
  // raw window independently gives the same bytes as JSON.stringify(fullString).
  const text = await stringWindow(
    client,
    args,
    segment.path,
    segment.start,
    segment.count,
  );
  if (codePointLength(text) !== segment.count)
    throw Error("cuesheet_segment_string_length");
  return Buffer.from(JSON.stringify(text).slice(1, -1));
}
