-- Existing workspaces retain their trusted provisioning and grants; no inferred owner.
ALTER TABLE v2_authoring.workspaces ADD COLUMN name text CHECK(length(name) BETWEEN 1 AND 80);
ALTER TABLE v2_authoring.workspaces ADD COLUMN outlet text CHECK(length(outlet) BETWEEN 1 AND 80);
ALTER TABLE v2_authoring.workspaces ADD COLUMN owner_actor_id text;
ALTER TABLE v2_authoring.memberships DROP CONSTRAINT memberships_job_role_check;
ALTER TABLE v2_authoring.memberships ADD CONSTRAINT memberships_job_role_check
 CHECK(job_role IN ('reporter','producer','designer','operator','engineer','other'));
ALTER TABLE v2_authoring.memberships ADD COLUMN job_revision integer NOT NULL DEFAULT 0 CHECK(job_revision >= 0);
CREATE TABLE v2_authoring.onboarding_operations (
 actor_id text NOT NULL, key text NOT NULL, action text NOT NULL, request_hash text NOT NULL,
 workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id), result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,key)
);
CREATE TABLE v2_authoring.workspace_invitations (
 id uuid PRIMARY KEY, workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
 code_hash text NOT NULL UNIQUE, access text NOT NULL CHECK(access IN ('viewer','contributor')),
 created_by text NOT NULL, expires_at timestamptz NOT NULL DEFAULT(now() + interval '24 hours'),
 used_by text, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON v2_authoring.workspace_invitations(workspace_id,created_at DESC);
