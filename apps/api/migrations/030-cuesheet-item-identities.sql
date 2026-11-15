-- Restoring a deleted item may keep its ID, but must advance its revision beyond
-- every previous use. Retain the highest source revision permanently.
-- Keep only the workspace FK: deleting a cuesheet, item, project or output record
-- must never reset the counter used to distinguish old snapshots and edits.
CREATE TABLE v2_authoring.cuesheet_item_identities (
  workspace_id text NOT NULL REFERENCES v2_authoring.workspaces(id),
  cuesheet_id text NOT NULL CHECK (length(cuesheet_id) BETWEEN 1 AND 160),
  item_id text NOT NULL CHECK (length(item_id) BETWEEN 1 AND 160),
  last_revision bigint NOT NULL CHECK (last_revision BETWEEN 1 AND 9007199254740991),
  registered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, cuesheet_id, item_id)
);

-- Record the revision actually persisted, including newly created/duplicated
-- cuesheets and trusted fixture inserts. Replacing an unchanged current item may
-- reuse its current revision; it must never lower the retained maximum.
CREATE FUNCTION v2_authoring.record_cuesheet_item_revision() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, v2_authoring
AS $$
DECLARE
  item_revision numeric;
BEGIN
  IF jsonb_typeof(NEW.document->'revision') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Invalid cuesheet item revision' USING ERRCODE = '23514';
  END IF;
  item_revision := (NEW.document->>'revision')::numeric;
  IF item_revision NOT BETWEEN 1 AND 9007199254740991
    OR trunc(item_revision) <> item_revision THEN
    RAISE EXCEPTION 'Invalid cuesheet item revision' USING ERRCODE = '23514';
  END IF;

  INSERT INTO v2_authoring.cuesheet_item_identities AS identities
    (workspace_id, cuesheet_id, item_id, last_revision)
  VALUES (NEW.workspace_id, NEW.cuesheet_id, NEW.id, item_revision::bigint)
  ON CONFLICT (workspace_id, cuesheet_id, item_id) DO UPDATE
    SET last_revision = GREATEST(identities.last_revision, EXCLUDED.last_revision);
  RETURN NEW;
END;
$$;

CREATE TRIGGER cuesheet_items_record_identity_revision
AFTER INSERT OR UPDATE OF document ON v2_authoring.cuesheet_items
FOR EACH ROW EXECUTE FUNCTION v2_authoring.record_cuesheet_item_revision();

-- Deleted items may survive only in an operation result or frozen output. Do not
-- require their original cuesheet to exist. JSON arrays are guarded at expansion
-- so absent or unrelated historical result shapes cannot abort the migration.
WITH item_snapshots AS (
  SELECT o.workspace_id, o.result#>'{cuesheet,id}' AS cuesheet_id,
    item.value AS item
  FROM v2_authoring.operations o
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.result->'items') = 'array'
      THEN o.result->'items' ELSE '[]'::jsonb END
  ) AS item(value)
  WHERE o.result#>'{cuesheet,workspaceId}' = to_jsonb(o.workspace_id)

  UNION ALL

  SELECT p.workspace_id, p.document#>'{source,cuesheetId}', item.value
  FROM v2_authoring.playout_preparations p
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(p.document#>'{source,items}') = 'array'
      THEN p.document#>'{source,items}' ELSE '[]'::jsonb END
  ) AS item(value)
  WHERE p.document->'workspaceId' = to_jsonb(p.workspace_id)

  UNION ALL

  -- Explicit GU conversion preserves the older preparation document here.
  SELECT b.workspace_id, b.document#>'{source,cuesheetId}', item.value
  FROM v2_authoring.playout_grid_backups b
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(b.document#>'{source,items}') = 'array'
      THEN b.document#>'{source,items}' ELSE '[]'::jsonb END
  ) AS item(value)
  WHERE b.document->'workspaceId' = to_jsonb(b.workspace_id)
), output_snapshots AS (
  SELECT workspace_id, document#>'{observed,snapshot}' AS snapshot
  FROM v2_authoring.playout_sessions

  UNION ALL

  SELECT workspace_id, document->'snapshot'
  FROM v2_authoring.playout_execution_commands

  UNION ALL

  -- A stored output candidate can outlive its former editable project version.
  SELECT workspace_id, document->'candidate'
  FROM v2_authoring.playout_output_preparations
), source_revisions AS (
  SELECT workspace_id, cuesheet_id, id AS item_id,
    document->'revision' AS item_revision
  FROM v2_authoring.cuesheet_items

  UNION ALL

  SELECT workspace_id, item->>'cuesheetId', item->>'id', item->'revision'
  FROM item_snapshots
  WHERE jsonb_typeof(item->'id') = 'string'
    AND jsonb_typeof(item->'cuesheetId') = 'string'
    AND item->'workspaceId' = to_jsonb(workspace_id)
    AND item->'cuesheetId' = cuesheet_id

  UNION ALL

  -- Output usage IDs are project block IDs. Preserve sourceItemId instead, using
  -- each layer's cuesheet scope rather than assuming one source for the snapshot.
  SELECT s.workspace_id, layer.value#>>'{block,usage,cuesheetId}',
    layer.value#>>'{block,sourceItemId}', layer.value#>'{block,sourceItemRevision}'
  FROM output_snapshots s
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(s.snapshot->'layers') = 'array'
      THEN s.snapshot->'layers' ELSE '[]'::jsonb END
  ) AS layer(value)
  WHERE s.snapshot->'workspaceId' = to_jsonb(s.workspace_id)
    AND layer.value#>'{block,usage,workspaceId}' = to_jsonb(s.workspace_id)
    AND jsonb_typeof(layer.value#>'{block,usage,cuesheetId}') = 'string'
    AND jsonb_typeof(layer.value#>'{block,sourceItemId}') = 'string'
), revision_values AS (
  SELECT r.workspace_id, r.cuesheet_id, r.item_id,
    CASE WHEN jsonb_typeof(r.item_revision) = 'number'
      THEN (r.item_revision#>>'{}')::numeric END AS revision
  FROM source_revisions r
  JOIN v2_authoring.workspaces w ON w.id = r.workspace_id
  WHERE length(r.cuesheet_id) BETWEEN 1 AND 160
    AND length(r.item_id) BETWEEN 1 AND 160
)
INSERT INTO v2_authoring.cuesheet_item_identities
  AS identities (workspace_id, cuesheet_id, item_id, last_revision)
SELECT workspace_id, cuesheet_id, item_id, max(revision)::bigint
FROM revision_values
WHERE revision BETWEEN 1 AND 9007199254740991
  AND trunc(revision) = revision
GROUP BY workspace_id, cuesheet_id, item_id
ON CONFLICT (workspace_id, cuesheet_id, item_id) DO UPDATE
  SET last_revision = GREATEST(identities.last_revision, EXCLUDED.last_revision);
