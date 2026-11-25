-- Project-scoped standby/working state for HTML control cards.
-- Independent of playout_preparations.revision so live/standby adjustments
-- never cause timeline revision conflicts.
CREATE TABLE v2_authoring.playout_html_card_states (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  block_id text NOT NULL CHECK (length(block_id) BETWEEN 1 AND 160),
  state jsonb NOT NULL,
  updated_by text NOT NULL,
  updated_at_ms bigint NOT NULL,
  PRIMARY KEY (workspace_id, project_id, block_id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES v2_authoring.playout_preparations(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX playout_html_card_states_project
  ON v2_authoring.playout_html_card_states (workspace_id, project_id);
