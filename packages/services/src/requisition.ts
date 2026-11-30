import { prisma, type Prisma, type RequisitionStatus } from "@nirman/db";
import Decimal from "decimal.js";
import { createPurchaseOrderTx, approvePurchaseOrder } from "./procurement";
import { logAction } from "./audit";
import { evaluateRequisitionRouting, getCachedRoutingScope } from "./procurement-routing";
import { isQuoteGateSatisfied } from "./quote-comparison";
import { ServiceError } from "./errors";
import { canWaiveSelfApproval } from "./rbac";
import { emitNotificationEvent, NotificationEventType } from "./notification-event-bus";
import { createQuotationRequest } from "./quotation";
import { withSerializableTransaction } from "./transaction";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";

/**
 * Requisition Service — material request → approval → convert to PO.
 *
 * Flow: DRAFT → SUBMITTED → APPROVED → CONVERTED (creates a PO)
 *                   ↓
 *                REJECTED
 *
 * This is the planning layer. Site engineers raise requisitions based on project
 * schedules. Managers approve. Approved requisitions convert to Purchase Orders.
 */

/**
 * Validate requisition input before DB operations.
 * Pure function — no DB access.
 */
export function validateRequisitionInput(input: {
  projectId?: string;
  departmentId?: string;
  lines: { qtyRequested: Decimal | number | string }[];
}): void {
  if (input.lines.length === 0) throw new ServiceError("Indent must have at least one line");
  if (!input.projectId && !input.departmentId) {
    throw new ServiceError("Either projectId or departmentId must be set", 400);
  }
  for (const line of input.lines) {
    if (!new Decimal(line.qtyRequested).gt(0)) throw new ServiceError("Requested qty must be > 0");
  }
}

/**
 * Validate that a requisition status transition is allowed.
 * Pure function — no DB access.
 *
 * Flow: DRAFT → SUBMITTED → APPROVED → CONVERTED
 *           ↓       ↓
 *       CANCELLED  REJECTED
 *
 * CANCELLED = the requester withdrew it. Pre-approval only — an approved
 * indent may already have a QuotationRequest against it (approveRequisition
 * auto-creates one), so withdrawing post-approval goes through procurement.
 */
export function isRequisitionTransitionAllowed(
  from: RequisitionStatus,
  to: RequisitionStatus,
): boolean {
  if (from === to) return true; // no-op
  const allowed: Partial<Record<RequisitionStatus, RequisitionStatus[]>> = {
    DRAFT: ["SUBMITTED", "CANCELLED"],
    SUBMITTED: ["APPROVED", "REJECTED", "CANCELLED"],
    APPROVED: ["CONVERTED"],
    REJECTED: ["DRAFT"], // can re-submit after rejection
    CONVERTED: [],
    CANCELLED: [],
  };
  return allowed[from]?.includes(to) ?? false;
}

async function generateReqNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = await companyScopedPrefix(tx, companyId, `REQ-${ymd}-`);
  return nextSequenceNumber(tx, prefix, 4);
}

interface CreateRequisitionInput {
  companyId: string;
  projectId?: string;          // optional — for department-scoped requisitions
  departmentId?: string;       // set when the requisition is for a department (cost center)
  phaseId?: string;
  requestedById?: string;
  neededByDate?: Date;
  notes?: string;
  lines: {
    materialId: string;
    qtyRequested: Decimal | number | string;
    notes?: string;
    preferredSupplierId?: string;
  }[];
}

export async function createRequisition(input: CreateRequisitionInput) {
  if (input.lines.length === 0) throw new ServiceError("Indent must have at least one line");
  if (!input.projectId && !input.departmentId) {
    throw new ServiceError("Either projectId or departmentId must be set", 400);
  }

  // Validate project (if provided)
  let project: { id: string; companyId: string; status: string } | null = null;
  if (input.projectId) {
    project = await prisma.project.findFirst({
      where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
      select: { id: true, companyId: true, status: true },
    });
    if (!project) throw new ServiceError("Project not found or deleted", 404);
    // An indent for a halted/completed project authorizes consumption on a
    // frozen cost pool — refuse at intent time, not issue time.
    if (project.status === "ON_HOLD" || project.status === "COMPLETED") {
      throw new ServiceError(`Cannot raise an indent for a ${project.status} project`, 400);
    }
  }

  // Validate department (if provided)
  if (input.departmentId) {
    const dept = await prisma.department.findFirst({
      where: { id: input.departmentId, companyId: input.companyId, deletedAt: null },
      select: { id: true },
    });
    if (!dept) throw new ServiceError("Department not found or deleted", 404);
  }

  // Use the project's companyId or the input companyId for stock scoping
  const scopeCompanyId = project?.companyId ?? input.companyId;

  // Validate materials
  const materialIds = input.lines.map((l) => l.materialId);
  const materials = await prisma.material.findMany({
    where: { id: { in: materialIds }, companyId: scopeCompanyId, deletedAt: null },
  });
  if (materials.length !== materialIds.length) {
    throw new ServiceError("One or more materials not found or deleted", 404);
  }
  for (const line of input.lines) {
    if (!new Decimal(line.qtyRequested).gt(0)) throw new ServiceError("Requested qty must be > 0");
  }

  // Validate requesting user exists (prevents FK violation on create)
  if (input.requestedById) {
    const user = await prisma.user.findUnique({ where: { id: input.requestedById }, select: { id: true } });
    if (!user) throw new ServiceError("Requesting user not found — your session may be stale. Please sign out and sign in again.", 404);
  }

  // ── Demand-slip enrichment: snapshot current stock + last purchase rate ──
  // For each material, look up the total stock-on-hand and the most recent
  // goods receipt line (which gives the last rate + date). These snapshots
  // are stored on the requisition line so the approver sees what the requester
  // saw — even if stock or rates change before approval.
  const stockSnapshots = await prisma.stockLocationItem.groupBy({
    by: ["materialId"],
    where: { materialId: { in: materialIds }, location: { companyId: scopeCompanyId, deletedAt: null } },
    _sum: { qty: true },
  });
  const stockMap = new Map(stockSnapshots.map((s) => [s.materialId, s._sum.qty ?? new Decimal(0)]));

  // Last purchase rate: find the most recent GoodsReceiptLine for each material
  // (scoped to this company's stock locations to prevent cross-company leaks)
  const lastReceipts = await prisma.goodsReceiptLine.findMany({
    where: {
      materialId: { in: materialIds },
      goodsReceipt: { location: { companyId: scopeCompanyId } },
    },
    include: { goodsReceipt: { select: { receiptDate: true } } },
    orderBy: { goodsReceipt: { receiptDate: "desc" } },
    distinct: ["materialId"],
  });
  const lastRateMap = new Map(lastReceipts.map((r) => [r.materialId, { rate: r.unitCost, date: r.goodsReceipt.receiptDate }]));

  return withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.create({
      data: {
        reqNumber: await generateReqNumber(tx, scopeCompanyId),
        projectId: input.projectId ?? null,
        departmentId: input.departmentId ?? null,
        phaseId: input.phaseId,
        requestedById: input.requestedById,
        neededByDate: input.neededByDate,
        notes: input.notes,
        status: "DRAFT",
        lines: {
          create: input.lines.map((l) => ({
            materialId: l.materialId,
            qtyRequested: new Decimal(l.qtyRequested),
            notes: l.notes,
            preferredSupplierId: l.preferredSupplierId,
            currentStock: stockMap.get(l.materialId) ?? new Decimal(0),
            lastRate: lastRateMap.get(l.materialId)?.rate ?? null,
            lastRateDate: lastRateMap.get(l.materialId)?.date ?? null,
          })),
        },
      },
      include: { lines: { include: { material: true, preferredSupplier: true } } },
    });
    await logAction(tx, {
      userId: input.requestedById,
      companyId: scopeCompanyId,
      action: "REQUISITION_CREATE",
      entityType: "MaterialRequisition",
      entityId: req.id,
      after: { reqNumber: req.reqNumber, status: req.status },
    });
    return req;
  });
}

interface UpdateRequisitionInput {
  phaseId?: string | null;
  neededByDate?: Date | null;
  notes?: string | null;
  lines?: {
    materialId: string;
    qtyRequested: Decimal | number | string;
    notes?: string;
    preferredSupplierId?: string;
  }[];
}

/**
 * Edit a draft or rejected indent. A rejected indent returned to DRAFT is how
 * the requester "fixes the quantities and resubmits" — the flow-map copy has
 * always promised this; the path simply didn't exist.
 *
 * Lines are replaced wholesale when provided (delete + create with fresh
 * stock/rate snapshots — the approver must see today's numbers, not the
 * stale ones from before rejection). Header fields are optional patches.
 */
export async function updateRequisition(reqId: string, input: UpdateRequisitionInput, userId?: string) {
  const { updated } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: reqId },
      include: {
        lines: true,
        project: { select: { companyId: true } },
        department: { select: { companyId: true } },
      },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    if (req.status !== "DRAFT" && req.status !== "REJECTED") {
      throw new ServiceError(
        `Cannot edit an indent in status ${req.status} — only drafts and rejected indents can be edited.`,
        409,
      );
    }
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department", 400);

    // The project itself is locked on edit — a phase from a different project
    // would silently reparent the indent's scope. Mirror that lock here.
    if (input.phaseId && req.projectId) {
      const phase = await tx.projectPhase.findFirst({
        where: { id: input.phaseId, projectId: req.projectId },
        select: { id: true },
      });
      if (!phase) throw new ServiceError("That phase doesn't belong to this indent's project", 400);
    }

    // Validate replacement lines against the live catalogue — same rules
    // as createRequisition (a deleted material must not survive an edit).
    let lineData: { materialId: string; qtyRequested: Decimal; notes: string | null; preferredSupplierId: string | null; currentStock: Decimal; lastRate: Decimal | null; lastRateDate: Date | null }[] | null = null;
    if (input.lines) {
      if (input.lines.length === 0) throw new ServiceError("Indent must have at least one line");
      const materialIds = input.lines.map((l) => l.materialId);
      const materials = await tx.material.findMany({
        where: { id: { in: materialIds }, companyId: reqCompanyId, deletedAt: null },
        select: { id: true },
      });
      if (materials.length !== materialIds.length) {
        throw new ServiceError("One or more materials not found or deleted — restore the material or remove the line", 404);
      }
      for (const line of input.lines) {
        if (!new Decimal(line.qtyRequested).gt(0)) throw new ServiceError("Requested qty must be > 0");
      }
      // Fresh snapshots — the approver sees today's stock and last rate,
      // not the numbers captured before rejection.
      const stockSnapshots = await tx.stockLocationItem.groupBy({
        by: ["materialId"],
        where: { materialId: { in: materialIds }, location: { companyId: reqCompanyId, deletedAt: null } },
        _sum: { qty: true },
      });
      const stockMap = new Map(stockSnapshots.map((s) => [s.materialId, s._sum.qty ?? new Decimal(0)]));
      const lastReceipts = await tx.goodsReceiptLine.findMany({
        where: { materialId: { in: materialIds }, goodsReceipt: { location: { companyId: reqCompanyId } } },
        include: { goodsReceipt: { select: { receiptDate: true } } },
        orderBy: { goodsReceipt: { receiptDate: "desc" } },
        distinct: ["materialId"],
      });
      const lastRateMap = new Map(lastReceipts.map((r) => [r.materialId, { rate: r.unitCost, date: r.goodsReceipt.receiptDate }]));
      lineData = input.lines.map((l) => ({
        materialId: l.materialId,
        qtyRequested: new Decimal(l.qtyRequested),
        notes: l.notes ?? null,
        preferredSupplierId: l.preferredSupplierId ?? null,
        currentStock: stockMap.get(l.materialId) ?? new Decimal(0),
        lastRate: lastRateMap.get(l.materialId)?.rate ?? null,
        lastRateDate: lastRateMap.get(l.materialId)?.date ?? null,
      }));
    }

    const updated = await tx.materialRequisition.update({
      where: { id: reqId },
      data: {
        ...(input.phaseId !== undefined ? { phaseId: input.phaseId } : {}),
        ...(input.neededByDate !== undefined ? { neededByDate: input.neededByDate } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        // An edit on a rejected indent sends it back to draft — clears the
        // rejection stamp so a stale banner can't linger after resubmission.
        status: "DRAFT",
        rejectedById: null,
        rejectedAt: null,
        rejectReason: null,
        ...(lineData
          ? { lines: { deleteMany: { requisitionId: reqId }, create: lineData } }
          : {}),
      },
      include: { lines: true },
    });

    await logAction(tx, {
      userId,
      companyId: reqCompanyId,
      action: "REQUISITION_EDIT",
      entityType: "MaterialRequisition",
      entityId: reqId,
      before: { status: req.status, lineCount: req.lines.length, rejectReason: req.rejectReason },
      after: { status: "DRAFT", lineCount: updated.lines.length },
    });
    return { updated, companyId: reqCompanyId };
  });

  return updated;
}

export async function submitRequisition(reqId: string, userId?: string) {
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: reqId },
      include: {
        project: { select: { companyId: true } },
        department: { select: { companyId: true } },
        _count: { select: { lines: true } },
      },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    if (req.status !== "DRAFT" && req.status !== "REJECTED") {
      throw new ServiceError(`Cannot submit indent in status ${req.status}`);
    }
    // An empty indent must never reach the approval queue — drafts can lose
    // their lines via PATCH updates or non-schema creation paths.
    if (req._count.lines === 0) {
      throw new ServiceError("Cannot submit an indent with no line items", 400);
    }
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department", 400);
    const updated = await tx.materialRequisition.update({ where: { id: reqId }, data: { status: "SUBMITTED", submittedById: userId ?? null, submittedAt: new Date() } });
    await logAction(tx, {
      userId,
      companyId: reqCompanyId,
      action: "REQUISITION_SUBMIT",
      entityType: "MaterialRequisition",
      entityId: reqId,
      before: { status: req.status },
      after: { status: "SUBMITTED" },
    });
    return { updated, companyId: reqCompanyId };
  });

  // Logistics Decision Engine — evaluate routing on submit so the approver sees
  // the recommended procurement scope (COMPANY vs PROJECT). Runs after the status
  // transition commits; a routing failure must not block submission.
  try {
    await evaluateRequisitionRouting(reqId);
  } catch (err) {
    // Non-fatal: routing is a recommendation, not a gate. Log and continue.
    console.error(`[lci] evaluateRequisitionRouting failed for ${reqId}:`, err);
  }

  void emitNotificationEvent({
    eventType: NotificationEventType.REQUISITION_SUBMITTED,
    companyId,
    entityType: "MaterialRequisition",
    entityId: reqId,
    variables: { requisitionId: reqId, reqNumber: updated.reqNumber },
    excludeIds: [userId],
    timestamp: new Date(),
  });

  return updated;
}

/**
 * Withdraw an indent — the requester's own exit. DRAFT and SUBMITTED only:
 * an APPROVED indent may already have an auto-created QuotationRequest and
 * quotes arriving against it, so post-approval withdrawal goes through
 * procurement (they close the QR) rather than the requester.
 */
export async function cancelRequisition(reqId: string, userId?: string) {
  const { updated } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: reqId },
      include: {
        project: { select: { companyId: true } },
        department: { select: { companyId: true } },
      },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    if (!isRequisitionTransitionAllowed(req.status, "CANCELLED")) {
      throw new ServiceError(
        `Cannot withdraw an indent in status ${req.status} — only drafts and submitted indents can be withdrawn.`,
        409,
      );
    }
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department", 400);
    const updated = await tx.materialRequisition.update({ where: { id: reqId }, data: { status: "CANCELLED" } });
    await logAction(tx, {
      userId,
      companyId: reqCompanyId,
      action: "REQUISITION_CANCEL",
      entityType: "MaterialRequisition",
      entityId: reqId,
      before: { status: req.status },
      after: { status: "CANCELLED" },
    });
    return { updated };
  });
  return updated;
}

export async function approveRequisition(reqId: string, approvedById?: string, approvalNotes?: string, actorRole?: string) {
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: reqId },
      include: {
        project: { select: { companyId: true } },
        department: { select: { companyId: true } },
        _count: { select: { lines: true } },
      },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    if (req.status !== "SUBMITTED") throw new ServiceError(`Cannot approve indent in status ${req.status}`);
    // An indent with no material lines is meaningless to approve — mirrors
    // the submit-time guard for rows that predate it.
    if (req._count.lines === 0) {
      throw new ServiceError("Indent has no material lines — add lines before approving");
    }
    // Prevent self-approval — the requester or submitter cannot approve their
    // own requisition, unless they're a tier-1 role (OWNER/ADMIN) where no
    // higher approver exists.
    if (approvedById && !canWaiveSelfApproval(actorRole)) {
      if (req.requestedById === approvedById) {
        throw new ServiceError("You cannot approve your own indent. Ask another approver to review it.", 403);
      }
      if (req.submittedById && req.submittedById === approvedById) {
        throw new ServiceError("You cannot approve an indent you submitted. Ask another approver to review it.", 403);
      }
    }
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department", 400);
    const updated = await tx.materialRequisition.update({
      where: { id: reqId },
      data: {
        status: "APPROVED",
        approvedById,
        approvedAt: new Date(),
        approvalNotes,
      },
    });
    await logAction(tx, {
      userId: approvedById,
      companyId: reqCompanyId,
      action: "REQUISITION_APPROVE",
      entityType: "MaterialRequisition",
      entityId: reqId,
      before: { status: req.status },
      after: { status: "APPROVED", approvedAt: updated.approvedAt },
    });
    return { updated, companyId: reqCompanyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.REQUISITION_APPROVED,
    companyId,
    entityType: "MaterialRequisition",
    entityId: reqId,
    variables: { requisitionId: reqId, reqNumber: updated.reqNumber },
    extraRecipientIds: [updated.requestedById, updated.submittedById],
    excludeIds: [approvedById],
    timestamp: new Date(),
  });

  // ── Auto-create a quotation request from the approved requisition ──
  // This links the indent → quotation request → PO audit trail. The purchaser
  // still needs to fill in the destination location before the quotation
  // request becomes actionable, but the material lines are pre-filled.
  // We only auto-create if the requisition has a neededByDate (required by
  // the quotation request) and we can find a default project site location.
  if (approvedById) {
    try {
      const reqWithLines = await prisma.materialRequisition.findUnique({
        where: { id: reqId },
        include: {
          lines: true,
          project: { select: { id: true, name: true } },
        },
      });
      if (reqWithLines && reqWithLines.lines.length > 0 && reqWithLines.neededByDate) {
        // Resolve the submitter's UserCompany membership
        const submitterUserCompany = reqWithLines.requestedById
          ? await prisma.userCompany.findFirst({
              where: { userId: reqWithLines.requestedById, companyId },
              select: { id: true },
            })
          : null;

        // Use the approver as the submitter if the original requester has no UserCompany
        const approverUserCompany = await prisma.userCompany.findFirst({
          where: { userId: approvedById, companyId },
          select: { id: true },
        });

        const submitterId = reqWithLines.requestedById ?? approvedById;
        const submitterUCId = submitterUserCompany?.id ?? approverUserCompany?.id;

        // Find a default destination location: the project's site location
        let destLocationId: string | null = null;
        if (reqWithLines.projectId) {
          const projectLocation = await prisma.stockLocation.findFirst({
            where: { projectId: reqWithLines.projectId, type: "PROJECT_SITE", deletedAt: null },
            select: { id: true },
          });
          destLocationId = projectLocation?.id ?? null;
        }

        if (submitterId && submitterUCId && destLocationId) {
          await createQuotationRequest({
            companyId,
            projectId: reqWithLines.projectId,
            title: `Auto-generated from Indent ${reqWithLines.reqNumber}`,
            notes: `Auto-created when indent ${reqWithLines.reqNumber} was approved.`,
            minQuotesRequired: reqWithLines.minQuotesRequired,
            requisitionId: reqId,
            submittedById: submitterId,
            submittedByUserCompanyId: submitterUCId,
            requiredByDate: reqWithLines.neededByDate,
            destinationLocationId: destLocationId,
            lines: reqWithLines.lines.map((l) => ({
              materialId: l.materialId,
              qtyRequired: l.qtyRequested,
            })),
          });
        }
      }
    } catch (err) {
      // Auto-creation is best-effort — don't fail the approval if it breaks.
      console.error("[requisition] Auto-create quotation request failed:", err);
    }
  }

  return updated;
}

export async function rejectRequisition(reqId: string, rejectedById?: string, rejectReason?: string) {
  // A bare "Rejected" banner tells the requester nothing — the reason is how
  // they know what to fix. Same rule DPR rejection already enforces.
  if (!rejectReason?.trim()) {
    throw new ServiceError("A rejection reason is required — tell the requester what to fix.", 400);
  }
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: reqId },
      include: {
        project: { select: { companyId: true } },
        department: { select: { companyId: true } },
      },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    // APPROVED is not a dead end: the business may still decide not to buy
    // (price moved, material found on site, scope changed). An approved indent
    // has no PO yet — rejecting it simply withdraws it from the ready-to-order
    // queue, and the audit log keeps the APPROVED→REJECTED transition.
    if (req.status !== "SUBMITTED" && req.status !== "APPROVED") {
      throw new ServiceError(`Cannot reject indent in status ${req.status}`);
    }
    // Prevent self-rejection — the requester or submitter cannot reject their own requisition.
    if (rejectedById && req.requestedById === rejectedById) {
      throw new ServiceError("You cannot reject your own indent.", 403);
    }
    if (rejectedById && req.submittedById && req.submittedById === rejectedById) {
      throw new ServiceError("You cannot reject an indent you submitted.", 403);
    }
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department", 400);
    const updated = await tx.materialRequisition.update({
      where: { id: reqId },
      data: {
        status: "REJECTED",
        rejectedById,
        rejectedAt: new Date(),
        rejectReason,
      },
    });
    await logAction(tx, {
      userId: rejectedById,
      companyId: reqCompanyId,
      action: "REQUISITION_REJECT",
      entityType: "MaterialRequisition",
      entityId: reqId,
      before: { status: req.status },
      after: { status: "REJECTED", rejectReason },
    });
    return { updated, companyId: reqCompanyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.REQUISITION_REJECTED,
    companyId,
    entityType: "MaterialRequisition",
    entityId: reqId,
    variables: { requisitionId: reqId, reqNumber: updated.reqNumber, reason: rejectReason ?? "" },
    extraRecipientIds: [updated.requestedById, updated.submittedById],
    excludeIds: [rejectedById],
    timestamp: new Date(),
  });

  return updated;
}

interface ConvertRequisitionInput {
  requisitionId: string;
  supplierId: string;
  /** Procurement scope. If omitted, the Logistics Decision Engine's cached
   *  recommendation (MaterialRequisition.lciDecision.recommendedScope) is used,
   *  falling back to PROJECT. Pass explicitly to override the engine. */
  procurementScope?: "COMPANY" | "PROJECT";
  destinationLocationId: string;
  lineCosts: Record<string, Decimal | number | string>; // materialId → unitCost
  expectedDate?: Date;
  notes?: string;
  /** Distance vendor→site (km). If provided, re-evaluates routing with this input
   *  before deciding scope (refines S_lead/D once a supplier is known). */
  distanceKm?: Decimal | number | string;
  userId?: string;
  /** When autoOrder is requested, the PO is created as APPROVED and immediately
   *  marked ORDERED, skipping the two manual steps (approve + mark as ordered).
   *  The approverId must be a different user from userId to prevent self-approval.
   *  If approverId is omitted, the guard in createPurchaseOrderTx will block
   *  self-approval and the PO will be created as DRAFT instead. Default: false. */
  autoOrder?: boolean;
  /** Explicit approver ID for auto-ordered POs. Must differ from userId. */
  approverId?: string;
  approverRole?: string;
}

export async function convertRequisitionToPo(input: ConvertRequisitionInput) {
  // Resolve procurement scope BEFORE opening the convert transaction — the
  // Logistics Decision Engine uses the global prisma client, not the tx.
  // Explicit override → re-evaluate now that supplier is known → cached LCI → PROJECT.
  let procurementScope: "COMPANY" | "PROJECT";
  if (input.procurementScope) {
    procurementScope = input.procurementScope;
  } else {
    let resolved: "COMPANY" | "PROJECT" | null = null;
    try {
      const decision = await evaluateRequisitionRouting(input.requisitionId, {
        supplierId: input.supplierId,
        distanceKm: input.distanceKm,
      });
      resolved = decision.recommendedScope;
    } catch (err) {
      console.error(`[lci] re-evaluate failed for ${input.requisitionId}:`, err);
      resolved = await getCachedRoutingScope(input.requisitionId).catch(() => null);
    }
    procurementScope = resolved ?? "PROJECT";
  }

  // Fetch the winning quote first — a SELECTED quote is itself the buy
  // decision, so its presence satisfies the quote gate (the losers are already
  // REJECTED at that point and would otherwise wrongly count against it).
  const winningQuote = await prisma.vendorQuote.findFirst({
    where: { requisitionId: input.requisitionId, status: "SELECTED" },
    include: { lines: true, supplier: { select: { id: true, name: true } } },
  });

  // A winning quote IS the buy decision — converting with a different
  // supplier would mint a PO priced at one vendor's terms but billed to
  // another. Refuse rather than silently mix the two.
  if (winningQuote && winningQuote.supplierId && input.supplierId !== winningQuote.supplierId) {
    throw new ServiceError(
      `The selected quote is from ${winningQuote.supplier?.name ?? "another supplier"} — convert the indent with that supplier, or re-open the comparison.`,
      400,
    );
  }

  // ── Comparative Quote Engine gate ──
  // Enforce the min-quotes requirement before allowing conversion. The gate
  // is satisfied if there are ≥ minQuotesRequired non-rejected quotes OR the
  // requirement has been waived by an approver OR a winning quote is selected.
  const quoteSummary = await prisma.vendorQuote.findMany({
    where: {
      status: { not: "REJECTED" },
      OR: [
        { requisitionId: input.requisitionId },
        { quotationRequest: { requisitionId: input.requisitionId } },
      ],
    },
    select: { supplierId: true },
  });
  const totalQuoteCount = new Set(quoteSummary.map(q => q.supplierId)).size;
  const reqForGate = await prisma.materialRequisition.findUnique({
    where: { id: input.requisitionId },
    select: { minQuotesRequired: true, quotesWaived: true },
  });
  if (
    reqForGate &&
    !winningQuote &&
    !isQuoteGateSatisfied(totalQuoteCount, reqForGate.minQuotesRequired, reqForGate.quotesWaived)
  ) {
    throw new ServiceError(
      `Quote gate not satisfied: ${totalQuoteCount}/${reqForGate.minQuotesRequired} quotes uploaded. ` +
      `Upload more quotes or waive the requirement (requires approver).`,
    );
  }

  const { po, companyId, reqNumber, requestedById, submittedById } = await withSerializableTransaction(async (tx) => {
    const req = await tx.materialRequisition.findUnique({
      where: { id: input.requisitionId },
      include: { lines: true, project: true, department: { select: { companyId: true } } },
    });
    if (!req) throw new ServiceError("Indent not found", 404);
    if (req.status !== "APPROVED") {
      throw new ServiceError(`Cannot convert indent in status ${req.status}. Must be APPROVED.`);
    }
    if (req.convertedPoId) {
      throw new ServiceError("Indent has already been converted to a PO.");
    }
    // Third fulfilment path: a live direct purchase linked to this indent
    // means the material was already bought off-market — a PO on top would
    // double-procure the same demand.
    const fulfilment = await tx.directPurchase.findFirst({
      where: { requisitionId: input.requisitionId, status: { not: "CANCELLED" } },
      select: { billNumber: true },
    });
    if (fulfilment) {
      throw new ServiceError(
        `This indent is already fulfilled by purchase bill ${fulfilment.billNumber} — cancel that bill first if it was a mistake.`,
        409,
      );
    }
    // Resolve companyId from project or department (one must exist)
    const reqCompanyId = req.project?.companyId ?? req.department?.companyId;
    if (!reqCompanyId) throw new ServiceError("Indent has no project or department — cannot determine company", 400);

    // A line can outlive its material — soft-deleted between approval and
    // conversion. Don't mint a PO line pointing at a dead catalogue row;
    // name the recovery instead.
    const lineMaterialIds = req.lines.map((l) => l.materialId);
    const liveMaterials = await tx.material.findMany({
      where: { id: { in: lineMaterialIds }, companyId: reqCompanyId, deletedAt: null },
      select: { id: true },
    });
    const liveIds = new Set(liveMaterials.map((m) => m.id));
    const deadLines = req.lines.filter((l) => !liveIds.has(l.materialId));
    if (deadLines.length > 0) {
      throw new ServiceError(
        `${deadLines.length} line${deadLines.length > 1 ? "s" : ""} reference${deadLines.length > 1 ? "" : "s"} a material deleted from the catalogue — restore the material or reject this indent and re-raise it.`,
        409,
      );
    }

    // Build PO lines from requisition lines. If a winning quote exists, auto-fill
    // costs + all landed-cost components from it (overriding manual lineCosts).
    // Otherwise use manual lineCosts.
    const winningLineMap = new Map(
      winningQuote ? winningQuote.lines.map((l) => [l.materialId, l]) : [],
    );
    const poLines = req.lines.map((line) => {
      const wline = winningLineMap.get(line.materialId);
      if (wline) {
        return {
          materialId: line.materialId,
          qtyOrdered: new Decimal(line.qtyRequested),
          unitCost: new Decimal(wline.unitPrice),
          gstRate: wline.gstRate,
          freightPerUnit: wline.freightPerUnit,
          loadingPerUnit: wline.loadingPerUnit,
          packingPerUnit: wline.packingPerUnit,
          insurancePerUnit: wline.insurancePerUnit,
          discountPerUnit: wline.discountPerUnit,
        };
      }
      const cost = new Decimal(input.lineCosts[line.materialId] ?? 0);
      if (cost.lte(0)) {
        throw new ServiceError(
          `Unit cost required for material ${line.materialId} — a ₹0 PO line is not valid`,
          400,
        );
      }
      return {
        materialId: line.materialId,
        qtyOrdered: new Decimal(line.qtyRequested),
        unitCost: cost,
      };
    });

    // Create the PO inside the SAME transaction — if this fails, the
    // requisition status update rolls back too (no stuck CONVERTED state).
    // Carry over only charges not already represented by per-line components.
    const poCharges = winningQuote ? [
      ...(winningQuote.handlingTotal && winningQuote.handlingTotal.gt(0)
        ? [{ heading: "Handling Charges", amount: winningQuote.handlingTotal }]
        : []),
      ...(winningQuote.buyerTransportTotal && winningQuote.buyerTransportTotal.gt(0)
        ? [{ heading: "Transport — own arrangement (ex-works pickup)", amount: winningQuote.buyerTransportTotal }]
        : []),
    ] : undefined;
    const po = await createPurchaseOrderTx(tx, {
      supplierId: input.supplierId,
      procurementScope,
      companyId: reqCompanyId,
      projectId: procurementScope === "PROJECT" ? req.projectId ?? undefined : undefined,
      destinationLocationId: input.destinationLocationId,
      expectedDate: input.expectedDate,
      notes: input.notes,
      createdById: winningQuote?.submittedById ?? input.userId,
      lines: poLines,
      charges: poCharges,
      // When autoOrder is requested, start with a DRAFT so the normal
      // approval service can enforce authority after the transaction commits.
      // The approver is the user converting the requisition — this is safe
      // ONLY when their authority passes the normal PO approval checks.
      // The purchaser remains the creator, including for an auto-created PO.
      // The guard in approvePurchaseOrder prevents staff self-approval,
      // and value-based routing keeps higher-value orders awaiting the
      // required approver instead of silently authorizing them here.
      initialStatus: "DRAFT",
    });

    // Link the PO to the winning quote (if any) + mark requisition CONVERTED
    await tx.materialRequisition.update({
      where: { id: input.requisitionId },
      data: {
        status: "CONVERTED",
        convertedPoId: po.id,
        ...(winningQuote ? { } : {}),
      },
    });
    if (winningQuote) {
      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { selectedQuoteId: winningQuote.id },
      });
    }

    await logAction(tx, {
      userId: input.userId,
      companyId: reqCompanyId,
      action: "REQUISITION_CONVERT",
      entityType: "MaterialRequisition",
      entityId: input.requisitionId,
      before: { status: "APPROVED" },
      after: { status: "CONVERTED", purchaseOrderId: po.id, winningQuoteId: winningQuote?.id ?? null },
    });

    return { po, companyId: reqCompanyId, reqNumber: req.reqNumber, requestedById: req.requestedById, submittedById: req.submittedById };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.REQUISITION_CONVERTED_TO_PO,
    companyId,
    entityType: "MaterialRequisition",
    entityId: input.requisitionId,
    variables: { requisitionId: input.requisitionId, reqNumber, poId: po.id, poNumber: po.poNumber ?? po.id },
    extraRecipientIds: [requestedById, submittedById],
    excludeIds: [input.userId],
    timestamp: new Date(),
  });

  // Auto-order the PO if requested — the requisition was already approved and
  // the winning quote was already selected, so the two extra manual steps
  // (approve PO + mark as ordered) are redundant. This removes 2 clicks.
  if (input.autoOrder && input.approverId && input.approverRole) {
    try {
      return await approvePurchaseOrder(po.id, input.approverRole, input.approverId, undefined, true);
    } catch (err) {
      // If auto-approval fails, return the DRAFT PO — an eligible approver must review.
      if (err instanceof ServiceError) console.warn("[requisition] Converted PO awaits approval:", err.message);
      else console.error("[requisition] Auto-order after convert failed:", err);
    }
  }

  return po;
}
