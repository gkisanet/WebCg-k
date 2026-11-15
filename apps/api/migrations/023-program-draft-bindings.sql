-- Draft-only pending bindings never enter immutable program-design releases.
ALTER TABLE v2_authoring.programs
  ADD COLUMN slots jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(slots) = 'array');
ALTER TABLE v2_authoring.program_designs
  ADD COLUMN pending_mappings jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(pending_mappings) = 'array');

-- Existing explicit mapping names are real program roles. Preserve those labels
-- instead of inventing the example program's primary/secondary roles.
UPDATE v2_authoring.programs p
SET slots = COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id', role.key, 'name', role.title)
                   ORDER BY role.key COLLATE "C")
  FROM (
    SELECT DISTINCT ON (entry->>'key')
      entry->>'key' AS key, entry->>'title' AS title
    FROM v2_authoring.program_designs d
    CROSS JOIN LATERAL jsonb_array_elements(d.mappings) entry
    WHERE d.workspace_id = p.workspace_id AND d.program_id = p.id
    ORDER BY entry->>'key', d.id COLLATE "C"
  ) role
), '[]'::jsonb);
