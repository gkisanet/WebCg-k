CREATE TABLE v2_authoring.ai_settings (
 workspace_id text PRIMARY KEY REFERENCES v2_authoring.workspaces(id),
 document jsonb NOT NULL,
 secrets jsonb NOT NULL DEFAULT '{}'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE v2_authoring.html_ai_executions (
 workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id), actor_id text NOT NULL,
 request_id text NOT NULL, request_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','success','error','cancelled')),
 result jsonb, usage jsonb, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 PRIMARY KEY(workspace_id,actor_id,request_id)
);
