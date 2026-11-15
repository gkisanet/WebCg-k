-- One speculative candidate per output. This table cannot issue commands.
CREATE TABLE v2_authoring.playout_renderer_stages (
  workspace_id text NOT NULL,
  session_id text NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY(workspace_id, session_id),
  FOREIGN KEY(workspace_id,session_id) REFERENCES v2_authoring.playout_sessions(workspace_id,id)
);
CREATE TRIGGER playout_changed AFTER INSERT OR UPDATE OR DELETE
ON v2_authoring.playout_renderer_stages FOR EACH ROW
EXECUTE FUNCTION v2_authoring.notify_playout_change();
