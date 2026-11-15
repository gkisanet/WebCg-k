-- Named program designs have editable drafts and immutable releases. Their default
-- is a fixed release; publishing never changes a program's chosen default.
CREATE TABLE v2_authoring.program_designs (
  workspace_id text NOT NULL,
  program_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  mappings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mappings) = 'array'),
  published_revision bigint CHECK (published_revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (workspace_id, program_id, id),
  FOREIGN KEY (workspace_id, program_id) REFERENCES v2_authoring.programs(workspace_id, id)
);
CREATE TABLE v2_authoring.program_design_releases (
  workspace_id text NOT NULL,
  program_id text NOT NULL,
  design_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, program_id, design_id, revision),
  FOREIGN KEY (workspace_id, program_id, design_id)
    REFERENCES v2_authoring.program_designs(workspace_id, program_id, id),
  CHECK (document->>'id' = design_id),
  CHECK (document->>'programId' = program_id),
  CHECK ((document->>'revision')::bigint = revision)
);
CREATE TRIGGER program_design_releases_immutable
  BEFORE UPDATE OR DELETE ON v2_authoring.program_design_releases
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
ALTER TABLE v2_authoring.program_designs ADD FOREIGN KEY
  (workspace_id, program_id, id, published_revision)
  REFERENCES v2_authoring.program_design_releases(workspace_id, program_id, design_id, revision);
ALTER TABLE v2_authoring.programs
  ADD COLUMN default_design_id text,
  ADD COLUMN default_design_revision bigint,
  ADD CONSTRAINT program_default_design_complete CHECK
    ((default_design_id IS NULL) = (default_design_revision IS NULL)),
  ADD FOREIGN KEY (workspace_id, id, default_design_id, default_design_revision)
    REFERENCES v2_authoring.program_design_releases(workspace_id, program_id, design_id, revision);
