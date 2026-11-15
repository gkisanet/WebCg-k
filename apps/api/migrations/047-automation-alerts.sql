CREATE TABLE v2_authoring.automation_alert_heads (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL, source text NOT NULL, event_id text NOT NULL,
  latest_version bigint NOT NULL CHECK (latest_version > 0),
  cancelled_version bigint,
  PRIMARY KEY (workspace_id, actor_id, source, event_id)
);
CREATE TABLE v2_authoring.automation_alert_snapshots (
  workspace_id text NOT NULL, actor_id text NOT NULL,
  source text NOT NULL, event_id text NOT NULL,
  version bigint NOT NULL CHECK (version > 0), message_id text NOT NULL,
  request_hash text NOT NULL, document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, actor_id, source, event_id, version),
  UNIQUE (workspace_id, actor_id, source, message_id),
  FOREIGN KEY (workspace_id, actor_id, source, event_id)
    REFERENCES v2_authoring.automation_alert_heads(workspace_id, actor_id, source, event_id)
);
CREATE TABLE v2_authoring.automation_alert_runs (
  workspace_id text NOT NULL, actor_id text NOT NULL, round_id text NOT NULL,
  source text NOT NULL, event_id text NOT NULL, version bigint NOT NULL,
  run_id text NOT NULL,
  PRIMARY KEY (workspace_id, actor_id, round_id, source, event_id, version),
  FOREIGN KEY (workspace_id, actor_id, source, event_id, version)
    REFERENCES v2_authoring.automation_alert_snapshots(workspace_id, actor_id, source, event_id, version),
  FOREIGN KEY (workspace_id, actor_id, run_id)
    REFERENCES v2_authoring.automation_runs(workspace_id, actor_id, id),
  FOREIGN KEY (workspace_id, actor_id, round_id)
    REFERENCES v2_authoring.automation_rounds(workspace_id, actor_id, id)
);
