-- Native publication references keep their existing FK; HTML pins its own immutable release.
ALTER TABLE v2_authoring.cuesheet_items
  ADD COLUMN html_id text,
  ADD COLUMN html_revision bigint,
  ADD CONSTRAINT cuesheet_html_publication FOREIGN KEY (workspace_id, html_id, html_revision)
    REFERENCES v2_authoring.html_catalog_publications(workspace_id, id, revision),
  DROP CONSTRAINT cuesheet_items_kind,
  DROP CONSTRAINT cuesheet_items_kind_publication,
  DROP CONSTRAINT cuesheet_items_kind_document,
  DROP CONSTRAINT cuesheet_items_section_flat,
  ADD CONSTRAINT cuesheet_items_kind CHECK (kind IN ('graphic', 'html', 'section')),
  ADD CONSTRAINT cuesheet_items_kind_publication CHECK (
    (kind='graphic' AND graphic_id IS NOT NULL AND graphic_revision IS NOT NULL AND html_id IS NULL AND html_revision IS NULL) OR
    (kind='html' AND html_id IS NOT NULL AND html_revision IS NOT NULL AND graphic_id IS NULL AND graphic_revision IS NULL) OR
    (kind='section' AND graphic_id IS NULL AND graphic_revision IS NULL AND html_id IS NULL AND html_revision IS NULL)
  ),
  ADD CONSTRAINT cuesheet_items_kind_document CHECK (
    CASE WHEN kind='graphic' THEN document->>'kind' IS NULL
      ELSE document->>'kind' IS NOT NULL AND document->>'kind'=kind END
  ),
  ADD CONSTRAINT cuesheet_html_reference CHECK (
    kind <> 'html' OR (
      document->'ref'->>'id' IS NOT NULL AND document->'ref'->>'id'=html_id AND
      document->'ref'->>'revision' IS NOT NULL AND (document->'ref'->>'revision')::bigint=html_revision
    )
  ),
  ADD CONSTRAINT cuesheet_items_section_flat CHECK (kind <> 'section' OR parent_id IS NULL);
CREATE INDEX cuesheet_html_references ON v2_authoring.cuesheet_items(workspace_id,html_id,html_revision) WHERE kind='html';
