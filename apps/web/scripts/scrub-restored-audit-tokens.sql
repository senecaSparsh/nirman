-- Restored audit rows can hold SMS device keys written before audit redaction existed.
-- Replaces each 48-hex key with a marker. Safe to run more than once.
UPDATE "AuditLog"
SET "after" = regexp_replace("after"::text, '("token": ?")[a-f0-9]{48}(")', '\1[redacted]\2', 'g')::jsonb
WHERE "after"::text ~ 'token[^,}]{0,6}[a-f0-9]{48}';
