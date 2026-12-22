-- ADR 067: the light transcription (ADR 062) is gone. Whoever picked it keeps
-- a choice made on this Mac, DiCoW, once, so no alias stays in the code: the
-- queue waits for its model, and a notice offers its download.
UPDATE `settings`
SET `value` = json_set(`value`, '$.deviceMode', 'dicow')
WHERE `key` = 'compute'
  AND CASE WHEN json_valid(`value`) THEN json_extract(`value`, '$.deviceMode') = 'light' ELSE 0 END;
