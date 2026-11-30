import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import {
  approvePurchaseOrder,
  rejectPurchaseOrder,
  resubmitPurchaseOrder,
  cancelPurchaseOrder,
  shortClosePurchaseOrder,
  orderPurchaseOrder,
  updatePurchaseOrderEta,
  addLineToPurchaseOrder,
  canSelfApprovePurchaseOrder,
  ServiceError,
} from "@nirman/services";
import { PERM } from "@/lib/roles";
import { apiHandler, getCompany, getCompanyGroupIds, json, requireUser, toNum, scopeWhere, getActingRole, getActingRoleForProject, getPoApprovalRole, getPermissionsForProject, assertScopeAllows, ForbiddenError, requireEffectivePermission} from "@/lib/server";
import { z } from "zod";

const patchSchema = z.object({
  action: z.enum(["approve", "reject", "resubmit", "order", "cancel", "shortClose", "addLine", "updateEta"]),
  approvalNotes: z.string().optional().nullable(),
  rejectionReason: z.string().optional().nullable(),
  reason: z.string().optional().nullable(),
  autoOrder: z.boolean().optional(),
  // Semantic checks below own these fields (Decimal-safe strings, date parsing).
  expectedDate: z.union([z.string(), z.number(), z.null()]).optional(),
  materialId: z.string().min(1).optional(),
  qtyOrdered: z.union([z.number(), z.string()]).optional(),
  unitCost: z.union([z.number(), z.string()]).optional(),
});
export const GET = apiHandler(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireEffectivePermission(PERM.PROCUREMENT_VIEW);
  const company = await getCompany();
  const { id } = await params;
  const groupCompanyIds = await getCompanyGroupIds(company);
  const po = await prisma.purchaseOrder.findFirst({
    where: { id, companyId: { in: groupCompanyIds }, ...await scopeWhere("PurchaseOrder") },
    include: {
      supplier: true,
      project: { select: { id: true, name: true } },
      destinationLocation: { select: { id: true, name: true, type: true, companyId: true, company: { select: { id: true, name: true } } } },
      approvedBy: { select: { id: true, name: true } },
      rejectedBy: { select: { id: true, name: true } },
      lines: {
        include: {
          material: { select: { id: true, code: true, name: true, unit: true, baseUnit: true, secondaryUnit: true, uomConversionFactor: true, isLotTracked: true } },
        },
        orderBy: { material: { name: "asc" } },
      },
      goodsReceipts: {
        include: { lines: { select: { materialId: true, qtyReceived: true, unitCost: true } } },
        orderBy: { receiptDate: "desc" },
      },
      charges: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!po) return json({ error: "Purchase order not found" }, { status: 404 });

  // Fetch the source requisition (if this PO was converted from one)
  const sourceRequisition = await prisma.materialRequisition.findFirst({
    where: { convertedPoId: po.id, ...await scopeWhere("MaterialRequisition") },
    select: { id: true, reqNumber: true },
  });

  const lines = po.lines.map((l) => ({
    id: l.id,
    materialId: l.materialId,
    materialCode: l.material.code,
    materialName: l.material.name,
    unit: l.material.unit,
    baseUnit: l.material.baseUnit ?? l.material.unit,
    secondaryUnit: l.material.secondaryUnit,
    uomConversionFactor: l.material.uomConversionFactor ? toNum(l.material.uomConversionFactor) : null,
    isLotTracked: l.material.isLotTracked,
    qtyOrdered: toNum(l.qtyOrdered),
    qtyReceived: toNum(l.qtyReceived),
    unitCost: toNum(l.unitCost),
    gstRate: toNum(l.gstRate),
    lineTotal: toNum(l.lineTotal),
    remaining: toNum(l.qtyOrdered) - toNum(l.qtyReceived),
  }));

  const receipts = po.goodsReceipts.map((gr) => ({
    id: gr.id,
    receiptDate: gr.receiptDate.toISOString(),
    inspectionStatus: gr.inspectionStatus,
    inspectionNotes: gr.inspectionNotes,
    notes: gr.notes,
    lineCount: gr.lines.length,
    deliveryMode: gr.deliveryMode,
    vehicleNumber: gr.vehicleNumber,
    driverName: gr.driverName,
    transporterName: gr.transporterName,
    challanNumber: gr.challanNumber,
    invoiceNumber: gr.invoiceNumber,
    ewayBillNumber: gr.ewayBillNumber,
    lrNumber: gr.lrNumber,
    packageCount: gr.packageCount,
    receivingPhotoUrl: gr.receivingPhotoUrl,
  }));

  return json({
    id: po.id,
    poNumber: po.poNumber,
    supplierId: po.supplierId,
    supplier: {
      id: po.supplier.id,
      name: po.supplier.name,
      gstin: po.supplier.gstin,
      phone: po.supplier.phone,
      email: po.supplier.email,
      address: po.supplier.address,
    },
    procurementScope: po.procurementScope,
    projectId: po.projectId,
    projectName: po.project?.name ?? null,
    destinationLocationId: po.destinationLocationId,
    destinationLocation: po.destinationLocation
      ? { id: po.destinationLocation.id, name: po.destinationLocation.name, type: po.destinationLocation.type }
      : null,
    status: po.status,
    approvedById: po.approvedById ?? null,
    approvedByName: po.approvedBy?.name ?? null,
    approvedAt: po.approvedAt?.toISOString() ?? null,
    approvalNotes: po.approvalNotes ?? null,
    rejectedAt: po.rejectedAt?.toISOString() ?? null,
    rejectedByName: po.rejectedBy?.name ?? null,
    rejectionReason: po.rejectionReason ?? null,
    orderDate: po.orderDate?.toISOString() ?? null,
    expectedDate: po.expectedDate?.toISOString() ?? null,
    subtotal: toNum(po.subtotal),
    gstTotal: toNum(po.gstTotal),
    freightTotal: toNum(po.freightTotal),
    loadingTotal: toNum(po.loadingTotal),
    packingTotal: toNum(po.packingTotal),
    insuranceTotal: toNum(po.insuranceTotal),
    discountTotal: toNum(po.discountTotal),
    miscChargesTotal: toNum(po.miscChargesTotal),
    total: toNum(po.total),
    notes: po.notes,
    charges: po.charges.map((c) => ({
      id: c.id,
      heading: c.heading,
      amount: toNum(c.amount),
      notes: c.notes,
    })),
    createdAt: po.createdAt.toISOString(),
    sourceRequisition: sourceRequisition
      ? { id: sourceRequisition.id, reqNumber: sourceRequisition.reqNumber }
      : null,
    lines,
    receipts,
  });
});

export const PATCH = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireUser();
  const { id } = await params;
  const company = await getCompany();
  const groupCompanyIds = await getCompanyGroupIds(company);
  const existing = await prisma.purchaseOrder.findFirst({ where: { id, companyId: { in: groupCompanyIds }, ...await scopeWhere("PurchaseOrder") }, select: { id: true, projectId: true } });
  if (!existing) return json({ error: "Purchase order not found" }, { status: 404 });
  const parsed = patchSchema.safeParse(await req.json());
  if (!parsed.success) {
    return json({ error: "Invalid action or field type. Use approve, reject, resubmit, order, cancel, shortClose, addLine, or updateEta." }, { status: 400 });
  }
  const body = parsed.data;
  const action = body.action;
  if (action === "updateEta") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    try {
      await assertScopeAllows({ projectId: existing.projectId ?? null });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Scope violation" }, { status: 403 });
    }
    const raw = body?.expectedDate;
    const expectedDate = raw == null ? null : new Date(String(raw));
    if (expectedDate !== null && Number.isNaN(expectedDate.getTime())) {
      return json({ error: "expectedDate must be an ISO date string or null" }, { status: 400 });
    }
    try {
      const updated = await updatePurchaseOrderEta(id, expectedDate, user.id);
      revalidatePath("/");
      revalidatePath("/procurement");
      revalidatePath(`/procurement/${id}`);
      revalidatePath(`/m/procurement/${id}`);
      return json({ ok: true, expectedDate: updated.expectedDate?.toISOString() ?? null });
    } catch (err) {
      if (err instanceof ServiceError) return json({ error: err.message }, { status: err.status });
      throw err;
    }
  }
  if (action === "approve") {
    const user = await requireUser();
    // Prevent self-approval — the creator cannot approve their own PO.
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId: { in: groupCompanyIds } },
      select: { createdById: true, projectId: true },
    });
    if (!po) return json({ error: "Purchase order not found" }, { status: 404 });
    // A project/department-scoped approver may only approve within scope —
    // approving an out-of-scope PO is the classic spend-control bypass.
    try {
      await assertScopeAllows({ projectId: po.projectId ?? null });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Scope violation" }, { status: 403 });
    }
    // Acting role within this project — a scoped assignment (e.g. SITE_ENGINEER
    // wearing PROJECT_MANAGER on this site) lifts authority for this project only.
    const actingRole = (await getActingRoleForProject(po.projectId)) ?? (await getActingRole());
    // Either the global perm or the scoped role's grant counts — the scope
    // check above already bounds which projects the lift applies to.
    const perms = await getPermissionsForProject(po.projectId);
    if (!perms.includes(PERM.PO_APPROVE)) {
      throw new ForbiddenError("You need purchase-order approval rights on this project");
    }
    // Prevent self-approval — the creator cannot approve their own PO, unless
    // they're a tier-1 role (OWNER/ADMIN) where no higher approver exists.
    if (po?.createdById === user.id && !canSelfApprovePurchaseOrder(actingRole)) {
      return json({ error: "You cannot approve your own purchase order. Ask another approver to review it." }, { status: 403 });
    }
    await approvePurchaseOrder(id, await getPoApprovalRole(po.projectId), user.id, body.approvalNotes ?? undefined, body.autoOrder ?? true);
  } else if (action === "reject") {
    const user = await requireUser();
    // Prevent self-rejection — the creator cannot reject their own PO.
    const po = await prisma.purchaseOrder.findFirst({
      where: { id, companyId: { in: groupCompanyIds } },
      select: { createdById: true, projectId: true },
    });
    if (!po) return json({ error: "Purchase order not found" }, { status: 404 });
    try {
      await assertScopeAllows({ projectId: po.projectId ?? null });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Scope violation" }, { status: 403 });
    }
    const rejectPerms = await getPermissionsForProject(po.projectId);
    if (!rejectPerms.includes(PERM.PO_APPROVE)) {
      throw new ForbiddenError("You need purchase-order approval rights on this project");
    }
    const actingRole = (await getActingRoleForProject(po.projectId)) ?? (await getActingRole());
    if (po?.createdById === user.id && !canSelfApprovePurchaseOrder(actingRole)) {
      return json({ error: "You cannot reject your own purchase order. Ask another approver to review it." }, { status: 403 });
    }
    try {
      await rejectPurchaseOrder(id, await getPoApprovalRole(po.projectId), user.id, body.rejectionReason ?? undefined);
    } catch (err) {
      if (err instanceof ServiceError) return json({ error: err.message }, { status: err.status });
      throw err;
    }
  } else if (action === "resubmit") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    try {
      await resubmitPurchaseOrder(id, user.id);
    } catch (err) {
      if (err instanceof ServiceError) return json({ error: err.message }, { status: err.status });
      throw err;
    }
  } else if (action === "order") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    await orderPurchaseOrder(id, user.id);
  } else if (action === "addLine") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    const { materialId, qtyOrdered, unitCost } = body;
    if (!materialId || !qtyOrdered || !unitCost) {
      return json({ error: "materialId, qtyOrdered, and unitCost are required" }, { status: 400 });
    }
    // Pass as string to preserve Decimal precision — the service layer
    // converts with new Decimal(). Avoid Number() which loses precision
    // for values > 2^53.
    const qtyStr = String(qtyOrdered);
    const costStr = String(unitCost);
    const qtyNum = Number(qtyStr);
    const costNum = Number(costStr);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      return json({ error: "qtyOrdered must be a positive number" }, { status: 400 });
    }
    if (!Number.isFinite(costNum) || costNum < 0) {
      return json({ error: "unitCost must be a non-negative number" }, { status: 400 });
    }
    try {
      const line = await addLineToPurchaseOrder({
        poId: id,
        materialId,
        qtyOrdered: qtyStr,
        unitCost: costStr,
        userId: user.id,
      });
      revalidatePath(`/m/procurement/${id}`);
      return json({ ok: true, lineId: line.id }, { status: 201 });
    } catch (err) {
      // Re-throw ServiceError as-is (apiHandler maps it to the correct HTTP
      // status); wrap any other failure so FK/constraint errors surface as a
      // 400 instead of an opaque 500.
      if (err instanceof ServiceError) throw err;
      throw new ServiceError(
        err instanceof Error ? err.message : "Failed to add line to purchase order",
        400,
      );
    }
  } else if (action === "cancel") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    await cancelPurchaseOrder(id, user.id);
  } else if (action === "shortClose") {
    const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
    try {
      const result = await shortClosePurchaseOrder({
        poId: id,
        companyId: company.id,
        userId: user.id,
        reason: body.reason ?? undefined,
      });
      revalidatePath(`/procurement/${id}`);
      revalidatePath(`/m/procurement/${id}`);
      return json({ ok: true, status: result.status, shortfall: result.shortfall });
    } catch (err) {
      if (err instanceof ServiceError) return json({ error: err.message }, { status: err.status });
      throw err;
    }
  } else {
    return json({ error: "Unknown action. Use: approve | reject | resubmit | order | addLine | cancel | shortClose" }, { status: 400 });
  }
  revalidatePath("/procurement");
  revalidatePath("/m/procurement");
  return json({ ok: true });
});
