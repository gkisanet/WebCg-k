CREATE TABLE v2_authoring.operation_result_preparations (
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  id uuid NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  status text NOT NULL CHECK(status IN ('queued','working','ready','failed','cancelled','stale','expired')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  validated_items integer NOT NULL DEFAULT 0 CHECK(validated_items BETWEEN 0 AND 500),
  attempt uuid,
  lease_until timestamptz,
  deadline timestamptz,
  manifest jsonb CHECK(manifest IS NULL OR octet_length(manifest::text)<=4096),
  error text CHECK(error IS NULL OR error IN ('integrity','unsupported_size','forbidden','source_missing','timeout','unavailable','attempts_exhausted')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
  PRIMARY KEY(workspace_id,actor_id,id),
  FOREIGN KEY(workspace_id,actor_id,action,key) REFERENCES v2_authoring.operations(workspace_id,actor_id,action,key) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,actor_id,action,key) REFERENCES v2_authoring.audit(workspace_id,actor_id,action,key) ON DELETE CASCADE
);
CREATE UNIQUE INDEX operation_result_preparations_active ON v2_authoring.operation_result_preparations(workspace_id,actor_id,action,key) WHERE status IN ('queued','working');
CREATE INDEX operation_result_preparations_queue ON v2_authoring.operation_result_preparations(status,created_at);
CREATE FUNCTION v2_authoring.invalidate_operation_result_preparation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE v2_authoring.operation_result_preparations SET status='stale',attempt=NULL,lease_until=NULL,manifest=NULL
    WHERE workspace_id=OLD.workspace_id AND actor_id=OLD.actor_id AND action=OLD.action AND key=OLD.key
      AND status IN ('queued','working','ready');
  RETURN NEW;
END;
$$;
CREATE TRIGGER operation_result_preparation_operation_update BEFORE UPDATE ON v2_authoring.operations
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_preparation();
CREATE TRIGGER operation_result_preparation_audit_update BEFORE UPDATE ON v2_authoring.audit
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_operation_result_preparation();
