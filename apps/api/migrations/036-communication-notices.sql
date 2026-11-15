CREATE TABLE v2_authoring.communication_notices (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  program_id text,
  program_title text,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  author_id text NOT NULL,
  author_label text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,program_id) REFERENCES v2_authoring.programs(workspace_id,id),
  CHECK ((program_id IS NULL) = (program_title IS NULL))
);
CREATE INDEX communication_notice_board ON v2_authoring.communication_notices(workspace_id,sequence DESC);
CREATE TABLE v2_authoring.communication_notice_notifications (
  workspace_id text NOT NULL,
  notice_id uuid NOT NULL,
  actor_id text NOT NULL,
  read_at timestamptz,
  PRIMARY KEY (workspace_id,notice_id,actor_id),
  FOREIGN KEY (workspace_id,notice_id) REFERENCES v2_authoring.communication_notices(workspace_id,id)
);
CREATE INDEX communication_notice_inbox ON v2_authoring.communication_notice_notifications(workspace_id,actor_id);
