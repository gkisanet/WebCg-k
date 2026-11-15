-- Separate authoring records: never insert grid lines or HTML into immutable Scene publications.
CREATE TABLE v2_authoring.catalog_resources (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  kind text NOT NULL CHECK (kind IN ('grid', 'html')),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  access_scope text NOT NULL CHECK (access_scope IN ('workspace', 'private')),
  owner_actor_id text NOT NULL CHECK (length(owner_actor_id) BETWEEN 1 AND 160),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CHECK (document->>'kind' = kind)
);
CREATE INDEX catalog_resources_list ON v2_authoring.catalog_resources(workspace_id, kind, id COLLATE "C");
CREATE TRIGGER catalog_resource_access_immutable BEFORE UPDATE ON v2_authoring.catalog_resources
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.resource_access_immutable();
