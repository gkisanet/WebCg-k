-- Existing archives become long-term storage; deletion must be explicitly requested.
ALTER TABLE v2_authoring.resource_lifecycle ADD COLUMN deletion_requested_at timestamptz;
ALTER TABLE v2_authoring.resource_lifecycle ADD CONSTRAINT resource_deletion_requires_archive
  CHECK(deletion_requested_at IS NULL OR archived_at IS NOT NULL);
CREATE INDEX resource_deletion_due ON v2_authoring.resource_lifecycle(deletion_requested_at)
  WHERE deletion_requested_at IS NOT NULL AND purged_at IS NULL;
