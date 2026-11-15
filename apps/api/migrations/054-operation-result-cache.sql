-- Rebuildable, bounded transfer cache. The operation and audit remain authoritative.
CREATE TABLE v2_authoring.operation_result_cache (
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  target_id text NOT NULL,
  after_revision bigint NOT NULL CHECK(after_revision > 0),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  byte_length bigint NOT NULL CHECK(byte_length BETWEEN 1 AND 134217728),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,actor_id,action,key),
  FOREIGN KEY(workspace_id,actor_id,action,key)
    REFERENCES v2_authoring.operations(workspace_id,actor_id,action,key) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,actor_id,action,key)
    REFERENCES v2_authoring.audit(workspace_id,actor_id,action,key) ON DELETE CASCADE
);
CREATE INDEX operation_result_cache_expiry ON v2_authoring.operation_result_cache(expires_at);
CREATE TABLE v2_authoring.operation_result_chunks (
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 31),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 4194304),
  data bytea NOT NULL CHECK(octet_length(data)=byte_length),
  PRIMARY KEY(workspace_id,actor_id,action,key,ordinal),
  FOREIGN KEY(workspace_id,actor_id,action,key)
    REFERENCES v2_authoring.operation_result_cache(workspace_id,actor_id,action,key) ON DELETE CASCADE
);
CREATE FUNCTION v2_authoring.invalidate_operation_result_cache() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM v2_authoring.operation_result_cache
    WHERE workspace_id=OLD.workspace_id AND actor_id=OLD.actor_id AND action=OLD.action AND key=OLD.key;
  RETURN NEW;
END;
$$;
-- Even out-of-band repairs must never leave a previously verified result reusable.
CREATE TRIGGER operation_result_cache_operation_update BEFORE UPDATE ON v2_authoring.operations
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_cache();
CREATE TRIGGER operation_result_cache_audit_update BEFORE UPDATE ON v2_authoring.audit
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_cache();
