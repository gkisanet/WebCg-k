-- Notifications are wake-up hints, never commands or authorization. PostgreSQL
-- delivers them only after commit, including changes made by another API worker.
CREATE FUNCTION v2_authoring.notify_playout_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  row_value jsonb;
  session_value text;
BEGIN
  IF TG_TABLE_NAME = 'playout_sessions' AND TG_OP = 'UPDATE' THEN
    -- A receive-loop heartbeat must not wake itself. Motion/freshness samples
    -- still use the bounded observation refresh; output/lease changes wake now.
    IF (NEW.document - 'revision' #- '{renderer,lastSeenAtMs}'
          #- '{observed,confirmedAtMs}' #- '{observed,motion}')
       IS NOT DISTINCT FROM
       (OLD.document - 'revision' #- '{renderer,lastSeenAtMs}'
          #- '{observed,confirmedAtMs}' #- '{observed,motion}') THEN
      RETURN NEW;
    END IF;
  END IF;
  row_value := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  session_value := CASE WHEN TG_TABLE_NAME = 'playout_sessions'
    THEN row_value->>'id' ELSE row_value->>'session_id' END;
  PERFORM pg_notify('webcg_playout_change', json_build_object(
    'workspaceId', row_value->>'workspace_id', 'sessionId', session_value)::text);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'playout_sessions', 'playout_execution_commands', 'playout_controllers',
    'playout_renderer_credentials', 'memberships', 'playout_preparations',
    'output_clients', 'resource_lifecycle'
  ] LOOP
    EXECUTE format('CREATE TRIGGER playout_changed AFTER INSERT OR UPDATE OR DELETE ON v2_authoring.%I FOR EACH ROW EXECUTE FUNCTION v2_authoring.notify_playout_change()', table_name);
  END LOOP;
END;
$$;
