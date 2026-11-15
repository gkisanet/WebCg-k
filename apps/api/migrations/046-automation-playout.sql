CREATE TABLE v2_authoring.automation_playout_operations (
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  run_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  project_id text NOT NULL,
  request_hash text NOT NULL,
  session_id text,
  preparation_id text,
  command_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, actor_id, action, key),
  FOREIGN KEY (workspace_id, actor_id, run_id) REFERENCES v2_authoring.automation_runs(workspace_id, actor_id, id),
  FOREIGN KEY (workspace_id, actor_id, action, key) REFERENCES v2_authoring.operations(workspace_id, actor_id, action, key)
);
CREATE INDEX automation_playout_run ON v2_authoring.automation_playout_operations(workspace_id,actor_id,run_id,key,action);
