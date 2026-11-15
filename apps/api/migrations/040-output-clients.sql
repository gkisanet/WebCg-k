-- Logical output grants. No device IP, AMCP endpoint, or automatic TAKE.
CREATE TABLE v2_authoring.output_clients (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  id text NOT NULL CHECK(length(id) BETWEEN 1 AND 160),
  owner_actor_id text NOT NULL,
  authority_revision bigint NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK(length(token_hash)=64),
  creation_hash text NOT NULL CHECK(length(creation_hash)=64),
  document jsonb NOT NULL,
  session_id text,
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,owner_actor_id) REFERENCES v2_authoring.memberships(workspace_id,actor_id),
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id),
  CHECK(document->>'id'=id),
  CHECK(document->>'workspaceId'=workspace_id),
  CHECK(document->>'ownerActorId'=owner_actor_id),
  CHECK((document#>>'{binding,sessionId}') IS NOT DISTINCT FROM session_id)
);
CREATE UNIQUE INDEX output_clients_exclusive_session ON v2_authoring.output_clients(workspace_id,session_id)
  WHERE session_id IS NOT NULL AND document->>'revoked'='false';
ALTER TABLE v2_authoring.playout_renderer_bootstraps ADD COLUMN output_client_id text,
  ADD COLUMN output_client_revision bigint, ADD COLUMN expected_renderer_generation bigint;
ALTER TABLE v2_authoring.playout_renderer_credentials ADD COLUMN output_client_id text,
  ADD COLUMN output_client_revision bigint;
ALTER TABLE v2_authoring.playout_renderer_bootstraps ADD FOREIGN KEY(workspace_id,output_client_id)
  REFERENCES v2_authoring.output_clients(workspace_id,id);
ALTER TABLE v2_authoring.playout_renderer_credentials ADD FOREIGN KEY(workspace_id,output_client_id)
  REFERENCES v2_authoring.output_clients(workspace_id,id);
ALTER TABLE v2_authoring.playout_renderer_bootstraps ADD CHECK((output_client_id IS NULL)=(output_client_revision IS NULL));
ALTER TABLE v2_authoring.playout_renderer_credentials ADD CHECK((output_client_id IS NULL)=(output_client_revision IS NULL));
