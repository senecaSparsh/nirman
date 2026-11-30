-- CreateTable
CREATE TABLE "ClosedPeriodOverride" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grantedById" TEXT,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "ClosedPeriodOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClosedPeriodOverride_companyId_month_userId_key" ON "ClosedPeriodOverride"("companyId", "month", "userId");

-- CreateIndex
CREATE INDEX "ClosedPeriodOverride_companyId_month_idx" ON "ClosedPeriodOverride"("companyId", "month");

-- AddForeignKey
ALTER TABLE "ClosedPeriodOverride" ADD CONSTRAINT "ClosedPeriodOverride_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
