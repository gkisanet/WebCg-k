-- Renderer polling resolves event ownership by source, including linked projects.
CREATE INDEX automation_runs_alert_source
ON v2_authoring.automation_runs
  (workspace_id, (document->>'cuesheetId'), (document->>'itemId'))
WHERE document ? 'alert';
