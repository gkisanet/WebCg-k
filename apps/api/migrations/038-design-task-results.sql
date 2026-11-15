CREATE TABLE v2_authoring.design_task_results (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  task_id uuid NOT NULL,
  revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  kind text NOT NULL CHECK(kind IN ('submission','application','recheck')),
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,task_id,revision),
  FOREIGN KEY(workspace_id,task_id) REFERENCES v2_authoring.design_tasks(workspace_id,id)
);
CREATE TRIGGER design_task_results_immutable BEFORE UPDATE OR DELETE ON v2_authoring.design_task_results FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
