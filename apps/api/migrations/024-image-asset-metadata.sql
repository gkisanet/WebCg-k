-- Binary revision/descriptor and original bytes stay immutable. Editorial metadata
-- has its own CAS revision; an explicit workspace grant is append-only.
CREATE TABLE v2_authoring.image_asset_metadata (
  workspace_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL DEFAULT 1 CHECK (asset_revision = 1),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  program_id text,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision),
  FOREIGN KEY (workspace_id, program_id) REFERENCES v2_authoring.programs(workspace_id, id)
);
INSERT INTO v2_authoring.image_asset_metadata(workspace_id, asset_id, asset_revision, title)
  SELECT workspace_id, id, revision, left(document->>'name', 120)
  FROM v2_authoring.assets WHERE kind = 'image';

CREATE TABLE v2_authoring.image_asset_workspace_grants (
  workspace_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL DEFAULT 1 CHECK (asset_revision = 1),
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE TRIGGER image_asset_workspace_grants_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.image_asset_workspace_grants FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
