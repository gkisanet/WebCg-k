-- Project presence includes viewers and does not grant execution authority.
CREATE TABLE v2_authoring.playout_presence (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  controller_id text NOT NULL CHECK (length(controller_id) BETWEEN 1 AND 160),
  actor_id text NOT NULL,
  last_seen_at_ms bigint NOT NULL,
  PRIMARY KEY (workspace_id,project_id,controller_id),
  FOREIGN KEY (workspace_id,project_id)
    REFERENCES v2_authoring.playout_preparations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX playout_presence_fresh ON v2_authoring.playout_presence
  (workspace_id,project_id,last_seen_at_ms);
