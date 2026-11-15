-- Immutable server-prepared output candidates. A stored candidate is neither
-- browser readiness nor an execution lease, command, or observed on-air state.
CREATE TABLE v2_authoring.playout_output_preparations (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES v2_authoring.playout_preparations(workspace_id, id),
  CHECK (document->>'id' = id),
  CHECK (document#>>'{candidate,workspaceId}' = workspace_id),
  CHECK (document#>>'{candidate,project,id}' = project_id)
);
CREATE INDEX playout_output_preparations_project
  ON v2_authoring.playout_output_preparations(workspace_id, project_id, created_at);
