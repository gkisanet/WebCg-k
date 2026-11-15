CREATE TABLE v2_authoring.workspaces (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 160)
);

-- Only the trusted API/administration path can reach these tables. No client DB access.
CREATE TABLE v2_authoring.memberships (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 160),
  capabilities text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, actor_id)
);

CREATE TABLE v2_authoring.drafts (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL,
  graphic_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, graphic_id),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->>'id' = id),
  CHECK (document->>'graphicId' = graphic_id),
  CHECK ((document->>'revision')::bigint = revision)
);

CREATE TABLE v2_authoring.operations (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, actor_id, action, key)
);

CREATE TABLE v2_authoring.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  actor_id text NOT NULL,
  action text NOT NULL,
  key text NOT NULL,
  target_id text NOT NULL,
  before_revision bigint,
  after_revision bigint NOT NULL,
  -- Only property names, not text/image content or full request payloads.
  changed_sections text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, actor_id, action, key),
  FOREIGN KEY (workspace_id, actor_id, action, key)
    REFERENCES v2_authoring.operations(workspace_id, actor_id, action, key)
);
CREATE INDEX audit_target ON v2_authoring.audit(workspace_id, target_id, id);
