-- Preserve the legacy notification channel and workspace/session hints. Old API
-- instances still wake for every change; upgraded readers filter by audience.
CREATE OR REPLACE FUNCTION v2_authoring.notify_playout_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  row_value jsonb;
  session_value text;
  topics text[] := ARRAY['renderer','execution','observation','controllers'];
BEGIN
  IF TG_TABLE_NAME = 'playout_sessions' AND TG_OP = 'UPDATE' THEN
    IF (NEW.document - 'revision' #- '{renderer,lastSeenAtMs}'
          #- '{observed,confirmedAtMs}' #- '{observed,motion}')
       IS NOT DISTINCT FROM
       (OLD.document - 'revision' #- '{renderer,lastSeenAtMs}'
          #- '{observed,confirmedAtMs}' #- '{observed,motion}') THEN
      RETURN NEW;
    END IF;
    IF NEW.document->'lease' IS NOT DISTINCT FROM OLD.document->'lease'
       AND NEW.document->'identity' IS NOT DISTINCT FROM OLD.document->'identity'
       AND NEW.document->'forcedStop' IS NOT DISTINCT FROM OLD.document->'forcedStop' THEN
      topics := ARRAY['renderer','execution','observation'];
    END IF;
  ELSIF TG_TABLE_NAME = 'playout_execution_commands' THEN
    topics := ARRAY['renderer','execution','observation'];
    -- These reports cannot introduce a new instruction. The command's first
    -- accepted write already woke the renderer. Failure/uncertainty still wake.
    IF TG_OP = 'UPDATE' AND NEW.document->>'status' IN ('preparing','applied')
       AND (NEW.document - ARRAY['status','readyAtMs','applyUntilMs',
             'rendererBootId','rendererGeneration','startedAtMs','appliedAtMs','reason'])
           IS NOT DISTINCT FROM
           (OLD.document - ARRAY['status','readyAtMs','applyUntilMs',
             'rendererBootId','rendererGeneration','startedAtMs','appliedAtMs','reason']) THEN
      topics := ARRAY['execution','observation'];
    END IF;
  ELSIF TG_TABLE_NAME = 'playout_renderer_stages' THEN
    topics := ARRAY['renderer'];
  ELSIF TG_TABLE_NAME = 'playout_controllers' AND TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'last_seen_at_ms') IS NOT DISTINCT FROM
       (to_jsonb(OLD) - 'last_seen_at_ms') THEN
      topics := ARRAY['controllers'];
    END IF;
  END IF;
  row_value := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  session_value := CASE WHEN TG_TABLE_NAME = 'playout_sessions'
    THEN row_value->>'id' ELSE row_value->>'session_id' END;
  PERFORM pg_notify('webcg_playout_change', json_build_object(
    'workspaceId', row_value->>'workspace_id', 'sessionId', session_value,
    'topics', topics)::text);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
