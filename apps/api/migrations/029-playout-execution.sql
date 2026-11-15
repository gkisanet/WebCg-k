-- Rehearsal execution is independent of editable project documents.
CREATE TABLE v2_authoring.playout_sessions (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  profile text NOT NULL CHECK (profile IN ('hd','uhd')),
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,project_id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES v2_authoring.playout_preparations(workspace_id,id),
  CHECK (document#>>'{identity,workspaceId}'=workspace_id),
  CHECK (document#>>'{identity,projectId}'=project_id),
  CHECK (document#>>'{identity,sessionId}'=id),
  CHECK (document#>>'{identity,profile}'=profile),
  CHECK (document#>>'{identity,kind}'='rehearsal')
);
CREATE TABLE v2_authoring.playout_controllers (
  workspace_id text NOT NULL,
  session_id text NOT NULL,
  id text NOT NULL CHECK (length(id) BETWEEN 1 AND 160),
  actor_id text NOT NULL,
  authority_revision bigint NOT NULL CHECK (authority_revision>=0),
  last_seen_at_ms bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(workspace_id,session_id,id),
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id)
);
CREATE TABLE v2_authoring.playout_execution_commands (
  workspace_id text NOT NULL,
  session_id text NOT NULL,
  id text NOT NULL,
  sequence bigint NOT NULL CHECK(sequence BETWEEN 1 AND 9007199254740991),
  document jsonb NOT NULL,
  PRIMARY KEY(workspace_id,session_id,id),
  UNIQUE(workspace_id,session_id,sequence),
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id),
  CHECK(document->>'id'=id),
  CHECK((document->>'sequence')::bigint=sequence)
);
CREATE TABLE v2_authoring.playout_renderer_bootstraps (
  token_hash text PRIMARY KEY CHECK(length(token_hash)=64),
  workspace_id text NOT NULL,
  session_id text NOT NULL,
  issuer_actor_id text NOT NULL,
  authority_revision bigint NOT NULL CHECK(authority_revision>=0),
  controller_id text NOT NULL,
  lease_epoch bigint NOT NULL CHECK(lease_epoch BETWEEN 1 AND 9007199254740991),
  expires_at_ms bigint NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id)
);
CREATE TABLE v2_authoring.playout_renderer_credentials (
  token_hash text PRIMARY KEY CHECK(length(token_hash)=64),
  workspace_id text NOT NULL,
  session_id text NOT NULL,
  issuer_actor_id text NOT NULL,
  authority_revision bigint NOT NULL CHECK(authority_revision>=0),
  boot_id text NOT NULL,
  generation bigint NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991),
  expires_at_ms bigint NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id)
);
CREATE INDEX playout_renderer_credentials_session ON v2_authoring.playout_renderer_credentials(workspace_id,session_id);
