-- Transactional hints contain identifiers only. Clients always re-read authorized manifests.
CREATE FUNCTION v2_authoring.notify_output_sync_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE value jsonb; workspace text; project text;
BEGIN
  IF TG_OP='DELETE' THEN value:=to_jsonb(OLD); ELSE value:=to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME='workspaces' THEN workspace:=value->>'id';
  ELSE workspace:=value->>'workspace_id'; END IF;
  IF TG_TABLE_NAME='playout_preparations' THEN project:=value->>'id';
  ELSIF TG_TABLE_NAME='playout_sessions' THEN project:=value->>'project_id'; END IF;
  PERFORM pg_notify('webcg_output_sync_change', jsonb_strip_nulls(jsonb_build_object('workspaceId',workspace,'projectId',project))::text);
  RETURN NULL;
END $$;
CREATE TRIGGER output_sync_project_change AFTER INSERT OR UPDATE OR DELETE ON v2_authoring.playout_preparations
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.notify_output_sync_change();
CREATE TRIGGER output_sync_client_change AFTER INSERT OR UPDATE OR DELETE ON v2_authoring.output_clients
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.notify_output_sync_change();
CREATE TRIGGER output_sync_member_change AFTER UPDATE OR DELETE ON v2_authoring.memberships
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.notify_output_sync_change();
CREATE TRIGGER output_sync_workspace_change AFTER UPDATE OR DELETE ON v2_authoring.workspaces
  FOR EACH ROW EXECUTE FUNCTION v2_authoring.notify_output_sync_change();
-- Ordinary TAKE/ACK traffic must not wake the asset synchronizer.
CREATE TRIGGER output_sync_session_retired AFTER UPDATE OF retired ON v2_authoring.playout_sessions
  FOR EACH ROW WHEN (NEW.retired IS DISTINCT FROM OLD.retired)
  EXECUTE FUNCTION v2_authoring.notify_output_sync_change();
CREATE INDEX output_sync_asset_references ON v2_authoring.output_sync_bundle_assets(workspace_id,asset_id,asset_revision);
