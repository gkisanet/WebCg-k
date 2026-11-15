-- Expiry maintenance must not detoast every historical command snapshot on
-- every timer tick. Match the candidate predicate exactly; CUT keeps its intent.
CREATE INDEX playout_execution_pending_expiry
ON v2_authoring.playout_execution_commands(workspace_id, session_id, id)
WHERE document->>'status' IN ('accepted','preparing')
  AND document#>>'{action,kind}'<>'cut';
