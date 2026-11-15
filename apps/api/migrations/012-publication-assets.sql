-- An immutable publication grants workspace use of its exact asset revisions.
-- Resource ownership/scope and existing publication JSON remain unchanged.
CREATE TABLE v2_authoring.publication_assets (
  workspace_id text NOT NULL,
  graphic_id text NOT NULL,
  graphic_revision bigint NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  PRIMARY KEY (workspace_id, graphic_id, graphic_revision, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, graphic_id, graphic_revision)
    REFERENCES v2_authoring.publications(workspace_id, graphic_id, revision),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE INDEX publication_assets_access
  ON v2_authoring.publication_assets(workspace_id, asset_id, asset_revision);
CREATE TRIGGER publication_assets_immutable
  BEFORE UPDATE OR DELETE ON v2_authoring.publication_assets
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
