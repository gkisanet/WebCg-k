import { createHash } from "node:crypto";
import {
  canonicalJson,
  cueDesignSourceSchema,
  cueFieldVersionSchema,
  cuesheetHeadSchema,
  cuesheetItemSchema,
  graphicUsageSchema,
  htmlValueSchema,
  MAX_HTML_VALUE_TEXT_LENGTH,
  MAX_SCENE_FIELD_TEXT_LENGTH,
  MAX_SCENE_FIELDS,
  OPERATION_RESULT_CHUNK_BYTES,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ZodError } from "zod";
import { saveCuesheetResultIndex } from "./cuesheet-result-index";
import {
  readSegmentFields,
  SEGMENT_FIELD_BATCH,
} from "./cuesheet-segment-fields";
import {
  arrayWindow,
  boundedJson,
  type CuesheetSegment,
  canonicalKeys,
  codePointLength,
  SEGMENT_ARRAY_ITEMS,
  SEGMENT_ENTRY_BYTES,
  SEGMENT_MAX_PARTS,
  SEGMENT_STRING_CHARS,
  type SegmentAddress,
  SegmentUnsupported,
  stringWindow,
} from "./cuesheet-segments";
import { ApiError } from "./errors";
import {
  type Audit,
  digest,
  type Identity,
  where,
} from "./operation-result-cache";
import { checkedCueHead } from "./production-integrity";
import type { WorkspaceScope } from "./workspaces";

/** Split only known independently valid collections; all remaining metadata uses
 * the original schemas and a bounded projection. Never parse a whole large item. */
export async function segmentedCuesheetResult(
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  itemCount: number,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
  onProgress?: (items: number) => Promise<void>,
) {
  const hash = createHash("sha256"),
    parts: CuesheetSegment[] = [];
  const selected = chunk
    ? Buffer.allocUnsafe(OPERATION_RESULT_CHUNK_BYTES)
    : undefined;
  let length = 0,
    selectedBytes = 0,
    metadataBytes = 2;
  const emit = async (address: SegmentAddress, bytes: Buffer) => {
    signal?.throwIfAborted();
    if (!bytes.length) return;
    if (bytes.length > 2 * 1024 * 1024) throw Error("cuesheet_segment_window");
    const start = length;
    length += bytes.length;
    if (!Number.isSafeInteger(length))
      throw new SegmentUnsupported("cuesheet_segment_size");
    hash.update(bytes);
    if (chunk && selected) {
      const from = Math.max(chunk.offset, start),
        to = Math.min(chunk.offset + OPERATION_RESULT_CHUNK_BYTES, length);
      if (to > from) {
        bytes.copy(selected, from - chunk.offset, from - start, to - start);
        selectedBytes += to - from;
      }
    }
    const previous = parts.at(-1);
    let part: CuesheetSegment = {
      ...address,
      byteLength: bytes.length,
      sha256: digest(bytes),
    };
    if (
      address.kind === "literal" &&
      previous?.kind === "literal" &&
      previous.text.length + address.text.length <= 2048
    ) {
      metadataBytes -= Buffer.byteLength(JSON.stringify(previous)) + 1;
      parts.pop();
      const text = previous.text + address.text,
        merged = Buffer.from(text);
      part = {
        kind: "literal",
        text,
        byteLength: merged.length,
        sha256: digest(merged),
      };
    }
    metadataBytes += Buffer.byteLength(JSON.stringify(part)) + 1;
    parts.push(part);
    if (parts.length > SEGMENT_MAX_PARTS || metadataBytes > SEGMENT_ENTRY_BYTES)
      throw new SegmentUnsupported("cuesheet_segment_metadata");
  };
  const literal = (text: string) =>
    emit({ kind: "literal", text }, Buffer.from(text));
  const json = (path: string[], value: unknown) =>
    emit({ kind: "json", path }, Buffer.from(canonicalJson(value)));
  const object = async (
    value: Record<string, unknown>,
    path: string[],
    overrides: Record<string, () => Promise<void>> = {},
  ) => {
    await literal("{");
    let n = 0;
    for (const key of canonicalKeys(Object.keys(value))) {
      await literal(`${n++ ? "," : ""}${JSON.stringify(key)}:`);
      if (Object.hasOwn(overrides, key)) await overrides[key]?.();
      else await json([...path, key], value[key]);
    }
    await literal("}");
  };
  const keys = async (path: string[], max: number, schemaLimit = false) => {
    const row = (
      await client.query<{ type: string; keys: (string | null)[] }>(
        `WITH node AS MATERIALIZED (SELECT result #> $5::text[] AS value FROM v2_authoring.operations WHERE ${where})
      SELECT jsonb_typeof(value) AS type,ARRAY(SELECT CASE WHEN octet_length(key)<=640 THEN key END
        FROM jsonb_object_keys(CASE WHEN jsonb_typeof(value)='object' THEN value ELSE '{}'::jsonb END) key LIMIT $6::int) AS keys FROM node`,
        [...args, path, max + 1],
      )
    ).rows[0];
    if (
      row?.type !== "object" ||
      row.keys.some(
        (key) =>
          typeof key !== "string" ||
          codePointLength(key) < 1 ||
          codePointLength(key) > 160,
      )
    )
      throw Error("cuesheet_segment_map");
    if (row.keys.length > max) {
      if (schemaLimit) throw Error("cuesheet_segment_map_limit");
      throw new SegmentUnsupported("cuesheet_segment_keys");
    }
    return canonicalKeys(row.keys as string[]);
  };
  const inputMap = async (path: string[], kind: "native" | "html") => {
    const names = await keys(
      path,
      kind === "native" ? MAX_SCENE_FIELDS : 200,
      true,
    );
    const validate = (name: string, value: unknown) => {
      if (kind === "html") htmlValueSchema.parse(value);
      else
        graphicUsageSchema.shape.data.parse({
          revision: 1,
          values: Object.fromEntries([[name, value]]),
        });
    };
    await literal("{");
    let n = 0;
    for (let offset = 0; offset < names.length; offset += SEGMENT_FIELD_BATCH) {
      signal?.throwIfAborted();
      const group = names.slice(offset, offset + SEGMENT_FIELD_BATCH);
      const fields = await readSegmentFields(
        client,
        args,
        group.map((key) => [...path, key]),
      );
      for (const [index, key] of group.entries()) {
        signal?.throwIfAborted();
        const field = [...path, key];
        const info = fields[index];
        if (!info) throw Error("cuesheet_segment_missing");
        await literal(`${n++ ? "," : ""}${JSON.stringify(key)}:`);
        if (info.inline || info.type !== "string") {
          const value = info.inline
            ? info.value
            : await boundedJson(client, args, field);
          validate(key, value);
          await json(field, value);
          continue;
        }
        validate(key, "");
        const maximum =
          kind === "native"
            ? MAX_SCENE_FIELD_TEXT_LENGTH
            : MAX_HTML_VALUE_TEXT_LENGTH;
        if (
          info.characters === null ||
          !Number.isSafeInteger(info.characters) ||
          info.characters < 0 ||
          info.characters > maximum
        )
          throw Error("cuesheet_segment_string_limit");
        await literal('"');
        for (
          let start = 0;
          start < info.characters;
          start += SEGMENT_STRING_CHARS
        ) {
          signal?.throwIfAborted();
          const count = Math.min(SEGMENT_STRING_CHARS, info.characters - start);
          const text = await stringWindow(client, args, field, start, count);
          if (codePointLength(text) !== count)
            throw Error("cuesheet_segment_string_length");
          await emit(
            { kind: "string", path: field, start, count },
            Buffer.from(JSON.stringify(text).slice(1, -1)),
          );
        }
        await literal('"');
      }
    }
    await literal("}");
  };
  const headMap = async (name: "designSourceRefs" | "fieldVersions") => {
    const path = ["cuesheet", name],
      names = await keys(path, 8192);
    let n = 0;
    await literal("{");
    for (let offset = 0; offset < names.length; offset += SEGMENT_FIELD_BATCH) {
      signal?.throwIfAborted();
      const group = names.slice(offset, offset + SEGMENT_FIELD_BATCH);
      const fields = await readSegmentFields(
        client,
        args,
        group.map((key) => [...path, key]),
      );
      for (const [index, key] of group.entries()) {
        signal?.throwIfAborted();
        const field = fields[index];
        if (!field) throw Error("cuesheet_segment_missing");
        const value = field.inline
          ? field.value
          : await boundedJson(client, args, [...path, key]);
        (name === "designSourceRefs"
          ? cueDesignSourceSchema
          : cueFieldVersionSchema
        ).parse(value);
        await literal(`${n++ ? "," : ""}${JSON.stringify(key)}:`);
        await json([...path, key], value);
      }
    }
    await literal("}");
  };
  try {
    signal?.throwIfAborted();
    const head = (
      await client.query<{
        meta: Record<string, unknown> | null;
        type: string;
        excluded_type: string | null;
        refs_type: string | null;
        versions_type: string | null;
        excluded_count: number | null;
      }>(
        `/* cuesheet_segment_head */
      WITH node AS MATERIALIZED (SELECT result->'cuesheet' AS value FROM v2_authoring.operations WHERE ${where}), projection AS MATERIALIZED (
        SELECT value, (value-ARRAY['designExcludedItemIds','designSourceRefs','fieldVersions'])
          || CASE WHEN value?'designExcludedItemIds' THEN '{"designExcludedItemIds":[]}'::jsonb ELSE '{}'::jsonb END
          || CASE WHEN value?'designSourceRefs' THEN '{"designSourceRefs":{}}'::jsonb ELSE '{}'::jsonb END
          || CASE WHEN value?'fieldVersions' THEN '{"fieldVersions":{}}'::jsonb ELSE '{}'::jsonb END AS meta FROM node)
      SELECT jsonb_typeof(value) AS type,CASE WHEN octet_length(meta::text)<=1048576 THEN meta END AS meta,
        jsonb_typeof(value->'designExcludedItemIds') AS excluded_type,jsonb_typeof(value->'designSourceRefs') AS refs_type,
        jsonb_typeof(value->'fieldVersions') AS versions_type,
        CASE WHEN jsonb_typeof(value->'designExcludedItemIds')='array' THEN jsonb_array_length(value->'designExcludedItemIds') END AS excluded_count FROM projection`,
        args,
      )
    ).rows[0];
    if (
      head?.type !== "object" ||
      (head.excluded_type !== null && head.excluded_type !== "array") ||
      (head.refs_type !== null && head.refs_type !== "object") ||
      (head.versions_type !== null && head.versions_type !== "object")
    )
      throw Error("cuesheet_head_integrity");
    if (!head.meta) throw new SegmentUnsupported("cuesheet_segment_structure");
    checkedCueHead(
      head.meta,
      scope.workspaceId,
      audit.target_id,
      audit.after_revision,
    );
    await literal(
      `{"action":${JSON.stringify(identity.action)},"key":${JSON.stringify(identity.key)},"result":{"cuesheet":`,
    );
    await object(head.meta, ["cuesheet"], {
      designSourceRefs: () => headMap("designSourceRefs"),
      fieldVersions: () => headMap("fieldVersions"),
      designExcludedItemIds: async () => {
        const path = ["cuesheet", "designExcludedItemIds"];
        await literal("[");
        for (
          let start = 0;
          start < (head.excluded_count ?? 0);
          start += SEGMENT_ARRAY_ITEMS
        ) {
          signal?.throwIfAborted();
          const count = Math.min(
            SEGMENT_ARRAY_ITEMS,
            (head.excluded_count ?? 0) - start,
          );
          const value = await arrayWindow(client, args, path, start, count);
          cuesheetHeadSchema.shape.designExcludedItemIds.unwrap().parse(value);
          if (start) await literal(",");
          await emit(
            { kind: "array", path, start, count },
            Buffer.from(canonicalJson(value).slice(1, -1)),
          );
        }
        await literal("]");
      },
    });
    await literal(',"items":[');
    const parents = new Map<string, string | null>();
    for (let ordinal = 0; ordinal < itemCount; ordinal++) {
      signal?.throwIfAborted();
      const path = ["items", String(ordinal)];
      const row = (
        await client.query<{
          meta: Record<string, unknown> | null;
          kind: string;
          map_type: string | null;
        }>(
          `/* cuesheet_segment_item */
        WITH node AS MATERIALIZED (SELECT result->'items'->$5::int AS value FROM v2_authoring.operations WHERE ${where}), classified AS MATERIALIZED (
          SELECT value,CASE WHEN value->>'kind'='html' THEN 'html' WHEN value->>'kind'='section' THEN 'section' WHEN NOT(value?'kind') THEN 'native' ELSE 'invalid' END AS kind FROM node), projection AS MATERIALIZED (
          SELECT kind,CASE WHEN kind='html' THEN jsonb_set(value,'{htmlInputs}','{}',false) WHEN kind='native' THEN jsonb_set(value,'{data,values}','{}',false) ELSE value END AS meta,
            CASE WHEN kind='html' THEN jsonb_typeof(value->'htmlInputs') WHEN kind='native' THEN jsonb_typeof(value#>'{data,values}') END AS map_type FROM classified)
        SELECT kind,map_type,CASE WHEN octet_length(meta::text)<=1048576 THEN meta END AS meta FROM projection`,
          [...args, ordinal],
        )
      ).rows[0];
      if (
        !row ||
        row.kind === "invalid" ||
        (row.kind !== "section" && row.map_type !== "object")
      )
        throw Error("cuesheet_item_integrity");
      if (!row.meta) throw new SegmentUnsupported("cuesheet_segment_structure");
      const item = cuesheetItemSchema.parse(row.meta);
      if (
        item.workspaceId !== scope.workspaceId ||
        item.cuesheetId !== audit.target_id ||
        parents.has(item.id)
      )
        throw Error("cuesheet_item_integrity");
      if (ordinal) await literal(",");
      await object(
        row.meta,
        path,
        row.kind === "html"
          ? { htmlInputs: () => inputMap([...path, "htmlInputs"], "html") }
          : row.kind === "native"
            ? {
                data: () =>
                  object(
                    row.meta?.data as Record<string, unknown>,
                    [...path, "data"],
                    {
                      values: () =>
                        inputMap([...path, "data", "values"], "native"),
                    },
                  ),
              }
            : {},
      );
      parents.set(item.id, item.parentId);
      await onProgress?.(parents.size);
    }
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
    await literal(']},"status":"committed"}');
    signal?.throwIfAborted();
    const sha256 = hash.digest("hex");
    await saveCuesheetResultIndex(
      client,
      args,
      audit,
      { sha256, byteLength: length, parts, format: "segments-v1" },
      signal,
    );
    const metadata = {
      ...identity,
      status: "committed" as const,
      sha256,
      byteLength: length,
    };
    if (!chunk)
      return {
        ...metadata,
        encoding: "canonical-json-utf8" as const,
        chunkBytes: OPERATION_RESULT_CHUNK_BYTES,
      };
    if (chunk.sha256 !== sha256)
      throw new ApiError(409, "operation_result_changed");
    if (
      chunk.offset < 0 ||
      chunk.offset >= length ||
      chunk.offset % OPERATION_RESULT_CHUNK_BYTES !== 0
    )
      throw new ApiError(400, "invalid_request");
    const end = Math.min(chunk.offset + OPERATION_RESULT_CHUNK_BYTES, length);
    if (!selected || selectedBytes !== end - chunk.offset)
      throw Error("cuesheet_segment_window");
    return {
      ...metadata,
      encoding: "base64" as const,
      offset: chunk.offset,
      nextOffset: end < length ? end : null,
      data: selected.subarray(0, selectedBytes).toString("base64"),
    };
  } catch (error) {
    if (error instanceof SegmentUnsupported) return undefined;
    if (error instanceof ZodError) throw Error("cuesheet_segment_integrity");
    throw error;
  }
}
