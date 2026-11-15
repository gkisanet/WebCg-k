CREATE TABLE v2_authoring.design_tasks (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  cuesheet_id text NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,cuesheet_id) REFERENCES v2_authoring.cuesheets(workspace_id,id)
);
CREATE INDEX design_task_board ON v2_authoring.design_tasks(workspace_id,sequence DESC);
CREATE TABLE v2_authoring.design_task_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL,
  task_id uuid NOT NULL,
  author_id text NOT NULL,
  author_label text NOT NULL,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
  system boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,task_id) REFERENCES v2_authoring.design_tasks(workspace_id,id)
);
CREATE INDEX design_task_messages_page ON v2_authoring.design_task_messages(workspace_id,task_id,id);
CREATE TRIGGER design_task_messages_immutable BEFORE UPDATE OR DELETE ON v2_authoring.design_task_messages FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
CREATE TABLE v2_authoring.design_task_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL,
  task_id uuid NOT NULL,
  revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  actor_id text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,task_id,revision,actor_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES v2_authoring.design_tasks(workspace_id,id)
);
CREATE INDEX design_task_notifications_actor ON v2_authoring.design_task_notifications(workspace_id,actor_id,id DESC);
