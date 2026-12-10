-- Baseline: brings a migrated database to the current schema for the objects that the
-- earlier migrations never created (SmsIngestToken, SmsOutbox) or left out of sync.
-- Every statement is idempotent. Databases built with prisma db push already match,
-- so they are unchanged; fresh databases get the full schema.

-- AlterEnum
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'SENDING';

-- AlterEnum
ALTER TYPE "RequisitionStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- AlterEnum
ALTER TYPE "StockTransferStatus" ADD VALUE IF NOT EXISTS 'REVERSED';

-- DropForeignKey
ALTER TABLE "AttendanceCorrectionRequest" DROP CONSTRAINT IF EXISTS "AttendanceCorrectionRequest_companyId_fkey";

-- DropForeignKey
ALTER TABLE "AttendanceCorrectionRequest" DROP CONSTRAINT IF EXISTS "AttendanceCorrectionRequest_employeeId_fkey";

-- DropForeignKey
ALTER TABLE "AttendanceCorrectionRequest" DROP CONSTRAINT IF EXISTS "AttendanceCorrectionRequest_reviewedById_fkey";

-- DropIndex
DROP INDEX IF EXISTS "WorkOrderMilestone_raBillId_idx";

-- AlterTable
ALTER TABLE "AssetSale" ADD COLUMN IF NOT EXISTS "commissionTds" DECIMAL(14,2),
ADD COLUMN IF NOT EXISTS "registryDate" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "registryPendingAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "stampDutyValue" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "AssetSalePayment" ADD COLUMN IF NOT EXISTS "interestAmount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "glLockedUntil" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "upiId" TEXT;

-- AlterTable
ALTER TABLE "DirectPurchase" ADD COLUMN IF NOT EXISTS "ewayBillNo" TEXT;

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "overtimeMultiplier" DECIMAL(4,2);

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN IF NOT EXISTS "tdsSection" TEXT;

-- AlterTable
ALTER TABLE "MaterialIssue" ADD COLUMN IF NOT EXISTS "ewayBillNo" TEXT;

-- AlterTable
ALTER TABLE "MaterialSale" ADD COLUMN IF NOT EXISTS "ewayBillNo" TEXT;

-- AlterTable
ALTER TABLE "MaterialSalePayment" ADD COLUMN IF NOT EXISTS "tdsAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "tdsSection" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "escrowAccountNo" TEXT,
ADD COLUMN IF NOT EXISTS "escrowBankName" TEXT;

-- AlterTable
ALTER TABLE "SalaryComponent" ADD COLUMN IF NOT EXISTS "wageCap" DECIMAL(14,2),
ADD COLUMN IF NOT EXISTS "wageCeiling" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "StockTransfer" ADD COLUMN IF NOT EXISTS "reversalReason" TEXT,
ADD COLUMN IF NOT EXISTS "reversedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "reversedById" TEXT;

-- AlterTable
ALTER TABLE "StockTransferLine" ADD COLUMN IF NOT EXISTS "lineMarkup" DECIMAL(14,2);

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN IF NOT EXISTS "isMsme" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "udyamNo" TEXT;

-- AlterTable
ALTER TABLE "SupplierReturn" ADD COLUMN IF NOT EXISTS "ewayBillNo" TEXT;

-- AlterTable
ALTER TABLE "Vehicle" ADD COLUMN IF NOT EXISTS "driverLicenseTill" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "fitnessValidTill" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "insuranceValidTill" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "kmplBaseline" DECIMAL(6,2),
ADD COLUMN IF NOT EXISTS "permitValidTill" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "pucValidTill" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "VehicleTrip" ADD COLUMN IF NOT EXISTS "fuelIssuedLitres" DECIMAL(8,2),
ADD COLUMN IF NOT EXISTS "odometerKm" DECIMAL(10,1);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SmsIngestToken" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "label" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmsIngestToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SmsOutbox" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "toPhone" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "deviceId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "SmsOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- nirman:accept-risk already enforced by the existing unique index - IF NOT EXISTS is a no-op there and token values are unique by construction
CREATE UNIQUE INDEX IF NOT EXISTS "SmsIngestToken_token_key" ON "SmsIngestToken"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SmsIngestToken_companyId_idx" ON "SmsIngestToken"("companyId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SmsOutbox_companyId_status_idx" ON "SmsOutbox"("companyId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SmsOutbox_status_createdAt_idx" ON "SmsOutbox"("status", "createdAt");

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "AttendanceCorrectionRequest" ADD CONSTRAINT "AttendanceCorrectionRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "AttendanceCorrectionRequest" ADD CONSTRAINT "AttendanceCorrectionRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "AttendanceCorrectionRequest" ADD CONSTRAINT "AttendanceCorrectionRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "StockTransfer" ADD CONSTRAINT "StockTransfer_reversedById_fkey" FOREIGN KEY ("reversedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "SmsIngestToken" ADD CONSTRAINT "SmsIngestToken_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
-- AddForeignKey
ALTER TABLE "SmsOutbox" ADD CONSTRAINT "SmsOutbox_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
