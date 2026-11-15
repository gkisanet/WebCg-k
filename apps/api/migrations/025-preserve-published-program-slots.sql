-- A role remains real when its current draft binding is cleared. Preserve roles
-- from immutable releases as well; existing explicit names take precedence.
UPDATE v2_authoring.programs p
SET slots = p.slots || COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id', role.key, 'name', role.title)
                   ORDER BY role.key COLLATE "C")
  FROM (
    SELECT DISTINCT ON (entry->>'key')
      entry->>'key' AS key, entry->>'title' AS title
    FROM v2_authoring.program_design_releases r
    CROSS JOIN LATERAL jsonb_array_elements(r.document->'mappings') entry
    WHERE r.workspace_id = p.workspace_id AND r.program_id = p.id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p.slots) slot WHERE slot->>'id' = entry->>'key'
      )
    ORDER BY entry->>'key', r.revision DESC, r.design_id COLLATE "C"
  ) role
), '[]'::jsonb);
