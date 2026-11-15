-- Sections divide a cuesheet. A section has no output of its own, so unlike a graphic
-- item it names no publication. Existing rows are all graphics.
ALTER TABLE v2_authoring.cuesheet_items
  ADD COLUMN kind text NOT NULL DEFAULT 'graphic',
  ALTER COLUMN graphic_id DROP NOT NULL,
  ALTER COLUMN graphic_revision DROP NOT NULL;
ALTER TABLE v2_authoring.cuesheet_items ALTER COLUMN kind DROP DEFAULT;

ALTER TABLE v2_authoring.cuesheet_items
  ADD CONSTRAINT cuesheet_items_kind CHECK (kind IN ('graphic', 'section')),
  -- Exactly the graphics pin a published revision. The publication foreign key is
  -- MATCH SIMPLE, so it stays unenforced for a section's null columns.
  ADD CONSTRAINT cuesheet_items_kind_publication CHECK (
    (kind = 'graphic') = (graphic_id IS NOT NULL AND graphic_revision IS NOT NULL)
  ),
  -- The column and the stored document cannot disagree about what the row is.
  ADD CONSTRAINT cuesheet_items_kind_document CHECK (
    CASE
      WHEN kind = 'section' THEN document->>'kind' = 'section'
      ELSE document->>'kind' IS NULL
    END
  ),
  -- Hierarchy is between graphics: a section groups by position, never by parent.
  ADD CONSTRAINT cuesheet_items_section_flat CHECK (
    kind = 'graphic' OR parent_id IS NULL
  );
