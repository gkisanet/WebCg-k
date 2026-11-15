CREATE TABLE v2_authoring.workload_domains (
  domain text PRIMARY KEY CHECK(length(domain) BETWEEN 1 AND 64),
  policy jsonb NOT NULL
);
-- Transient admission state only. No request body, credentials or business result.
CREATE TABLE v2_authoring.workload_requests (
  domain text NOT NULL REFERENCES v2_authoring.workload_domains(domain),
  id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  workload_group text NOT NULL CHECK(workload_group IN ('ai','browser','assets')),
  kind text NOT NULL CHECK(kind IN ('ai','html','thumbnail','image','font')),
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  status text NOT NULL CHECK(status IN ('queued','running')),
  queue_until timestamptz NOT NULL,
  attempt uuid,
  lease_until timestamptz,
  hold_until timestamptz,
  PRIMARY KEY(domain,id),
  CHECK ((status='queued' AND attempt IS NULL AND lease_until IS NULL AND hold_until IS NULL)
    OR (status='running' AND attempt IS NOT NULL AND lease_until IS NOT NULL AND hold_until IS NOT NULL))
);
CREATE INDEX workload_admission_queue ON v2_authoring.workload_requests(domain,workload_group,status,sequence);
