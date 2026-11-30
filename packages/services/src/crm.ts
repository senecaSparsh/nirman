import { prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { logAction } from "./audit";
import { postPaymentReceived, postDepositReceived, postLateInterestReceived, postBadDebtWriteOff } from "./gl-posting";
import { sendNotification } from "./notifications";
import { ServiceError } from "./errors";
import { computeLateInterest, inr } from "./collections";
import { advanceCapApplies, RERA_PRE_AGREEMENT_CAP, sumAcceptedSalePrincipalPayments } from "./sale-policy";
import { createSalePaymentSchedule, markAssetStatus, syncPaymentScheduleFromPayments, type PaymentScheduleItemInput } from "./sale";
import { withSerializableTransaction } from "./transaction";

/**
 * Real Estate CRM + Sales Workflow Service.
 *
 * The customer journey:
 * 1. Lead — sourced from portal, walk-in, referral, etc.
 * 2. Site Visit — scheduled and tracked
 * 3. Booking — token amount received, unit held
 * 4. Allotment — unit allotted, sale price fixed
 * 5. Agreement — sale agreement registered
 * 6. Payment Schedule — generated (CLP/TLP/DPP)
 * 7. Registration — property registered with buyer
 * 8. Possession — keys handed over
 *
 * GST on Real Estate (India):
 * - Residential (affordable < ₹45L): 1% GST
 * - Residential (non-affordable): 5% GST
 * - Commercial: 18% GST
 * - Land portion (1/3 of total consideration for residential) is exempt
 * - So effective GST on residential non-affordable = 5% × (2/3 of price)
 */

// ── Lead Pipeline ──────────────────────────────────────────

export type LeadSource = "PORTAL" | "WALK_IN" | "REFERRAL" | "BROKER" | "DIGITAL_AD" | "OTHER";
export type LeadStage = "NEW" | "CONTACTED" | "SITE_VISIT" | "NEGOTIATION" | "BOOKED" | "LOST";
export type LeadPriority = "LOW" | "MEDIUM" | "HIGH" | "HOT";

export interface CreateLeadInput {
  companyId: string;
  projectId?: string;
  interestedUnitId?: string;
  name: string;
  phone: string;
  email?: string;
  source: LeadSource;
  stage?: LeadStage;
  priority?: LeadPriority;
  budgetMin?: Decimal | number | string;
  budgetMax?: Decimal | number | string;
  interestedUnitType?: string;
  notes?: string;
  assignedToId?: string;
  nextFollowUpAt?: Date;
  userId?: string;
}

export interface LeadScoreInput {
  source: LeadSource;
  priority: LeadPriority;
  hasBudget: boolean;
  hasProject: boolean;
  hasInterestedUnit: boolean;
  activityCount: number;
  hasSiteVisit: boolean;
}

const LEAD_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  NEW: ["CONTACTED", "LOST"],
  CONTACTED: ["SITE_VISIT", "NEGOTIATION", "LOST"],
  SITE_VISIT: ["NEGOTIATION", "BOOKED", "LOST"],
  NEGOTIATION: ["SITE_VISIT", "BOOKED", "LOST"],
  BOOKED: [],
  LOST: ["CONTACTED"],
};

export function computeLeadScore(input: LeadScoreInput): number {
  const sourceScore: Record<LeadSource, number> = {
    WALK_IN: 20,
    REFERRAL: 18,
    BROKER: 15,
    PORTAL: 12,
    DIGITAL_AD: 8,
    OTHER: 5,
  };
  const priorityScore: Record<LeadPriority, number> = {
    LOW: 0,
    MEDIUM: 8,
    HIGH: 16,
    HOT: 25,
  };
  const score = sourceScore[input.source]
    + priorityScore[input.priority]
    + (input.hasBudget ? 10 : 0)
    + (input.hasProject ? 8 : 0)
    + (input.hasInterestedUnit ? 10 : 0)
    + Math.min(20, input.activityCount * 4)
    + (input.hasSiteVisit ? 15 : 0);
  return Math.min(100, score);
}

export function isLeadStageTransitionAllowed(from: LeadStage, to: LeadStage): boolean {
  return from === to || LEAD_TRANSITIONS[from].includes(to);
}

/**
 * Create a new lead. Leads are stored as Customer records with a `leadStage`
 * field — a lead becomes a customer when they book a unit.
 */
export async function createLead(input: CreateLeadInput) {
  return withSerializableTransaction(async (tx) => {
    const phone = input.phone.trim();
    if (!phone) throw new ServiceError("Phone number is required", 400);

    const phoneKey = phone.replace(/\D/g, "").slice(-10);
    const openLeads = await tx.lead.findMany({
      where: {
        companyId: input.companyId,
        deletedAt: null,
        stage: { notIn: ["BOOKED", "LOST"] },
      },
      select: { phone: true },
    });
    if (openLeads.some((l) => l.phone.replace(/\D/g, "").slice(-10) === phoneKey)) {
      throw new ServiceError("An open lead with this phone number already exists", 409);
    }

    if (input.projectId) {
      const project = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
        select: { id: true },
      });
      if (!project) throw new ServiceError("Project not found", 404);
    }

    if (input.interestedUnitId) {
      const unit = await tx.builtUnit.findFirst({
        where: {
          id: input.interestedUnitId,
          deletedAt: null,
          project: { companyId: input.companyId, deletedAt: null },
        },
        select: { id: true, projectId: true },
      });
      if (!unit) throw new ServiceError("Interested unit not found", 404);
      if (input.projectId && unit.projectId !== input.projectId) {
        throw new ServiceError("Interested unit does not belong to the selected project", 400);
      }
    }

    if (input.assignedToId) {
      const membership = await tx.userCompany.findFirst({
        where: { userId: input.assignedToId, companyId: input.companyId },
        select: { id: true },
      });
      if (!membership) throw new ServiceError("Assignee is not a member of this company", 400);
    }

    const priority = input.priority ?? "MEDIUM";
    const score = computeLeadScore({
      source: input.source,
      priority,
      hasBudget: input.budgetMin != null || input.budgetMax != null,
      hasProject: Boolean(input.projectId),
      hasInterestedUnit: Boolean(input.interestedUnitId),
      activityCount: 0,
      hasSiteVisit: false,
    });

    const lead = await tx.lead.create({
      data: {
        companyId: input.companyId,
        projectId: input.projectId ?? null,
        interestedUnitId: input.interestedUnitId ?? null,
        assignedToId: input.assignedToId ?? null,
        name: input.name.trim(),
        phone,
        email: input.email?.trim() || null,
        source: input.source,
        stage: input.stage ?? "NEW",
        priority,
        score,
        budgetMin: input.budgetMin != null ? new Decimal(input.budgetMin) : null,
        budgetMax: input.budgetMax != null ? new Decimal(input.budgetMax) : null,
        interestedUnitType: input.interestedUnitType?.trim() || null,
        notes: input.notes?.trim() || null,
        nextFollowUpAt: input.nextFollowUpAt ?? null,
      },
    });

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: input.companyId,
        action: "LEAD_CREATE",
        entityType: "Lead",
        entityId: lead.id,
        after: { name: lead.name, phone: lead.phone, source: lead.source, stage: lead.stage, score },
      });
    }

    return lead;
  });
}

export type LeadActivityType = "CALL" | "EMAIL" | "WHATSAPP" | "MEETING" | "SITE_VISIT" | "NOTE" | "STAGE_CHANGE";

export interface RecordLeadActivityInput {
  leadId: string;
  companyId: string;
  type: LeadActivityType;
  note?: string;
  outcome?: string;
  occurredAt?: Date;
  nextFollowUpAt?: Date;
  userId?: string;
}

export async function recordLeadActivity(input: RecordLeadActivityInput) {
  return withSerializableTransaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, companyId: input.companyId, deletedAt: null },
      include: { activities: { select: { type: true } } },
    });
    if (!lead) throw new ServiceError("Lead not found", 404);
    if (lead.stage === "BOOKED") throw new ServiceError("Booked leads cannot receive new pre-sales activities", 409);

    const activity = await tx.leadActivity.create({
      data: {
        leadId: lead.id,
        type: input.type,
        note: input.note?.trim() || null,
        outcome: input.outcome?.trim() || null,
        occurredAt: input.occurredAt ?? new Date(),
        nextFollowUpAt: input.nextFollowUpAt ?? null,
        createdById: input.userId ?? null,
      },
    });

    const activityCount = lead.activities.length + 1;
    const hasSiteVisit = input.type === "SITE_VISIT" || lead.activities.some((item) => item.type === "SITE_VISIT");
    const score = computeLeadScore({
      source: lead.source,
      priority: lead.priority,
      hasBudget: lead.budgetMin != null || lead.budgetMax != null,
      hasProject: Boolean(lead.projectId),
      hasInterestedUnit: Boolean(lead.interestedUnitId),
      activityCount,
      hasSiteVisit,
    });

    await tx.lead.update({
      where: { id: lead.id },
      data: {
        score,
        lastContactAt: input.type === "NOTE" ? lead.lastContactAt : activity.occurredAt,
        nextFollowUpAt: input.nextFollowUpAt ?? lead.nextFollowUpAt,
      },
    });

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: input.companyId,
        action: "LEAD_ACTIVITY_CREATE",
        entityType: "Lead",
        entityId: lead.id,
        after: { type: input.type, outcome: activity.outcome, nextFollowUpAt: activity.nextFollowUpAt, score },
      });
    }

    return { activity, score };
  });
}

export interface UpdateLeadStageInput {
  leadId: string;
  companyId: string;
  stage: LeadStage;
  lostReason?: string;
  nextFollowUpAt?: Date;
  userId?: string;
}

export async function updateLeadStage(input: UpdateLeadStageInput) {
  return withSerializableTransaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, companyId: input.companyId, deletedAt: null },
    });
    if (!lead) throw new ServiceError("Lead not found", 404);
    if (input.stage === "BOOKED") throw new ServiceError("Use Convert & book to complete this lead", 400);
    if (!isLeadStageTransitionAllowed(lead.stage, input.stage)) {
      throw new ServiceError(`Cannot move lead from ${lead.stage} to ${input.stage}`, 409);
    }
    if (input.stage === "LOST" && !input.lostReason?.trim()) {
      throw new ServiceError("A reason is required when marking a lead lost", 400);
    }

    const updated = await tx.lead.update({
      where: { id: lead.id },
      data: {
        stage: input.stage,
        lostReason: input.stage === "LOST" ? input.lostReason!.trim() : null,
        nextFollowUpAt: input.stage === "LOST" ? null : input.nextFollowUpAt ?? lead.nextFollowUpAt,
      },
    });

    if (lead.stage !== input.stage) {
      await tx.leadActivity.create({
        data: {
          leadId: lead.id,
          type: "STAGE_CHANGE",
          note: `${lead.stage} → ${input.stage}`,
          nextFollowUpAt: input.nextFollowUpAt ?? null,
          createdById: input.userId ?? null,
        },
      });
    }

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: input.companyId,
        action: "LEAD_STAGE_CHANGE",
        entityType: "Lead",
        entityId: lead.id,
        before: { stage: lead.stage },
        after: { stage: updated.stage, lostReason: updated.lostReason },
      });
    }

    return updated;
  });
}

export interface ConvertLeadInput {
  leadId: string;
  companyId: string;
  userId?: string;
}

export async function convertLeadToCustomer(input: ConvertLeadInput) {
  return withSerializableTransaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, companyId: input.companyId, deletedAt: null },
    });
    if (!lead) throw new ServiceError("Lead not found", 404);
    if (lead.stage === "BOOKED" && lead.convertedCustomerId) {
      const customer = await tx.customer.findFirst({ where: { id: lead.convertedCustomerId, deletedAt: null } });
      if (!customer) throw new ServiceError("Converted customer not found", 404);
      return { lead, customer };
    }
    if (!isLeadStageTransitionAllowed(lead.stage, "BOOKED")) {
      throw new ServiceError("Complete a site visit or move the lead into negotiation before booking", 409);
    }

    const existingCustomer = await tx.customer.findFirst({
      where: { companyId: input.companyId, phone: lead.phone },
    });
    const customer = existingCustomer
      ? await tx.customer.update({
          where: { id: existingCustomer.id },
          data: {
            name: lead.name,
            email: lead.email ?? existingCustomer.email,
            deletedAt: null,
            version: { increment: 1 },
          },
        })
      : await tx.customer.create({
          data: {
            companyId: input.companyId,
            name: lead.name,
            phone: lead.phone,
            email: lead.email,
          },
        });

    const updatedLead = await tx.lead.update({
      where: { id: lead.id },
      data: {
        stage: "BOOKED",
        convertedCustomerId: customer.id,
        convertedAt: new Date(),
        nextFollowUpAt: null,
      },
    });

    await tx.leadActivity.create({
      data: {
        leadId: lead.id,
        type: "STAGE_CHANGE",
        note: `${lead.stage} → BOOKED`,
        outcome: `Converted to customer ${customer.name}`,
        createdById: input.userId ?? null,
      },
    });

    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: input.companyId,
        action: "LEAD_CONVERT",
        entityType: "Lead",
        entityId: lead.id,
        before: { stage: lead.stage },
        after: { stage: "BOOKED", customerId: customer.id },
      });
    }

    return { lead: updatedLead, customer };
  });
}

export async function deleteLead(input: { leadId: string; companyId: string; userId?: string }) {
  return withSerializableTransaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, companyId: input.companyId, deletedAt: null },
    });
    if (!lead) throw new ServiceError("Lead not found", 404);
    if (lead.convertedCustomerId) {
      throw new ServiceError("Cannot delete a converted lead — archive the linked customer instead", 409);
    }
    const updated = await tx.lead.update({
      where: { id: lead.id },
      data: { deletedAt: new Date() },
    });
    if (input.userId) {
      await logAction(tx, {
        userId: input.userId,
        companyId: input.companyId,
        action: "LEAD_DELETE",
        entityType: "Lead",
        entityId: lead.id,
        before: { name: lead.name, stage: lead.stage },
      });
    }
    return updated;
  });
}

// ── Payment Schedule Generation ────────────────────────────

export type ScheduleType = "CLP" | "TLP" | "DPP";

export interface GeneratePaymentScheduleInput {
  assetSaleId: string;
  type: ScheduleType;
  // For CLP: list of { wbsNodeId, percentage, description } — payments tied to milestones
  // For TLP: list of { dueDate, percentage, description } — fixed installments
  // For DPP: { upfrontPercentage, installments: [{ dueDate, percentage }] }
  milestones?: Array<{
    wbsNodeId?: string;
    dueDate?: Date;
    percentage: Decimal | number | string;
    description: string;
  }>;
  userId?: string;
}

/**
 * Generate a payment schedule for an asset sale.
 *
 * CLP (Construction-Linked Plan):
 *   Payments tied to WBS milestone completion. Each installment has a
 *   `wbsNodeId` — when that milestone's progress reaches 100%, the
 *   installment becomes "DUE".
 *
 * TLP (Time-Linked Plan):
 *   Fixed installments on specific dates. No milestone dependency.
 *
 * DPP (Down Payment Plan):
 *   Large upfront payment (typically 30-50%) + small installments.
 */
export async function generatePaymentSchedule(input: GeneratePaymentScheduleInput) {
  if (!input.milestones || input.milestones.length === 0) {
    throw new ServiceError("At least one payment milestone is required", 400);
  }

  // Validate percentages sum to 100
  const totalPct = input.milestones.reduce(
    (sum, m) => sum.plus(new Decimal(m.percentage)),
    new Decimal(0),
  );
  if (!totalPct.eq(100)) {
    throw new ServiceError(`Payment percentages must sum to 100, got ${totalPct}%`, 400);
  }

  // Fetch the sale to compute per-item amounts. The schedule must collect
  // exactly what the buyer pays: salePrice + the sale's OWN recorded
  // gstAmount, less the 1% 194-IA TDS the buyer withholds and deposits with
  // the government. Recomputing a hypothetical GST rate here disagrees with
  // the stored gstAmount on almost every real sale, and leaving the TDS out
  // makes createSalePaymentSchedule()'s sum-validation reject every plan on
  // a sale that has TDS.
  const sale = await prisma.assetSale.findUnique({
    where: { id: input.assetSaleId },
    select: { salePrice: true, gstAmount: true, tdsAmount: true, projectId: true, status: true, saleStage: true },
  });
  if (!sale) throw new ServiceError("Asset sale not found", 404);
  if (sale.status === "CANCELLED") throw new ServiceError("Cannot create schedule for a cancelled sale");

  const grandTotal = new Decimal(sale.salePrice)
    .plus(new Decimal(sale.gstAmount))
    .minus(new Decimal(sale.tdsAmount ?? 0));

  // Build schedule items with GST-aware amounts
  const items: PaymentScheduleItemInput[] = input.milestones.map((m, i) => {
    const pct = new Decimal(m.percentage);
    const amount = grandTotal.times(pct).div(100).toDecimalPlaces(2);
    return {
      installmentNo: i + 1,
      description: m.description,
      percentage: pct,
      amount,
      dueDate: m.dueDate ? m.dueDate.toISOString() : null,
      wbsNodeId: m.wbsNodeId ?? null,
    };
  });

  // Delegate to the canonical schedule creator (handles delete-existing,
  // validation, DB writes, and audit logging in one transaction).
  return createSalePaymentSchedule(
    input.assetSaleId,
    { type: input.type, items },
    input.userId,
  );
}

/**
 * Check CLP payment schedule items for milestone completion.
 * When a WBS node linked to a payment item reaches 100% progress,
 * mark the item as DUE.
 */
export async function checkMilestonePayments(projectId: string) {
  return withSerializableTransaction(async (tx) => {
    // Find all CLP payment schedule items linked to WBS nodes in this project
    const items = await tx.paymentScheduleItem.findMany({
      where: {
        wbsNodeId: { not: null },
        status: "PENDING",
        paymentSchedule: { type: "CLP" },
      },
      include: {
        wbsNode: { select: { id: true, progressPct: true, projectId: true } },
        paymentSchedule: { select: { assetSaleId: true } },
      },
    });

    const projectItems = items.filter(
      (item) => item.wbsNode?.projectId === projectId,
    );

    const newlyDue: string[] = [];
    for (const item of projectItems) {
      if (item.wbsNode && new Decimal(item.wbsNode.progressPct).gte(100)) {
        await tx.paymentScheduleItem.update({
          where: { id: item.id },
          data: { status: "DUE" },
        });
        newlyDue.push(item.id);
      }
    }

    return { checked: projectItems.length, newlyDue: newlyDue.length, newlyDueIds: newlyDue };
  });
}

/**
 * Record a payment against a schedule item.
 * Updates the item's paidAmount and status, and creates an AssetSalePayment.
 */
export async function recordSchedulePayment(
  scheduleItemId: string,
  amount: Decimal | number | string,
  paymentMode?: string,
  userId?: string,
  /** Late-payment interest collected with this payment (≤ accrued). Posts to 4450. */
  interestAmount?: Decimal | number | string,
  cheque?: { chequeNo?: string; chequeDate?: string; chequeBank?: string },
  /** When the money actually moved — a field collection keyed next morning
   *  keeps its real date (paidAt, late-interest accrual and the GL entry all
   *  follow it). */
  opts?: { paymentDate?: Date },
) {
  if (opts?.paymentDate && opts.paymentDate.getTime() > Date.now() + 86_400_000) {
    throw new ServiceError("Payment date cannot be in the future", 400);
  }
  return withSerializableTransaction(async (tx) => {
    const item = await tx.paymentScheduleItem.findUnique({
      where: { id: scheduleItemId },
      include: {
        paymentSchedule: {
          include: {
            assetSale: {
              include: {
                payments: { select: { amount: true, interestAmount: true, status: true, chequeStatus: true } },
              },
            },
          },
        },
      },
    });
    if (!item) throw new ServiceError("Payment schedule item not found", 404);
    if (item.paymentSchedule.assetSale.status === "CANCELLED") {
      throw new ServiceError("Cannot record a payment on a cancelled sale", 409);
    }
    if (item.status === "PAID" || item.status === "WAIVED") {
      throw new ServiceError(`Cannot record a payment on a ${item.status.toLowerCase()} installment`, 409);
    }

    const payAmount = new Decimal(amount);
    if (!payAmount.gt(0) && !(interestAmount && new Decimal(interestAmount).gt(0))) {
      throw new ServiceError("Payment amount must be > 0", 400);
    }

    const sale = item.paymentSchedule.assetSale;
    const priorAccepted = Decimal.max(
      new Decimal(sale.depositAmount ?? 0),
      sumAcceptedSalePrincipalPayments(sale.payments),
    );
    const cumulativePrincipal = priorAccepted.plus(payAmount);
    if (sale.saleStage !== "COMPLETED" && payAmount.gt(0) && advanceCapApplies({
      assetType: sale.assetType,
      projectId: sale.projectId,
      atsNo: sale.atsNo,
      atsDate: sale.atsDate,
      atsDocumentUrl: sale.atsDocumentUrl,
      bbaNo: sale.bbaNo,
      bbaDate: sale.bbaDate,
      bbaDocumentUrl: sale.bbaDocumentUrl,
    })) {
      const cap = new Decimal(sale.salePrice).mul(RERA_PRE_AGREEMENT_CAP);
      if (cumulativePrincipal.gt(cap)) {
        throw new ServiceError(
          `RERA Section 13 — pre-agreement collections are capped at 10% of the sale price (cap ${inr(cap)}, this payment would take collections to ${inr(cumulativePrincipal)}). Record the registered ATS/BBA number and date, and attach the agreement, before collecting more.`,
          409,
        );
      }
    }

    // Interest portion — capped at what has actually accrued (MCLR+2% on the
    // outstanding principal). Interest does not touch paidAmount: that field
    // tracks installment principal only.
    const accrued = computeLateInterest({
      totalAmount: item.totalAmount,
      paidAmount: item.paidAmount,
      dueDate: item.dueDate,
      asOf: opts?.paymentDate,
    });
    const interestPaid = interestAmount && accrued
      ? Decimal.min(new Decimal(interestAmount), new Decimal(accrued.interest))
      : new Decimal(0);
    const totalReceived = payAmount.plus(interestPaid);

    const newPaidAmount = new Decimal(item.paidAmount).plus(payAmount);
    const itemTotal = new Decimal(item.totalAmount);
    if (newPaidAmount.gt(itemTotal)) {
      throw new ServiceError(`Payment exceeds installment amount. Outstanding: ${itemTotal.minus(new Decimal(item.paidAmount))}`);
    }
    const newStatus = newPaidAmount.gte(itemTotal) ? "PAID" : "PARTIAL";

    const updated = await tx.paymentScheduleItem.update({
      where: { id: scheduleItemId },
      data: {
        paidAmount: newPaidAmount.toString(),
        status: newStatus,
        paidAt: newStatus === "PAID" ? (opts?.paymentDate ?? new Date()) : item.paidAt,
      },
    });

    // Create AssetSalePayment
    const payment = await tx.assetSalePayment.create({
      data: {
        assetSaleId: sale.id,
        amount: totalReceived.toString(),
        interestAmount: interestPaid.toString(),
        paymentDate: opts?.paymentDate ?? new Date(),
        mode: paymentMode ?? "BANK_TRANSFER",
        // A cheque is provisional cash — the payment stays out of cleared
        // sums and schedule allocation until it clears, same as the
        // sale-level path.
        chequeStatus: paymentMode === "CHEQUE" ? "PENDING" : null,
        chequeNo: cheque?.chequeNo ?? null,
        chequeDate: cheque?.chequeDate ? new Date(cheque.chequeDate) : null,
        chequeBank: cheque?.chequeBank ?? null,
        reference: `Installment ${item.installmentNo}: ${item.description}` + (interestPaid.gt(0) ? ` + ₹${interestPaid.toNumber().toLocaleString("en-IN")} late interest` : ""),
      },
    });
    // Reconcile all schedule items against actual payment totals
    await syncPaymentScheduleFromPayments(tx, sale.id);

    // Post GL entry based on sale stage:
    // - Pre-completion (PENDING/DEPOSIT_RECEIVED): Dr Cash, Cr Customer Deposit (liability)
    //   Revenue hasn't been recognised yet, so there's no AR to credit. The payment
    //   is treated as an advance/deposit until completion.
    // - Post-completion: Dr Cash, Cr AR (reduces the receivable created by postAssetSale)
    if (payAmount.gt(0)) {
      if (sale.saleStage === "COMPLETED") {
        await postPaymentReceived(tx, {
          companyId: sale.companyId,
          assetSaleId: sale.id,
          paymentId: payment.id,
          amount: payAmount,
          entryDate: payment.paymentDate,
          postedById: userId,
        });
      } else {
        await postDepositReceived(tx, {
          companyId: sale.companyId,
          assetSaleId: sale.id,
          amount: payAmount,
          entryDate: payment.paymentDate,
          postedById: userId,
        });
      }
    }
    // Interest leg — recognised as income the moment it's collected, at any
    // sale stage (it's already earned; never parks in customer deposits).
    if (interestPaid.gt(0)) {
      await postLateInterestReceived(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        paymentId: payment.id,
        amount: interestPaid,
        // GST-inclusive split — the interest is consideration for the
        // underlying supply, so the sale's GST rate governs regardless of
        // when it's collected (completed-building sales carry gstRate 0).
        gstRate: sale.gstRate,
        entryDate: payment.paymentDate,
        postedById: userId,
      });
    }

    // Update sale payment status
    const allItems = await tx.paymentScheduleItem.findMany({
      where: { paymentScheduleId: item.paymentScheduleId },
      select: { status: true, totalAmount: true, paidAmount: true },
    });
    // Waived items are non-collectible — exclude them from the target else a
    // sale with a waived installment could never reach PAID.
    const grandTotal = allItems.reduce(
      (sum, i) => (i.status === "WAIVED" ? sum : sum.plus(new Decimal(i.totalAmount))),
      new Decimal(0),
    );
    const totalPaid = allItems.reduce(
      (sum, i) => sum.plus(new Decimal(i.paidAmount)),
      new Decimal(0),
    );
    const salePaymentStatus = totalPaid.gte(grandTotal) ? "PAID" : totalPaid.gt(0) ? "PARTIAL" : "PENDING";

    const isPreCompletion = sale.saleStage !== "COMPLETED";
    const startsBooking = isPreCompletion && sale.saleStage === "PENDING" && payAmount.gt(0);
    await tx.assetSale.update({
      where: { id: sale.id },
      data: {
        paymentStatus: salePaymentStatus,
        ...(isPreCompletion && payAmount.gt(0) ? {
          depositAmount: cumulativePrincipal,
          depositDate: sale.depositDate ?? payment.paymentDate,
          ...(startsBooking ? { saleStage: "DEPOSIT_RECEIVED" } : {}),
        } : {}),
      },
    });
    if (startsBooking) {
      await markAssetStatus(tx, sale.assetType, sale.landParcelId, sale.builtUnitId, "RESERVED", sale.projectId);
    }

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "SCHEDULE_PAYMENT_RECORD",
        entityType: "PaymentScheduleItem",
        entityId: scheduleItemId,
        after: { amount: payAmount.toString(), status: newStatus, salePaymentStatus },
      });
    }

    return updated;
  });
}

/**
 * Waive an installment — the write-off path for negotiated discounts,
 * goodwill releases, or amounts a sale agreement was restructured out of.
 *
 *   - Pre-completion: no JE needed — the tranche was never posted (AR is
 *     booked at completion, not on schedule rows).
 *   - Completed sale: the AR already carries this balance → Dr Bad Debts
 *     / Cr AR so the receivable ledger agrees with the schedule.
 *
 * Waived items are excluded from the sale's collectible total so the sale
 * can still reach PAID. Partially-paid items refuse — refund or collect
 * the paid portion first (keeps the WAIVED⇒zero-paid invariant).
 */
export async function waiveScheduleItem(
  scheduleItemId: string,
  reason?: string,
  userId?: string,
) {
  return withSerializableTransaction(async (tx) => {
    const item = await tx.paymentScheduleItem.findUnique({
      where: { id: scheduleItemId },
      include: { paymentSchedule: { include: { assetSale: true } } },
    });
    if (!item || !item.paymentSchedule?.assetSale) throw new ServiceError("Schedule item not found", 404);
    const sale = item.paymentSchedule.assetSale;
    if (sale.status === "CANCELLED") throw new ServiceError("Cannot waive on a cancelled sale", 409);
    if (item.status === "PAID") throw new ServiceError("Cannot waive a paid installment", 409);
    if (item.status === "WAIVED") throw new ServiceError("Installment already waived", 409);
    if (new Decimal(item.paidAmount).gt(0.01)) {
      throw new ServiceError("Installment is partially paid — collect or refund the paid portion first", 409);
    }
    const balance = new Decimal(item.totalAmount);

    await tx.paymentScheduleItem.update({
      where: { id: scheduleItemId },
      data: { status: "WAIVED" },
    });

    if (sale.saleStage === "COMPLETED" && balance.gt(0)) {
      await postBadDebtWriteOff(tx, {
        companyId: sale.companyId,
        assetSaleId: sale.id,
        amount: balance,
        memo: `Waived installment #${item.installmentNo} (${item.description}) — ${reason ?? "management waiver"}`,
        postedById: userId,
      });
    }

    // Recompute sale payment status excluding the waived tranche
    const allItems = await tx.paymentScheduleItem.findMany({
      where: { paymentScheduleId: item.paymentScheduleId },
      select: { status: true, totalAmount: true, paidAmount: true },
    });
    const collectible = allItems.reduce(
      (sum, i) => (i.status === "WAIVED" ? sum : sum.plus(new Decimal(i.totalAmount))),
      new Decimal(0),
    );
    const totalPaid = allItems.reduce(
      (sum, i) => sum.plus(new Decimal(i.paidAmount)),
      new Decimal(0),
    );
    const salePaymentStatus = collectible.gt(0) && totalPaid.gte(collectible) ? "PAID" : totalPaid.gt(0) ? "PARTIAL" : "PENDING";
    await tx.assetSale.update({
      where: { id: sale.id },
      data: { paymentStatus: salePaymentStatus },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        companyId: sale.companyId,
        action: "SCHEDULE_ITEM_WAIVE",
        entityType: "PaymentScheduleItem",
        entityId: scheduleItemId,
        after: { waivedAmount: balance.toString(), reason: reason ?? null, salePaymentStatus },
      });
    }

    return { waivedAmount: balance.toNumber(), salePaymentStatus };
  });
}

/**
 * Compute GST for a real estate sale based on project type.
 *
 * Residential (affordable, < ₹45L): 1% GST on full price
 * Residential (non-affordable): 5% GST on 2/3 of price (land 1/3 exempt)
 * Commercial: 18% GST on full price
 *
 * Note: "affordable" is determined by carpet area ≤ 60 sqm (metro) or ≤ 90 sqm (non-metro)
 * and price ≤ ₹45L. This is a simplification — the actual rule has more nuance.
 */
export function computeRealEstateGst(
  salePrice: Decimal | number | string,
  projectType: string,
  isAffordable = false,
): { gstRate: Decimal; taxablePortion: Decimal; effectiveGstRate: Decimal; gstAmount: Decimal } {
  const price = new Decimal(salePrice);
  const isResidential = projectType === "RESIDENTIAL";

  let gstRate: Decimal;
  let taxablePortion: Decimal;

  if (isResidential && isAffordable) {
    gstRate = new Decimal(1);
    taxablePortion = new Decimal(1);
  } else if (isResidential) {
    gstRate = new Decimal(5);
    taxablePortion = new Decimal(2).div(3); // 2/3 construction, 1/3 land exempt
  } else {
    gstRate = new Decimal(18);
    taxablePortion = new Decimal(1);
  }

  const effectiveGstRate = gstRate.times(taxablePortion);
  const gstAmount = price.times(effectiveGstRate).div(100).toDecimalPlaces(2);

  return {
    gstRate: gstRate.toDecimalPlaces(2),
    taxablePortion: taxablePortion.toDecimalPlaces(4),
    effectiveGstRate: effectiveGstRate.toDecimalPlaces(2),
    gstAmount,
  };
}

// ───────────────────────────────────────────────────────────
//  PAYMENT DUE REMINDERS — send notifications for due/overdue
//  payment schedule items (BBA pipeline milestone payments)
// ───────────────────────────────────────────────────────────

/**
 * Send payment-due reminders for all DUE payment schedule items
 * across all companies (or a specific company). Notifies the customer
 * via WhatsApp/Email about upcoming/overdue milestone payments.
 *
 * Called by a cron job or manual trigger. Returns count of reminders sent.
 */
/**
 * Candidate selection shared by send + preview. `includePendingFlip` is for
 * read-only previews: the send path mutates PENDING→DUE first, so it only
 * queries DUE/PARTIAL; a preview must count the would-flip rows explicitly.
 */
async function dueReminderCandidates(companyId: string | undefined, now: Date, includePendingFlip: boolean) {
  // Spam guard — a customer must not get the same installment reminder every
  // sweep. A successful send cools down 72h; a queued-or-failed attempt only
  // backs off 24h (transient failures retry daily instead of never). Keying
  // on sentAt alone let FAILED rows (sentAt=null) retry every 15 minutes
  // forever — a rejected WhatsApp template ran a permanent hot loop.
  const recentLogs = await prisma.notificationLog.findMany({
    where: {
      eventType: { in: ["SALE_PAYMENT_REMINDER", "SALE_PAYMENT_RECEIVED", "DEMAND_LETTER"] },
      OR: [
        { sentAt: { gte: new Date(now.getTime() - 72 * 3600000) } },
        { status: { not: "SENT" }, createdAt: { gte: new Date(now.getTime() - 24 * 3600000) } },
      ],
      ...(companyId ? { companyId } : {}),
    },
    select: { metadata: true },
  });
  const recentlyNotified = new Set(
    recentLogs
      .map((l) => (l.metadata as { scheduleItemId?: string } | null)?.scheduleItemId)
      .filter((v): v is string => Boolean(v)),
  );

  // Find all due schedule items with a due date <= now+3 days (upcoming or
  // overdue). PARTIAL items are still collectible — a half-paid installment
  // past its date needs the reminder just as much.
  const dueItems = await prisma.paymentScheduleItem.findMany({
    where: {
      paymentSchedule: {
        assetSale: {
          status: { not: "CANCELLED" },
          ...(companyId ? { companyId } : {}),
        },
      },
      OR: [
        { status: { in: ["DUE", "PARTIAL"] }, dueDate: { lte: new Date(now.getTime() + 3 * 86400000) } },
        ...(includePendingFlip
          ? [{ status: "PENDING" as const, dueDate: { lte: now }, wbsNodeId: null }]
          : []),
      ],
    },
    include: {
      paymentSchedule: {
        include: {
          assetSale: {
            include: {
              customer: { select: { id: true, name: true, phone: true, email: true } },
            },
          },
        },
      },
    },
    take: 200,
  });
  return { recentlyNotified, dueItems };
}

/** Items the sender will actually contact — cooldown + reachable-customer filters applied. */
function reminderEligibleItems(
  dueItems: Awaited<ReturnType<typeof dueReminderCandidates>>["dueItems"],
  recentlyNotified: Set<string>,
) {
  return dueItems.filter((item) => {
    if (recentlyNotified.has(item.id)) return false;
    const customer = item.paymentSchedule.assetSale?.customer;
    return Boolean(customer && (customer.phone ?? customer.email));
  });
}

/** Read-only preview of what sendPaymentDueReminders would contact — for confirm dialogs. */
export async function previewPaymentDueReminders(companyId?: string) {
  const now = new Date();
  const { recentlyNotified, dueItems } = await dueReminderCandidates(companyId, now, true);
  const eligible = reminderEligibleItems(dueItems, recentlyNotified);
  return {
    count: eligible.length,
    totalAmount: eligible.reduce((s, i) => s + (Number(i.totalAmount) - Number(i.paidAmount)), 0),
    sample: eligible.slice(0, 5).map((i) => ({
      customerName: i.paymentSchedule.assetSale?.customer?.name ?? "—",
      description: i.description,
      amount: Number(i.totalAmount) - Number(i.paidAmount),
      dueDate: i.dueDate,
      channel: i.paymentSchedule.assetSale?.customer?.phone ? "WHATSAPP" : "EMAIL",
    })),
  };
}

export async function sendPaymentDueReminders(companyId?: string) {
  const now = new Date();
  // Date-triggered installments (TLP/DPP, or CLP without a WBS link) become
  // DUE when their dueDate passes — checkMilestonePayments only covers
  // WBS-linked CLP items, so without this flip a time-linked plan never
  // produces a reminder no matter how overdue it is.
  await prisma.paymentScheduleItem.updateMany({
    where: {
      status: "PENDING",
      dueDate: { lte: now },
      wbsNodeId: null,
      paymentSchedule: {
        assetSale: {
          status: { not: "CANCELLED" },
          ...(companyId ? { companyId } : {}),
        },
      },
    },
    data: { status: "DUE" },
  });
  const { recentlyNotified, dueItems } = await dueReminderCandidates(companyId, now, false);

  // Tap-to-pay UPI link for reminders — same friction removal as demand letters
  const companyRow = companyId
    ? await prisma.company.findUnique({ where: { id: companyId }, select: { upiId: true, name: true } })
    : null;

  let sent = 0;
  for (const item of dueItems) {
    if (recentlyNotified.has(item.id)) continue;
    try {
      const sale = item.paymentSchedule.assetSale;
      const customer = sale.customer;
      if (!customer) continue;

      const recipient = customer.phone ?? customer.email;
      if (!recipient) continue;

      const isOverdue = item.dueDate && new Date(item.dueDate) < now;
      const late = isOverdue
        ? computeLateInterest({ totalAmount: item.totalAmount, paidAmount: item.paidAmount, dueDate: item.dueDate, asOf: now })
        : null;
      const channel = customer.phone ? "WHATSAPP" : "EMAIL";
      const message =
        `Dear ${customer.name},\n\n` +
        `${isOverdue ? "Your payment is OVERDUE" : "Your payment is due soon"}.\n` +
        `Installment: ${item.description}\n` +
        `Amount: ₹${new Decimal(item.totalAmount).minus(item.paidAmount).toNumber().toLocaleString("en-IN")}\n` +
        (item.dueDate ? `Due date: ${item.dueDate.toISOString().slice(0, 10)}\n` : "") +
        `Sale: ${sale.saleNumber}\n` +
        (late ? `\nLate interest is accruing at ${late.ratePercent}% p.a. (SBI MCLR + 2%) — ${late.daysOverdue} day(s) late: ₹${Number(late.interest).toLocaleString("en-IN")} so far. Total payable: ₹${Number(late.totalPayable).toLocaleString("en-IN")}.\n` : "") +
        `\nPlease make the payment at the earliest.` +
        (companyRow?.upiId
          ? `\nPay now: upi://pay?pa=${encodeURIComponent(companyRow.upiId)}&pn=${encodeURIComponent(companyRow.name).slice(0, 100)}&am=${late ? late.totalPayable : new Decimal(item.totalAmount).minus(item.paidAmount)}&cu=INR&tn=${encodeURIComponent(`${sale.saleNumber} inst ${item.installmentNo}`)}`
          : "") +
        `\n— Nirman Inventory`;

      await sendNotification({
        companyId: sale.companyId,
        // A reminder is not a receipt — logging it as PAYMENT_RECEIVED
        // corrupted both reporting and the cooldown set.
        eventType: "SALE_PAYMENT_REMINDER",
        channel,
        recipient,
        recipientName: customer.name,
        message,
        metadata: {
          saleId: sale.id,
          scheduleItemId: item.id,
          amount: item.amount.toString(),
          isOverdue: isOverdue ? "true" : "false",
        },
      });
      sent++;
    } catch {
      // Skip failures — will retry on next cron run
    }
  }
  return { checked: dueItems.length, sent };
}
