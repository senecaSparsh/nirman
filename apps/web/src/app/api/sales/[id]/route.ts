import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import { cancelSale, completeSale, markRegistryDone, recordDeposit, recordPayment, refundCompletedSale, sendNotification, updateSale, computeLateInterest } from "@nirman/services";
import { apiHandler, getCompany, json, toNum, paymentSchema, depositSchema, completeSaleSchema, requireEffectivePermission, scopeWhere } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { formatCurrency } from "@/lib/utils";
import { sumAcceptedSalePrincipalPayments } from "@nirman/services/sale-policy";

/**
 * GET /api/sales/[id] — sale detail with payments, land parcel, built unit.
 */
export const GET = apiHandler(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireEffectivePermission(PERM.SALES_VIEW);
  const company = await getCompany();
  const { id } = await params;
  const s = await prisma.assetSale.findFirst({
    where: { id, companyId: company.id, ...await scopeWhere("AssetSale", {}) },
    include: {
      customer: { select: { id: true, name: true, phone: true } },
      project: { select: { id: true, name: true } },
      payments: { orderBy: { paymentDate: "asc" } },
      expenses: { orderBy: { sortOrder: "asc" } },
      terms: { orderBy: { sortOrder: "asc" } },
      broker: { select: { id: true, name: true, phone: true, agency: true } },
      paymentSchedule: { include: { items: { orderBy: { installmentNo: "asc" } } } },
    },
  });
  if (!s) return json({ error: "Sale not found" }, { status: 404 });

  const [parcel, unit] = await Promise.all([
    s.landParcelId
      ? prisma.landParcel.findFirst({ where: { id: s.landParcelId, deletedAt: null }, select: { id: true, number: true, area: true, areaUnit: true } })
      : null,
    s.builtUnitId
      ? prisma.builtUnit.findFirst({ where: { id: s.builtUnitId, deletedAt: null }, select: { id: true, unitNumber: true, unitType: true, area: true, areaUnit: true } })
      : null,
  ]);

  const totalPaid = s.payments.reduce((sum, p) => sum + (p.status === "VOID" || p.chequeStatus === "PENDING" || p.chequeStatus === "BOUNCED" ? 0 : toNum(p.amount) - toNum(p.interestAmount)), 0);
  const totalRecorded = Math.max(
    toNum(s.depositAmount ?? 0),
    sumAcceptedSalePrincipalPayments(s.payments).toNumber(),
  );
  return json({
    id: s.id,
    saleNumber: s.saleNumber,
    assetType: s.assetType,
    landParcelId: s.landParcelId,
    landParcelNumber: parcel?.number ?? null,
    builtUnitId: s.builtUnitId,
    builtUnitNumber: unit?.unitNumber ?? null,
    builtUnitType: unit?.unitType ?? null,
    assetArea: parcel ? toNum(parcel.area) : unit ? toNum(unit.area) : null,
    assetAreaUnit: parcel?.areaUnit ?? unit?.areaUnit ?? null,
    customerId: s.customerId,
    customerName: s.customer.name,
    customerPhone: s.customer.phone,
    projectId: s.projectId,
    projectName: s.project?.name ?? null,
    salePrice: toNum(s.salePrice),
    gstRate: toNum(s.gstRate),
    gstAmount: toNum(s.gstAmount),
    costBasis: toNum(s.costBasis),
    profit: toNum(s.profit),
    saleDate: s.saleDate.toISOString(),
    status: s.status,
    saleStage: s.saleStage,
    depositAmount: s.depositAmount ? toNum(s.depositAmount) : null,
    depositDate: s.depositDate ? s.depositDate.toISOString() : null,
    finalSaleDate: s.finalSaleDate ? s.finalSaleDate.toISOString() : null,
    paymentStatus: s.paymentStatus,
    paymentMode: s.paymentMode,
    notes: s.notes,
    // Sale deed / registry tracking
    saleDeedNo: s.saleDeedNo,
    expectedRegistryDate: s.expectedRegistryDate ? s.expectedRegistryDate.toISOString() : null,
    // ATS (Agreement to Sell) — merged with registry
    atsNo: s.atsNo,
    atsDate: s.atsDate ? s.atsDate.toISOString() : null,
    atsBuyerAcceptedAt: s.atsBuyerAcceptedAt ? s.atsBuyerAcceptedAt.toISOString() : null,
    atsSignerName: s.atsSignerName,
    allowRegistryBeforeFullPayment: s.allowRegistryBeforeFullPayment,
    // Document uploads
    atsDocumentUrl: s.atsDocumentUrl,
    atsDocumentName: s.atsDocumentName,
    bbaDocumentUrl: s.bbaDocumentUrl,
    bbaDocumentName: s.bbaDocumentName,
    registryDocumentUrl: s.registryDocumentUrl,
    registryDocumentName: s.registryDocumentName,
    allotmentDocumentUrl: s.allotmentDocumentUrl,
    allotmentDocumentName: s.allotmentDocumentName,
    // Draft / LOI
    draftDocumentUrl: s.draftDocumentUrl,
    draftDocumentName: s.draftDocumentName,
    draftNotes: s.draftNotes,
    draftDate: s.draftDate ? s.draftDate.toISOString() : null,
    // Sale compliance documents
    allotmentLetterNo: s.allotmentLetterNo,
    allotmentDate: s.allotmentDate ? s.allotmentDate.toISOString() : null,
    bbaNo: s.bbaNo,
    bbaDate: s.bbaDate ? s.bbaDate.toISOString() : null,
    // TDS tracking
    tdsAmount: s.tdsAmount ? toNum(s.tdsAmount) : null,
    tdsCertificateNo: s.tdsCertificateNo,
    // Home loan tracking
    homeLoanBank: s.homeLoanBank,
    homeLoanAmount: s.homeLoanAmount ? toNum(s.homeLoanAmount) : null,
    homeLoanSanctionNo: s.homeLoanSanctionNo,
    homeLoanSanctionDate: s.homeLoanSanctionDate ? s.homeLoanSanctionDate.toISOString() : null,
    // Deal terms
    dealMaturityMonths: s.dealMaturityMonths,
    dealMaturityDate: s.dealMaturityDate ? s.dealMaturityDate.toISOString() : null,
    paymentCycle: s.paymentCycle,
    // Broker / deal source
    dealSource: s.dealSource,
    brokerId: s.brokerId,
    brokerName: s.brokerName,
    brokerPhone: s.brokerPhone,
    brokerAgency: s.broker?.agency ?? null,
    commissionAmount: s.commissionAmount ? toNum(s.commissionAmount) : null,
    commissionIsPartOfDeal: s.commissionIsPartOfDeal,
    commissionPaid: s.commissionPaid,
    commissionPaidDate: s.commissionPaidDate ? s.commissionPaidDate.toISOString() : null,
    // Sale expenses
    expenses: s.expenses.map((e) => ({
      id: e.id,
      head: e.head,
      label: e.label,
      amount: toNum(e.amount),
      borneBy: e.borneBy,
      isIncluded: e.isIncluded,
    })),
    // Sale terms
    terms: s.terms.map((t) => ({
      id: t.id,
      description: t.description,
      extraAmount: t.extraAmount ? toNum(t.extraAmount) : null,
      isIncluded: t.isIncluded,
    })),
    // Payment schedule
    paymentSchedule: s.paymentSchedule
      ? {
          type: s.paymentSchedule.type,
          totalAmount: toNum(s.paymentSchedule.totalAmount),
          items: s.paymentSchedule.items.map((item) => ({
            id: item.id,
            installmentNo: item.installmentNo,
            description: item.description,
            percentage: toNum(item.percentage),
            amount: toNum(item.amount),
            dueDate: item.dueDate ? item.dueDate.toISOString() : null,
            status: item.status,
            paidAmount: toNum(item.paidAmount),
            accruedInterest: Number(computeLateInterest({ totalAmount: item.totalAmount, paidAmount: item.paidAmount, dueDate: item.dueDate })?.interest ?? 0),
            wbsNodeId: item.wbsNodeId,
          })),
        }
      : null,
    totalPaid,
    totalRecorded,
    // TDS withheld by the buyer (194-IA) is discharged to the ITD on the
    // seller's behalf — it is not a customer receivable.
    balanceDue: toNum(s.salePrice) + toNum(s.gstAmount) - totalPaid - toNum(s.tdsAmount),
    paymentCount: s.payments.length,
    payments: s.payments.map((p) => ({
      id: p.id,
      amount: toNum(p.amount),
      paymentDate: p.paymentDate.toISOString(),
      mode: p.mode,
      reference: p.reference,
      status: p.status,
      // Cheque details
      chequeNo: p.chequeNo,
      chequeDate: p.chequeDate ? p.chequeDate.toISOString() : null,
      chequeBank: p.chequeBank,
      chequePhotoUrl: p.chequePhotoUrl,
      chequeStatus: p.chequeStatus,
      chequeClearDate: p.chequeClearDate ? p.chequeClearDate.toISOString() : null,
      chequeBounceReason: p.chequeBounceReason,
    })),
    // e-Invoicing (IRN + QR)
    irn: s.irn,
    irnAckNo: s.irnAckNo,
    irnAckDate: s.irnAckDate ? s.irnAckDate.toISOString() : null,
    irnQrCode: s.irnQrCode,
    irnStatus: s.irnStatus,
    irnError: s.irnError,
    irnGeneratedAt: s.irnGeneratedAt ? s.irnGeneratedAt.toISOString() : null,
    irnCancelledAt: s.irnCancelledAt ? s.irnCancelledAt.toISOString() : null,
  });
});

/**
 * PATCH /api/sales/[id] — cancel a sale.
 *   body: { action: "cancel" }
 */
export const PATCH = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireEffectivePermission(PERM.SALES_MANAGE);
  const { id } = await params;
  const company = await getCompany();
  const existing = await prisma.assetSale.findFirst({ where: { id, companyId: company.id, ...await scopeWhere("AssetSale", {}) }, select: { id: true } });
  if (!existing) return json({ error: "Sale not found" }, { status: 404 });
  const body = await req.json();
  const action = body?.action as string;

  if (action === "cancel") {
    try {
      await cancelSale(id, user.id);
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      revalidatePath("/finance");
      revalidatePath("/gl");
      return json({ ok: true });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Cancel failed") }, { status: 400 });
    }
  }

  if (action === "refund") {
    try {
      await refundCompletedSale(id, user.id);
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      revalidatePath("/finance");
      revalidatePath("/gl");
      return json({ ok: true });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Refund failed") }, { status: 400 });
    }
  }

  if (action === "update") {
    try {
      const { action: _action, ...fields } = body;
      await updateSale({ saleId: id, userId: user.id, ...fields });
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      return json({ ok: true });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Update failed") }, { status: 400 });
    }
  }

  return json({ error: "Invalid action. Use cancel or update." }, { status: 400 });
});

/**
 * POST /api/sales/[id] — action dispatcher for sale lifecycle.
 *   body: { action: "deposit" | "complete" | "payment", ...payload }
 */
export const POST = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireEffectivePermission(PERM.SALES_MANAGE);
  const company = await getCompany();
  const { id } = await params;
  const saleExists = await prisma.assetSale.findFirst({ where: { id, companyId: company.id, ...await scopeWhere("AssetSale", {}) }, select: { id: true } });
  if (!saleExists) return json({ error: "Sale not found" }, { status: 404 });
  const body = await req.json();
  const action = body?.action as string;

  // ── Resend WhatsApp payment confirmation ──
  if (action === "resendConfirmation") {
    const paymentId = body.paymentId as string;
    if (!paymentId) return json({ error: "paymentId is required" }, { status: 400 });
    try {
      const payment = await prisma.assetSalePayment.findFirst({
        where: { id: paymentId, assetSale: { companyId: company.id, id } },
        include: { assetSale: { include: { customer: { select: { name: true, phone: true } } } } },
      });
      if (!payment) return json({ error: "Payment not found" }, { status: 404 });
      if (!payment.assetSale.customer?.phone) {
        return json({ error: "Customer has no phone number on file" }, { status: 400 });
      }
      const message =
        `✅ *Payment Confirmation*\n\n` +
        `Dear ${payment.assetSale.customer.name},\n\n` +
        `We have received your payment of *${formatCurrency(Number(payment.amount))}* on ${payment.paymentDate.toISOString().slice(0, 10)}.\n` +
        (payment.reference ? `Reference: ${payment.reference}\n` : "") +
        `\nThank you for your business!`;
      await sendNotification({
        companyId: payment.assetSale.companyId,
        eventType: "PAYMENT_RECEIVED",
        channel: "WHATSAPP",
        recipient: payment.assetSale.customer.phone,
        recipientName: payment.assetSale.customer.name,
        message,
        metadata: { saleId: payment.assetSaleId, paymentId, amount: Number(payment.amount) },
      });
      return json({ ok: true });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Failed to send confirmation") }, { status: 400 });
    }
  }

  // ── Record a deposit (liability, no revenue recognition) ──
  if (action === "deposit") {
    const parsed = depositSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    try {
      const result = await recordDeposit({
        saleId: id,
        depositAmount: parsed.data.depositAmount,
        paymentMode: parsed.data.paymentMode,
        reference: parsed.data.reference ?? undefined,
        paymentDate: parsed.data.paymentDate ? new Date(parsed.data.paymentDate) : undefined,
        userId: user.id,
        // Cheque details
        chequeNo: parsed.data.chequeNo ?? undefined,
        chequeDate: parsed.data.chequeDate ?? undefined,
        chequeBank: parsed.data.chequeBank ?? undefined,
        chequePhotoUrl: parsed.data.chequePhotoUrl ?? undefined,
      });
      // Send WhatsApp payment confirmation to the customer
      await sendPaymentConfirmation(company.id, id, "deposit", parsed.data.depositAmount, parsed.data.reference ?? undefined);
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      revalidatePath("/finance");
      return json({ ok: true, saleStage: result.saleStage, paymentStatus: result.paymentStatus, paymentId: result.payment?.id }, { status: 201 });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Deposit failed") }, { status: 400 });
    }
  }

  // ── Complete the sale (final payment + title transfer + revenue recognition) ──
  if (action === "complete") {
    const parsed = completeSaleSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    try {
      const result = await completeSale({
        saleId: id,
        finalPaymentAmount: parsed.data.finalPaymentAmount,
        paymentMode: parsed.data.paymentMode,
        reference: parsed.data.reference ?? undefined,
        saleDeedNo: parsed.data.saleDeedNo ?? undefined,
        // ATS fields — either atsNo OR saleDeedNo is the registered document
        atsNo: parsed.data.atsNo ?? undefined,
        atsDate: parsed.data.atsDate ?? undefined,
        // Compliance fields captured at completion
        allotmentLetterNo: parsed.data.allotmentLetterNo ?? undefined,
        allotmentDate: parsed.data.allotmentDate ?? undefined,
        bbaNo: parsed.data.bbaNo ?? undefined,
        bbaDate: parsed.data.bbaDate ?? undefined,
        tdsAmount: parsed.data.tdsAmount ?? undefined,
        stampDutyValue: parsed.data.stampDutyValue ?? undefined,
        tdsCertificateNo: parsed.data.tdsCertificateNo ?? undefined,
        // Home loan details — often finalized at completion
        homeLoanBank: parsed.data.homeLoanBank ?? undefined,
        homeLoanAmount: parsed.data.homeLoanAmount ?? undefined,
        homeLoanSanctionNo: parsed.data.homeLoanSanctionNo ?? undefined,
        homeLoanSanctionDate: parsed.data.homeLoanSanctionDate ?? undefined,
        // Cheque details
        chequeNo: parsed.data.chequeNo ?? undefined,
        chequeDate: parsed.data.chequeDate ?? undefined,
        chequeBank: parsed.data.chequeBank ?? undefined,
        chequePhotoUrl: parsed.data.chequePhotoUrl ?? undefined,
        // Registry document
        registryDocumentUrl: parsed.data.registryDocumentUrl ?? undefined,
        registryDocumentName: parsed.data.registryDocumentName ?? undefined,
        // Agreement documents — one of ATS/BBA required for completion
        atsDocumentUrl: parsed.data.atsDocumentUrl ?? undefined,
        atsDocumentName: parsed.data.atsDocumentName ?? undefined,
        bbaDocumentUrl: parsed.data.bbaDocumentUrl ?? undefined,
        bbaDocumentName: parsed.data.bbaDocumentName ?? undefined,
        userId: user.id,
      });
      // Send WhatsApp payment confirmation to the customer
      if (result.finalPaymentId) {
        await sendPaymentConfirmation(company.id, id, "final", result.finalPaymentAmount, parsed.data.reference ?? undefined);
      }
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      revalidatePath("/finance");
      revalidatePath("/gl");
      return json({ ok: true, saleStage: result.saleStage, paymentStatus: result.paymentStatus }, { status: 201 });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Complete failed") }, { status: 400 });
    }
  }

  // ── Mark registry done (sale deed registered, intermediate stage) ──
  if (action === "markRegistry") {
    try {
      const result = await markRegistryDone({
        saleId: id,
        saleDeedNo: body.saleDeedNo,
        registryDocumentUrl: body.registryDocumentUrl,
        registryDocumentName: body.registryDocumentName,
        registryDate: body.registryDate,
        userId: user.id,
      });
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      return json({ ok: true, saleStage: result.saleStage }, { status: 200 });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Registry mark failed") }, { status: 400 });
    }
  }

  // ── Record a payment (against receivable, for completed sales) ──
  if (action === "payment" || !action) {
    const parsed = paymentSchema.safeParse(body);
    if (!parsed.success) {
      return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    try {
      const result = await recordPayment({
        assetSaleId: id,
        amount: parsed.data.amount,
        mode: parsed.data.mode,
        reference: parsed.data.reference ?? undefined,
        paymentDate: parsed.data.paymentDate ? new Date(parsed.data.paymentDate) : undefined,
        userId: user.id,
        // Cheque details
        chequeNo: parsed.data.chequeNo ?? undefined,
        chequeDate: parsed.data.chequeDate ?? undefined,
        chequeBank: parsed.data.chequeBank ?? undefined,
        chequePhotoUrl: parsed.data.chequePhotoUrl ?? undefined,
        interestAmount: parsed.data.interestAmount ?? undefined,
      });
      // Send WhatsApp payment confirmation to the customer
      await sendPaymentConfirmation(company.id, id, "payment", parsed.data.amount, parsed.data.reference ?? undefined);
      revalidatePath("/sales");
      revalidatePath("/m/sales");
      revalidatePath(`/sales/${id}`);
      revalidatePath(`/m/sales/${id}`);
      revalidatePath("/finance");
      revalidatePath("/gl");
      return json({ ok: true, paymentStatus: result.paymentStatus, paymentId: result.payment?.id ?? null }, { status: 201 });
    } catch (err: unknown) {
      return json({ error: (err instanceof Error ? err.message : "Payment failed") }, { status: 400 });
    }
  }

  return json({ error: "Invalid action. Use deposit, complete, payment, or cancel." }, { status: 400 });
});

/**
 * Send a WhatsApp payment confirmation to the customer.
 * Best-effort: failures are logged but don't block the payment.
 */
async function sendPaymentConfirmation(
  companyId: string,
  saleId: string,
  type: "deposit" | "final" | "payment",
  amount: number,
  reference?: string,
) {
  try {
    const sale = await prisma.assetSale.findFirst({
      where: { id: saleId, companyId },
      include: {
        customer: { select: { name: true, phone: true } },
        builtUnit: { select: { unitNumber: true } },
      },
    });
    if (!sale?.customer?.phone) return;

    const unitLabel = sale.builtUnit?.unitNumber ?? `Sale ${sale.saleNumber}`;
    const typeLabel = type === "deposit" ? "Token Deposit" : type === "final" ? "Final Payment" : "Payment";
    const message =
      `✅ *${typeLabel} Received*\n\n` +
      `Dear ${sale.customer.name},\n\n` +
      `We have received your ${typeLabel.toLowerCase()} of *${formatCurrency(amount)}* for ${unitLabel}.\n` +
      (reference ? `Reference: ${reference}\n` : "") +
      `\nThank you for your business!\n` +
      `— ${sale.companyId ? "Nirman Inventory" : "Our Team"}`;

    await sendNotification({
      companyId,
      eventType: "PAYMENT_RECEIVED",
      channel: "WHATSAPP",
      recipient: sale.customer.phone,
      recipientName: sale.customer.name,
      message,
      metadata: { saleId, type, amount, reference },
    });
  } catch {
    // Notification failure should not block the payment
  }
}
