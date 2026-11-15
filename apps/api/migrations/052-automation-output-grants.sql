CREATE TABLE v2_authoring.automation_output_grants (
 workspace_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
 preparation_grant_id text NOT NULL, session_id text NOT NULL,
 document jsonb NOT NULL, request_hash text NOT NULL,
 revoked_at timestamptz, stopped_at timestamptz, error text,
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,preparation_grant_id) REFERENCES v2_authoring.automation_grants(workspace_id,id),
 FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id)
);
CREATE TABLE v2_authoring.automation_output_jobs (
 workspace_id text NOT NULL, id text NOT NULL, grant_id text NOT NULL, run_id text NOT NULL,
 block_id text NOT NULL, purpose text NOT NULL CHECK(purpose IN ('display','cleanup')),
 operation_key text NOT NULL, preparation_key text NOT NULL,
 preparation_request jsonb, request jsonb, request_hash text,
 status text NOT NULL CHECK(status IN ('queued','working','accepted','applied','blocked','needs_attention','stopped')),
 attempt text, attempts integer NOT NULL DEFAULT 0, lease_until timestamptz,
 command_id text, accepted_at_ms bigint, error text, due_at timestamptz NOT NULL DEFAULT clock_timestamp(), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,grant_id,run_id,block_id,purpose),
 FOREIGN KEY(workspace_id,grant_id) REFERENCES v2_authoring.automation_output_grants(workspace_id,id)
);
CREATE INDEX automation_output_jobs_claim ON v2_authoring.automation_output_jobs(workspace_id,status,created_at);
CREATE TABLE v2_authoring.automation_output_occupancy (
 workspace_id text NOT NULL, session_id text NOT NULL, block_id text NOT NULL,
 grant_id text NOT NULL, run_id text NOT NULL, command_id text NOT NULL,
 status text NOT NULL CHECK(status IN ('reserved','active','ended')),
 started_at_ms bigint NOT NULL, expires_at_ms bigint NOT NULL,
 PRIMARY KEY(workspace_id,session_id,block_id),
 FOREIGN KEY(workspace_id,grant_id) REFERENCES v2_authoring.automation_output_grants(workspace_id,id),
 FOREIGN KEY(workspace_id,session_id,command_id) REFERENCES v2_authoring.playout_execution_commands(workspace_id,session_id,id)
);
