-- Occupation is explicit workspace metadata, independent from editing permissions.
ALTER TABLE v2_authoring.memberships ADD COLUMN job_role text NOT NULL DEFAULT 'other'
  CHECK (job_role IN ('reporter','designer','other'));
CREATE TABLE v2_authoring.handoff_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL,
  cuesheet_id text NOT NULL,
  section_id text NOT NULL,
  request_revision bigint NOT NULL,
  actor_id text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,cuesheet_id,section_id,request_revision,actor_id),
  FOREIGN KEY(workspace_id,cuesheet_id) REFERENCES v2_authoring.cuesheets(workspace_id,id)
);
CREATE INDEX handoff_inbox ON v2_authoring.handoff_notifications(workspace_id,actor_id,id DESC);
