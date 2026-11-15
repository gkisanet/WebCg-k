-- One independent renderer/snapshot per mode; controller leases are shared by the project.
ALTER TABLE v2_authoring.playout_sessions
  DROP CONSTRAINT playout_sessions_workspace_id_project_id_key;
DO $$ DECLARE c record; BEGIN
  FOR c IN SELECT conname FROM pg_constraint
    WHERE conrelid='v2_authoring.playout_sessions'::regclass
      AND contype='c' AND pg_get_constraintdef(oid) LIKE '%rehearsal%'
  LOOP EXECUTE format('ALTER TABLE v2_authoring.playout_sessions DROP CONSTRAINT %I', c.conname); END LOOP;
END $$;
ALTER TABLE v2_authoring.playout_sessions ADD CONSTRAINT playout_session_mode
  CHECK (document#>>'{identity,kind}' IN ('rehearsal','live'));
CREATE UNIQUE INDEX playout_session_project_mode ON v2_authoring.playout_sessions
  (workspace_id,project_id,(document#>>'{identity,kind}'));
