-- Cuesheets and their items. Only the trusted API path can reach these tables.
CREATE TABLE v2_authoring.cuesheets (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->>'id' = id),
  CHECK ((document->>'revision')::bigint = revision)
);

-- One row per cuesheet item. The usage contract carries no ordering, so position is
-- stored here. Items are replaced as a whole set, never partially.
CREATE TABLE v2_authoring.cuesheet_items (
  workspace_id text NOT NULL,
  cuesheet_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 100000),
  parent_id text,
  graphic_id text NOT NULL,
  graphic_revision bigint NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, cuesheet_id, id),
  FOREIGN KEY (workspace_id, cuesheet_id)
    REFERENCES v2_authoring.cuesheets(workspace_id, id) ON DELETE CASCADE,
  -- An item pins one published revision. A later release cannot silently replace it,
  -- and an unpublished graphic cannot be referenced at all.
  FOREIGN KEY (workspace_id, graphic_id, graphic_revision)
    REFERENCES v2_authoring.publications(workspace_id, graphic_id, revision),
  FOREIGN KEY (workspace_id, cuesheet_id, parent_id)
    REFERENCES v2_authoring.cuesheet_items(workspace_id, cuesheet_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->>'cuesheetId' = cuesheet_id),
  CHECK (document->>'id' = id),
  CHECK (document->'instance'->'definitionRef'->>'id' = graphic_id),
  CHECK ((document->'instance'->'definitionRef'->>'revision')::bigint = graphic_revision),
  CHECK (
    (parent_id IS NULL AND document->>'parentId' IS NULL)
    OR document->>'parentId' = parent_id
  )
);

CREATE UNIQUE INDEX cuesheet_items_order
  ON v2_authoring.cuesheet_items(workspace_id, cuesheet_id, position);
-- Reverse lookup: which cuesheet items depend on a published revision.
CREATE INDEX cuesheet_items_publication
  ON v2_authoring.cuesheet_items(workspace_id, graphic_id, graphic_revision);
