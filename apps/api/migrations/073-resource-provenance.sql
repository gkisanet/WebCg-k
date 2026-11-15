-- Attribution is a snapshot, independent of the continued existence of a user or source.
CREATE TABLE v2_authoring.resource_provenance (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  kind text NOT NULL CHECK(kind IN ('graphic','grid','html','image','bundle')),
  resource_id text NOT NULL,
  creator_id text NOT NULL,
  creator_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  source jsonb,
  PRIMARY KEY(workspace_id,kind,resource_id)
);
CREATE TRIGGER resource_provenance_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.resource_provenance FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
