ALTER TABLE v2_authoring.automation_alert_runs ADD COLUMN purpose text NOT NULL DEFAULT 'prepare'
  CHECK (purpose IN ('prepare','withdraw'));
ALTER TABLE v2_authoring.automation_alert_runs DROP CONSTRAINT automation_alert_runs_pkey;
ALTER TABLE v2_authoring.automation_alert_runs ADD PRIMARY KEY
  (workspace_id,actor_id,round_id,source,event_id,version,purpose);
