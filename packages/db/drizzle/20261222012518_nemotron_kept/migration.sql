-- ADR 067: DiCoW becomes the default on every Mac, for a new install only.
-- An install that never stored a choice transcribed with Nemotron, the
-- default until now, and keeps it; a new one has nothing yet, and gets DiCoW,
-- which the user still downloads.
INSERT INTO `settings` (`key`, `value`, `updated_at_ms`)
SELECT 'compute', '{"destination":"device","deviceMode":"nemotron"}',
  CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE NOT EXISTS (SELECT 1 FROM `settings` WHERE `key` = 'compute')
  AND (EXISTS (SELECT 1 FROM `settings`)
    OR EXISTS (SELECT 1 FROM `track_runs`)
    OR EXISTS (SELECT 1 FROM `episodes`));
