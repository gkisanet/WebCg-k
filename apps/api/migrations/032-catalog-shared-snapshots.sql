-- Workspace library copies never change when their private authoring source changes.
ALTER TABLE v2_authoring.catalog_resources
  ADD COLUMN shared_source_id text,
  ADD COLUMN shared_source_revision bigint,
  ADD CONSTRAINT catalog_shared_source FOREIGN KEY (workspace_id, shared_source_id)
    REFERENCES v2_authoring.catalog_resources(workspace_id, id),
  ADD CONSTRAINT catalog_shared_shape CHECK (
    (shared_source_id IS NULL AND shared_source_revision IS NULL) OR
    (shared_source_id IS NOT NULL AND shared_source_revision IS NOT NULL AND shared_source_revision BETWEEN 1 AND 9007199254740991
      AND access_scope = 'workspace' AND revision = 1 AND shared_source_id <> id)
  ),
  ADD CONSTRAINT catalog_shared_version UNIQUE (workspace_id, shared_source_id, shared_source_revision);
CREATE TRIGGER catalog_shared_snapshot_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.catalog_resources FOR EACH ROW
  WHEN (OLD.shared_source_id IS NOT NULL)
  EXECUTE FUNCTION v2_authoring.publications_append_only();
