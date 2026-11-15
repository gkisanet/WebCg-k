-- Output access belongs to a project, not an operator or an execution session.
CREATE TABLE v2_authoring.program_output_links (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id) ON DELETE CASCADE,
  project_id text NOT NULL,
  profile text NOT NULL CHECK (profile IN ('hd','uhd')),
  access_key text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  revoked boolean NOT NULL DEFAULT false,
  UNIQUE(workspace_id,project_id,profile)
);
ALTER TABLE v2_authoring.playout_renderer_credentials
  ADD COLUMN program_link_id text REFERENCES v2_authoring.program_output_links(id) ON DELETE CASCADE,
  ADD COLUMN connection_id uuid,
  ADD COLUMN last_seen_at_ms bigint,
  ADD COLUMN applied_sequence bigint,
  ADD COLUMN applied_hash text;
CREATE INDEX program_output_connections ON v2_authoring.playout_renderer_credentials(program_link_id,connection_id);
