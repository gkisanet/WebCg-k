-- Additive authority CAS only. No existing occupation or authoring capability
-- implies permission to execute a web rehearsal, and no grants are backfilled.
ALTER TABLE v2_authoring.memberships
ADD COLUMN authority_revision bigint NOT NULL DEFAULT 0
CHECK (authority_revision BETWEEN 0 AND 9007199254740991);
