-- Separate download authority; no authoring, controller or renderer permission.
CREATE TABLE v2_authoring.output_sync_grants (
  workspace_id text NOT NULL,
  client_id text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  client_revision bigint NOT NULL CHECK (client_revision > 0),
  expires_at_ms bigint NOT NULL,
  scope jsonb NOT NULL,
  PRIMARY KEY (workspace_id, client_id),
  FOREIGN KEY (workspace_id, client_id) REFERENCES v2_authoring.output_clients(workspace_id,id),
  CHECK (scope->>'workspaceId'=workspace_id),
  CHECK (scope->>'clientId'=client_id),
  CHECK ((scope->>'bindingRevision')::bigint=client_revision)
);
CREATE TABLE v2_authoring.output_sync_bundles (
  workspace_id text NOT NULL,
  client_id text NOT NULL,
  bundle_id text NOT NULL CHECK (bundle_id ~ '^[0-9a-f]{64}$'),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, client_id, bundle_id),
  FOREIGN KEY (workspace_id, client_id) REFERENCES v2_authoring.output_clients(workspace_id,id),
  CHECK (document->>'bundleId'=bundle_id),
  CHECK (document#>>'{scope,workspaceId}'=workspace_id),
  CHECK (document#>>'{scope,clientId}'=client_id)
);
-- Retain exact asset records; existing lifecycle purge preserves FK-referenced rows.
CREATE TABLE v2_authoring.output_sync_bundle_assets (
  workspace_id text NOT NULL,
  client_id text NOT NULL,
  bundle_id text NOT NULL,
  asset_id text NOT NULL,
  asset_revision bigint NOT NULL,
  PRIMARY KEY (workspace_id,client_id,bundle_id,asset_id,asset_revision),
  FOREIGN KEY (workspace_id,client_id,bundle_id)
    REFERENCES v2_authoring.output_sync_bundles(workspace_id,client_id,bundle_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,asset_id,asset_revision)
    REFERENCES v2_authoring.assets(workspace_id,id,revision)
);
