-- SMS device keys are stored as a SHA-256 hash plus their last four characters.
-- Phones keep working: intake and outbox hash the key they present and match the hash.
-- The plaintext column is cleared here and stays in the schema as an always-NULL legacy column.
ALTER TABLE "SmsIngestToken" ADD COLUMN "tokenHash" TEXT, ADD COLUMN "tokenHint" TEXT;

UPDATE "SmsIngestToken"
SET "tokenHash" = encode(sha256(convert_to("token", 'UTF8')), 'hex'),
    "tokenHint" = right("token", 4)
WHERE "token" IS NOT NULL;

-- nirman:accept-risk tokens are unique, so their SHA-256 hashes are unique and the backfill cannot create duplicates
CREATE UNIQUE INDEX "SmsIngestToken_tokenHash_key" ON "SmsIngestToken" ("tokenHash");

ALTER TABLE "SmsIngestToken" ALTER COLUMN "token" DROP NOT NULL;

UPDATE "SmsIngestToken" SET "token" = NULL WHERE "token" IS NOT NULL;
