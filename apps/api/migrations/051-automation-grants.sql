CREATE TABLE v2_authoring.automation_grants (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id), id text NOT NULL,
  actor_id text NOT NULL, round_id text NOT NULL, document jsonb NOT NULL,
  request_hash text NOT NULL, revoked_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,actor_id,round_id) REFERENCES v2_authoring.automation_rounds(workspace_id,actor_id,id)
);
CREATE UNIQUE INDEX automation_grant_round ON v2_authoring.automation_grants(workspace_id,actor_id,round_id) WHERE revoked_at IS NULL;
CREATE TABLE v2_authoring.automation_jobs (
  workspace_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  grant_id text NOT NULL, run_id text NOT NULL,
  source text NOT NULL, event_id text NOT NULL, version bigint NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('prepare','withdraw')),
  request jsonb NOT NULL, request_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','working','prepared','withdrawn','superseded','needs_attention','ignored')),
  due_at timestamptz NOT NULL, attempt text, attempts integer NOT NULL DEFAULT 0,
  lease_until timestamptz, error text, replan boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,actor_id,run_id),
  UNIQUE (workspace_id,grant_id,source,event_id,version,purpose),
  FOREIGN KEY (workspace_id,grant_id) REFERENCES v2_authoring.automation_grants(workspace_id,id),
  FOREIGN KEY (workspace_id,actor_id,source,event_id,version) REFERENCES v2_authoring.automation_alert_snapshots(workspace_id,actor_id,source,event_id,version)
);
CREATE INDEX automation_job_claim ON v2_authoring.automation_jobs(workspace_id,status,due_at);
