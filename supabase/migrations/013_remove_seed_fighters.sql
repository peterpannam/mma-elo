-- Remove the seed.sql sample rows from a database that also holds real data.
--
-- seed.sql creates eight fighters (Jon Jones, Alex Pereira, ...) with fixed IDs.
-- They have no ufcstats_id, so the pipeline loaded the real fighters alongside
-- them. Migration 005 then gave the clean slug to whichever row had the lower
-- ID, which left alex-pereira, ciryl-gane, jamahal-hill, jan-blachowicz,
-- jiri-prochazka and magomed-ankalaev as empty profiles, with the real fighter
-- on "-2".
--
-- This deletes the sample rows and gives each real fighter the clean slug.
-- It runs in one transaction and stops without changing anything if a sample
-- fighter does not match exactly one real fighter, or if a real fight still
-- points at a sample fighter. Running it again is a no-op.
--
-- After running it, refresh the site cache:
--   curl -X POST https://mma-elo.com/api/revalidate -H "x-revalidate-secret: $REVALIDATE_SECRET"

BEGIN;

CREATE TEMP TABLE seed_fighter_map ON COMMIT DROP AS
SELECT
  s.id   AS seed_id,
  s.name AS seed_name,
  regexp_replace(s.slug, '-\d+$', '') AS clean_slug,
  r.id   AS real_id
FROM fighters s
LEFT JOIN fighters r
  ON lower(r.name) = lower(s.name)
 AND r.ufcstats_id IS NOT NULL
WHERE s.ufcstats_id IS NULL
  AND s.id IN (
    'a1000000-0000-0000-0000-00000000001a',  -- Jon Jones
    'a1000000-0000-0000-0000-00000000002a',  -- Ciryl Gane
    'a1000000-0000-0000-0000-00000000003a',  -- Stipe Miocic
    'a1000000-0000-0000-0000-00000000004a',  -- Alex Pereira
    'a1000000-0000-0000-0000-00000000005a',  -- Jamahal Hill
    'a1000000-0000-0000-0000-00000000006a',  -- Jiri Prochazka
    'a1000000-0000-0000-0000-00000000007a',  -- Jan Blachowicz
    'a1000000-0000-0000-0000-00000000008a'   -- Magomed Ankalaev
  );

DO $$
DECLARE
  problems TEXT;
BEGIN
  SELECT string_agg(seed_name || ' (' || matches || ' matches)', ', ')
  INTO problems
  FROM (
    SELECT seed_name, count(real_id) AS matches
    FROM seed_fighter_map
    GROUP BY seed_id, seed_name
    HAVING count(real_id) <> 1
  ) bad;

  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Sample fighters without exactly one real match: %', problems;
  END IF;
END $$;

-- Sample rankings and ratings.
DELETE FROM rankings
WHERE id IN (
  'e1000000-0000-0000-0000-00000000001e',
  'e1000000-0000-0000-0000-00000000002e',
  'e1000000-0000-0000-0000-00000000003e',
  'e1000000-0000-0000-0000-00000000004e',
  'e1000000-0000-0000-0000-00000000005e',
  'e1000000-0000-0000-0000-00000000006e',
  'e1000000-0000-0000-0000-00000000007e',
  'e1000000-0000-0000-0000-00000000008e'
);

DELETE FROM elo_history
WHERE fight_id IN (
  'c1000000-0000-0000-0000-00000000001c',
  'c1000000-0000-0000-0000-00000000002c',
  'c1000000-0000-0000-0000-00000000003c'
);

-- rankings.py matches fighters by name, so real rankings can point at a sample
-- fighter. Drop any that the real fighter already has, then move the rest.
DELETE FROM rankings k
USING seed_fighter_map m
WHERE k.fighter_id = m.seed_id
  AND EXISTS (
    SELECT 1 FROM rankings r
    WHERE r.fighter_id   = m.real_id
      AND r.weight_class = k.weight_class
      AND r.valid_from   = k.valid_from
  );

UPDATE rankings k
SET fighter_id = m.real_id
FROM seed_fighter_map m
WHERE k.fighter_id = m.seed_id;

-- Sample fights and events.
DELETE FROM fights
WHERE id IN (
  'c1000000-0000-0000-0000-00000000001c',
  'c1000000-0000-0000-0000-00000000002c',
  'c1000000-0000-0000-0000-00000000003c'
);

DELETE FROM events e
WHERE e.id IN (
  'b1000000-0000-0000-0000-00000000001b',
  'b1000000-0000-0000-0000-00000000002b',
  'b1000000-0000-0000-0000-00000000003b'
)
AND e.ufcstats_id IS NULL
AND NOT EXISTS (SELECT 1 FROM fights f       WHERE f.event_id = e.id)
AND NOT EXISTS (SELECT 1 FROM tweet_drafts t WHERE t.event_id = e.id);

-- Foreign keys make this fail, and the whole migration roll back, if a real
-- fight or rating still references a sample fighter.
DELETE FROM fighters f
USING seed_fighter_map m
WHERE f.id = m.seed_id;

-- The clean slugs are free now.
UPDATE fighters f
SET slug = m.clean_slug
FROM seed_fighter_map m
WHERE f.id = m.real_id
  AND f.slug <> m.clean_slug;

COMMIT;
