CREATE TABLE v2_authoring.cuesheet_ai_executions (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  feature text NOT NULL CHECK (feature IN ('proofread', 'cuesheet')),
  model_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'success', 'error', 'cancelled')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  usage jsonb,
  result jsonb,
  PRIMARY KEY (workspace_id, actor_id, request_id)
);
CREATE INDEX cuesheet_ai_executions_recent ON v2_authoring.cuesheet_ai_executions(workspace_id, actor_id, started_at DESC);
