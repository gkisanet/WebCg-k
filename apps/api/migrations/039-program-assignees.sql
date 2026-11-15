-- Existing programs keep an explicitly unknown owner. New programs record the
-- creating member, and basic-info edits validate the current readable directory.
ALTER TABLE v2_authoring.programs ADD COLUMN assignee_actor_id text
  CHECK (assignee_actor_id IS NULL OR length(assignee_actor_id) BETWEEN 1 AND 160);
