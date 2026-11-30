ALTER TABLE "EscrowWithdrawal"
ADD COLUMN IF NOT EXISTS "certifiedCumulativeLimit" DECIMAL(14, 2);
