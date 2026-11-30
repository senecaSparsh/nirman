import { prisma, type Prisma, type AssetType } from "@nirman/db";
import Decimal from "decimal.js";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";
import { reallocateProjectCosts } from "./valuation";
import { logAction } from "./audit";
import {
  postAssetSale,
  postPaymentReceived,
  postDepositReceived,
  postDepositRefund,
  postPaymentReversal,
  postJournalEntry,
  reverseJournalEntry,
  postSaleExpense,
  postBrokerCommission,
  postBrokerCommissionPaid,
  postWipCapitalization,
  postLateInterestReceived,
  ACCT,
} from "./gl-posting";
import { ServiceError } from "./errors";
import { withSerializableTransaction } from "./transaction";
import { emitNotificationEvent, NotificationEventType } from "./notification-event-bus";
import { autoSyncEntryToTally } from "./auto-sync";
import { requiresSaleAgreement, advanceCapApplies, RERA_PRE_AGREEMENT_CAP, sumAcceptedSalePrincipalPayments } from "./sale-policy";
import { computeLateInterest, inr } from "./collections";

/**
 * Principal realised on the sale — cleared, non-void payments minus their
 * late-interest legs. Interest is income over and above the sale price, not
 * payment toward it: including it would over-report "paid" and silently
 * settle schedules for money that was never principal.
 */
export function sumClearedAssetSalePayments(payments: {
  amount: Decimal | string | number;
  interestAmount?: Decimal | string | number | null;
  status: string;
  chequeStatus?: string | null;
}[]): Decimal {
  return payments.reduce((sum, payment) => {
    if (payment.status === "VOID" || payment.chequeStatus === "PENDING" || payment.chequeStatus === "BOUNCED") {
      return sum;
    }
    return sum.plus(new Decimal(payment.amount)).minus(new Decimal(payment.interestAmount ?? 0));
  }, new Decimal(0));
}

/**
 * Sale Service — sell land parcels or built units to customers.
 *
 * Staged deposit flow (real estate):
 *   PENDING → DEPOSIT_RECEIVED → COMPLETED
 *                              ↘ CANCELLED
 *
 * - Asset must be AVAILABLE or HOLD (sellable states)
 * - Asset.saleId must be null (no double-sell)
 * - A deposit is recorded as a LIABILITY (Customer Deposits account) —
 *   revenue + COGS are NOT recognised until the sale completes.
 * - On completion: deposit liability is reversed into revenue, remaining
 *   balance is posted, COGS relieves the asset at cost, asset → SOLD.
 * - Immediate full payment at creation time bypasses the deposit stage
 *   (saleStage = COMPLETED, existing behaviour preserved).
 * - Cancellation refunds the deposit and releases the asset back to AVAILABLE.
 */

/**
 * Reconcile PaymentScheduleItem.paidAmount against actual AssetSalePayment
 * totals for a sale. Distributes total paid FIFO across schedule items.
 *
 * This MUST be called after every AssetSalePayment creation to keep the
 * schedule view consistent with the payment ledger. Without it, the
 * schedule shows "0 paid" even after the customer has paid in full.
 *
 * Only counts CLEARED payments (skips PENDING/BOUNCED cheques) so the
 * schedule reflects realised funds, not provisional ones.
 */
/**
 * Capitalize any production cost that accrued after the unit went
 * AVAILABLE — `setBuiltUnitStatus` only capitalizes at the AVAILABLE
 * transition, so costs posted later (late subcontractor bills, WIP
 * reallocations) stay stranded in WIP (1500) while the sale's COGS
 * release uses live `productionCost`. Without this catch-up, 1800 gets
 * over-credited and can go negative. No-op for PURCHASED units (they
 * post Dr 1800 / Cr Cash at purchase) and for already-capitalized costs.
 */
async function capitalizeOutstandingCost(tx: Prisma.TransactionClient, opts: { saleId: string; companyId: string; userId?: string | null }) {
  const sale = await tx.assetSale.findUnique({ where: { id: opts.saleId }, select: { builtUnitId: true } });
  if (!sale?.builtUnitId) return;
  const unit = await tx.builtUnit.findFirst({ where: { id: sale.builtUnitId, deletedAt: null }, select: { id: true, projectId: true, originType: true, productionCost: true, capitalizedAmount: true } });
  if (!unit || unit.originType !== "CREATED") return;
  const gap = new Decimal(unit.productionCost).minus(new Decimal(unit.capitalizedAmount ?? 0));
  if (!gap.gt(0)) return;
  await postWipCapitalization(tx, {
    companyId: opts.companyId,
    builtUnitId: unit.id,
    projectId: unit.projectId,
    costBasis: gap,
    postedById: opts.userId ?? undefined,
  });
  await tx.builtUnit.update({ where: { id: unit.id }, data: { capitalizedAmount: unit.productionCost } });
}

export async function syncPaymentScheduleFromPayments(tx: Prisma.TransactionClient, saleId: string) {
  const schedule = await tx.paymentSchedule.findFirst({
    where: { assetSaleId: saleId },
    include: { items: { orderBy: { installmentNo: "asc" } } },
  });
  if (!schedule || schedule.items.length === 0) return;

  // Sum all realised payments (skip uncleared cheques + voided payments).
  // A payment's interestAmount leg is late-interest income, not principal —
  // subtract it before allocation or a combined payment over-fills items.
  const payments = await tx.assetSalePayment.findMany({
    where: { assetSaleId: saleId, status: { not: "VOID" } },
    select: { amount: true, interestAmount: true, status: true, chequeStatus: true },
  });
  // sumClearedAssetSalePayments already strips the interest legs — the pool
  // is principal-only.
  const principalPool = Decimal.max(0, sumClearedAssetSalePayments(payments));

  // Distribute FIFO across schedule items against TOTAL due (base + GST) —
  // allocating only item.amount would strand the GST leg unpaid forever.
  // WAIVED rows are skipped — they take no allocation and never revert to
  // PENDING. Every non-waived row is rewritten (no early break) so a
  // shrunken payment pool — void, bounce — actually zeroes the tail instead
  // of leaving stale paidAmount behind.
  let remaining = principalPool;
  for (const item of schedule.items) {
    if (item.status === "WAIVED") continue;
    const itemAmount = new Decimal(item.totalAmount);
    const allocation = remaining.lt(itemAmount) ? Decimal.max(0, remaining) : itemAmount;
    const newStatus = allocation.gte(itemAmount) ? "PAID" : allocation.gt(0) ? "PARTIAL" : "PENDING";
    await tx.paymentScheduleItem.update({
      where: { id: item.id },
      data: { paidAmount: allocation, status: newStatus },
    });
    remaining = remaining.minus(allocation);
  }
}

/**
 * TDS under Section 194-IA: 1% TDS on sale of immovable property
 * where the sale price or stamp duty value exceeds ₹50 lakh.
 * The buyer deducts this from the payment to the seller and deposits
 * it with the government. This function auto-computes the TDS amount
 * if the buyer hasn't manually specified one.
 *
 * @param salePrice The total sale consideration
 * @param manualTds Optional manually-specified TDS amount (takes precedence)
 * @returns The TDS amount to be deducted, or null if not applicable
 */
export function computePropertyTds(
  salePrice: Decimal,
  manualTds?: Decimal | string | number | null,
  stampDutyValue?: Decimal | string | number | null,
): Decimal | null {
  if (manualTds != null) {
    return new Decimal(manualTds);
  }
  // Section 194-IA: 1% of consideration OR stamp duty value — whichever is
  // higher (Finance Act 2022, effective 01.04.2022). No TDS only when BOTH
  // the consideration and the stamp duty value are under ₹50,00,000.
  const THRESHOLD = new Decimal(5000000);
  const RATE = new Decimal(0.01); // 1%
  const sdv = stampDutyValue != null ? new Decimal(stampDutyValue) : new Decimal(0);
  if (salePrice.lt(THRESHOLD) && sdv.lt(THRESHOLD)) {
    return null;
  }
  return Decimal.max(salePrice, sdv).times(RATE).toDecimalPlaces(2);
}

/**
 * Section 194H — TDS on commission paid to a resident broker: 2% when the
 * FY aggregate for that payee crosses ₹20,000 (rate from 01.10.2024;
 * threshold from 01.04.2025). We can't see the broker's annual total, so the
 * pragmatic trigger is this sale's commission — brokers almost always cross
 * ₹20k on a single property deal. Returns null below the floor; the caller
 * may still override with an explicit figure.
 */
export function computeBrokerCommissionTds(
  commission: Decimal,
  manualTds?: Decimal | string | number | null,
): Decimal | null {
  if (manualTds != null) return new Decimal(manualTds);
  if (commission.gte(new Decimal(20000))) {
    return commission.times("0.02").toDecimalPlaces(2);
  }
  return null;
}

async function generateSaleNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = await companyScopedPrefix(tx, companyId, `SL-${ymd}-`);
  return nextSequenceNumber(tx, prefix, 4);
}

export interface SellAssetInput {
  assetType: AssetType;
  landParcelId?: string;
  builtUnitId?: string;
  projectId?: string; // required for PROJECT asset type
  customerId: string;
  companyId: string;
  salePrice: Decimal | number | string;
  gstRate?: Decimal | number | string; // GST % applied on sale (e.g. 1, 5, 18). Default 0.
  paymentMode?: string;
  notes?: string;
  initialPayment?: Decimal | number | string;
  initialPaymentMode?: string;
  userId?: string;
  // Sale deed / registry tracking
  saleDeedNo?: string;          // sale deed / registry number (if registry is done at creation)
  expectedRegistryDate?: string; // ISO date — when registry is expected (if ATS / deferred)
  // ATS (Agreement to Sell) — either atsNo OR saleDeedNo is the registered document
  atsNo?: string;               // ATS registration number (alternative to saleDeedNo)
  atsDate?: string;             // ISO date — when ATS was executed
  allowRegistryBeforeFullPayment?: boolean; // allow registry even if full payment pending
  // Sale compliance documents
  allotmentLetterNo?: string;
  allotmentDate?: string;       // ISO date
  bbaNo?: string;
  bbaDate?: string;             // ISO date
  // TDS tracking
  tdsAmount?: Decimal | number | string;
  stampDutyValue?: Decimal | number | string; // circle-rate value — 194-IA base is max(price, this)
  tdsCertificateNo?: string;
  // Home loan tracking
  homeLoanBank?: string;
  homeLoanAmount?: Decimal | number | string;
  homeLoanSanctionNo?: string;
  homeLoanSanctionDate?: string; // ISO date
  // ── Deal terms ──
  dealMaturityMonths?: number;       // how many months until the deal matures
  paymentCycle?: string;             // free-text: "25% every month", "Quarterly", etc.
  // ── Sale expenses (registry, stamp duty, transfer, lease rent, GST, other) ──
  expenses?: SaleExpenseInput[];
  // ── Custom terms & conditions ──
  terms?: SaleTermInput[];
  // ── Broker / deal source ──
  dealSource?: "SELF" | "BROKER";
  commissionTds?: Decimal | number | string | null; // manual 194H override
  brokerId?: string;
  brokerName?: string;
  brokerPhone?: string;
  commissionAmount?: Decimal | number | string;
  commissionIsPartOfDeal?: boolean;
  // ── Payment schedule (optional at creation) ──
  paymentSchedule?: PaymentScheduleInput;
  // ── Cheque details (if initial payment is by cheque) ──
  initialChequeNo?: string;
  initialChequeDate?: string; // ISO date
  initialChequeBank?: string;
  initialChequePhotoUrl?: string;
  // ── Document uploads (at creation time — optional) ──
  atsDocumentUrl?: string;
  atsDocumentName?: string;
  bbaDocumentUrl?: string;
  bbaDocumentName?: string;
  registryDocumentUrl?: string;
  registryDocumentName?: string;
  allotmentDocumentUrl?: string;
  allotmentDocumentName?: string;
  // ── Draft / LOI (Letter of Intent) ──
  draftDocumentUrl?: string;
  draftDocumentName?: string;
  draftNotes?: string;
  draftDate?: string; // ISO date — when the LOI was signed
}

export interface SaleExpenseInput {
  head: "REGISTRY" | "STAMP_DUTY" | "TRANSFER" | "LEASE_RENT" | "GST" | "OTHER";
  label?: string | null;
  amount: Decimal | number | string;
  borneBy: "CLIENT" | "SELLER" | "NA";
  isIncluded?: boolean;
}

export interface SaleTermInput {
  description: string;
  extraAmount?: Decimal | number | string | null;
  isIncluded?: boolean;
}

export interface PaymentScheduleInput {
  type: "CLP" | "TLP" | "DPP";
  items: PaymentScheduleItemInput[];
}

export interface PaymentScheduleItemInput {
  installmentNo: number;
  description: string;
  percentage: Decimal | number | string;
  amount: Decimal | number | string;
  dueDate?: string | null; // ISO date (for TLP/DPP)
  wbsNodeId?: string | null; // for CLP
}

export async function sellAsset(input: SellAssetInput) {
  const sale = await withSerializableTransaction(async (tx) => {
    // Validate customer
    const customer = await tx.customer.findFirst({
      where: { id: input.customerId, companyId: input.companyId, deletedAt: null },
    });
    if (!customer) throw new ServiceError("Customer not found or deleted", 404);

    const salePrice = new Decimal(input.salePrice);
    if (!salePrice.gt(0)) throw new ServiceError("Sale price must be > 0");

    let projectId: string | null;
    let companyId: string;
    let costBasis: Decimal;
    let landParcelId: string | null = null;
    let builtUnitId: string | null = null;

    if (input.assetType === "LAND") {
      if (!input.landParcelId) throw new ServiceError("Land sale requires landParcelId");
      if (input.builtUnitId) throw new ServiceError("Land sale must not have builtUnitId");
      landParcelId = input.landParcelId;

      // Lock the parcel
      const parcel = await tx.landParcel.findUnique({
        where: { id: input.landParcelId },
      });
      if (!parcel) throw new ServiceError("Land parcel not found", 404);

      // Determine project + company.
      // Standalone land (no project on parcel or landPurchase) is now supported —
      // the sale posts to company-level GL accounts (LAND_ASSET, SALES_REVENUE, COGS).
      const projectIdRaw = parcel.projectId;
      let resolvedProjectId: string | null = null;
      if (projectIdRaw) {
        resolvedProjectId = projectIdRaw;
      } else {
        // Fall back to landPurchase's project
        const landPurchase = await tx.landPurchase.findUnique({
          where: { id: parcel.landPurchaseId },
        });
        if (landPurchase?.projectId) {
          resolvedProjectId = landPurchase.projectId;
        }
        // If still null → standalone land sale (no project). This is valid.
      }

      if (resolvedProjectId) {
        projectId = resolvedProjectId;
        const project = await tx.project.findFirst({ where: { id: projectId, deletedAt: null } });
        if (!project) throw new ServiceError("Project not found", 404);
        companyId = project.companyId;
      } else {
        // Standalone land — get companyId from the landPurchase
        projectId = ""; // placeholder, will be set to null on AssetSale
        const landPurchase = await tx.landPurchase.findUnique({
          where: { id: parcel.landPurchaseId },
          select: { companyId: true },
        });
        if (!landPurchase) throw new ServiceError("Land purchase not found", 404);
        companyId = landPurchase.companyId;
      }
      // Seal before status errors — a foreign parcel must read as "not
      // found", not leak its lifecycle state (status oracle).
      if (companyId !== input.companyId) {
        throw new ServiceError("Asset not found in this company", 404);
      }
      if (parcel.deletedAt) throw new ServiceError("Land parcel is deleted");
      if (parcel.status !== "AVAILABLE" && parcel.status !== "HOLD") {
        throw new ServiceError(`Cannot sell parcel in status ${parcel.status}. Must be AVAILABLE or HOLD.`);
      }
      if (parcel.saleId) throw new ServiceError("Parcel is already sold (double-sell guard)");
      costBasis = new Decimal(parcel.acquisitionCost);
      // NOTE: asset status is NOT changed here — it stays AVAILABLE until a
      // deposit is recorded (→ RESERVED) or the sale completes (→ SOLD).
    } else if (input.assetType === "BUILT_UNIT") {
      if (!input.builtUnitId) throw new ServiceError("Built unit sale requires builtUnitId");
      if (input.landParcelId) throw new ServiceError("Built unit sale must not have landParcelId");
      builtUnitId = input.builtUnitId;

      const unit = await tx.builtUnit.findUnique({
        where: { id: input.builtUnitId },
      });
      if (!unit) throw new ServiceError("Built unit not found", 404);

      projectId = unit.projectId;
      const project = await tx.project.findFirst({ where: { id: projectId!, deletedAt: null } });
      if (!project) throw new ServiceError("Project not found", 404);
      companyId = project.companyId;
      // Seal before status errors — same status-oracle guard as LAND.
      if (companyId !== input.companyId) {
        throw new ServiceError("Asset not found in this company", 404);
      }
      if (unit.deletedAt) throw new ServiceError("Built unit is deleted");
      if (unit.status !== "AVAILABLE" && unit.status !== "HOLD") {
        throw new ServiceError(`Cannot sell unit in status ${unit.status}. Must be AVAILABLE or HOLD.`);
      }
      if (unit.saleId) throw new ServiceError("Unit is already sold (double-sell guard)");
      costBasis = new Decimal(unit.productionCost);
      // NOTE: asset status is NOT changed here — see above.
    } else if (input.assetType === "PROJECT") {
      // ── Project-level sale: sell the entire project (all units) to one buyer ──
      if (!input.projectId) throw new ServiceError("Project sale requires projectId");
      if (input.builtUnitId || input.landParcelId) throw new ServiceError("Project sale must not have builtUnitId or landParcelId");

      const project = await tx.project.findUnique({ where: { id: input.projectId } });
      if (!project) throw new ServiceError("Project not found", 404);

      projectId = project.id;
      companyId = project.companyId;
      // Seal before status errors — same status-oracle guard as LAND.
      if (companyId !== input.companyId) {
        throw new ServiceError("Asset not found in this company", 404);
      }
      if (project.deletedAt) throw new ServiceError("Project is deleted");

      // Check all units are sellable (AVAILABLE or HOLD, not already sold)
      const units = await tx.builtUnit.findMany({
        where: { projectId: project.id, deletedAt: null },
      });
      if (units.length === 0) throw new ServiceError("Project has no units to sell");
      const unsellable = units.filter((u) => u.status !== "AVAILABLE" && u.status !== "HOLD");
      if (unsellable.length > 0) {
        throw new ServiceError(
          `Cannot sell project: ${unsellable.length} unit(s) are not in AVAILABLE/HOLD status (e.g. SOLD/RESERVED). Only fully available projects can be sold as a whole.`,
        );
      }
      const alreadySold = units.filter((u) => u.saleId !== null);
      if (alreadySold.length > 0) {
        throw new ServiceError(`Cannot sell project: ${alreadySold.length} unit(s) are already locked to a sale`);
      }

      // Cost basis = sum of all units' production cost
      costBasis = units.reduce((sum, u) => sum.plus(new Decimal(u.productionCost)), new Decimal(0));
      // NOTE: individual unit statuses are NOT changed here — they stay AVAILABLE
      // until a deposit is recorded (→ RESERVED) or the sale completes (→ SOLD).
    } else {
      throw new ServiceError(`Unsupported asset type: ${input.assetType}`);
    }

    // Tenant seal: the company derived from the asset must match the caller's —
    // otherwise a caller could sell ANOTHER tenant's land/units and the sale
    // would silently land in the victim's books with their revenue.
    if (companyId !== input.companyId) {
      throw new ServiceError("Asset not found in this company", 404);
    }

    // Broker must belong to the same company — an unchecked brokerId let a
    // caller attach another tenant's broker row to their sale (cross-tenant
    // reference + the victim's broker record showing foreign sales).
    if (input.brokerId) {
      const broker = await tx.broker.findFirst({
        where: { id: input.brokerId, companyId: input.companyId, deletedAt: null },
        select: { id: true },
      });
      if (!broker) throw new ServiceError("Broker not found", 404);
    }

    // Compute GST on the sale (Output GST liability)
    const gstRate = input.gstRate ? new Decimal(input.gstRate) : new Decimal(0);
    if (gstRate.lt(0) || gstRate.gt(100)) throw new ServiceError("gstRate must be between 0 and 100");
    const gstAmount = salePrice.mul(gstRate).div(100).toDecimalPlaces(2);

    // Determine whether this is an immediate full-payment sale or a staged sale.
    // Total collectible = salePrice + gstAmount − TDS the buyer withholds
    // under 194-IA (that portion is deposited to the ITD, never paid to us).
    const saleTds = computePropertyTds(salePrice, input.tdsAmount, input.stampDutyValue) ?? new Decimal(0);
    const totalCollectible = salePrice.plus(gstAmount).minus(saleTds);
    const initAmount = input.initialPayment ? new Decimal(input.initialPayment) : new Decimal(0);
    if (initAmount.gt(0) && initAmount.gt(totalCollectible)) {
      throw new ServiceError(`Initial payment ${initAmount} exceeds total ${totalCollectible} (sale price + GST)`);
    }
    // RERA Section 13 — initial collections stay capped at 10% until the
    // registered ATS/BBA reference, date and agreement document are recorded.
    if (
      initAmount.gt(0) &&
      advanceCapApplies({
        assetType: input.assetType,
        projectId: projectId || null,
        atsNo: input.atsNo ?? null,
        atsDate: input.atsDate ?? null,
        atsDocumentUrl: input.atsDocumentUrl ?? null,
        bbaNo: input.bbaNo ?? null,
        bbaDate: input.bbaDate ?? null,
        bbaDocumentUrl: input.bbaDocumentUrl ?? null,
      })
    ) {
      const cap = salePrice.mul(RERA_PRE_AGREEMENT_CAP);
      if (initAmount.gt(cap)) {
        throw new ServiceError(
          `RERA Section 13 — booking advance ${initAmount} exceeds the 10% pre-agreement cap (${cap.toFixed(2)}). Record the registered ATS/BBA number and date, and attach the agreement, before collecting more.`,
        );
      }
    }
    const isImmediateFullPayment = initAmount.gt(0) && initAmount.gte(totalCollectible);

    // Create the sale (always starts as PENDING; upgraded below if immediate)
    const profit = salePrice.minus(costBasis);

    // Compute deal maturity date if months provided
    let dealMaturityDate: Date | null = null;
    if (input.dealMaturityMonths && input.dealMaturityMonths > 0) {
      dealMaturityDate = new Date();
      dealMaturityDate.setMonth(dealMaturityDate.getMonth() + input.dealMaturityMonths);
    }

    const sale = await tx.assetSale.create({
      data: {
        saleNumber: await generateSaleNumber(tx, input.companyId),
        assetType: input.assetType,
        landParcelId,
        builtUnitId,
        customerId: input.customerId,
        projectId: projectId || null,
        companyId,
        salePrice,
        gstRate,
        gstAmount,
        costBasis,
        profit,
        paymentStatus: "PENDING",
        paymentMode: input.paymentMode,
        notes: input.notes,
        saleStage: "PENDING",
        saleDeedNo: input.saleDeedNo ?? null,
        expectedRegistryDate: input.expectedRegistryDate ? new Date(input.expectedRegistryDate) : null,
        // ATS (Agreement to Sell) — merged with registry
        atsNo: input.atsNo ?? null,
        atsDate: input.atsDate
          ? new Date(input.atsDate)
          : input.atsDocumentUrl
            ? new Date() // uploaded ATS at booking stamps the agreement date — same rule as uploadSaleDocument
            : null,
        allowRegistryBeforeFullPayment: input.allowRegistryBeforeFullPayment ?? false,
        // Sale compliance documents
        allotmentLetterNo: input.allotmentLetterNo ?? null,
        allotmentDate: input.allotmentDate ? new Date(input.allotmentDate) : null,
        bbaNo: input.bbaNo ?? null,
        bbaDate: input.bbaDate
          ? new Date(input.bbaDate)
          : input.bbaDocumentUrl
            ? new Date() // uploaded BBA at booking stamps the agreement date
            : null,
        // TDS tracking — auto-compute 1% under Section 194-IA on the higher
        // of sale price and stamp duty value if either crosses ₹50L.
        stampDutyValue: input.stampDutyValue ? new Decimal(input.stampDutyValue) : null,
        tdsAmount: computePropertyTds(new Decimal(input.salePrice!), input.tdsAmount, input.stampDutyValue),
        tdsCertificateNo: input.tdsCertificateNo ?? null,
        // Home loan tracking
        homeLoanBank: input.homeLoanBank ?? null,
        homeLoanAmount: input.homeLoanAmount ? new Decimal(input.homeLoanAmount) : null,
        homeLoanSanctionNo: input.homeLoanSanctionNo ?? null,
        homeLoanSanctionDate: input.homeLoanSanctionDate ? new Date(input.homeLoanSanctionDate) : null,
        // Deal terms
        dealMaturityMonths: input.dealMaturityMonths ?? null,
        dealMaturityDate,
        paymentCycle: input.paymentCycle ?? null,
        // Broker / deal source
        dealSource: input.dealSource ?? "SELF",
        brokerId: input.brokerId ?? null,
        brokerName: input.brokerName ?? null,
        brokerPhone: input.brokerPhone ?? null,
        commissionAmount: input.commissionAmount ? new Decimal(input.commissionAmount) : null,
        commissionTds: input.commissionAmount && input.dealSource === "BROKER"
          ? computeBrokerCommissionTds(new Decimal(input.commissionAmount), input.commissionTds)
          : null,
        commissionIsPartOfDeal: input.commissionIsPartOfDeal ?? false,
        // Salesperson attribution — the column existed but was never written,
        // so "my deals" views had nothing to key on.
        createdById: input.userId ?? null,
        // Document uploads
        atsDocumentUrl: input.atsDocumentUrl ?? null,
        atsDocumentName: input.atsDocumentName ?? null,
        bbaDocumentUrl: input.bbaDocumentUrl ?? null,
        bbaDocumentName: input.bbaDocumentName ?? null,
        registryDocumentUrl: input.registryDocumentUrl ?? null,
        registryDocumentName: input.registryDocumentName ?? null,
        allotmentDocumentUrl: input.allotmentDocumentUrl ?? null,
        allotmentDocumentName: input.allotmentDocumentName ?? null,
        // Draft / LOI
        draftDocumentUrl: input.draftDocumentUrl ?? null,
        draftDocumentName: input.draftDocumentName ?? null,
        draftNotes: input.draftNotes ?? null,
        draftDate: input.draftDate ? new Date(input.draftDate) : null,
      },
    });

    // Lock the asset by setting saleId (prevents double-sell regardless of status)
    if (input.assetType === "LAND" && landParcelId) {
      await tx.landParcel.update({ where: { id: landParcelId }, data: { saleId: sale.id } });
    } else if (input.assetType === "BUILT_UNIT" && builtUnitId) {
      await tx.builtUnit.update({ where: { id: builtUnitId }, data: { saleId: sale.id } });
    } else if (input.assetType === "PROJECT" && projectId) {
      // Lock ALL units in the project
      await tx.builtUnit.updateMany({
        where: { projectId, deletedAt: null },
        data: { saleId: sale.id },
      });
    }

    // ── Create sale expenses (registry, stamp duty, transfer, etc.) ──
    if (input.expenses && input.expenses.length > 0) {
      for (const [i, exp] of input.expenses.entries()) {
        const amount = new Decimal(exp.amount);
        if (amount.lt(0)) throw new ServiceError(`Expense amount cannot be negative for head ${exp.head}`);
        const saleExpense = await tx.saleExpense.create({
          data: {
            assetSaleId: sale.id,
            head: exp.head,
            label: exp.label ?? null,
            amount,
            borneBy: exp.borneBy,
            isIncluded: exp.isIncluded ?? false,
            sortOrder: i,
          },
        });
        // GL post for seller-borne expenses (client-borne = collected via payment, NA = no posting)
        if (exp.borneBy === "SELLER" && amount.gt(0)) {
          await postSaleExpense(tx, {
            companyId,
            assetSaleId: sale.id,
            saleExpenseId: saleExpense.id,
            amount,
            postedById: input.userId,
          });
        }
      }
    }

    // ── Create sale terms & conditions ──
    if (input.terms && input.terms.length > 0) {
      for (const [i, term] of input.terms.entries()) {
        await tx.saleTerm.create({
          data: {
            assetSaleId: sale.id,
            description: term.description,
            extraAmount: term.extraAmount ? new Decimal(term.extraAmount) : null,
            isIncluded: term.isIncluded ?? true,
            sortOrder: i,
          },
        });
      }
    }

    // ── Accrue broker commission (if broker deal with commission) ──
    if (input.dealSource === "BROKER" && input.commissionAmount) {
      const commission = new Decimal(input.commissionAmount);
      if (commission.gt(0)) {
        const tds = computeBrokerCommissionTds(commission, input.commissionTds);
        await postBrokerCommission(tx, {
          companyId,
          assetSaleId: sale.id,
          amount: commission,
          tdsAmount: tds,
          postedById: input.userId,
        });
      }
    }

    // ── Create payment schedule (if provided) ──
    if (input.paymentSchedule && input.paymentSchedule.items.length > 0) {
      const schedule = input.paymentSchedule;
      const scheduleTotal = schedule.items.reduce(
        (sum, item) => sum.plus(new Decimal(item.amount)),
        new Decimal(0),
      );
      const scheduleGst = new Decimal(0); // GST is tracked at sale level, not per-installment
      await tx.paymentSchedule.create({
        data: {
          assetSaleId: sale.id,
          type: schedule.type,
          totalAmount: scheduleTotal,
          gstAmount: scheduleGst,
          grandTotal: scheduleTotal.plus(scheduleGst),
          items: {
            create: schedule.items.map((item) => ({
              installmentNo: item.installmentNo,
              description: item.description,
              percentage: new Decimal(item.percentage),
              amount: new Decimal(item.amount),
              gstPercentage: new Decimal(0),
              gstAmount: new Decimal(0),
              totalAmount: new Decimal(item.amount),
              dueDate: item.dueDate ? new Date(item.dueDate) : null,
              wbsNodeId: item.wbsNodeId ?? null,
            })),
          },
        },
      });
    } else if (input.dealMaturityMonths && input.dealMaturityMonths > 0) {
      // ── Auto-generate a TLP schedule from deal terms ──
      // If the user provided dealMaturityMonths but no explicit schedule,
      // auto-generate equal monthly installments from the deal terms.
      const advanceAmount = initAmount;
      const autoItems = autoGenerateScheduleItems(
        salePrice,
        gstAmount,
        advanceAmount,
        input.dealMaturityMonths,
      );
      if (autoItems.length > 0) {
        const scheduleTotal = autoItems.reduce(
          (sum, item) => sum.plus(new Decimal(item.amount)),
          new Decimal(0),
        );
        await tx.paymentSchedule.create({
          data: {
            assetSaleId: sale.id,
            type: "TLP",
            totalAmount: scheduleTotal,
            gstAmount: new Decimal(0),
            grandTotal: scheduleTotal,
            items: {
              create: autoItems.map((item) => ({
                installmentNo: item.installmentNo,
                description: item.description,
                percentage: new Decimal(item.percentage),
                amount: new Decimal(item.amount),
                gstPercentage: new Decimal(0),
                gstAmount: new Decimal(0),
                totalAmount: new Decimal(item.amount),
                dueDate: item.dueDate ? new Date(item.dueDate) : null,
                wbsNodeId: item.wbsNodeId ?? null,
              })),
            },
          },
        });
      }
    }

    if (isImmediateFullPayment) {
      // ── Immediate full payment: recognise revenue + COGS now (existing behaviour) ──
      await markAssetStatus(tx, input.assetType, landParcelId, builtUnitId, "SOLD", projectId || null);
      await delistPortalListings(tx, builtUnitId, projectId || null);

      await tx.assetSalePayment.create({
        data: {
          assetSaleId: sale.id,
          amount: initAmount,
          mode: input.initialPaymentMode ?? "BANK_TRANSFER",
          // Cheque details
          chequeNo: input.initialChequeNo ?? null,
          chequeDate: input.initialChequeDate ? new Date(input.initialChequeDate) : null,
          chequeBank: input.initialChequeBank ?? null,
          chequePhotoUrl: input.initialChequePhotoUrl ?? null,
          chequeStatus: (input.initialPaymentMode === "CHEQUE") ? "PENDING" : null,
        },
      });
      await syncPaymentScheduleFromPayments(tx, sale.id);

      // For immediate full payment, keep the sale at DEPOSIT_RECEIVED even
      // though payment is fully received. The sale must be explicitly
      // completed via completeSale() after ATS/BBA + registry documents
      // are uploaded — per the owner's required lifecycle:
      // Sale Order → ATS/BBA → Registry → Complete.
      // (Cheque payments are also DEPOSIT_RECEIVED until the cheque clears.)
      const isChequePayment = input.initialPaymentMode === "CHEQUE";
      await tx.assetSale.update({
        where: { id: sale.id },
        data: {
          paymentStatus: "PAID",
          saleStage: "DEPOSIT_RECEIVED",
          finalSaleDate: null,
        },
      });

      // Post revenue + COGS only for non-cheque immediate full payment
      // (cheque payments are provisional until cleared).
      // Revenue recognition happens here because payment is confirmed;
      // the sale *stage* stays DEPOSIT_RECEIVED until documents are uploaded.
      if (!isChequePayment) {
        await capitalizeOutstandingCost(tx, { saleId: sale.id, companyId, userId: input.userId });
        await postAssetSale(tx, {
          companyId,
          assetSaleId: sale.id,
          assetType: input.assetType,
          salePrice,
          costBasis,
          gstAmount,
          postedById: input.userId,
        });

        // Post the cash payment (settles the receivable)
        const payment = await tx.assetSalePayment.findFirst({
          where: { assetSaleId: sale.id },
          orderBy: { paymentDate: "desc" },
        });
        if (payment) {
          await postPaymentReceived(tx, {
            companyId,
            assetSaleId: sale.id,
            paymentId: payment.id,
            amount: initAmount,
            postedById: input.userId,
          });
        }
      } else {
        // Cheque payment: post as deposit liability (not revenue)
        await postDepositReceived(tx, {
          companyId,
          assetSaleId: sale.id,
          amount: initAmount,
          postedById: input.userId,
        });
      }
    } else if (initAmount.gt(0)) {
      // ── Partial initial payment: treat as a deposit (liability, no revenue yet) ──
      await markAssetStatus(tx, input.assetType, landParcelId, builtUnitId, "RESERVED", projectId || null);
      await delistPortalListings(tx, builtUnitId, projectId || null);

      await tx.assetSalePayment.create({
        data: {
          assetSaleId: sale.id,
          amount: initAmount,
          mode: input.initialPaymentMode ?? "BANK_TRANSFER",
          // Cheque details
          chequeNo: input.initialChequeNo ?? null,
          chequeDate: input.initialChequeDate ? new Date(input.initialChequeDate) : null,
          chequeBank: input.initialChequeBank ?? null,
          chequePhotoUrl: input.initialChequePhotoUrl ?? null,
          chequeStatus: (input.initialPaymentMode === "CHEQUE") ? "PENDING" : null,
        },
      });
      await syncPaymentScheduleFromPayments(tx, sale.id);

      await tx.assetSale.update({
        where: { id: sale.id },
        data: {
          paymentStatus: "PARTIAL",
          saleStage: "DEPOSIT_RECEIVED",
          depositAmount: initAmount,
          depositDate: new Date(),
        },
      });

      // Post deposit as a liability (Dr Cash, Cr Customer Deposits)
      await postDepositReceived(tx, {
        companyId,
        assetSaleId: sale.id,
        amount: initAmount,
        postedById: input.userId,
      });
    }
    // else: no payment → sale stays PENDING, asset stays AVAILABLE (but saleId-locked)

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId,
        action: "ASSET_SALE_CREATE",
        entityType: "AssetSale",
        entityId: sale.id,
        after: {
          saleNumber: sale.saleNumber,
          assetType: sale.assetType,
          salePrice: sale.salePrice,
          saleStage: isImmediateFullPayment ? "DEPOSIT_RECEIVED" : initAmount.gt(0) ? "DEPOSIT_RECEIVED" : "PENDING",
        },
      });
    }

    return sale;
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.SALE_CREATED,
    companyId: input.companyId,
    entityType: "AssetSale",
    entityId: sale.id,
    variables: {
      saleNumber: sale.saleNumber,
      salePrice: new Decimal(sale.salePrice).toFixed(2),
      assetType: sale.assetType,
    },
    timestamp: new Date(),
  });

  // Auto-sync to Tally (best-effort)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: sale.id, sourceType: "ASSET_SALE" },
        select: { id: true },
      });
      if (je) await autoSyncEntryToTally(input.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  return sale;
}

// ───────────────────────────────────────────────────────────
//  Deposit stage — record a customer deposit on a pending sale
// ───────────────────────────────────────────────────────────

export interface RecordDepositInput {
  saleId: string;
  depositAmount: Decimal | number | string;
  paymentMode?: string;
  reference?: string;
  userId?: string;
  /** When the money actually moved — a field collection keyed next morning
   *  keeps its real date; the GL entry posts at this date too. */
  paymentDate?: Date;
  // Cheque details
  chequeNo?: string;
  chequeDate?: string; // ISO date
  chequeBank?: string;
  chequePhotoUrl?: string;
}

export async function recordDeposit(input: RecordDepositInput) {
  if (input.paymentDate && input.paymentDate.getTime() > Date.now() + 86_400_000) {
    throw new ServiceError("Payment date cannot be in the future", 400);
  }
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: input.saleId },
      include: { payments: true, customer: { select: { name: true } } },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot record deposit on a cancelled sale");
    if (sale.saleStage === "COMPLETED") throw new ServiceError("Sale is already completed");

    // Guard against double-entry: a UTR/cheque no is unique per bank
    // transaction. Same reference on ANY sale in this company means the
    // same money is being booked twice.
    if (input.reference) {
      const dupe = await tx.assetSalePayment.findFirst({
        where: {
          reference: input.reference,
          assetSale: { companyId: sale.companyId },
        },
        select: { id: true, assetSaleId: true },
      });
      if (dupe) {
        throw new ServiceError(
          `Reference ${input.reference} is already recorded on another payment (sale ${dupe.assetSaleId}). Check the UTR/cheque number — the same bank transaction cannot pay two sales.`,
        );
      }
    }
    // Cheque-number guard — the form captures chequeNo separately from the
    // reference field; the same physical cheque cannot settle two sales.
    // Voided and bounced rows don't count (a bounced cheque can re-present).
    if ((input.paymentMode === "CHEQUE") && input.chequeNo) {
      const dupe = await tx.assetSalePayment.findFirst({
        where: {
          chequeNo: input.chequeNo,
          status: { not: "VOID" },
          chequeStatus: { not: "BOUNCED" },
          assetSale: { companyId: sale.companyId },
        },
        select: { id: true, assetSaleId: true },
      });
      if (dupe) {
        throw new ServiceError(
          `Cheque ${input.chequeNo} is already recorded on sale ${dupe.assetSaleId} — the same physical cheque cannot pay two sales.`,
        );
      }
    }

    // Double-submit guard — a cash/NEFT payment carries no unique
    // reference, so the same UI double-click would post a duplicate JE.
    // Same sale + amount + mode + actor within 15s is almost always a
    // retry, not a genuinely separate collection. Payments carrying a
    // reference/chequeNo are already covered by the dedup guards above —
    // two distinct same-amount cheques must not false-positive here.
    const recentDupe = input.reference || input.chequeNo ? null : await tx.assetSalePayment.findFirst({
      where: {
        assetSaleId: sale.id,
        amount: new Decimal(input.depositAmount),
        mode: input.paymentMode,
        status: { not: "VOID" },
        createdAt: { gte: new Date(Date.now() - 15_000) },
      },
      select: { id: true },
    });
    if (recentDupe) {
      throw new ServiceError(
        "An identical payment on this sale was recorded moments ago — if this is a genuinely separate collection, wait a few seconds and retry.",
        409,
      );
    }

    const depositAmount = new Decimal(input.depositAmount);
    if (!depositAmount.gt(0)) throw new ServiceError("Deposit amount must be > 0");

    const salePrice = new Decimal(sale.salePrice);
    const gstAmount = new Decimal(sale.gstAmount);
    // Buyer-withheld 194-IA TDS is discharged to the ITD — net it out of
    // what the customer still needs to pay.
    const totalCollectible = salePrice.plus(gstAmount).minus(new Decimal(sale.tdsAmount ?? 0));
    const existingDeposit = sale.depositAmount ? new Decimal(sale.depositAmount) : new Decimal(0);
    const priorAccepted = Decimal.max(existingDeposit, sumAcceptedSalePrincipalPayments(sale.payments));
    const cumulativeAccepted = priorAccepted.plus(depositAmount);
    if (cumulativeAccepted.gt(totalCollectible)) {
      throw new ServiceError(
        `Deposit ${cumulativeAccepted} would exceed total ${totalCollectible} (sale price + GST)`,
      );
    }

    // RERA Section 13 — the cap lifts only after registration details and the
    // agreement document are recorded; standalone land sales remain exempt.
    if (
      advanceCapApplies({
        assetType: sale.assetType,
        projectId: sale.projectId,
        atsNo: sale.atsNo,
        atsDate: sale.atsDate,
        atsDocumentUrl: sale.atsDocumentUrl,
        bbaNo: sale.bbaNo,
        bbaDate: sale.bbaDate,
        bbaDocumentUrl: sale.bbaDocumentUrl,
      })
    ) {
      const cap = salePrice.mul(RERA_PRE_AGREEMENT_CAP);
      if (cumulativeAccepted.gt(cap)) {
        throw new ServiceError(
          `RERA Section 13 — pre-agreement collections are capped at 10% of the sale price (cap ${inr(cap)}, this payment would take collections to ${inr(cumulativeAccepted)}). Record the registered ATS/BBA number and date, and attach the agreement, before collecting more.`,
        );
      }
    }

    // Record the deposit as a payment row (for audit trail / receipts)
    const payment = await tx.assetSalePayment.create({
      data: {
        assetSaleId: input.saleId,
        amount: depositAmount,
        mode: input.paymentMode ?? "BANK_TRANSFER",
        reference: input.reference,
        paymentDate: input.paymentDate ?? new Date(),
        // Cheque details
        chequeNo: input.chequeNo ?? null,
        chequeDate: input.chequeDate ? new Date(input.chequeDate) : null,
        chequeBank: input.chequeBank ?? null,
        chequePhotoUrl: input.chequePhotoUrl ?? null,
        chequeStatus: (input.paymentMode === "CHEQUE") ? "PENDING" : null,
      },
    });
    await syncPaymentScheduleFromPayments(tx, input.saleId);

    // Update sale stage + deposit fields
    const paymentStatus = cumulativeAccepted.gte(totalCollectible) ? "PAID" : "PARTIAL";
    await tx.assetSale.update({
      where: { id: input.saleId },
      data: {
        saleStage: "DEPOSIT_RECEIVED",
        depositAmount: cumulativeAccepted,
        depositDate: sale.depositDate ?? input.paymentDate ?? new Date(),
        paymentStatus,
      },
    });

    // Set asset to RESERVED
    await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "RESERVED", sale.projectId);

    // Post deposit liability: Dr Cash, Cr Customer Deposits
    await postDepositReceived(tx, {
      companyId: sale.companyId,
      assetSaleId: input.saleId,
      amount: depositAmount,
      entryDate: payment.paymentDate,
      postedById: input.userId,
    });

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_DEPOSIT",
        entityType: "AssetSale",
        entityId: input.saleId,
        after: { depositAmount: depositAmount.toString(), paymentMode: input.paymentMode, saleStage: "DEPOSIT_RECEIVED" },
      });
    }

    return { payment, saleStage: "DEPOSIT_RECEIVED" as const, paymentStatus, companyId: sale.companyId, customerName: sale.customer?.name ?? "" };
  });

  // Auto-sync the deposit GL entry to Tally (best-effort, outside the tx)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: input.saleId, sourceType: "ASSET_SALE_DEPOSIT" },
        select: { id: true },
      });
      if (je) await autoSyncEntryToTally(result.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  // Deposit received — money in the bank; sales+finance should hear it.
  void emitNotificationEvent({
    eventType: NotificationEventType.CUSTOMER_DEPOSIT_RECEIVED,
    companyId: result.companyId,
    excludeIds: [input.userId],
    entityType: "AssetSale",
    entityId: input.saleId,
    variables: {
      amount: String(input.depositAmount),
      customerName: result.customerName,
    },
    timestamp: new Date(),
  });

  return result;
}

// ───────────────────────────────────────────────────────────
//  Complete sale — final payment + title transfer + revenue recognition
// ───────────────────────────────────────────────────────────

export interface CompleteSaleInput {
  saleId: string;
  finalPaymentAmount?: Decimal | number | string; // remaining balance (default: salePrice - deposit)
  paymentMode?: string;
  reference?: string;
  userId?: string;
  saleDeedNo?: string; // sale deed / registry number — captured at completion
  // ATS (Agreement to Sell) — either atsNo OR saleDeedNo is the registered document
  atsNo?: string;       // ATS registration number (alternative to saleDeedNo)
  atsDate?: string;     // date the ATS was executed
  // Compliance fields that can be captured at completion
  allotmentLetterNo?: string;
  allotmentDate?: string;
  bbaNo?: string;
  bbaDate?: string;
  tdsAmount?: Decimal | number | string;
  stampDutyValue?: Decimal | number | string; // circle-rate value — 194-IA base is max(price, this)
  tdsCertificateNo?: string;
  // Home loan details — often finalized at completion, not at booking
  homeLoanBank?: string;
  homeLoanAmount?: Decimal | number | string;
  homeLoanSanctionNo?: string;
  homeLoanSanctionDate?: string;
  // Cheque details (if final payment is by cheque)
  chequeNo?: string;
  chequeDate?: string;
  chequeBank?: string;
  chequePhotoUrl?: string;
  // Registry document upload — REQUIRED for completion
  registryDocumentUrl?: string;
  registryDocumentName?: string;
  // Agreement documents — at least one of ATS/BBA required for completion;
  // may be supplied here if not already uploaded on the sale record.
  atsDocumentUrl?: string;
  atsDocumentName?: string;
  bbaDocumentUrl?: string;
  bbaDocumentName?: string;
}

export async function completeSale(input: CompleteSaleInput) {
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: input.saleId },
      include: { payments: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot complete a cancelled sale");
    if (sale.saleStage === "COMPLETED") throw new ServiceError("Sale is already completed");
    // Sale must have a deposit recorded (DEPOSIT_RECEIVED or REGISTRY_PENDING
    // stage) before it can be completed. This enforces the lifecycle:
    //   PENDING → DEPOSIT_RECEIVED → REGISTRY_PENDING (optional) → COMPLETED
    // A full-cash sale still goes through recordDeposit first.
    if (sale.saleStage !== "DEPOSIT_RECEIVED" && sale.saleStage !== "REGISTRY_PENDING") {
      throw new ServiceError(
        "Sale must have a deposit recorded before it can be completed. Record the deposit first.",
      );
    }

    // ── Document gating ──
    // Sale completion requires the document trail per the owner's lifecycle:
    // Sale Order → ATS/BBA → Registry → Complete.
    // At minimum, the registry document must be uploaded. ATS or BBA should
    // also be uploaded (at least one of the two) before the sale can complete.
    const registryDocUrl = input.registryDocumentUrl ?? sale.registryDocumentUrl;
    if (!registryDocUrl) {
      throw new ServiceError(
        "Sale cannot be completed without uploading the registry document. Please upload the sale deed / registry document first.",
      );
    }
    const atsDocUrl = input.atsDocumentUrl ?? sale.atsDocumentUrl;
    const bbaDocUrl = input.bbaDocumentUrl ?? sale.bbaDocumentUrl;
    if (requiresSaleAgreement(sale.assetType, sale.projectId) && !atsDocUrl && !bbaDocUrl) {
      throw new ServiceError(
        "Sale cannot be completed without uploading at least one of ATS or BBA document. Please upload the ATS or BBA document first.",
      );
    }

    const salePrice = new Decimal(sale.salePrice);
    const gstAmount = new Decimal(sale.gstAmount);
    const costBasis = new Decimal(sale.costBasis);
    const totalPaidSoFar = sumClearedAssetSalePayments(sale.payments);

    // Determine the final payment (remaining cash balance — the 194-IA TDS
    // leg is settled by the buyer depositing with the ITD, booked as
    // TDS_RECEIVABLE, never collected in cash).
    const remainingBalance = salePrice.plus(gstAmount).minus(new Decimal(sale.tdsAmount ?? 0)).minus(totalPaidSoFar);
    const finalPayment = input.finalPaymentAmount != null
      ? new Decimal(input.finalPaymentAmount)
      : remainingBalance;
    if (finalPayment.lt(0)) throw new ServiceError("Final payment cannot be negative");
    if (finalPayment.gt(remainingBalance)) {
      throw new ServiceError(`Final payment (${finalPayment}) exceeds remaining balance (${remainingBalance})`);
    }
    if (finalPayment.gt(0)) {
      // Record the final payment
      await tx.assetSalePayment.create({
        data: {
          assetSaleId: input.saleId,
          amount: finalPayment,
          mode: input.paymentMode ?? "BANK_TRANSFER",
          reference: input.reference,
          // Cheque details
          chequeNo: input.chequeNo ?? null,
          chequeDate: input.chequeDate ? new Date(input.chequeDate) : null,
          chequeBank: input.chequeBank ?? null,
          chequePhotoUrl: input.chequePhotoUrl ?? null,
          chequeStatus: (input.paymentMode === "CHEQUE") ? "PENDING" : null,
        },
      });
      await syncPaymentScheduleFromPayments(tx, input.saleId);
    }

    // Mark asset SOLD + delist portal listings
    await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "SOLD", sale.projectId);
    await delistPortalListings(tx, sale.builtUnitId, sale.projectId);

    // Section 194-IA: the buyer deducts 1% and remits it to the government. That
    // deduction is a receivable (Form 26AS credit), not an open customer balance.
    const tdsDeducted = computePropertyTds(sale.salePrice, input.tdsAmount, input.stampDutyValue ?? sale.stampDutyValue);
    // remainingBalance is already net of TDS — if a TDS amount applies it is
    // always settled as a receivable at completion (Dr TDS_RECEIVABLE / Cr AR).
    const tdsReceivable = tdsDeducted && tdsDeducted.gt(0) ? tdsDeducted : new Decimal(0);
    const paymentStatus = computePaymentStatus(
      totalPaidSoFar.plus(input.paymentMode === "CHEQUE" ? 0 : finalPayment).plus(tdsReceivable),
      salePrice.plus(gstAmount),
    );

    // Update sale stage
    await tx.assetSale.update({
      where: { id: input.saleId },
      data: {
        saleStage: "COMPLETED",
        finalSaleDate: new Date(),
        // PAID only when the recorded payments cover the full price —
        // a partial final payment leaves the remainder as receivable.
        paymentStatus,
        ...(input.saleDeedNo ? { saleDeedNo: input.saleDeedNo } : {}),
        // ATS fields — either atsNo OR saleDeedNo is the registered document
        ...(input.atsNo ? { atsNo: input.atsNo } : {}),
        ...(input.atsDate ? { atsDate: new Date(input.atsDate) } : {}),
        // Registry document
        ...(input.registryDocumentUrl ? { registryDocumentUrl: input.registryDocumentUrl, registryDocumentName: input.registryDocumentName ?? null } : {}),
        // Agreement documents — captured at completion if not already uploaded
        ...(input.atsDocumentUrl ? { atsDocumentUrl: input.atsDocumentUrl, atsDocumentName: input.atsDocumentName ?? null } : {}),
        ...(input.bbaDocumentUrl ? { bbaDocumentUrl: input.bbaDocumentUrl, bbaDocumentName: input.bbaDocumentName ?? null } : {}),
        // Compliance fields captured at completion
        ...(input.allotmentLetterNo ? { allotmentLetterNo: input.allotmentLetterNo } : {}),
        ...(input.allotmentDate ? { allotmentDate: new Date(input.allotmentDate) } : {}),
        ...(input.bbaNo ? { bbaNo: input.bbaNo } : {}),
        ...(input.bbaDate ? { bbaDate: new Date(input.bbaDate) } : {}),
        // TDS — auto-compute if not manually provided at completion; the
        // stamp duty value may arrive on this very call, so prefer the input.
        ...(input.stampDutyValue ? { stampDutyValue: new Decimal(input.stampDutyValue) } : {}),
        ...(() => {
          const tds = computePropertyTds(sale.salePrice, input.tdsAmount, input.stampDutyValue ?? sale.stampDutyValue);
          return tds != null ? { tdsAmount: tds } : {};
        })(),
        ...(input.tdsCertificateNo ? { tdsCertificateNo: input.tdsCertificateNo } : {}),
        // Home loan details — often finalized at completion
        ...(input.homeLoanBank !== undefined ? { homeLoanBank: input.homeLoanBank || null } : {}),
        ...(input.homeLoanAmount !== undefined ? { homeLoanAmount: input.homeLoanAmount ? new Decimal(input.homeLoanAmount) : null } : {}),
        ...(input.homeLoanSanctionNo !== undefined ? { homeLoanSanctionNo: input.homeLoanSanctionNo || null } : {}),
        ...(input.homeLoanSanctionDate !== undefined ? { homeLoanSanctionDate: input.homeLoanSanctionDate ? new Date(input.homeLoanSanctionDate) : null } : {}),
      },
    });

    // ── GL postings ──
    // 1. Post full revenue + COGS (as if the sale happened now)
    await capitalizeOutstandingCost(tx, { saleId: input.saleId, companyId: sale.companyId, userId: input.userId });
    await postAssetSale(tx, {
      companyId: sale.companyId,
      assetSaleId: input.saleId,
      assetType: sale.assetType,
      salePrice,
      costBasis,
      gstAmount,
      postedById: input.userId,
    });

    // 2. Reverse all pre-completion payments (deposits + schedule installments)
    //    from the Customer Deposit liability into the receivable. Both
    //    recordDeposit() and recordSchedulePayment() (pre-completion) post
    //    Dr Cash / Cr Customer_Deposit. Now we Dr Customer_Deposit / Cr AR to
    //    settle the receivable that was just created by postAssetSale.
    //    totalPaidSoFar includes all payments made before the final payment.
    //    The final payment (if any) is posted as Dr Cash / Cr AR in step 3.
    const preCompletionPayments = sale.payments.reduce(
      (sum, payment) => payment.status === "VOID" ? sum : sum.plus(new Decimal(payment.amount)),
      new Decimal(0),
    );
    if (preCompletionPayments.gt(0)) {
      await postJournalEntry(tx, {
        companyId: sale.companyId,
        sourceType: "ASSET_SALE_DEPOSIT_SETTLE",
        sourceId: input.saleId,
        memo: "Settle customer deposits + schedule payments against receivable on sale completion",
        postedById: input.userId,
        lines: [
          { accountCode: ACCT.CUSTOMER_DEPOSIT, debit: preCompletionPayments, credit: 0, entityType: "AssetSale", entityId: input.saleId, memo: "Reverse deposit liability (deposits + schedule installments)" },
          { accountCode: ACCT.AR, debit: 0, credit: preCompletionPayments, entityType: "AssetSale", entityId: input.saleId, memo: "Settle receivable with pre-completion payments" },
        ],
      });
    }

    // 3. Post the final cash payment (Dr Cash, Cr AR)
    let finalPaymentId: string | null = null;
    if (finalPayment.gt(0)) {
      const finalPaymentRow = await tx.assetSalePayment.findFirst({
        where: { assetSaleId: input.saleId, status: { not: "VOID" } },
        orderBy: { paymentDate: "desc" },
      });
      if (finalPaymentRow) {
        finalPaymentId = finalPaymentRow.id;
        await postPaymentReceived(tx, {
          companyId: sale.companyId,
          assetSaleId: input.saleId,
          paymentId: finalPaymentRow.id,
          amount: finalPayment,
          postedById: input.userId,
        });
      }
    }

    if (tdsReceivable.gt(0)) {
      await postJournalEntry(tx, {
        companyId: sale.companyId,
        sourceType: "ASSET_SALE_TDS",
        sourceId: input.saleId,
        memo: "194-IA TDS deducted by buyer — receivable from buyer",
        postedById: input.userId,
        lines: [
          { accountCode: ACCT.TDS_RECEIVABLE, debit: tdsReceivable, credit: 0, entityType: "AssetSale", entityId: input.saleId, memo: "194-IA TDS deducted by buyer" },
          { accountCode: ACCT.AR, debit: 0, credit: tdsReceivable, entityType: "AssetSale", entityId: input.saleId, memo: "Settle receivable by buyer TDS" },
        ],
      });
    }
    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_COMPLETE",
        entityType: "AssetSale",
        entityId: input.saleId,
        before: { saleStage: sale.saleStage },
        after: { saleStage: "COMPLETED", finalSaleDate: new Date().toISOString() },
      });
    }

    return { saleStage: "COMPLETED" as const, paymentStatus, companyId: sale.companyId, finalPaymentId, finalPaymentAmount: finalPayment.toNumber() };
  });

  // Auto-sync to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const entries = await prisma.journalEntry.findMany({
        where: { sourceId: input.saleId, sourceType: { in: ["ASSET_SALE", "ASSET_SALE_COGS", "ASSET_SALE_DEPOSIT_SETTLE"] } },
        select: { id: true },
      });
      for (const je of entries) await autoSyncEntryToTally(result.companyId, je.id);
      if (result.finalPaymentId) {
        const paymentJe = await prisma.journalEntry.findFirst({
          where: { sourceId: result.finalPaymentId, sourceType: "PAYMENT_RECEIVED" },
          select: { id: true },
        });
        if (paymentJe) await autoSyncEntryToTally(result.companyId, paymentJe.id);
      }
    } catch { /* best-effort */ }
  })();

  return result;
}

// ───────────────────────────────────────────────────────────
//  Mark Registry Done — transition sale to REGISTRY_PENDING stage
//  This is an explicit intermediate step between DEPOSIT_RECEIVED
//  and COMPLETED. The sale deed / registry document is uploaded,
//  saleDeedNo is captured, but the sale is not yet "completed"
//  (final payment may still be pending, or completion is a separate
//  administrative step).
// ───────────────────────────────────────────────────────────

export interface MarkRegistryDoneInput {
  saleId: string;
  saleDeedNo?: string;
  registryDocumentUrl?: string;
  registryDocumentName?: string;
  registryDate?: string; // ISO date
  userId?: string;
}

export async function markRegistryDone(input: MarkRegistryDoneInput) {
  return withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: input.saleId },
      select: { id: true, saleStage: true, status: true, paymentStatus: true, companyId: true, saleDeedNo: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot mark registry on a cancelled sale");
    if (sale.saleStage === "COMPLETED") throw new ServiceError("Sale is already completed");
    if (sale.saleStage !== "DEPOSIT_RECEIVED") {
      throw new ServiceError(
        "Sale must have a deposit recorded before registry can be marked done.",
        409,
      );
    }

    // Always move to REGISTRY_PENDING — do NOT auto-complete here.
    // completeSale() enforces the document trail (ATS/BBA + registry)
    // per the owner's required lifecycle: Sale Order → ATS/BBA → Registry → Complete.
    // Auto-completing when paymentStatus === "PAID" would bypass the
    // ATS/BBA document gating that completeSale() enforces.
    const newStage = "REGISTRY_PENDING" as const;

    const updated = await tx.assetSale.update({
      where: { id: input.saleId },
      data: {
        saleStage: newStage,
        saleDeedNo: input.saleDeedNo ?? sale.saleDeedNo ?? null,
        registryDocumentUrl: input.registryDocumentUrl ?? undefined,
        registryDocumentName: input.registryDocumentName ?? undefined,
        registryDate: input.registryDate ? new Date(input.registryDate) : new Date(),
        registryPendingAt: new Date(),
        finalSaleDate: undefined,
      },
    });

    await logAction(tx, {
      userId: input.userId,
      companyId: sale.companyId,
      action: "SALE_REGISTRY_DONE",
      entityType: "AssetSale",
      entityId: input.saleId,
      before: { saleStage: sale.saleStage },
      after: { saleStage: newStage, saleDeedNo: input.saleDeedNo ?? sale.saleDeedNo },
    });

    return { saleStage: newStage as "REGISTRY_PENDING" | "COMPLETED", updated };
  });
}

// ───────────────────────────────────────────────────────────
//  Record additional payment (against a completed sale's receivable)
// ───────────────────────────────────────────────────────────

export interface RecordPaymentInput {
  assetSaleId: string;
  amount: Decimal | number | string;
  mode: string;
  reference?: string;
  userId?: string;
  /** Late-payment interest collected with this payment — the income leg is
   *  posted to 4450, capped at the sale's total accrued interest. */
  interestAmount?: Decimal | number | string;
  // Cheque details
  chequeNo?: string;
  chequeDate?: string;
  chequeBank?: string;
  chequePhotoUrl?: string;
  /** When the money actually moved — a collection keyed next morning keeps
   *  its real date; the GL entry posts at this date too. */
  paymentDate?: Date;
}

export async function recordPayment(input: RecordPaymentInput) {
  if (input.paymentDate && input.paymentDate.getTime() > Date.now() + 86_400_000) {
    throw new ServiceError("Payment date cannot be in the future", 400);
  }
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: input.assetSaleId },
      include: { payments: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot record payment against a cancelled sale");
    if (sale.saleStage !== "COMPLETED") throw new ServiceError("Post-completion payments are only allowed on completed sales. Use recordDeposit for pre-completion payments.");

    // Same duplicate-reference guard as recordDeposit — a bank reference
    // (UTR/cheque) is unique per real transaction.
    if (input.reference) {
      const dupe = await tx.assetSalePayment.findFirst({
        where: {
          reference: input.reference,
          assetSale: { companyId: sale.companyId },
        },
        select: { id: true, assetSaleId: true },
      });
      if (dupe) {
        throw new ServiceError(
          `Reference ${input.reference} is already recorded on another payment (sale ${dupe.assetSaleId}). Check the UTR/cheque number — the same bank transaction cannot pay two sales.`,
        );
      }
    }
    // Same-cheque guard — the physical instrument can't settle two sales even
    // if the reference field was left blank.
    if (input.mode === "CHEQUE" && input.chequeNo) {
      const dupeCheque = await tx.assetSalePayment.findFirst({
        where: {
          chequeNo: input.chequeNo,
          status: { not: "VOID" },
          chequeStatus: { not: "BOUNCED" },
          assetSale: { companyId: sale.companyId },
        },
        select: { id: true, assetSaleId: true },
      });
      if (dupeCheque) {
        throw new ServiceError(
          `Cheque ${input.chequeNo} is already recorded on sale ${dupeCheque.assetSaleId} — the same physical cheque cannot pay two sales.`,
        );
      }
    }

    const amount = new Decimal(input.amount);
    if (!amount.gt(0)) throw new ServiceError("Payment amount must be > 0");

    const totalCollectible = new Decimal(sale.salePrice).plus(new Decimal(sale.gstAmount)).minus(new Decimal(sale.tdsAmount ?? 0));
    // Interest legs aren't principal — a payment carrying late interest
    // shouldn't consume sale-price headroom.
    const cumulativeCommitted = sale.payments.reduce(
      (sum, p) => p.status === "VOID" ? sum : sum.plus(new Decimal(p.amount)).minus(new Decimal(p.interestAmount ?? 0)),
      new Decimal(0),
    ).plus(amount);
    if (cumulativeCommitted.gt(totalCollectible)) {
      throw new ServiceError(
        `Overpayment: cumulative ${cumulativeCommitted} > total ${totalCollectible} (sale price + GST)`,
      );
    }
    const clearedAfterPayment = sumClearedAssetSalePayments(sale.payments)
      .plus(input.mode === "CHEQUE" ? 0 : amount);

    // Late interest collected alongside — capped at the sale's total accrued
    // (Σ per-item accruals on overdue schedule items). Income leg only —
    // it never counts toward principal.
    const scheduleItems = await tx.paymentScheduleItem.findMany({
      where: { paymentSchedule: { assetSaleId: input.assetSaleId }, status: { in: ["DUE", "PARTIAL"] } },
      select: { totalAmount: true, paidAmount: true, dueDate: true },
    });
    const totalAccrued = scheduleItems.reduce(
      (sum, i) => sum.plus(computeLateInterest({ totalAmount: i.totalAmount, paidAmount: i.paidAmount, dueDate: i.dueDate, asOf: input.paymentDate })?.interest ?? 0),
      new Decimal(0),
    );
    const interestPaid = input.interestAmount && totalAccrued.gt(0)
      ? Decimal.min(new Decimal(input.interestAmount), totalAccrued)
      : new Decimal(0);
    const totalReceived = amount.plus(interestPaid);

    const payment = await tx.assetSalePayment.create({
      data: {
        assetSaleId: input.assetSaleId,
        amount: totalReceived,
        interestAmount: interestPaid,
        mode: input.mode,
        reference: input.reference,
        // Cheque details
        chequeNo: input.chequeNo ?? null,
        chequeDate: input.chequeDate ? new Date(input.chequeDate) : null,
        chequeBank: input.chequeBank ?? null,
        chequePhotoUrl: input.chequePhotoUrl ?? null,
        chequeStatus: (input.mode === "CHEQUE") ? "PENDING" : null,
        paymentDate: input.paymentDate ?? new Date(),
      },
    });
    await syncPaymentScheduleFromPayments(tx, input.assetSaleId);

    // Recompute payment status (against total collectible = salePrice + GST)
    const paymentStatus = computePaymentStatus(clearedAfterPayment, totalCollectible);

    await tx.assetSale.update({
      where: { id: input.assetSaleId },
      data: {
        paymentStatus,
      },
    });

    // Schedule items are already reconciled by syncPaymentScheduleFromPayments above.

    // Post the payment to the General Ledger.
    // Pre-completion (saleStage != COMPLETED): post as a deposit liability
    //   (Dr Cash, Cr Customer Deposits) — revenue isn't recognised yet.
    // Post-completion: post as a receivable settlement
    //   (Dr Cash, Cr Accounts Receivable).
    const isCompletedSale = sale.saleStage === "COMPLETED";
    if (!isCompletedSale) {
      await postDepositReceived(tx, {
        companyId: sale.companyId,
        assetSaleId: input.assetSaleId,
        amount,
        entryDate: payment.paymentDate,
        postedById: input.userId,
      });
    } else {
      await postPaymentReceived(tx, {
        companyId: sale.companyId,
        assetSaleId: input.assetSaleId,
        paymentId: payment.id,
        amount,
        entryDate: payment.paymentDate,
        postedById: input.userId,
      });
    }
    // Interest leg — income when collected, at any sale stage (same as the
    // per-item path). GST-inclusive split at the sale's rate.
    if (interestPaid.gt(0)) {
      await postLateInterestReceived(tx, {
        companyId: sale.companyId,
        assetSaleId: input.assetSaleId,
        paymentId: payment.id,
        amount: interestPaid,
        gstRate: sale.gstRate,
        entryDate: payment.paymentDate,
        postedById: input.userId,
      });
    }

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_PAYMENT",
        entityType: "AssetSale",
        entityId: input.assetSaleId,
        after: { amount, mode: input.mode, paymentStatus },
      });
    }

    return { payment, paymentStatus, companyId: sale.companyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.SALE_PAYMENT_RECEIVED,
    companyId: result.companyId,
    entityType: "AssetSale",
    entityId: input.assetSaleId,
    variables: {
      amount: new Decimal(input.amount).toFixed(2),
      mode: input.mode,
      paymentStatus: result.paymentStatus,
    },
    timestamp: new Date(),
  });

  // Auto-sync the payment GL entry to Tally (best-effort, outside the tx)
  void (async () => {
    try {
      // Deposits use sourceType ASSET_SALE_DEPOSIT with sourceId = sale.id;
      // post-completion payments use PAYMENT_RECEIVED with sourceId = payment.id
      const je = await prisma.journalEntry.findFirst({
        where: {
          OR: [
            { sourceId: result.payment.id, sourceType: "PAYMENT_RECEIVED" },
            { sourceId: input.assetSaleId, sourceType: "ASSET_SALE_DEPOSIT" },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: "desc" },
      });
      if (je) await autoSyncEntryToTally(result.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  return { payment: result.payment, paymentStatus: result.paymentStatus };
}

// ───────────────────────────────────────────────────────────
//  Void a payment — undo a mis-entered payment.
//  The row stays (audit trail) but is excluded from every paid-sum;
//  the GL entry is reversed so the books net to zero.
// ───────────────────────────────────────────────────────────

export async function voidAssetSalePayment(input: {
  paymentId: string;
  userId?: string;
  reason?: string;
}) {
  return withSerializableTransaction(async (tx) => {
    const payment = await tx.assetSalePayment.findUnique({
      where: { id: input.paymentId },
      include: { assetSale: { include: { payments: true } } },
    });
    if (!payment) throw new ServiceError("Payment not found", 404);
    if (payment.status === "VOID") throw new ServiceError("Payment is already void");
    const sale = payment.assetSale;
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot void a payment on a cancelled sale");
    if (sale.saleStage === "COMPLETED" && payment.chequeStatus === "PENDING") {
      // A pending cheque was never realised — void is safe either way, but
      // call it out in the reason for the audit trail.
    }

    // Mark void first — every paid-sum below now excludes this row.
    await tx.assetSalePayment.update({
      where: { id: payment.id },
      data: { status: "VOID" },
    });

    const amount = new Decimal(payment.amount);
    // The interest leg is income, never principal — voiding refunds only the
    // principal portion to deposits/AR; the interest JE gets reversed below.
    const interestLeg = new Decimal(payment.interestAmount ?? 0);
    const principal = Decimal.max(0, amount.minus(interestLeg));

    // ── GL reversal ──
    // Post-completion payments AND every interest leg post PAYMENT_RECEIVED
    // keyed by payment.id — reverse ALL such entries (findMany, not findFirst:
    // an interest-carrying payment leaves two JEs under the same key and
    // reversing only one strands the other). Deposits post ASSET_SALE_DEPOSIT
    // keyed by sale.id (shared) — refund just this payment's principal.
    const paymentJes = await tx.journalEntry.findMany({
      where: { sourceType: "PAYMENT_RECEIVED", sourceId: payment.id },
      include: { lines: { select: { debit: true } } },
    });
    const alreadyReversed = paymentJes.length > 0
      ? await tx.journalEntry.findFirst({
          where: { sourceType: "PAYMENT_RECEIVED_REVERSAL", sourceId: payment.id },
          select: { id: true },
        })
      : null;
    if (!alreadyReversed) {
      for (const je of paymentJes) {
        await reverseJournalEntry(tx, je.id, {
          postedById: input.userId,
          memo: `Void sale payment${input.reason ? ` — ${input.reason}` : ""}`,
        });
      }
    }
    // How much of this payment was booked under the payment key? Completed-
    // sale payments post principal + interest both keyed to the payment;
    // pre-completion principal sits in the shared deposit JE instead (only
    // the interest leg lands under the payment key). Whatever cash was never
    // debited under this key still has to come back out on void.
    const keyedDebits = paymentJes.reduce(
      (sum, je) => sum.plus(je.lines.reduce((ls, l) => ls.plus(new Decimal(l.debit)), new Decimal(0))),
      new Decimal(0),
    );
    const uncovered = Decimal.max(0, amount.minus(keyedDebits));

    if (sale.saleStage === "COMPLETED" && uncovered.gt(0) && !alreadyReversed) {
      // Completed-sale principal with no per-payment JE (deposit-settled
      // flow): the money settled AR, so voiding re-opens the receivable and
      // returns the cash — mirror of postPaymentReceived.
      await postJournalEntry(tx, {
        companyId: sale.companyId,
        sourceType: "PAYMENT_RECEIVED_REVERSAL",
        sourceId: payment.id,
        memo: `Void sale payment${input.reason ? ` — ${input.reason}` : ""}`,
        postedById: input.userId,
        lines: [
          { accountCode: ACCT.AR, debit: uncovered, credit: new Decimal(0), entityType: "AssetSale", entityId: sale.id, memo: "Re-open receivable (payment voided)" },
          { accountCode: ACCT.CASH, debit: new Decimal(0), credit: uncovered, entityType: "AssetSalePayment", entityId: payment.id, memo: "Cash returned to customer" },
        ],
      });
    } else if (sale.saleStage !== "COMPLETED" && principal.gt(0)) {
      await postDepositRefund(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        amount: principal,
        postedById: input.userId,
      });
    }

    // ── Restore sale aggregates from the remaining live payments ──
    const livePayments = sale.payments.filter((p) => p.id !== payment.id && p.status !== "VOID");
    // Principal only — a payment's interest leg is income, never deposit
    // balance or sale-price headroom.
    const liveTotal = livePayments.reduce(
      (sum, p) => (p.chequeStatus === "PENDING" || p.chequeStatus === "BOUNCED" ? sum : sum.plus(new Decimal(p.amount)).minus(new Decimal(p.interestAmount ?? 0))),
      new Decimal(0),
    );
    const totalCollectible = new Decimal(sale.salePrice).plus(new Decimal(sale.gstAmount)).minus(new Decimal(sale.tdsAmount ?? 0));
    const paymentStatus: "PENDING" | "PARTIAL" | "PAID" =
      liveTotal.isZero() ? "PENDING" : liveTotal.lt(totalCollectible) ? "PARTIAL" : "PAID";

    // The shrunken payment pool must redistribute across schedule items —
    // without this the installment stays PAID on money that no longer exists.
    await syncPaymentScheduleFromPayments(tx, sale.id);

    const isDeposit = sale.saleStage !== "COMPLETED";
    await tx.assetSale.update({
      where: { id: sale.id },
      data: {
        paymentStatus,
        ...(isDeposit
          ? {
              depositAmount: liveTotal,
              // All deposits voided → sale drops back to PENDING so a fresh
              // deposit can be recorded against the correct amount.
              ...(liveTotal.isZero() && sale.saleStage === "DEPOSIT_RECEIVED" ? { saleStage: "PENDING" } : {}),
            }
          : {}),
      },
    });

    await syncPaymentScheduleFromPayments(tx, sale.id);

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_PAYMENT_VOID",
        entityType: "AssetSalePayment",
        entityId: payment.id,
        before: { amount: payment.amount, status: "RECEIVED" },
        after: { status: "VOID", reason: input.reason ?? null, paymentStatus },
      });
    }

    return { payment, paymentStatus, companyId: sale.companyId };
  });
}

// ───────────────────────────────────────────────────────────
//  Update sale — edit mutable fields after creation
// ───────────────────────────────────────────────────────────

export interface UpdateSaleInput {
  saleId: string;
  userId?: string;
  // Price (only editable pre-completion with no payments)
  salePrice?: Decimal | number | string;
  gstRate?: Decimal | number | string;
  // Always-editable metadata
  notes?: string | null;
  // Compliance documents
  saleDeedNo?: string | null;
  atsNo?: string | null;
  atsDate?: string | null;
  allowRegistryBeforeFullPayment?: boolean;
  allotmentLetterNo?: string | null;
  allotmentDate?: string | null;
  bbaNo?: string | null;
  bbaDate?: string | null;
  tdsAmount?: Decimal | number | string | null;
  stampDutyValue?: Decimal | number | string | null;
  tdsCertificateNo?: string | null;
  tdsReconciledAt?: string | null;
  // Home loan
  homeLoanBank?: string | null;
  homeLoanAmount?: Decimal | number | string | null;
  homeLoanSanctionNo?: string | null;
  homeLoanSanctionDate?: string | null;
  // Broker
  brokerName?: string | null;
  brokerPhone?: string | null;
  brokerAgency?: string | null;
  commissionAmount?: Decimal | number | string | null;
  commissionTds?: Decimal | number | string | null;
  // Deal terms
  expectedRegistryDate?: string | null;
  dealMaturityMonths?: number | null;
  paymentCycle?: string | null;
  // Document uploads
  atsDocumentUrl?: string | null;
  atsDocumentName?: string | null;
  bbaDocumentUrl?: string | null;
  bbaDocumentName?: string | null;
  registryDocumentUrl?: string | null;
  registryDocumentName?: string | null;
  allotmentDocumentUrl?: string | null;
  allotmentDocumentName?: string | null;
  // Draft / LOI
  draftDocumentUrl?: string | null;
  draftDocumentName?: string | null;
  draftNotes?: string | null;
  draftDate?: string | null;
}

/**
 * Update mutable fields on an existing sale.
 *
 * - Price/gstRate: only editable when sale is PENDING or DEPOSIT_RECEIVED
 *   AND no payments have been recorded. Changing the price re-posts the
 *   sale GL entry if revenue was recognised (COMPLETED stage is blocked).
 * - Notes, compliance, broker, home loan, deal terms: always editable
 *   (regardless of stage) — these are metadata, not financial primitives.
 * - Cancelled sales cannot be edited.
 */
export async function updateSale(input: UpdateSaleInput) {
  return withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: input.saleId },
      include: { payments: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") {
      throw new ServiceError("Cannot edit a cancelled sale");
    }

    const data: Prisma.AssetSaleUpdateInput = {};
    const priceChanged =
      input.salePrice !== undefined &&
      !new Decimal(input.salePrice).equals(sale.salePrice);

    // ── Price change: only pre-completion with no payments ──
    if (priceChanged) {
      if (sale.saleStage === "COMPLETED") {
        throw new ServiceError("Cannot change price on a completed sale — cancel and re-create instead");
      }
      if (sale.payments.some((p) => p.status !== "VOID")) {
        throw new ServiceError("Cannot change price after payments have been recorded");
      }
      const newPrice = new Decimal(input.salePrice!);
      if (!newPrice.gt(0)) throw new ServiceError("Sale price must be > 0");
      data.salePrice = newPrice;

      // Recompute GST amount if gstRate is also being updated
      const rate = input.gstRate !== undefined ? new Decimal(input.gstRate) : (sale.gstRate ?? new Decimal(0));
      data.gstAmount = newPrice.mul(rate).div(100).toDecimalPlaces(2);
      // Recompute profit (cost basis doesn't change)
      data.profit = newPrice.minus(sale.costBasis);
    }

    if (input.gstRate !== undefined) {
      data.gstRate = new Decimal(input.gstRate);
      if (!priceChanged) {
        // Recompute GST amount with the new rate on the existing price
        data.gstAmount = sale.salePrice.mul(new Decimal(input.gstRate)).div(100).toDecimalPlaces(2);
      }
    }

    // ── Always-editable metadata ──
    if (input.notes !== undefined) data.notes = input.notes ?? null;
    if (input.saleDeedNo !== undefined) data.saleDeedNo = input.saleDeedNo ?? null;
    if (input.atsNo !== undefined) data.atsNo = input.atsNo ?? null;
    if (input.atsDate !== undefined) data.atsDate = input.atsDate ? new Date(input.atsDate) : null;
    if (input.allowRegistryBeforeFullPayment !== undefined) data.allowRegistryBeforeFullPayment = input.allowRegistryBeforeFullPayment;
    if (input.allotmentLetterNo !== undefined) data.allotmentLetterNo = input.allotmentLetterNo ?? null;
    if (input.allotmentDate !== undefined) data.allotmentDate = input.allotmentDate ? new Date(input.allotmentDate) : null;
    if (input.bbaNo !== undefined) data.bbaNo = input.bbaNo ?? null;
    if (input.bbaDate !== undefined) data.bbaDate = input.bbaDate ? new Date(input.bbaDate) : null;
    if (input.tdsAmount !== undefined) data.tdsAmount = input.tdsAmount != null ? new Decimal(input.tdsAmount) : null;
    if (input.tdsReconciledAt !== undefined) data.tdsReconciledAt = input.tdsReconciledAt ? new Date(input.tdsReconciledAt) : null;
    if (input.stampDutyValue !== undefined) data.stampDutyValue = input.stampDutyValue != null ? new Decimal(input.stampDutyValue) : null;
    // 194-IA re-derivation: when the circle-rate base changes without an
    // explicit tdsAmount, recompute — but only if the stored figure was
    // itself auto-derived (equals the prior auto value, or unset). A
    // manually-entered tdsAmount reflects what the buyer actually deducted
    // and must not be silently overwritten.
    if (input.stampDutyValue !== undefined && input.tdsAmount === undefined) {
      const priorAuto = computePropertyTds(sale.salePrice, null, sale.stampDutyValue);
      const priorAutoNoSdv = computePropertyTds(sale.salePrice, null, null);
      const wasAuto =
        sale.tdsAmount == null ||
        (priorAuto != null && new Decimal(sale.tdsAmount).eq(priorAuto)) ||
        (priorAutoNoSdv != null && new Decimal(sale.tdsAmount).eq(priorAutoNoSdv));
      if (wasAuto) {
        const effPrice = input.salePrice != null ? new Decimal(input.salePrice) : sale.salePrice;
        const newSdv = input.stampDutyValue != null ? new Decimal(input.stampDutyValue) : null;
        data.tdsAmount = computePropertyTds(effPrice, null, newSdv);
      }
    }
    if (input.tdsCertificateNo !== undefined) data.tdsCertificateNo = input.tdsCertificateNo ?? null;
    if (input.homeLoanBank !== undefined) data.homeLoanBank = input.homeLoanBank ?? null;
    if (input.homeLoanAmount !== undefined) data.homeLoanAmount = input.homeLoanAmount != null ? new Decimal(input.homeLoanAmount) : null;
    if (input.homeLoanSanctionNo !== undefined) data.homeLoanSanctionNo = input.homeLoanSanctionNo ?? null;
    if (input.homeLoanSanctionDate !== undefined) data.homeLoanSanctionDate = input.homeLoanSanctionDate ? new Date(input.homeLoanSanctionDate) : null;
    if (input.brokerName !== undefined) data.brokerName = input.brokerName ?? null;
    if (input.brokerPhone !== undefined) data.brokerPhone = input.brokerPhone ?? null;
    // brokerAgency is derived from the Broker master record (s.broker.agency),
    // not a direct field on AssetSale — not editable here.
    if (input.commissionAmount !== undefined) {
      data.commissionAmount = input.commissionAmount != null ? new Decimal(input.commissionAmount) : null;
      // The accrual must track the field — a commission added or revised
      // after booking used to skip the books entirely. Once paid, the JE is
      // settled history: block the edit rather than orphan a paid payable.
      if (sale.dealSource === "BROKER") {
        if (sale.commissionPaid) {
          throw new ServiceError("Commission already paid — the amount can't change; adjust via journal voucher", 400);
        }
        const existingAccrual = await tx.journalEntry.findFirst({
          where: { sourceType: "BROKER_COMMISSION", sourceId: input.saleId, status: "POSTED" },
          select: { id: true },
        });
        if (existingAccrual) {
          const prior = await tx.journalEntry.findFirst({ where: { reversalOfId: existingAccrual.id }, select: { id: true } });
          if (!prior) await reverseJournalEntry(tx, existingAccrual.id, { postedById: input.userId, memo: "Broker commission revised" });
        }
        const newAmt = input.commissionAmount != null ? new Decimal(input.commissionAmount) : null;
        if (newAmt && newAmt.gt(0)) {
          const tds = computeBrokerCommissionTds(newAmt, input.commissionTds);
          data.commissionTds = tds;
          await postBrokerCommission(tx, { companyId: sale.companyId, assetSaleId: input.saleId, amount: newAmt, tdsAmount: tds, postedById: input.userId });
        } else {
          data.commissionTds = null;
        }
      }
    }
    if (input.commissionTds !== undefined && input.commissionAmount === undefined) {
      data.commissionTds = input.commissionTds != null ? new Decimal(input.commissionTds) : null;
    }
    if (input.expectedRegistryDate !== undefined) data.expectedRegistryDate = input.expectedRegistryDate ? new Date(input.expectedRegistryDate) : null;
    if (input.dealMaturityMonths !== undefined) data.dealMaturityMonths = input.dealMaturityMonths;
    if (input.paymentCycle !== undefined) data.paymentCycle = input.paymentCycle ?? null;
    // Document uploads
    if (input.atsDocumentUrl !== undefined) { data.atsDocumentUrl = input.atsDocumentUrl; data.atsDocumentName = input.atsDocumentName ?? null; }
    if (input.bbaDocumentUrl !== undefined) { data.bbaDocumentUrl = input.bbaDocumentUrl; data.bbaDocumentName = input.bbaDocumentName ?? null; }
    if (input.registryDocumentUrl !== undefined) { data.registryDocumentUrl = input.registryDocumentUrl; data.registryDocumentName = input.registryDocumentName ?? null; }
    if (input.allotmentDocumentUrl !== undefined) { data.allotmentDocumentUrl = input.allotmentDocumentUrl; data.allotmentDocumentName = input.allotmentDocumentName ?? null; }
    // Draft / LOI
    if (input.draftDocumentUrl !== undefined) { data.draftDocumentUrl = input.draftDocumentUrl; data.draftDocumentName = input.draftDocumentName ?? null; }
    if (input.draftNotes !== undefined) data.draftNotes = input.draftNotes ?? null;
    if (input.draftDate !== undefined) data.draftDate = input.draftDate ? new Date(input.draftDate) : null;

    const updated = await tx.assetSale.update({
      where: { id: input.saleId },
      data,
    });

    await logAction(tx, {
      userId: input.userId,
      action: "SALE_UPDATE",
      entityType: "AssetSale",
      entityId: input.saleId,
      after: { updatedFields: Object.keys(data) },
    });

    return updated;
  });
}

// ───────────────────────────────────────────────────────────
//  Cancel sale — release asset + refund deposit if applicable
// ───────────────────────────────────────────────────────────

export async function cancelSale(saleId: string, userId?: string) {
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: saleId },
      include: { payments: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Sale already cancelled");
    if (sale.saleStage === "COMPLETED") {
      throw new ServiceError("Cannot cancel a completed sale — process a refund instead");
    }
    // An e-invoice (IRN) registered on the GST portal can't be silently dropped
    // — cancelling the sale locally while the IRN stays live leaves a real tax
    // document pointing at a cancelled transaction. Require the IRN to be
    // cancelled on the portal first so the two systems stay consistent.
    if (sale.irnStatus === "GENERATED") {
      throw new ServiceError(
        "This sale has a live e-invoice (IRN) on the GST portal. Cancel the e-invoice first, then cancel the sale — otherwise the portal shows a valid invoice for a voided transaction.",
        409,
      );
    }

    // Revert asset status to AVAILABLE + unlock
    await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "AVAILABLE", sale.projectId);
    if (sale.assetType === "LAND" && sale.landParcelId) {
      await tx.landParcel.update({ where: { id: sale.landParcelId }, data: { saleId: null } });
    } else if (sale.assetType === "BUILT_UNIT" && sale.builtUnitId) {
      await tx.builtUnit.update({ where: { id: sale.builtUnitId }, data: { saleId: null } });
    } else if (sale.assetType === "PROJECT" && sale.projectId) {
      // Unlock ALL units in the project
      await tx.builtUnit.updateMany({
        where: { projectId: sale.projectId, deletedAt: null },
        data: { saleId: null },
      });
    }

    // Reverse GL entries based on the sale stage
    // Pre-completion payments (deposits + schedule installments) were all
    // posted as Dr Cash / Cr Customer_Deposit (liability). On cancellation,
    // reverse them all: Dr Customer_Deposit / Cr Cash.
    // Uncleared cheques were posted at booking too, so they must be reversed;
    // bounced cheques were already reversed when they bounced.
    // Principal only — a payment's interest leg booked to income under the
    // payment key, not the deposit pool; refunding gross would over-refund.
    const totalPreCompletionPayments = sale.payments.reduce(
      (sum, p) => {
        if (p.status === "VOID" || p.chequeStatus === "BOUNCED") return sum;
        return sum.plus(new Decimal(p.amount)).minus(new Decimal(p.interestAmount ?? 0));
      },
      new Decimal(0),
    );
    // Refund the interest legs too — reverse each payment-keyed income JE
    // (Dr 4450 / Cr Cash), which is exactly the cash-back entry.
    for (const p of sale.payments) {
      if (p.status === "VOID" || p.chequeStatus === "BOUNCED") continue;
      const keyedJes = await tx.journalEntry.findMany({
        where: { sourceType: "PAYMENT_RECEIVED", sourceId: p.id, status: "POSTED" },
        select: { id: true },
      });
      for (const je of keyedJes) {
        await reverseJournalEntry(tx, je.id, { postedById: userId, memo: "Sale cancelled — interest leg reversed" });
      }
    }
    if (sale.saleStage !== "PENDING" && totalPreCompletionPayments.gt(0)) {
      await postDepositRefund(tx, {
        companyId: sale.companyId,
        assetSaleId: saleId,
        amount: totalPreCompletionPayments,
        postedById: userId,
      });
    } else if (sale.saleStage === "PENDING") {
      // No deposit, no revenue posted — nothing to reverse in GL.
      // (PENDING sales never posted revenue/COGS or deposit liability.)
    }

    // Reverse sale expense GL entries (seller-borne expenses were posted at sale creation)
    const saleExpenses = await tx.saleExpense.findMany({
      where: { assetSaleId: saleId, borneBy: "SELLER" },
      select: { id: true },
    });
    for (const exp of saleExpenses) {
      const je = await tx.journalEntry.findFirst({
        where: { sourceType: "SALE_EXPENSE", sourceId: exp.id, status: "POSTED" },
        select: { id: true },
      });
      if (je) {
        await reverseJournalEntry(tx, je.id, { postedById: userId, memo: "Sale cancelled — expense reversal" });
      }
    }

    // Reverse broker commission accrual (if not already paid — paid commissions are settled, not reversed)
    if (sale.dealSource === "BROKER" && sale.commissionAmount && !sale.commissionPaid) {
      const brokerJe = await tx.journalEntry.findFirst({
        where: { sourceType: "BROKER_COMMISSION", sourceId: saleId, status: "POSTED" },
        select: { id: true },
      });
      if (brokerJe) {
        await reverseJournalEntry(tx, brokerJe.id, { postedById: userId, memo: "Sale cancelled — broker commission reversal" });
      }
    }

    // Re-run cost allocation — a reserved/sold unit's production cost was cached;
    // cancellation makes it sellable again, so allocation must be refreshed.
    // Standalone land sales (no project) have nothing to reallocate.
    if (sale.projectId) {
      await reallocateProjectCosts(tx, sale.projectId);
    }

    // Reset payment schedule items on cancellation
    // NOTE: AssetSalePayment rows are immutable audit records — they stay
    // as historical evidence of money that changed hands. The schedule
    // items are reset to PENDING/paidAmount=0 so the schedule can be
    // reused if the sale is ever re-opened. The paymentStatus on the
    // sale itself is also reset to PENDING to match the schedule state.
    const schedule = await tx.paymentSchedule.findFirst({
      where: { assetSaleId: saleId },
      select: { id: true },
    });
    if (schedule) {
      await tx.paymentScheduleItem.updateMany({
        where: { paymentScheduleId: schedule.id },
        data: { paidAmount: 0, status: "PENDING" },
      });
    }

    const updated = await tx.assetSale.update({
      where: { id: saleId },
      data: { status: "CANCELLED", saleStage: "CANCELLED", paymentStatus: "PENDING" },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_CANCEL",
        entityType: "AssetSale",
        entityId: saleId,
        before: { status: sale.status, saleStage: sale.saleStage },
        after: { status: "CANCELLED", saleStage: "CANCELLED" },
      });
    }

    return { updated, companyId: sale.companyId, saleNumber: sale.saleNumber };
  });

  // Auto-sync reversal entries to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const entries = await prisma.journalEntry.findMany({
        where: { sourceId: saleId, sourceType: { in: ["ASSET_SALE_CANCEL", "DEPOSIT_REFUND", "BROKER_COMMISSION_REVERSAL"] } },
        select: { id: true },
      });
      for (const je of entries) await autoSyncEntryToTally(result.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  // Sales/finance need to know a deal died — deposits got refunded,
  // the asset is back on the market. Role-resolved to SALES_EVENTS.
  void emitNotificationEvent({
    eventType: NotificationEventType.SALE_CANCELLED,
    companyId: result.companyId,
    excludeIds: [userId],
    entityType: "AssetSale",
    entityId: saleId,
    variables: { saleNumber: result.saleNumber ?? saleId },
    timestamp: new Date(),
  });

  return result.updated;
}

// ───────────────────────────────────────────────────────────
//  Refund a COMPLETED sale — the deed was cancelled / the deal fell
//  through post-completion. Unwinds every book effect: revenue, GST,
//  TDS receivable, COGS, deposit settle, expenses, commission, and all
//  payment receipts — then releases the asset back to inventory.
//  Append-only: every reversal is a new JE, nothing is deleted.
// ───────────────────────────────────────────────────────────
export async function refundCompletedSale(saleId: string, userId?: string) {
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({
      where: { id: saleId },
      include: { payments: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Sale already cancelled");
    if (sale.saleStage !== "COMPLETED") {
      throw new ServiceError("Only completed sales need a refund — use cancel for pre-completion sales");
    }
    if (sale.irnStatus === "GENERATED") {
      throw new ServiceError(
        "This sale has a live e-invoice (IRN) on the GST portal. Cancel the e-invoice first, then refund the sale.",
        409,
      );
    }

    // Every JE this sale produced: revenue+GST+TDS+AR (ASSET_SALE), COGS
    // release (ASSET_SALE_COGS), deposit application (ASSET_SALE_DEPOSIT_SETTLE),
    // broker accrual (BROKER_COMMISSION), per-payment receipts (PAYMENT_RECEIVED),
    // and any deposit entries keyed on the sale itself.
    const paymentIds = sale.payments.map((p) => p.id);
    const entries = await tx.journalEntry.findMany({
      where: {
        status: "POSTED",
        reversalOfId: null, // don't re-reverse a reversal
        OR: [{ sourceId: saleId }, { sourceId: { in: paymentIds } }],
        NOT: { sourceType: { endsWith: "_REVERSAL" } },
      },
      select: { id: true },
    });
    // Skip entries that were already reversed (e.g. a bounced cheque's
    // receipt, or a voided payment) — reversing them again double-counts.
    const live: string[] = [];
    for (const e of entries) {
      const prior = await tx.journalEntry.findFirst({ where: { reversalOfId: e.id }, select: { id: true } });
      if (!prior) live.push(e.id);
    }
    for (const entryId of live) {
      await reverseJournalEntry(tx, entryId, { postedById: userId, memo: "Completed sale refunded — deed cancelled" });
    }

    // Seller-borne sale expenses post under the expense row's id, not the
    // sale id — reverse those too.
    const saleExpenses = await tx.saleExpense.findMany({
      where: { assetSaleId: saleId, borneBy: "SELLER" },
      select: { id: true },
    });
    for (const exp of saleExpenses) {
      const je = await tx.journalEntry.findFirst({
        where: { sourceType: "SALE_EXPENSE", sourceId: exp.id, status: "POSTED" },
        select: { id: true },
      });
      if (je) {
        const prior = await tx.journalEntry.findFirst({ where: { reversalOfId: je.id }, select: { id: true } });
        if (!prior) await reverseJournalEntry(tx, je.id, { postedById: userId, memo: "Sale refunded — expense reversal" });
      }
    }

    // Money returned to the buyer — mark the payment rows REFUNDED (kept for
    // audit; the reversal JEs above already moved the GL balances).
    if (paymentIds.length > 0) {
      await tx.assetSalePayment.updateMany({
        where: { assetSaleId: saleId, status: { not: "VOID" } },
        data: { status: "REFUNDED" },
      });
    }

    // Asset goes back to sellable stock at its capitalized cost (the COGS
    // reversal above restored its book value).
    await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "AVAILABLE", sale.projectId);
    if (sale.assetType === "LAND" && sale.landParcelId) {
      await tx.landParcel.update({ where: { id: sale.landParcelId }, data: { saleId: null } });
    } else if (sale.assetType === "BUILT_UNIT" && sale.builtUnitId) {
      await tx.builtUnit.update({ where: { id: sale.builtUnitId }, data: { saleId: null } });
    } else if (sale.assetType === "PROJECT" && sale.projectId) {
      await tx.builtUnit.updateMany({
        where: { projectId: sale.projectId, deletedAt: null },
        data: { saleId: null },
      });
    }

    // The payment schedule dies with the sale — reset it the same way
    // cancelSale does so nothing keeps nagging the collections queue.
    const schedule = await tx.paymentSchedule.findFirst({
      where: { assetSaleId: saleId },
      select: { id: true },
    });
    if (schedule) {
      await tx.paymentScheduleItem.updateMany({
        where: { paymentScheduleId: schedule.id },
        data: { paidAmount: 0, status: "PENDING" },
      });
    }

    // Re-run cost allocation — the unit rejoins the sellable pool.
    if (sale.projectId) {
      await reallocateProjectCosts(tx, sale.projectId);
    }

    const updated = await tx.assetSale.update({
      where: { id: saleId },
      data: { status: "CANCELLED", saleStage: "CANCELLED", paymentStatus: "PENDING" },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "ASSET_SALE_REFUND",
        entityType: "AssetSale",
        entityId: saleId,
        before: { status: sale.status, saleStage: sale.saleStage },
        after: { status: "CANCELLED", saleStage: "CANCELLED", reversedEntries: live.length },
      });
    }

    return { updated, companyId: sale.companyId, saleNumber: sale.saleNumber, reversedEntries: live.length };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.SALE_CANCELLED,
    companyId: result.companyId,
    excludeIds: [userId],
    entityType: "AssetSale",
    entityId: saleId,
    variables: { saleNumber: result.saleNumber ?? saleId },
    timestamp: new Date(),
  });

  return result.updated;
}

// ───────────────────────────────────────────────────────────
//  Helpers
// ───────────────────────────────────────────────────────────

/** Update the asset (land parcel, built unit, or all units in a project) status. */
export async function markAssetStatus(
  tx: Prisma.TransactionClient,
  assetType: AssetType,
  landParcelId: string | null,
  builtUnitId: string | null,
  status: "AVAILABLE" | "RESERVED" | "SOLD",
  projectId?: string | null,
) {
  if (assetType === "LAND" && landParcelId) {
    await tx.landParcel.update({ where: { id: landParcelId }, data: { status } });
  } else if (assetType === "BUILT_UNIT" && builtUnitId) {
    await tx.builtUnit.update({ where: { id: builtUnitId }, data: { status } });
  } else if (assetType === "PROJECT" && projectId) {
    // Update ALL units in the project
    await tx.builtUnit.updateMany({
      where: { projectId, deletedAt: null },
      data: { status },
    });
  }
}

/** Auto-delist any active portal listings for a built unit or all units in a project (on sale completion). */
async function delistPortalListings(tx: Prisma.TransactionClient, builtUnitId: string | null, projectId?: string | null) {
  if (!builtUnitId && !projectId) return;
  const activeListings = await tx.portalListing.findMany({
    where: projectId
      ? { builtUnit: { projectId, deletedAt: null }, status: { in: ["DRAFT", "LISTED"] } }
      : { builtUnitId: builtUnitId!, status: { in: ["DRAFT", "LISTED"] } },
    select: { id: true },
  });
  for (const listing of activeListings) {
    await tx.portalListing.update({
      where: { id: listing.id },
      data: { status: "DELISTED", delistedAt: new Date(), lastSyncedAt: new Date() },
    });
  }
}

/**
 * Pure function: compute profit from a sale.
 */
export function computeSaleProfit(salePrice: Decimal, costBasis: Decimal): Decimal {
  return new Decimal(salePrice).minus(new Decimal(costBasis));
}

/**
 * Pure function: compute payment status from total paid vs sale price.
 */
export function computePaymentStatus(
  totalPaid: Decimal,
  salePrice: Decimal,
): "PENDING" | "PARTIAL" | "PAID" {
  const paid = new Decimal(totalPaid);
  const price = new Decimal(salePrice);
  if (paid.isZero()) return "PENDING";
  if (paid.lt(price)) return "PARTIAL";
  return "PAID";
}

// ───────────────────────────────────────────────────────────
//  Payment Schedule — generate / update a payment plan for a sale
// ───────────────────────────────────────────────────────────

/**
 * Generate (or replace) a payment schedule for an existing sale.
 * Validates that installment percentages sum to 100% and amounts sum
 * to the sale's total collectible (salePrice + gstAmount).
 */
export async function createSalePaymentSchedule(
  saleId: string,
  schedule: PaymentScheduleInput,
  userId?: string,
) {
  return withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({ where: { id: saleId } });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot create schedule for a cancelled sale");
    if (sale.saleStage === "COMPLETED") throw new ServiceError("Cannot create or replace a schedule on a completed sale — payments are already recorded");

    if (schedule.items.length === 0) {
      throw new ServiceError("Payment schedule must have at least one installment");
    }

    // Validate percentages sum to 100
    const totalPct = schedule.items.reduce(
      (sum, item) => sum.plus(new Decimal(item.percentage)),
      new Decimal(0),
    );
    if (!totalPct.eq(100)) {
      throw new ServiceError(`Installment percentages must sum to 100%, got ${totalPct}%`);
    }

    // Validate amounts sum to sale price + GST
    const totalCollectible = new Decimal(sale.salePrice).plus(new Decimal(sale.gstAmount)).minus(new Decimal(sale.tdsAmount ?? 0));
    const totalAmt = schedule.items.reduce(
      (sum, item) => sum.plus(new Decimal(item.amount)),
      new Decimal(0),
    );
    if (!totalAmt.eq(totalCollectible)) {
      throw new ServiceError(
        `Installment amounts must sum to ${totalCollectible} (sale price + GST − 1% TDS withheld by buyer), got ${totalAmt}`,
      );
    }

    // Delete existing schedule (if any) and create new one
    await tx.paymentSchedule.deleteMany({ where: { assetSaleId: saleId } });

    const created = await tx.paymentSchedule.create({
      data: {
        assetSaleId: saleId,
        type: schedule.type,
        totalAmount: totalAmt,
        gstAmount: new Decimal(0),
        grandTotal: totalAmt,
        items: {
          create: schedule.items.map((item) => ({
            installmentNo: item.installmentNo,
            description: item.description,
            percentage: new Decimal(item.percentage),
            amount: new Decimal(item.amount),
            gstPercentage: new Decimal(0),
            gstAmount: new Decimal(0),
            totalAmount: new Decimal(item.amount),
            dueDate: item.dueDate ? new Date(item.dueDate) : null,
            wbsNodeId: item.wbsNodeId ?? null,
          })),
        },
      },
      include: { items: true },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "SALE_SCHEDULE_CREATE",
        entityType: "AssetSale",
        entityId: saleId,
        after: { type: schedule.type, installmentCount: schedule.items.length },
      });
    }

    return created;
  });
}

// ───────────────────────────────────────────────────────────
//  Auto-generate payment schedule from deal terms
// ───────────────────────────────────────────────────────────

/**
 * Auto-generate a TLP (Time-Linked Plan) from deal maturity months + payment cycle.
 * E.g., dealMaturityMonths = 4, advance = 10% → 4 equal monthly installments of 22.5% each.
 * The advance (initialPayment) is NOT part of the schedule — it's already recorded.
 */
export function autoGenerateScheduleItems(
  salePrice: Decimal | number | string,
  gstAmount: Decimal | number | string,
  advanceAmount: Decimal | number | string,
  dealMaturityMonths: number,
): PaymentScheduleItemInput[] {
  const total = new Decimal(salePrice).plus(new Decimal(gstAmount));
  const advance = new Decimal(advanceAmount);
  const balance = total.minus(advance);
  if (balance.lte(0)) return []; // fully paid, no schedule needed
  if (dealMaturityMonths <= 0) return [];

  const perInstallmentAmount = balance.div(dealMaturityMonths);
  const perInstallmentPct = perInstallmentAmount.div(total).mul(100).toDecimalPlaces(2);
  const advancePct = advance.div(total).mul(100).toDecimalPlaces(2);

  const items: PaymentScheduleItemInput[] = [];

  // First installment = advance (already paid, shown for reference)
  if (advance.gt(0)) {
    items.push({
      installmentNo: 1,
      description: "Booking Advance",
      percentage: advancePct,
      amount: advance,
    });
  }

  // Remaining installments spread over dealMaturityMonths
  const startInstallment = advance.gt(0) ? 2 : 1;
  for (let i = 0; i < dealMaturityMonths; i++) {
    const dueDate = new Date();
    dueDate.setMonth(dueDate.getMonth() + i + 1);
    items.push({
      installmentNo: startInstallment + i,
      description: `Installment ${startInstallment + i} (Month ${i + 1})`,
      percentage: perInstallmentPct,
      amount: perInstallmentAmount,
      dueDate: dueDate.toISOString(),
    });
  }

  // Fix rounding: adjust last installment so percentages sum to exactly 100
  const totalPct = items.reduce((s, item) => s.plus(new Decimal(item.percentage)), new Decimal(0));
  const diff = new Decimal(100).minus(totalPct);
  if (!diff.isZero() && items.length > 0) {
    const last = items[items.length - 1]!;
    last.percentage = new Decimal(last.percentage).plus(diff).toDecimalPlaces(2);
  }

  return items;
}

// ───────────────────────────────────────────────────────────
//  Pay broker commission — settle the accrued payable
// ───────────────────────────────────────────────────────────

export async function payBrokerCommission(saleId: string, userId?: string) {
  const result = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({ where: { id: saleId } });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.dealSource !== "BROKER") throw new ServiceError("Sale is not a broker deal");
    if (sale.commissionPaid) throw new ServiceError("Commission already paid");
    if (!sale.commissionAmount || new Decimal(sale.commissionAmount).lte(0)) {
      throw new ServiceError("No commission amount to pay");
    }

    const amount = new Decimal(sale.commissionAmount);
    // Net of 194H TDS — the deducted slice stays in TDS Payable until the
    // company deposits it with the IT department; the broker gets the rest.
    const tds = new Decimal(sale.commissionTds ?? 0);
    const netPayable = amount.minus(tds);
    if (netPayable.isNegative()) throw new ServiceError("Commission TDS exceeds the commission", 400);

    await postBrokerCommissionPaid(tx, {
      companyId: sale.companyId,
      assetSaleId: saleId,
      amount: netPayable,
      postedById: userId,
    });

    const updated = await tx.assetSale.update({
      where: { id: saleId },
      data: { commissionPaid: true, commissionPaidDate: new Date() },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "BROKER_COMMISSION_PAID",
        entityType: "AssetSale",
        entityId: saleId,
        after: { amount: amount.toString(), paidAt: new Date().toISOString() },
      });
    }

    return { updated, companyId: sale.companyId };
  });

  // Auto-sync the BROKER_COMMISSION_PAID entry to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: saleId, sourceType: "BROKER_COMMISSION_PAID" },
        select: { id: true },
      });
      if (je) await autoSyncEntryToTally(result.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  return result.updated;
}

// ───────────────────────────────────────────────────────────
//  Sale document upload — ATS, BBA, Registry, Allotment documents
// ───────────────────────────────────────────────────────────

export interface UploadSaleDocumentInput {
  saleId: string;
  userId?: string;
  documentType: "ATS" | "BBA" | "REGISTRY" | "ALLOTMENT";
  documentUrl: string;
  documentName?: string;
}

/** Upload a document (ATS, BBA, Registry, or Allotment) for a sale.
 *  The registry document is REQUIRED before the sale can be completed. */
export async function uploadSaleDocument(input: UploadSaleDocumentInput) {
  const updated = await withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findUnique({ where: { id: input.saleId } });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot upload documents for a cancelled sale");

    const data: Prisma.AssetSaleUpdateInput = {};
    if (input.documentType === "ATS") {
      data.atsDocumentUrl = input.documentUrl;
      data.atsDocumentName = input.documentName ?? null;
      // Auto-stamp the ATS execution date if not already set
      if (!sale.atsDate) data.atsDate = new Date();
    } else if (input.documentType === "BBA") {
      data.bbaDocumentUrl = input.documentUrl;
      data.bbaDocumentName = input.documentName ?? null;
      // Auto-stamp the BBA execution date if not already set
      if (!sale.bbaDate) data.bbaDate = new Date();
    } else if (input.documentType === "REGISTRY") {
      data.registryDocumentUrl = input.documentUrl;
      data.registryDocumentName = input.documentName ?? null;
    } else if (input.documentType === "ALLOTMENT") {
      data.allotmentDocumentUrl = input.documentUrl;
      data.allotmentDocumentName = input.documentName ?? null;
    }

    const updated = await tx.assetSale.update({ where: { id: input.saleId }, data });

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: sale.companyId,
        action: "SALE_DOCUMENT_UPLOAD",
        entityType: "AssetSale",
        entityId: input.saleId,
        after: { documentType: input.documentType, documentName: input.documentName },
      });
    }

    return updated;
  });

  // Auto-complete the sale if: registry doc was just uploaded AND payment is
  // fully received AND sale is not already completed. This removes the need
  // for the user to manually click "Complete" after both conditions are met.
  if (input.documentType === "REGISTRY" && updated.saleStage !== "COMPLETED" && updated.paymentStatus === "PAID") {
    try {
      return await completeSale({
        saleId: input.saleId,
        userId: input.userId,
        registryDocumentUrl: input.documentUrl,
        registryDocumentName: input.documentName,
      });
    } catch (err) {
      // If auto-completion fails (e.g. remaining balance), just return the
      // document upload result — the user can manually complete later.
      console.error("[sale] Auto-complete after registry upload failed:", err);
    }
  }

  return updated;
}

// ───────────────────────────────────────────────────────────
//  Printable sale form data — fetch all data needed for the printable receipt
// ───────────────────────────────────────────────────────────

export async function getPrintableSaleData(saleId: string, companyId?: string) {
  const sale = await prisma.assetSale.findFirst({
    where: { id: saleId, ...(companyId ? { companyId } : {}) },
    include: {
      customer: { select: { id: true, name: true, phone: true, email: true, address: true } },
      project: { select: { id: true, name: true, address: true, reraNumber: true } },
      company: { select: { id: true, name: true, phone: true, email: true, address: true, gstin: true } },
      builtUnit: { select: { id: true, unitNumber: true, unitType: true, area: true, areaUnit: true, floor: true, wing: true } },
      landParcel: { select: { id: true, number: true, area: true, areaUnit: true } },
      payments: { orderBy: { paymentDate: "asc" } },
      expenses: { orderBy: { sortOrder: "asc" } },
      terms: { orderBy: { sortOrder: "asc" } },
      paymentSchedule: { include: { items: { orderBy: { installmentNo: "asc" } } } },
      broker: { select: { id: true, name: true, phone: true, agency: true } },
    },
  });
  if (!sale) throw new ServiceError("Sale not found", 404);

  // landParcel is now eagerly loaded via the AssetSale.landParcel relation
  const landParcel = sale.landParcel;

  // For PROJECT sales, fetch all units
  let projectUnits: { id: string; unitNumber: string; unitType: string; area: Decimal; areaUnit: string }[] = [];
  if (sale.assetType === "PROJECT" && sale.projectId) {
    projectUnits = await prisma.builtUnit.findMany({
      where: { projectId: sale.projectId, deletedAt: null },
      select: { id: true, unitNumber: true, unitType: true, area: true, areaUnit: true },
      orderBy: { unitNumber: "asc" },
    });
  }

  return { sale, landParcel, projectUnits };
}

// ───────────────────────────────────────────────────────────
//  Cheque clearing — mark a cheque-mode payment as cleared or bounced
// ───────────────────────────────────────────────────────────

/**
 * Clear a cheque payment. When a cheque clears, the sale proceeds to
 * completion: revenue + COGS are recognised, the asset is marked SOLD,
 * and the receivable is settled.
 *
 * Only applicable to payments with chequeStatus = "PENDING".
 */
export async function clearCheque(paymentId: string, userId?: string) {
  return withSerializableTransaction(async (tx) => {
    const payment = await tx.assetSalePayment.findUnique({
      where: { id: paymentId },
      include: { assetSale: true },
    });
    if (!payment) throw new ServiceError("Payment not found", 404);
    if (payment.chequeStatus !== "PENDING") {
      throw new ServiceError(`Cheque is already ${payment.chequeStatus?.toLowerCase() ?? "not pending"}`);
    }
    if (payment.assetSale.status === "CANCELLED") {
      throw new ServiceError("Cannot clear a cheque on a cancelled sale — the buyer's money must be returned instead");
    }

    // Mark cheque as cleared
    await tx.assetSalePayment.update({
      where: { id: paymentId },
      data: { chequeStatus: "CLEARED", chequeClearDate: new Date() },
    });
    // Re-sync schedule items — the cheque is now counted as realised
    await syncPaymentScheduleFromPayments(tx, payment.assetSaleId);

    const sale = payment.assetSale;
    // The stored paymentStatus predates this clearance (pending cheques add
    // 0 to the cleared sum at record time). Recompute now — a full-payment
    // cheque only turns PAID when it clears, and the completion branch
    // below must read the fresh value.
    const clearedNow = sumClearedAssetSalePayments(
      await tx.assetSalePayment.findMany({
        where: { assetSaleId: sale.id },
        select: { amount: true, interestAmount: true, status: true, chequeStatus: true },
      }),
    );
    const paymentStatus = computePaymentStatus(
      clearedNow,
      new Decimal(sale.salePrice).plus(new Decimal(sale.gstAmount)).minus(new Decimal(sale.tdsAmount ?? 0)),
    );
    if (paymentStatus !== sale.paymentStatus) {
      await tx.assetSale.update({ where: { id: sale.id }, data: { paymentStatus } });
    }
    if (sale.saleStage === "DEPOSIT_RECEIVED" && paymentStatus === "PAID") {
      // This was an immediate full payment by cheque — now complete the sale
      // BUT only if the registry document has been uploaded (gated completion)
      if (!sale.registryDocumentUrl) {
        // Cheque cleared but registry doc not yet uploaded — keep as DEPOSIT_RECEIVED
        // The sale will be completed when the registry document is uploaded
        if (userId) {
          await logAction(tx, {
            userId,
            companyId: sale.companyId,
            action: "CHEQUE_CLEARED",
            entityType: "AssetSalePayment",
            entityId: paymentId,
            after: { chequeStatus: "CLEARED", note: "Registry document pending — sale not yet completed" },
          });
        }
        return { ok: true, saleStage: "DEPOSIT_RECEIVED" as const, note: "Registry document required to complete sale" };
      }

      await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "SOLD", sale.projectId);
      await delistPortalListings(tx, sale.builtUnitId, sale.projectId);

      await tx.assetSale.update({
        where: { id: sale.id },
        data: {
          saleStage: "COMPLETED",
          finalSaleDate: new Date(),
        },
      });

      // Post revenue + COGS
      await capitalizeOutstandingCost(tx, { saleId: sale.id, companyId: sale.companyId, userId });
      await postAssetSale(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        assetType: sale.assetType,
        salePrice: new Decimal(sale.salePrice),
        costBasis: new Decimal(sale.costBasis),
        gstAmount: new Decimal(sale.gstAmount),
        postedById: userId,
      });

      // Settle the deposit liability against the receivable
      const totalPaid = new Decimal(sale.salePrice).plus(new Decimal(sale.gstAmount));
      if (totalPaid.gt(0)) {
        await postJournalEntry(tx, {
          companyId: sale.companyId,
          sourceType: "ASSET_SALE_DEPOSIT_SETTLE",
          sourceId: sale.id,
          memo: "Settle cheque deposit against receivable on cheque clearance",
          postedById: userId,
          lines: [
            { accountCode: ACCT.CUSTOMER_DEPOSIT, debit: totalPaid, credit: 0, entityType: "AssetSale", entityId: sale.id, memo: "Reverse deposit liability" },
            { accountCode: ACCT.AR, debit: 0, credit: totalPaid, entityType: "AssetSale", entityId: sale.id, memo: "Settle receivable with cleared cheque" },
          ],
        });
      }
    }

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "CHEQUE_CLEARED",
        entityType: "AssetSalePayment",
        entityId: paymentId,
        after: { chequeStatus: "CLEARED", saleStage: "COMPLETED" },
      });
    }

    const { saleStage } = await tx.assetSale.findUniqueOrThrow({ where: { id: sale.id }, select: { saleStage: true } });
    return { ok: true, saleStage };
  });
}

/**
 * Bounce a cheque payment. The payment is reversed, the sale reverts to
 * its pre-payment state (PENDING if no other payments, or back to
 * DEPOSIT_RECEIVED with adjusted amounts).
 */
export async function bounceCheque(paymentId: string, userId?: string, bounceReason?: string) {
  return withSerializableTransaction(async (tx) => {
    const payment = await tx.assetSalePayment.findUnique({
      where: { id: paymentId },
      include: { assetSale: { include: { payments: true } } },
    });
    if (!payment) throw new ServiceError("Payment not found", 404);
    if (payment.chequeStatus !== "PENDING") {
      throw new ServiceError(`Cheque is already ${payment.chequeStatus?.toLowerCase() ?? "not pending"}`);
    }

    const sale = payment.assetSale;
    if (sale.status === "CANCELLED") {
      throw new ServiceError("Cannot bounce a cheque on a cancelled sale — its deposit was already reversed on cancellation");
    }

    // Mark cheque as bounced
    await tx.assetSalePayment.update({
      where: { id: paymentId },
      data: { chequeStatus: "BOUNCED", chequeBounceReason: bounceReason ?? null },
    });
    // Re-sync schedule items — the bounced cheque no longer counts
    await syncPaymentScheduleFromPayments(tx, sale.id);

    // Reverse the GL entry for this payment based on sale stage:
    // - Pre-completion (PENDING/DEPOSIT_RECEIVED): the original entry was
    //   Dr Cash / Cr Customer Deposit (postDepositReceived) → reverse with
    //   postDepositRefund (Dr Customer Deposit / Cr Cash).
    // - Post-completion (COMPLETED): the original entry was
    //   Dr Cash / Cr AR (postPaymentReceived) → reverse with
    //   postPaymentReversal (Dr AR / Cr Cash).
    const amount = new Decimal(payment.amount);
    // Interest legs post to income under the payment key — never into
    // deposits/AR. Bouncing refunds principal only; the interest JE is
    // reversed separately, or the bounce would over-refund the deposit
    // while the income stayed booked.
    const interestLeg = new Decimal(payment.interestAmount ?? 0);
    const principal = Decimal.max(0, amount.minus(interestLeg));
    // Every PAYMENT_RECEIVED JE keyed to this payment — the interest leg
    // always, the principal leg when the sale was completed — reverses
    // exactly once.
    const paymentJes = await tx.journalEntry.findMany({
      where: { sourceType: "PAYMENT_RECEIVED", sourceId: paymentId },
      include: { lines: { select: { debit: true } } },
    });
    for (const je of paymentJes) {
      await reverseJournalEntry(tx, je.id, {
        postedById: userId,
        memo: `Cheque bounced${bounceReason ? ` — ${bounceReason}` : ""}`,
      });
    }
    // Whatever the keyed JEs never covered still has to come back out:
    // deposit-settled completed-sale payments left no per-payment JE.
    const keyedDebits = paymentJes.reduce(
      (sum, je) => sum.plus(je.lines.reduce((ls, l) => ls.plus(new Decimal(l.debit)), new Decimal(0))),
      new Decimal(0),
    );
    const uncovered = Decimal.max(0, amount.minus(keyedDebits));
    if (sale.saleStage === "COMPLETED" && uncovered.gt(0)) {
      await postPaymentReversal(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        paymentId,
        amount: uncovered,
        postedById: userId,
      });
    } else if (sale.saleStage !== "COMPLETED" && principal.gt(0)) {
      await postDepositRefund(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        amount: principal,
        postedById: userId,
      });
    }

    // Recompute sale stage based on remaining valid payments — principal
    // only; an interest leg is income, never deposit balance.
    const validPayments = sale.payments.filter(
      (p) => p.id !== paymentId && p.chequeStatus !== "BOUNCED",
    );
    const totalRemaining = validPayments.reduce(
      (sum, p) => sum.plus(new Decimal(p.amount)).minus(new Decimal(p.interestAmount ?? 0)),
      new Decimal(0),
    );

    const bounceCollectible = new Decimal(sale.salePrice)
      .plus(new Decimal(sale.gstAmount))
      .minus(new Decimal(sale.tdsAmount ?? 0));
    const bouncePaymentStatus = computePaymentStatus(
      sumClearedAssetSalePayments(validPayments),
      bounceCollectible,
    );
    if (totalRemaining.gt(0)) {
      // Still has some valid payments — keep as DEPOSIT_RECEIVED
      await tx.assetSale.update({
        where: { id: sale.id },
        data: {
          depositAmount: totalRemaining,
          paymentStatus: bouncePaymentStatus,
        },
      });
    } else {
      // No valid payments — revert to PENDING
      await tx.assetSale.update({
        where: { id: sale.id },
        data: {
          saleStage: "PENDING",
          depositAmount: null,
          depositDate: null,
          paymentStatus: bouncePaymentStatus,
        },
      });
      // Release the asset from RESERVED back to AVAILABLE
      await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "AVAILABLE", sale.projectId);
    }

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "CHEQUE_BOUNCED",
        entityType: "AssetSalePayment",
        entityId: paymentId,
        after: {
          chequeStatus: "BOUNCED",
          saleStage: totalRemaining.gt(0) ? "DEPOSIT_RECEIVED" : "PENDING",
        },
      });
    }

    return { ok: true, saleStage: totalRemaining.gt(0) ? "DEPOSIT_RECEIVED" as const : "PENDING" as const };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// ATS buyer e-acceptance — a shareable link that records the buyer's review +
// acceptance of the Agreement to Sell. Mirrors the employment-contract token
// pattern: the token IS the auth, 30-day TTL, re-issue rotates.
// ─────────────────────────────────────────────────────────────────────────────

/** Issue (or re-issue) the buyer acceptance link. Returns the token + path the
 *  staff share over WhatsApp. Rotating the token invalidates older links. */
export async function issueAtsAcceptLink(input: {
  saleId: string;
  companyId: string;
  userId: string;
}): Promise<{ token: string; issuedAt: string; alreadyAccepted: boolean }> {
  return withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findFirst({
      where: { id: input.saleId, companyId: input.companyId },
      select: { id: true, saleStage: true, atsBuyerAcceptedAt: true },
    });
    if (!sale) throw new ServiceError("Sale not found", 404);
    if (sale.saleStage === "CANCELLED") throw new ServiceError("Cannot issue an acceptance link on a cancelled sale", 400);

    const token = crypto.randomUUID();
    const issuedAt = new Date();
    await tx.assetSale.update({
      where: { id: sale.id },
      data: { atsAcceptToken: token, atsAcceptIssuedAt: issuedAt },
    });
    await logAction(tx, {
      userId: input.userId,
      companyId: input.companyId,
      action: "ATS_ACCEPT_LINK_ISSUED",
      entityType: "AssetSale",
      entityId: sale.id,
      after: { issuedAt: issuedAt.toISOString() },
    });
    return { token, issuedAt: issuedAt.toISOString(), alreadyAccepted: !!sale.atsBuyerAcceptedAt };
  });
}

/** Record the buyer's acceptance. Called from the public accept page — the
 *  token IS the auth. Returns the sale's display data for the thank-you view. */
export async function acceptAts(input: {
  token: string;
  signerName: string;
  signerPhone?: string | null;
}): Promise<{ alreadyAccepted: boolean; acceptedAt: string; saleId: string }> {
  const ATS_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  return withSerializableTransaction(async (tx) => {
    const sale = await tx.assetSale.findFirst({
      where: { atsAcceptToken: input.token },
      select: { id: true, companyId: true, atsBuyerAcceptedAt: true, atsAcceptIssuedAt: true },
    });
    if (!sale) throw new ServiceError("Invalid or expired link", 404);
    if (
      sale.atsAcceptIssuedAt &&
      Date.now() - sale.atsAcceptIssuedAt.getTime() > ATS_LINK_TTL_MS
    ) {
      throw new ServiceError("This link has expired — ask your builder for a fresh one", 410);
    }
    if (sale.atsBuyerAcceptedAt) {
      return { alreadyAccepted: true, acceptedAt: sale.atsBuyerAcceptedAt.toISOString(), saleId: sale.id };
    }
    const acceptedAt = new Date();
    await tx.assetSale.update({
      where: { id: sale.id },
      data: {
        atsBuyerAcceptedAt: acceptedAt,
        atsSignerName: input.signerName,
        atsSignerPhone: input.signerPhone ?? null,
      },
    });
    await logAction(tx, {
      userId: undefined, // public endpoint — no staff user; the audit row itself is the trail
      companyId: sale.companyId,
      action: "ATS_BUYER_ACCEPTED",
      entityType: "AssetSale",
      entityId: sale.id,
      after: { acceptedAt: acceptedAt.toISOString(), signerName: input.signerName },
    });
    return { alreadyAccepted: false, acceptedAt: acceptedAt.toISOString(), saleId: sale.id };
  });
}
