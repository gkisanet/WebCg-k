-- Preparation documents only. No live session or inferred on-air state.
CREATE TABLE v2_authoring.playout_preparations (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->>'id' = id),
  CHECK ((document->>'revision')::bigint = revision),
  CHECK (document->>'status' = 'preparing')
);
CREATE INDEX playout_preparation_source ON v2_authoring.playout_preparations
  (workspace_id, (document#>>'{source,cuesheetId}'));
