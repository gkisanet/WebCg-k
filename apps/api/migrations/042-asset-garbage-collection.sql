-- File deletion is retried after the resource transaction commits. Content may
-- be shared by any workspace, so the queue is keyed by digest, not workspace.
CREATE TABLE v2_authoring.asset_garbage_collection (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  queued_at timestamptz NOT NULL DEFAULT now()
);
