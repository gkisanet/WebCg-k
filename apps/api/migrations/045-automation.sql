CREATE TABLE v2_authoring.automation_recipes (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL, id text NOT NULL, revision bigint NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, actor_id, id, revision)
);
CREATE TABLE v2_authoring.automation_rounds (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL, id text NOT NULL,
  recipe_id text NOT NULL, recipe_revision bigint NOT NULL,
  cuesheet_id text NOT NULL, project_id text NOT NULL,
  active_run_id text,
  PRIMARY KEY (workspace_id, actor_id, id),
  UNIQUE (workspace_id, cuesheet_id), UNIQUE (workspace_id, project_id)
);
CREATE TABLE v2_authoring.automation_runs (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL, id text NOT NULL,
  request_hash text NOT NULL,
  document jsonb NOT NULL,
  recipe jsonb NOT NULL,
  payloads jsonb NOT NULL,
  attempt text, lease_until timestamptz,
  PRIMARY KEY (workspace_id, actor_id, id)
);
