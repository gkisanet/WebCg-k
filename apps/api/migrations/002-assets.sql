-- A row is published only after immutable bytes have been validated and durably written.
-- No pending upload or arbitrary external URL appears in this catalog.
CREATE TABLE v2_authoring.assets (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision = 1),
  kind text NOT NULL CHECK (kind IN ('image', 'font')),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id, revision),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->>'id' = id),
  CHECK (document->>'kind' = kind),
  CHECK ((document->>'revision')::bigint = revision)
);
