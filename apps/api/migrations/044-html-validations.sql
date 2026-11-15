CREATE TABLE v2_authoring.html_validations (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL,
  id text NOT NULL,
  source_id text NOT NULL,
  source_revision bigint NOT NULL,
  request_hash text NOT NULL,
  candidate_digest text NOT NULL,
  program_id text,
  method text NOT NULL,
  runtime_version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','passed','failed','stale')),
  attempt text NOT NULL,
  lease_until timestamptz NOT NULL,
  diagnostics jsonb NOT NULL DEFAULT '[]',
  preview bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (workspace_id, actor_id, id),
  CHECK (octet_length(preview) <= 1048576)
);
CREATE INDEX html_validations_source ON v2_authoring.html_validations(workspace_id, source_id, source_revision);
