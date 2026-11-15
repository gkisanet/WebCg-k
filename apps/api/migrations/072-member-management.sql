-- Keep authorization epochs after removal so rejoining never revives old credentials.
CREATE TABLE v2_authoring.membership_revocations (
 workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
 actor_id text NOT NULL,
 job_revision integer NOT NULL,
 authority_revision bigint NOT NULL,
 PRIMARY KEY(workspace_id,actor_id)
);
