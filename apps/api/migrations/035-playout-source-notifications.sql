-- Deliveries are persisted with a successful source save. Reading is not application.
CREATE TABLE v2_authoring.playout_source_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  cuesheet_id text NOT NULL,
  cuesheet_revision bigint NOT NULL CHECK(cuesheet_revision BETWEEN 1 AND 9007199254740991),
  actor_id text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,project_id,cuesheet_revision,actor_id),
  FOREIGN KEY(workspace_id,project_id) REFERENCES v2_authoring.playout_preparations(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,cuesheet_id) REFERENCES v2_authoring.cuesheets(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX playout_source_inbox ON v2_authoring.playout_source_notifications(workspace_id,actor_id,id DESC);
