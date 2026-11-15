-- HTML releases preserve the complete authoring document independently of its source.
CREATE TABLE v2_authoring.html_catalog_publications (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  source_revision bigint NOT NULL CHECK (source_revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id, revision),
  UNIQUE (workspace_id, id, source_revision),
  FOREIGN KEY (workspace_id, id) REFERENCES v2_authoring.catalog_resources(workspace_id, id)
);
CREATE TRIGGER html_catalog_publications_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.html_catalog_publications FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
