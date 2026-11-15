-- Preserve every r1 document and the append-only trigger while extending publication identity.
ALTER TABLE v2_authoring.graphic_bundles
  ADD COLUMN revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991);
ALTER TABLE v2_authoring.graphic_bundles DROP CONSTRAINT graphic_bundles_pkey;
ALTER TABLE v2_authoring.graphic_bundles
  ADD PRIMARY KEY (workspace_id, id, revision),
  ADD CONSTRAINT graphic_bundles_document_identity CHECK (
    document->>'id' = id AND document->>'workspaceId' = workspace_id
    AND (document->>'revision')::bigint = revision
  );
CREATE INDEX graphic_bundles_latest ON v2_authoring.graphic_bundles
  (workspace_id, id COLLATE "C", revision DESC);

CREATE TABLE v2_authoring.graphic_bundle_drafts (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  source_revision bigint NOT NULL CHECK (source_revision BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, id, source_revision)
    REFERENCES v2_authoring.graphic_bundles(workspace_id, id, revision),
  CHECK (document->>'id' = id AND document->>'workspaceId' = workspace_id),
  CHECK ((document->>'revision')::bigint = revision),
  CHECK ((document->>'sourceRevision')::bigint = source_revision)
);
