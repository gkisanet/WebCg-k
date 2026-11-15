-- Kept separate from replace-all cue item writes; only the trusted API updates this record.
CREATE TABLE v2_authoring.cuesheet_workflows (
  workspace_id text NOT NULL,
  cuesheet_id text NOT NULL,
  section_id text NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, cuesheet_id, section_id),
  FOREIGN KEY (workspace_id, cuesheet_id) REFERENCES v2_authoring.cuesheets(workspace_id,id)
);
