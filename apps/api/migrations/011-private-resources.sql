-- Existing resources retain their workspace audience. Never infer a legacy owner.
ALTER TABLE v2_authoring.drafts
  ADD COLUMN access_scope text NOT NULL DEFAULT 'workspace'
    CHECK (access_scope IN ('workspace', 'private')),
  ADD COLUMN owner_actor_id text
    CHECK (length(owner_actor_id) BETWEEN 1 AND 160),
  ADD CONSTRAINT drafts_private_owner CHECK (access_scope <> 'private' OR owner_actor_id IS NOT NULL);

ALTER TABLE v2_authoring.assets
  ADD COLUMN access_scope text NOT NULL DEFAULT 'workspace'
    CHECK (access_scope IN ('workspace', 'private')),
  ADD COLUMN owner_actor_id text
    CHECK (length(owner_actor_id) BETWEEN 1 AND 160),
  ADD CONSTRAINT assets_private_owner CHECK (access_scope <> 'private' OR owner_actor_id IS NOT NULL);

CREATE INDEX drafts_access_list ON v2_authoring.drafts
  (workspace_id, access_scope, owner_actor_id, id COLLATE "C") WHERE NOT archived;
CREATE INDEX assets_access_list ON v2_authoring.assets
  (workspace_id, access_scope, owner_actor_id, id COLLATE "C");

-- PA-1 has no audience/owner transfer command. Content writes cannot change access.
CREATE FUNCTION v2_authoring.resource_access_immutable() RETURNS trigger
  LANGUAGE plpgsql AS $access$
BEGIN
  IF NEW.access_scope IS DISTINCT FROM OLD.access_scope
    OR NEW.owner_actor_id IS DISTINCT FROM OLD.owner_actor_id THEN
    RAISE EXCEPTION 'resource access is immutable';
  END IF;
  RETURN NEW;
END;
$access$;
CREATE TRIGGER drafts_access_immutable BEFORE UPDATE ON v2_authoring.drafts
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.resource_access_immutable();
CREATE TRIGGER assets_access_immutable BEFORE UPDATE ON v2_authoring.assets
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.resource_access_immutable();
