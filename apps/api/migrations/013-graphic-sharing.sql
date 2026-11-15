-- Additive only: no existing membership, asset permission or publication is widened.
CREATE TABLE v2_authoring.graphic_shares (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  graphic_id text NOT NULL,
  graphic_revision bigint NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  active boolean NOT NULL,
  allow_fork boolean NOT NULL,
  allow_reshare boolean NOT NULL,
  actor_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, graphic_id, graphic_revision),
  UNIQUE (id, workspace_id),
  CHECK (NOT allow_reshare OR allow_fork),
  FOREIGN KEY (workspace_id, graphic_id, graphic_revision)
    REFERENCES v2_authoring.publications(workspace_id, graphic_id, revision)
);

-- Trusted administration appends an explicit decision for an exact immutable asset/hash.
-- License/source display strings and ordinary authoring requests cannot grant rights.
CREATE TABLE v2_authoring.asset_external_permissions (
  workspace_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  allow_preview boolean NOT NULL,
  allow_transfer boolean NOT NULL,
  allow_reshare boolean NOT NULL,
  basis text NOT NULL CHECK (length(basis) BETWEEN 1 AND 2000),
  approved_by text NOT NULL CHECK (length(approved_by) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, asset_revision, revision),
  CHECK (NOT allow_transfer OR allow_preview),
  CHECK (NOT allow_reshare OR allow_transfer),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE TRIGGER asset_external_permissions_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.asset_external_permissions FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();

CREATE TABLE v2_authoring.graphic_share_assets (
  share_id uuid NOT NULL,
  workspace_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  asset_key uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (share_id, asset_id, asset_revision),
  UNIQUE (share_id, asset_key),
  FOREIGN KEY (share_id, workspace_id) REFERENCES v2_authoring.graphic_shares(id, workspace_id),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE TRIGGER graphic_share_assets_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.graphic_share_assets FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();

ALTER TABLE v2_authoring.drafts ADD CONSTRAINT drafts_origin_identity
  UNIQUE (workspace_id, id, graphic_id);
CREATE TABLE v2_authoring.graphic_origins (
  workspace_id text NOT NULL,
  draft_id text NOT NULL,
  graphic_id text NOT NULL,
  source_workspace_id text NOT NULL,
  source_graphic_id text NOT NULL,
  source_revision bigint NOT NULL,
  source_share_id uuid REFERENCES v2_authoring.graphic_shares(id),
  allow_reshare boolean NOT NULL,
  permission_snapshot jsonb NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, graphic_id),
  UNIQUE (workspace_id, draft_id),
  FOREIGN KEY (workspace_id, draft_id, graphic_id)
    REFERENCES v2_authoring.drafts(workspace_id, id, graphic_id),
  FOREIGN KEY (source_workspace_id, source_graphic_id, source_revision)
    REFERENCES v2_authoring.publications(workspace_id, graphic_id, revision)
);
CREATE TRIGGER graphic_origins_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.graphic_origins FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();

CREATE TABLE v2_authoring.asset_origins (
  workspace_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  source_workspace_id text NOT NULL,
  source_asset_id text NOT NULL,
  source_asset_revision bigint NOT NULL,
  allow_reshare boolean NOT NULL,
  permission_snapshot jsonb NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, asset_id, asset_revision),
  FOREIGN KEY (workspace_id, asset_id, asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision),
  FOREIGN KEY (source_workspace_id, source_asset_id, source_asset_revision)
    REFERENCES v2_authoring.assets(workspace_id, id, revision)
);
CREATE TRIGGER asset_origins_immutable BEFORE UPDATE OR DELETE
  ON v2_authoring.asset_origins FOR EACH ROW
  EXECUTE FUNCTION v2_authoring.publications_append_only();
