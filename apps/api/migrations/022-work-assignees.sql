-- Assignment is independent of authorship and capabilities. Historical documents
-- remain unassigned; never guess an assignee from an audit entry or creator.
UPDATE v2_authoring.cuesheets
SET document = document || '{"assigneeActorId":null}'::jsonb
WHERE NOT (document ? 'assigneeActorId');
UPDATE v2_authoring.cuesheets
SET document = document || '{"airTime":null}'::jsonb
WHERE NOT (document ? 'airTime');
UPDATE v2_authoring.playout_preparations
SET document = document || '{"assigneeActorId":null}'::jsonb
WHERE NOT (document ? 'assigneeActorId');

-- Only a verified authentication label may update this display cache. Its value
-- never participates in authorization or matching an assignment.
ALTER TABLE v2_authoring.memberships
ADD COLUMN actor_label text CHECK (length(actor_label) BETWEEN 1 AND 160);

CREATE INDEX cuesheets_assignee_idx
ON v2_authoring.cuesheets (workspace_id, (document->>'assigneeActorId'), id)
WHERE document->>'assigneeActorId' IS NOT NULL;
CREATE INDEX playout_preparations_assignee_idx
ON v2_authoring.playout_preparations (workspace_id, (document->>'assigneeActorId'), id)
WHERE document->>'assigneeActorId' IS NOT NULL;
