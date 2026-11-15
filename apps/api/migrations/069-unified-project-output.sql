-- Preserve both historical ledgers, but expose one controllable output per project.
ALTER TABLE v2_authoring.playout_sessions
  ADD COLUMN retired boolean NOT NULL DEFAULT false;
WITH ranked AS (
  SELECT workspace_id,id,row_number() OVER (
    PARTITION BY workspace_id,project_id
    ORDER BY COALESCE((document#>>'{renderer,lastSeenAtMs}')::bigint,0) DESC,
      (document->>'createdAtMs')::bigint DESC,id
  ) AS position
  FROM v2_authoring.playout_sessions
)
UPDATE v2_authoring.playout_sessions s SET retired=true
FROM ranked r WHERE s.workspace_id=r.workspace_id AND s.id=r.id AND r.position>1;
DROP INDEX v2_authoring.playout_session_project_mode;
CREATE UNIQUE INDEX playout_session_project_output
  ON v2_authoring.playout_sessions(workspace_id,project_id) WHERE NOT retired;
