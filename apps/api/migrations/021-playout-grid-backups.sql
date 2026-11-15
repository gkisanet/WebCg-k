-- Preserve frame-based preparation documents only when an operator explicitly converts.
CREATE TABLE v2_authoring.playout_grid_backups (
 workspace_id text NOT NULL,
 project_id text NOT NULL,
 revision bigint NOT NULL,
 document jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,project_id,revision),
 FOREIGN KEY(workspace_id,project_id) REFERENCES v2_authoring.playout_preparations(workspace_id,id)
);
