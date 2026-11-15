CREATE TABLE v2_authoring.communication_threads (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  target_kind text NOT NULL CHECK (target_kind IN ('graphic','grid','html')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 160),
  source text NOT NULL CHECK (source IN ('draft','publication','catalog')),
  target_revision bigint NOT NULL CHECK (target_revision BETWEEN 1 AND 9007199254740991),
  target_title text NOT NULL,
  access_scope text NOT NULL CHECK (access_scope IN ('workspace','private')),
  owner_actor_id text,
  kind text NOT NULL CHECK (kind IN ('announcement','question')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  author_id text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  status text NOT NULL CHECK (status IN ('waiting','answered','resolved')),
  effective_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id),
  CHECK ((target_kind='graphic') = (source<>'catalog')),
  CHECK (access_scope<>'private' OR owner_actor_id IS NOT NULL)
);
CREATE INDEX communication_target ON v2_authoring.communication_threads(workspace_id,target_kind,target_id,sequence DESC);
CREATE TRIGGER communication_access_immutable BEFORE UPDATE ON v2_authoring.communication_threads
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.resource_access_immutable();
CREATE TABLE v2_authoring.communication_messages (
  workspace_id text NOT NULL,
  thread_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL,
  author_role text NOT NULL CHECK (author_role IN ('manager','author')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,thread_id) REFERENCES v2_authoring.communication_threads(workspace_id,id)
);
CREATE INDEX communication_messages_thread ON v2_authoring.communication_messages(workspace_id,thread_id,id);
CREATE TRIGGER communication_messages_immutable BEFORE UPDATE OR DELETE ON v2_authoring.communication_messages
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.publications_append_only();
CREATE TABLE v2_authoring.communication_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id text NOT NULL,
  thread_id uuid NOT NULL,
  thread_revision bigint NOT NULL,
  actor_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('announcement','question','reply','status')),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,thread_id,thread_revision,actor_id),
  FOREIGN KEY(workspace_id,thread_id) REFERENCES v2_authoring.communication_threads(workspace_id,id)
);
CREATE INDEX communication_inbox ON v2_authoring.communication_notifications(workspace_id,actor_id,id DESC);
