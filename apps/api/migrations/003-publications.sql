-- Immutable published graphics. A draft keeps changing in place; a publication never does.
-- Only the trusted API/administration path can reach this table. No client DB access.
CREATE TABLE v2_authoring.publications (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  graphic_id text NOT NULL CHECK (length(graphic_id) BETWEEN 1 AND 160),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  source_draft_id text NOT NULL,
  source_draft_revision bigint NOT NULL
    CHECK (source_draft_revision BETWEEN 1 AND 9007199254740991),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 160),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, graphic_id, revision),
  -- The source draft must stay resolvable; drafts are archived, never deleted.
  FOREIGN KEY (workspace_id, source_draft_id)
    REFERENCES v2_authoring.drafts(workspace_id, id),
  CHECK (document->>'workspaceId' = workspace_id),
  CHECK (document->'definition'->>'id' = graphic_id),
  CHECK ((document->'definition'->>'revision')::bigint = revision),
  CHECK (document->'sourceDraft'->>'id' = source_draft_id),
  CHECK ((document->'sourceDraft'->>'revision')::bigint = source_draft_revision)
);

-- Library listing reads the newest revision per graphic.
CREATE INDEX publications_latest
  ON v2_authoring.publications(workspace_id, graphic_id, revision DESC);

-- A released graphic is the reference other work binds to, so refuse in-place edits at
-- the storage layer rather than trusting every future call site to append instead.
CREATE FUNCTION v2_authoring.publications_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $append_only$
BEGIN
  RAISE EXCEPTION 'v2_authoring.publications is append-only';
END;
$append_only$;
CREATE TRIGGER publications_immutable
  BEFORE UPDATE OR DELETE ON v2_authoring.publications
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
