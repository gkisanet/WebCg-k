-- New descriptors address bounded raw-string/array windows and JSON fields.
-- The logical DB metadata budget remains 8 MiB; only per-entry shape expands.
ALTER TABLE v2_authoring.operation_result_indexes
  ADD COLUMN format text NOT NULL DEFAULT 'items-v1' CHECK(format IN ('items-v1','segments-v1')),
  DROP CONSTRAINT operation_result_indexes_parts_check,
  DROP CONSTRAINT operation_result_indexes_metadata_bytes_check,
  ADD CHECK(jsonb_typeof(parts)='array' AND jsonb_array_length(parts) BETWEEN 2 AND 16384),
  ADD CHECK(metadata_bytes BETWEEN 1 AND 2097152);
