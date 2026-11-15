-- Metadata-only versions for mutable sources whose current validity/access gates
-- historical receipts. Any write (including same-revision repair) gets a new token.
CREATE TABLE v2_authoring.operation_read_sources (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('draft','catalog')),
  resource_id text NOT NULL,
  token uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY(workspace_id,kind,resource_id)
);
INSERT INTO v2_authoring.operation_read_sources(workspace_id,kind,resource_id)
  SELECT workspace_id,'draft',id FROM v2_authoring.drafts;
INSERT INTO v2_authoring.operation_read_sources(workspace_id,kind,resource_id)
  SELECT workspace_id,'catalog',id FROM v2_authoring.catalog_resources;
CREATE FUNCTION v2_authoring.track_operation_read_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (OLD.workspace_id,OLD.id) IS DISTINCT FROM (NEW.workspace_id,NEW.id)) THEN
    DELETE FROM v2_authoring.operation_read_sources
      WHERE workspace_id=OLD.workspace_id AND kind=TG_ARGV[0] AND resource_id=OLD.id;
  END IF;
  IF TG_OP<>'DELETE' THEN
    INSERT INTO v2_authoring.operation_read_sources(workspace_id,kind,resource_id)
      VALUES(NEW.workspace_id,TG_ARGV[0],NEW.id)
      ON CONFLICT(workspace_id,kind,resource_id) DO UPDATE SET token=gen_random_uuid();
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER draft_operation_read_source AFTER INSERT OR UPDATE OR DELETE ON v2_authoring.drafts
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.track_operation_read_source('draft');
CREATE TRIGGER catalog_operation_read_source AFTER INSERT OR UPDATE OR DELETE ON v2_authoring.catalog_resources
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.track_operation_read_source('catalog');
ALTER TABLE v2_authoring.operation_result_cache
  ADD COLUMN context_key text NOT NULL DEFAULT '' CHECK(length(context_key) IN (0,64)),
  ADD COLUMN context jsonb,
  ADD COLUMN context_sha256 text CHECK(context_sha256 ~ '^[0-9a-f]{64}$');
