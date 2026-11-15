CREATE TABLE v2_authoring.automation_approvals (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL,
  actor_id text NOT NULL,
  run_id text NOT NULL,
  session_id text NOT NULL,
  document jsonb NOT NULL,
  request_hash text NOT NULL,
  expires_at_ms bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','working','accepted','rejected')),
  revoked_at timestamptz,
  attempt text,
  attempts integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  command_id text,
  error text,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,actor_id,run_id) REFERENCES v2_authoring.automation_runs(workspace_id,actor_id,id),
  FOREIGN KEY (workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id),
  FOREIGN KEY (workspace_id,session_id,command_id) REFERENCES v2_authoring.playout_execution_commands(workspace_id,session_id,id),
  UNIQUE (workspace_id,session_id,command_id)
);
CREATE INDEX automation_approval_queue ON v2_authoring.automation_approvals(workspace_id,status,expires_at_ms)
  WHERE command_id IS NULL AND revoked_at IS NULL;
