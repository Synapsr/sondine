-- ADR 067: this Mac's complete transcription is named for its engine, once,
-- so no alias stays in the code: a stored `full` becomes `nemotron`. The
-- light one (`light`) keeps its name.
UPDATE `settings`
SET `value` = json_set(`value`, '$.deviceMode', 'nemotron')
WHERE `key` = 'compute'
  AND CASE WHEN json_valid(`value`) THEN json_extract(`value`, '$.deviceMode') = 'full' ELSE 0 END;
