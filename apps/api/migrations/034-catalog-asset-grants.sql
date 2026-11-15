-- Exact output-file grants belong to immutable publications/snapshots.
-- No original file, personal authoring source or external sharing right is granted.
CREATE TABLE v2_authoring.html_publication_assets (
  workspace_id text NOT NULL,
  publication_id text NOT NULL,
  publication_revision bigint NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (workspace_id, publication_id, publication_revision, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, publication_id, publication_revision)
    REFERENCES v2_authoring.html_catalog_publications(workspace_id, id, revision),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE INDEX html_publication_assets_access
  ON v2_authoring.html_publication_assets(workspace_id, asset_id, asset_revision);
CREATE TRIGGER html_publication_assets_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.html_publication_assets FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();

CREATE TABLE v2_authoring.catalog_snapshot_assets (
  workspace_id text NOT NULL,
  snapshot_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (workspace_id, snapshot_id, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, snapshot_id)
    REFERENCES v2_authoring.catalog_resources(workspace_id, id),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE INDEX catalog_snapshot_assets_access
  ON v2_authoring.catalog_snapshot_assets(workspace_id, asset_id, asset_revision);
CREATE TRIGGER catalog_snapshot_assets_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.catalog_snapshot_assets FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
