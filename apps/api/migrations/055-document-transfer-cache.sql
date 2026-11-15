-- Rebuildable validated exports; original resources remain authoritative.
CREATE TABLE v2_authoring.document_transfer_cache (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  kind text NOT NULL CHECK(kind IN ('playout-project','native-publication')),
  resource_id text NOT NULL,
  revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  byte_length bigint NOT NULL CHECK(byte_length BETWEEN 1 AND 134217728),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,kind,resource_id,revision)
);
CREATE INDEX document_transfer_cache_expiry ON v2_authoring.document_transfer_cache(expires_at);
CREATE TABLE v2_authoring.document_transfer_chunks (
  workspace_id text NOT NULL, kind text NOT NULL, resource_id text NOT NULL, revision bigint NOT NULL,
  ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 31),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 4194304),
  data bytea NOT NULL CHECK(octet_length(data)=byte_length),
  PRIMARY KEY(workspace_id,kind,resource_id,revision,ordinal),
  FOREIGN KEY(workspace_id,kind,resource_id,revision)
    REFERENCES v2_authoring.document_transfer_cache ON DELETE CASCADE
);
CREATE FUNCTION v2_authoring.invalidate_document_transfer_cache() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM v2_authoring.document_transfer_cache
    WHERE workspace_id=OLD.workspace_id AND kind=TG_ARGV[0]
      AND resource_id=to_jsonb(OLD)->>TG_ARGV[1];
  RETURN NULL;
END;
$$;
CREATE TRIGGER document_transfer_project_change AFTER UPDATE OR DELETE ON v2_authoring.playout_preparations
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_document_transfer_cache('playout-project','id');
CREATE TRIGGER document_transfer_publication_change AFTER UPDATE OR DELETE ON v2_authoring.publications
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.invalidate_document_transfer_cache('native-publication','graphic_id');
