CREATE TABLE v2_authoring.whiteboards (
 workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
 id uuid NOT NULL,
 revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
 content jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id)
);
CREATE INDEX whiteboards_updated ON v2_authoring.whiteboards(workspace_id,updated_at DESC,id);
