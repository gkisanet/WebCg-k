CREATE TABLE v2_authoring.programs (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);

-- Preserve legacy links without rewriting drafts or immutable publications. Until
-- a program has an explicit display name, its existing ID is its catalog title.
INSERT INTO v2_authoring.programs(workspace_id, id, title)
SELECT DISTINCT workspace_id, program_id, program_id
FROM (
  SELECT workspace_id, document FROM v2_authoring.drafts
  UNION ALL
  SELECT workspace_id, document FROM v2_authoring.publications
) documents
CROSS JOIN LATERAL jsonb_array_elements_text(
  COALESCE(document->'metadata'->'programIds', '[]'::jsonb)
) AS ids(program_id)
ON CONFLICT (workspace_id, id) DO NOTHING;

UPDATE v2_authoring.cuesheets
SET document = jsonb_set(document, '{programId}', 'null'::jsonb, true)
WHERE NOT document ? 'programId';

CREATE INDEX cuesheets_program
  ON v2_authoring.cuesheets(workspace_id, (document->>'programId'), id COLLATE "C");
