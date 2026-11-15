-- Retain membership identities referenced by output/audit rows; revoke access separately.
ALTER TABLE v2_authoring.memberships ADD COLUMN revoked_at timestamptz;
ALTER TABLE v2_authoring.workspaces
  ADD COLUMN management_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN lifecycle_state text NOT NULL DEFAULT 'active' CHECK(lifecycle_state IN ('active','closed','deletion_pending','purged')),
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN deletion_requested_at timestamptz,
  ADD COLUMN purged_at timestamptz;
CREATE TABLE v2_authoring.account_suspensions (
  actor_id text PRIMARY KEY,
  suspended_at timestamptz NOT NULL DEFAULT now(),
  operation_key text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL
);
