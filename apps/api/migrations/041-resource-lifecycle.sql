-- Soft deletion is separate from immutable publications and asset bytes.
-- The logical resource and its fixed revisions remain available to existing output.
CREATE TABLE v2_authoring.resource_lifecycle (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  kind text NOT NULL CHECK (kind IN ('graphic','image','font','grid','html','bundle','cuesheet','program','project')),
  resource_id text NOT NULL CHECK (length(resource_id) BETWEEN 1 AND 160),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  archived_at timestamptz,
  purged_at timestamptz,
  actor_id text NOT NULL,
  PRIMARY KEY (workspace_id, kind, resource_id),
  CHECK (purged_at IS NULL OR archived_at IS NOT NULL)
);
CREATE INDEX resource_lifecycle_trash ON v2_authoring.resource_lifecycle
  (workspace_id,kind,resource_id COLLATE "C") WHERE archived_at IS NOT NULL;

-- Existing graphic archives join the same restore/retention policy.
INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id)
SELECT workspace_id,'graphic',id,1,now(),COALESCE(owner_actor_id,'legacy.archive')
FROM v2_authoring.drafts WHERE archived;

-- Reserve deleted IDs and prevent writes through older endpoints from reviving them.
CREATE FUNCTION v2_authoring.guard_inactive_resource() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE resource_kind text;
BEGIN
  IF TG_ARGV[0]='row-kind' THEN resource_kind := NEW.kind;
  ELSE resource_kind := TG_ARGV[0]; END IF;
  IF EXISTS (SELECT 1 FROM v2_authoring.resource_lifecycle
    WHERE workspace_id=NEW.workspace_id AND kind=resource_kind AND resource_id=NEW.id
      AND (archived_at IS NOT NULL OR purged_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Resource is inactive' USING ERRCODE='23514', CONSTRAINT='resource_inactive';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.drafts FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('graphic');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.assets FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('row-kind');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.catalog_resources FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('row-kind');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.graphic_bundles FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('bundle');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.cuesheets FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('cuesheet');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.programs FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('program');
CREATE TRIGGER lifecycle_guard BEFORE INSERT OR UPDATE ON v2_authoring.playout_preparations FOR EACH ROW EXECUTE FUNCTION v2_authoring.guard_inactive_resource('project');
