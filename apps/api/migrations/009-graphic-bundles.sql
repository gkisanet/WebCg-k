-- Explicit publication creates a frozen recipe. Cuesheet insertions copy its items.
CREATE TABLE v2_authoring.graphic_bundles (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX graphic_bundles_program ON v2_authoring.graphic_bundles
  (workspace_id, (document->>'programId'), id COLLATE "C");
CREATE TRIGGER graphic_bundles_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.graphic_bundles FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
