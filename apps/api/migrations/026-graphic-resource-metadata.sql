-- Original resource notes follow draft access. Publishing or copying an output
-- never widens access to a private author's notes or modifies immutable output.
CREATE TABLE v2_authoring.graphic_resource_metadata (
  workspace_id text NOT NULL,
  draft_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, draft_id),
  FOREIGN KEY (workspace_id, draft_id) REFERENCES v2_authoring.drafts(workspace_id, id)
);
