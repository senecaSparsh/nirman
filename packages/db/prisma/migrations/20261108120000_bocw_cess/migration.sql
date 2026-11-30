-- BOCW cess (D27) — 1–2% of construction cost payable to the state building
-- & other construction workers' welfare board (BOCW Cess Act 1996).
-- Self-assessed per project; 2%/month interest accrues on delayed payment.
ALTER TABLE "Project"
    ADD COLUMN "bocwCessRate" DECIMAL(5,2),
    ADD COLUMN "bocwCessRegNo" TEXT;

CREATE TABLE "BocwCessPayment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paymentDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "challanNo" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "voidReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BocwCessPayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BocwCessPayment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "BocwCessPayment_projectId_idx" ON "BocwCessPayment"("projectId");
CREATE INDEX "BocwCessPayment_companyId_idx" ON "BocwCessPayment"("companyId");
