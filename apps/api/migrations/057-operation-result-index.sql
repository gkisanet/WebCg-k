-- Rebuildable metadata only: large cuesheet receipts retain their authoritative
-- operation/audit, while verified part offsets avoid full rescans per wire chunk.
CREATE TABLE v2_authoring.operation_result_indexes (
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  target_id text NOT NULL,
  after_revision bigint NOT NULL CHECK(after_revision > 0),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  byte_length bigint NOT NULL CHECK(byte_length > 0 AND byte_length <= 9007199254740991),
  parts jsonb NOT NULL CHECK(jsonb_typeof(parts)='array' AND jsonb_array_length(parts) BETWEEN 2 AND 502),
  metadata_sha256 text NOT NULL CHECK(metadata_sha256 ~ '^[0-9a-f]{64}$'),
  metadata_bytes integer NOT NULL CHECK(metadata_bytes BETWEEN 1 AND 131072),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,actor_id,action,key),
  FOREIGN KEY(workspace_id,actor_id,action,key) REFERENCES v2_authoring.operations(workspace_id,actor_id,action,key) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,actor_id,action,key) REFERENCES v2_authoring.audit(workspace_id,actor_id,action,key) ON DELETE CASCADE
);
CREATE INDEX operation_result_indexes_expiry ON v2_authoring.operation_result_indexes(expires_at);
CREATE FUNCTION v2_authoring.invalidate_operation_result_index() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM v2_authoring.operation_result_indexes
    WHERE workspace_id=OLD.workspace_id AND actor_id=OLD.actor_id AND action=OLD.action AND key=OLD.key;
  RETURN NEW;
END;
$$;
CREATE TRIGGER operation_result_index_operation_update BEFORE UPDATE ON v2_authoring.operations
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_index();
CREATE TRIGGER operation_result_index_audit_update BEFORE UPDATE ON v2_authoring.audit
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_index();
