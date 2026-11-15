-- A cuesheet belongs to one broadcast. The date lives in the document alone so there is
-- a single source of truth; this index is what makes finding an episode by date cheap.
-- `->>` is immutable, unlike a text-to-date cast, so it can be indexed directly.
CREATE INDEX IF NOT EXISTS cuesheets_air_date
  ON v2_authoring.cuesheets ((document->>'airDate'));

-- Cuesheets stored before this migration carry no date. Saving one must not fail on a
-- missing key, so the shape is normalised now rather than made optional in the contract.
-- No date was set, so no content changes and the revision stays where it was.
UPDATE v2_authoring.cuesheets
SET document = jsonb_set(document, '{airDate}', 'null'::jsonb, true)
WHERE NOT document ? 'airDate';
