-- Global releases are retained independently of an account or workspace lifecycle.
-- Source identifiers are attribution, not a cascading ownership relationship.
CREATE TABLE v2_authoring.global_resource_shares (
  id uuid PRIMARY KEY,
  source_workspace_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('graphic','grid','html','image','font')),
  source_id text NOT NULL,
  source_revision bigint NOT NULL CHECK(source_revision > 0),
  revision bigint NOT NULL CHECK(revision > 0),
  active boolean NOT NULL,
  allow_fork boolean NOT NULL,
  allow_reshare boolean NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  creator_label text,
  payload jsonb NOT NULL,
  attribution jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_workspace_id,kind,source_id,source_revision),
  CHECK(NOT allow_reshare OR allow_fork)
);
CREATE INDEX global_resource_shares_browse ON v2_authoring.global_resource_shares(kind,id) WHERE active;
CREATE FUNCTION v2_authoring.retain_global_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR (NEW.id,NEW.source_workspace_id,NEW.kind,NEW.source_id,NEW.source_revision,
    NEW.title,NEW.description,NEW.creator_label,NEW.payload,NEW.attribution,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.source_workspace_id,OLD.kind,OLD.source_id,OLD.source_revision,
    OLD.title,OLD.description,OLD.creator_label,OLD.payload,OLD.attribution,OLD.created_at) THEN
    RAISE EXCEPTION 'global release content is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retain_global_release BEFORE UPDATE OR DELETE ON v2_authoring.global_resource_shares
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.retain_global_release();
CREATE TABLE v2_authoring.global_resource_files (
  share_id uuid NOT NULL REFERENCES v2_authoring.global_resource_shares(id),
  asset_key uuid NOT NULL,
  source_asset_id text NOT NULL,
  source_asset_revision bigint NOT NULL,
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  document jsonb NOT NULL,
  PRIMARY KEY(share_id,asset_key),
  UNIQUE(share_id,source_asset_id,source_asset_revision)
);
CREATE INDEX global_resource_files_hash ON v2_authoring.global_resource_files(sha256);
CREATE TRIGGER global_resource_files_immutable BEFORE UPDATE OR DELETE ON v2_authoring.global_resource_files
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
CREATE TABLE v2_authoring.global_resource_origins (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  kind text NOT NULL,
  resource_id text NOT NULL,
  share_id uuid NOT NULL REFERENCES v2_authoring.global_resource_shares(id),
  share_revision bigint NOT NULL,
  allow_reshare boolean NOT NULL,
  PRIMARY KEY(workspace_id,kind,resource_id)
);
CREATE TRIGGER global_resource_origins_immutable BEFORE UPDATE OR DELETE ON v2_authoring.global_resource_origins
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
