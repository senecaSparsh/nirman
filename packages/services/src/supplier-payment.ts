import { prisma, type Prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { logAction } from "./audit";
import { postJournalEntry, reverseJournalEntry, ACCT } from "./gl-posting";
import { ServiceError } from "./errors";
import { autoSyncEntryToTally } from "./auto-sync";
import { withSerializableTransaction } from "./transaction";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";

/**
 * Reconcile invoice PAID status against non-VOID payments. An invoice is
 * PAID once cumulative payments cover its total — linked payments earmark
 * their invoice; unlinked payments allocate FIFO (oldest first) across the
 * supplier's open invoices. When a payment is voided and coverage drops,
 * a PAID invoice reverts to APPROVED so it can be paid again.
 */
async function reconcileSupplierInvoiceStatuses(
  tx: Prisma.TransactionClient,
  supplierId: string,
  companyId: string,
) {
  const invoices = await tx.supplierInvoice.findMany({
    where: {
      supplierId,
      companyId,
      status: { in: ["APPROVED", "MATCHED", "PAID"] },
    },
    orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
    select: { id: true, status: true, totalAmount: true, purchaseOrderId: true },
  });
  if (invoices.length === 0) return;

  const [linkedGroups, unlinkedSum, returnRows] = await Promise.all([
    tx.supplierPayment.groupBy({
      by: ["invoiceId"],
      where: { supplierId, companyId, invoiceId: { not: null }, status: { not: "VOID" } },
      _sum: { amount: true },
    }),
    tx.supplierPayment.aggregate({
      where: { supplierId, companyId, invoiceId: null, status: { not: "VOID" } },
      _sum: { amount: true },
    }),
    // A completed return against a PO is a credit note applied to that PO's
    // invoice — it reduces what's owed on the bill, so the invoice can reach
    // PAID once payments + credits cover it (not gross payments alone).
    tx.supplierReturn.findMany({
      where: { supplierId, companyId, status: "COMPLETED", purchaseOrderId: { not: null } },
      select: {
        purchaseOrderId: true,
        lines: { select: { qty: true, unitCost: true, material: { select: { gstRate: true } } } },
      },
    }),
  ]);
  const linkedByInvoice = new Map(
    linkedGroups.map((g) => [g.invoiceId as string, new Decimal(g._sum.amount ?? 0)]),
  );
  const creditByPo = new Map<string, Decimal>();
  for (const r of returnRows) {
    const total = r.lines.reduce(
      (s, l) =>
        s.plus(
          new Decimal(l.qty).times(l.unitCost).times(new Decimal(1).plus(new Decimal(l.material.gstRate).div(100))),
        ),
      new Decimal(0),
    );
    const po = r.purchaseOrderId!;
    creditByPo.set(po, (creditByPo.get(po) ?? new Decimal(0)).plus(total));
  }
  let unlinkedAvailable = new Decimal(unlinkedSum._sum.amount ?? 0);

  const toMarkPaid: string[] = [];
  const toReopen: string[] = [];
  for (const inv of invoices) {
    const credit = inv.purchaseOrderId ? (creditByPo.get(inv.purchaseOrderId) ?? new Decimal(0)) : new Decimal(0);
    const need = new Decimal(inv.totalAmount)
      .minus(linkedByInvoice.get(inv.id) ?? new Decimal(0))
      .minus(credit);
    const covered = need.lte(0) || unlinkedAvailable.gte(need);
    if (covered) {
      if (need.gt(0)) unlinkedAvailable = unlinkedAvailable.minus(need);
      if (inv.status !== "PAID") toMarkPaid.push(inv.id);
    } else if (inv.status === "PAID") {
      toReopen.push(inv.id);
    }
  }
  if (toMarkPaid.length > 0) {
    await tx.supplierInvoice.updateMany({ where: { id: { in: toMarkPaid } }, data: { status: "PAID" } });
  }
  if (toReopen.length > 0) {
    await tx.supplierInvoice.updateMany({ where: { id: { in: toReopen } }, data: { status: "APPROVED" } });
  }
}

/**
 * Supplier Payment Service — recording money paid out to suppliers.
 *
 * A supplier payment reduces what we owe (Accounts Payable) and reduces
 * cash/bank. Optionally linked to a specific Purchase Order. The GL
 * entry (Dr AP / Cr Cash) is posted inside the same transaction as the
 * payment record so the books never diverge from reality.
 *
 * Payment number format: SP-YYMMDD-NNNN (sequential per day).
 */

/**
 * Validate and compute supplier payment amounts.
 * Pure function — no DB access.
 *
 *   netPaidAmount = amount − tdsAmount
 *
 * Throws if amount ≤ 0, tdsAmount < 0, or tdsAmount > amount.
 */
export function validateSupplierPaymentAmounts(
  amount: Decimal,
  tdsAmount: Decimal,
): { netPaidAmount: Decimal } {
  if (!amount.gt(0)) throw new ServiceError("Payment amount must be greater than 0");
  if (tdsAmount.lt(0)) throw new ServiceError("TDS amount cannot be negative");
  if (tdsAmount.gt(amount)) throw new ServiceError("TDS amount cannot exceed payment amount");
  const netPaidAmount = amount.minus(tdsAmount);
  return { netPaidAmount };
}

/**
 * Statutory TDS section defaults for supplier payments (FY 2025-26 rates).
 * Keys are the canonical Form 26Q section codes. 194C's payee-type split
 * (1% individual/HUF vs 2% others) resolves through the supplier's tdsRate
 * override — the section default uses 2%, the common case for companies.
 */
export const TDS_SECTION_DEFAULTS: Record<string, { rate: number; label: string }> = {
  "194C": { rate: 2, label: "194C — contractor (2% others / 1% individual·HUF)" },
  "194J": { rate: 10, label: "194J — professional fees 10% · technical services 2%" },
  "194I": { rate: 10, label: "194I — rent: land/building 10% · plant/equipment 2%" },
  "194A": { rate: 10, label: "194A — interest other than securities" },
};

/**
 * Suggested TDS for a supplier payment — mirrors computePropertyTds's role on
 * the sales side. Pure function; the payment dialog prefills the result and
 * the payer can always override.
 *
 *   effectiveRate = supplier.tdsRate ?? TDS_SECTION_DEFAULTS[section].rate
 *   if (!pan)     → Sec 206AA: deduct at max(effectiveRate, 20)
 *
 * Returns the suggested amount, the effective rate %, and a human reason so
 * the UI can say *why* (206AA warning vs section rate). null when nothing can
 * be suggested (no section and no rate configured on the supplier).
 */
export function suggestSupplierTds(input: {
  amount: Decimal | number | string;
  pan?: string | null;
  tdsSection?: string | null;
  tdsRate?: Decimal | number | string | null;
}): { amount: Decimal; rate: number; section: string | null; reason: string } | null {
  const amount = new Decimal(input.amount);
  if (!amount.gt(0)) return null;

  const section = input.tdsSection?.trim() || null;
  const sectionDefault = section ? TDS_SECTION_DEFAULTS[section]?.rate : undefined;
  let rate: number | null = input.tdsRate != null ? Number(input.tdsRate) : (sectionDefault ?? null);
  if (rate == null) return null;

  const noPan = !input.pan?.trim();
  let reason: string;
  if (noPan && rate < 20) {
    // Sec 206AA — PAN not furnished: higher of section rate or 20%.
    rate = 20;
    reason = `206AA — supplier PAN not furnished; deducted at 20% (was ${section ?? "configured"} rate)`;
  } else {
    reason = `${section ?? "configured"} rate ${rate}%`;
  }
  return { amount: amount.times(rate).div(100).toDecimalPlaces(2), rate, section, reason };
}

/**
 * Check if a payment would exceed the PO total.
 * Pure function — no DB access.
 */
export function wouldExceedPoTotal(
  alreadyPaid: Decimal,
  newAmount: Decimal,
  poTotal: Decimal,
): boolean {
  return alreadyPaid.plus(newAmount).gt(poTotal);
}

// Generate payment number: SP-YYMMDD-NNNN
async function generatePaymentNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const today = new Date();
  const yy = String(today.getFullYear()).slice(2);
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");
  const prefix = await companyScopedPrefix(tx, companyId, `SP-${yy}${mm}${dd}-`);
  return nextSequenceNumber(tx, prefix, 4);
}

export async function createSupplierPayment(input: {
  supplierId: string;
  companyId: string;
  purchaseOrderId?: string;
  invoiceId?: string;
  amount: number | Decimal | string;
  tdsAmount?: number | Decimal | string;
  tdsSection?: string;
  paymentDate?: Date;
  paymentMode: string;
  referenceNo?: string;
  chequePhotoUrl?: string | null;
  notes?: string;
  userId?: string;
  /** Internal: payment-run items are deliberate batch entries, not UI
   *  double-clicks — skip the 15s blind double-submit window (dedicated
   *  reference dedupe still applies). */
  skipDoubleSubmitGuard?: boolean;
}) {
  const amount = new Decimal(input.amount);
  if (!amount.gt(0)) throw new ServiceError("Payment amount must be greater than 0");
  const tdsAmount = input.tdsAmount ? new Decimal(input.tdsAmount) : new Decimal(0);
  if (tdsAmount.lt(0)) throw new ServiceError("TDS amount cannot be negative");
  if (tdsAmount.gt(amount)) throw new ServiceError("TDS amount cannot exceed payment amount");
  const netPaidAmount = amount.minus(tdsAmount);

  // Money can't move tomorrow — backdating a collection is fine, a future
  // payment date is a keying slip that corrupts the cash-day reports.
  if (input.paymentDate && input.paymentDate.getTime() > Date.now() + 86_400_000) {
    throw new ServiceError("Payment date cannot be in the future", 400);
  }

  const payment = await withSerializableTransaction(async (tx) => {
    // 1. Validate supplier exists and isn't deleted
    const supplier = await tx.supplier.findFirst({
      where: { id: input.supplierId, companyId: input.companyId, deletedAt: null },
    });
    if (!supplier) throw new ServiceError("Supplier not found or deleted", 404);

    // 1b. Duplicate-reference guard — a UTR/cheque no is unique per bank
    // transaction; reusing it means paying the same money twice in the books.
    if (input.referenceNo) {
      const dupe = await tx.supplierPayment.findFirst({
        where: { companyId: input.companyId, referenceNo: input.referenceNo, status: { not: "VOID" } },
        select: { paymentNumber: true },
      });
      if (dupe) {
        throw new ServiceError(
          `Reference ${input.referenceNo} is already recorded on payment ${dupe.paymentNumber}. Check the UTR/cheque number — the same bank transaction cannot pay twice.`,
        );
      }
    }

    // 1c. Double-submit guard — an identical payment (same supplier, amount,
    // mode and user) within the last 15 seconds is almost always a UI
    // double-click or a retried submit. Without this, cash payments (which
    // carry no referenceNo) post a duplicate JE and drain the balance twice.
    // Identifier-carrying payments skip this blind window: their UTR/cheque
    // no already gets a dedicated dedupe above, and two genuine same-amount
    // NEFTs (e.g. paying two invoices back-to-back) must both be allowed.
    const hasIdentifier = Boolean(input.referenceNo?.trim()) || input.skipDoubleSubmitGuard;
    const recentDupe = hasIdentifier
      ? null
      : await tx.supplierPayment.findFirst({
          where: {
            companyId: input.companyId,
            supplierId: input.supplierId,
            amount,
            paymentMode: input.paymentMode,
            status: { not: "VOID" },
            createdById: input.userId ?? null,
            // createdAt (not paymentDate) — a backdated payment resubmitted by a
            // double-click shares its paymentDate but still hits the window.
            createdAt: { gte: new Date(Date.now() - 15_000) },
          },
          select: { paymentNumber: true },
        });
    if (recentDupe) {
      throw new ServiceError(
        `An identical ${input.paymentMode.toLowerCase()} payment of ${amount} to this supplier was recorded moments ago (${recentDupe.paymentNumber}). If this is a genuinely separate payment, wait a few seconds and retry.`,
        409,
      );
    }

    // 2. Validate PO exists and belongs to the supplier if purchaseOrderId is provided
    if (input.purchaseOrderId) {
      const po = await tx.purchaseOrder.findUnique({ where: { id: input.purchaseOrderId } });
      if (!po) throw new ServiceError("Purchase order not found", 404);
      if (po.supplierId !== input.supplierId) {
        throw new ServiceError("Purchase order does not belong to this supplier");
      }
      if (po.companyId !== input.companyId) {
        throw new ServiceError("Purchase order does not belong to this company");
      }
      // PO must be at least ORDERED before a payment can be recorded.
      // Blocks paying against DRAFT, APPROVED (not yet ordered), or CANCELLED POs.
      if (!["ORDERED", "PARTIAL", "RECEIVED"].includes(po.status)) {
        throw new ServiceError(
          `Cannot pay against a PO in ${po.status} status. PO must be ordered first.`,
        );
      }
      // Check for overpayment: sum existing payments + new amount should not exceed PO total
      const existingPayments = await tx.supplierPayment.aggregate({
        where: { purchaseOrderId: input.purchaseOrderId, status: { not: "VOID" } },
        _sum: { amount: true },
      });
      const alreadyPaid = new Decimal(existingPayments._sum.amount ?? 0);
      const poTotal = new Decimal(po.total);
      if (alreadyPaid.plus(amount).gt(poTotal)) {
        throw new ServiceError(
          `Payment exceeds PO total. PO total: ${poTotal}, already paid: ${alreadyPaid}, attempting to pay: ${amount}`,
        );
      }
    }

    // 2b. Validate invoice exists and belongs to the supplier if invoiceId is provided
    if (input.invoiceId) {
      const invoice = await tx.supplierInvoice.findUnique({ where: { id: input.invoiceId } });
      if (!invoice) throw new ServiceError("Supplier invoice not found", 404);
      if (invoice.supplierId !== input.supplierId) {
        throw new ServiceError("Supplier invoice does not belong to this supplier");
      }
      if (invoice.companyId !== input.companyId) {
        throw new ServiceError("Supplier invoice does not belong to this company");
      }
      // M3: Cannot pay an invoice that hasn't been approved yet.
      // PENDING/DISPUTED invoices must be approved first to prevent paying
      // for goods that failed three-way match or are under dispute.
      if (invoice.status !== "APPROVED" && invoice.status !== "MATCHED" && invoice.status !== "PAID") {
        throw new ServiceError(
          `Cannot pay invoice with status "${invoice.status}". Invoice must be APPROVED or MATCHED first.`,
        );
      }
      // Prevent overpayment: sum existing payments for this invoice should not exceed invoice total
      const existingInvoicePayments = await tx.supplierPayment.aggregate({
        where: { invoiceId: input.invoiceId, status: { not: "VOID" } },
        _sum: { amount: true },
      });
      const alreadyPaidToInvoice = new Decimal(existingInvoicePayments._sum.amount ?? 0);
      const invoiceTotal = new Decimal(invoice.totalAmount);
      if (alreadyPaidToInvoice.plus(amount).gt(invoiceTotal)) {
        throw new ServiceError(
          `Payment exceeds invoice total. Invoice total: ${invoiceTotal}, already paid: ${alreadyPaidToInvoice}, attempting to pay: ${amount}`,
        );
      }
    }

    // 2c. For unlinked payments (no PO, no invoice), prevent overpaying the
    //     supplier's balanceOwed. Without this guard, two concurrent unlinked
    //     payments could each read the same balanceOwed and both succeed,
    //     overpaying the supplier. A LINKED payment is allowed to exceed
    //     balanceOwed — that's a prepayment on the PO (goods not yet received
    //     → AP not yet booked); the excess lands as a debit balance on AP = a
    //     supplier advance, while balanceOwed floors at 0. An invoice-linked
    //     payment is already capped by the invoice's own outstanding above.
    if (!input.purchaseOrderId && !input.invoiceId) {
      const currentBalance = new Decimal(supplier.balanceOwed);
      if (amount.gt(currentBalance)) {
        throw new ServiceError(
          `Payment amount (${amount}) exceeds supplier's outstanding balance (${currentBalance}). ` +
          `Use a linked PO payment or adjust the amount.`,
        );
      }
    }

    // 3. Generate payment number
    const paymentNumber = await generatePaymentNumber(tx, input.companyId);

    // 4. Create the payment record
    const payment = await tx.supplierPayment.create({
      data: {
        paymentNumber,
        supplierId: input.supplierId,
        purchaseOrderId: input.purchaseOrderId ?? null,
        invoiceId: input.invoiceId ?? null,
        companyId: input.companyId,
        amount,
        tdsAmount,
        tdsSection: input.tdsSection,
        netPaidAmount,
        paymentDate: input.paymentDate ?? new Date(),
        paymentMode: input.paymentMode,
        referenceNo: input.referenceNo,
        chequePhotoUrl: input.chequePhotoUrl ?? null,
        notes: input.notes,
        createdById: input.userId,
      },
      include: { supplier: true, purchaseOrder: true, invoice: true },
    });

    // 5. Update Supplier.balanceOwed (decrement by amount). A linked payment
    //    may exceed the owed balance — the excess is an advance on the PO, and
    //    balanceOwed goes negative to show it. Flooring at 0 would lose the
    //    advance and let a later receipt re-create the full payable, enabling
    //    a double payment.
    const newBalance = new Decimal(supplier.balanceOwed).minus(amount);
    await tx.supplier.update({
      where: { id: input.supplierId },
      data: { balanceOwed: newBalance },
    });

    // 6. Post GL entry: Dr AP (full), Cr Cash (net), Cr TDS Payable (tds)
    const lines: { accountCode: string; debit: Decimal; credit: Decimal; entityType: string; entityId: string; memo: string }[] = [
      { accountCode: ACCT.AP, debit: amount, credit: new Decimal(0), entityType: "SupplierPayment", entityId: payment.id, memo: "Payment to supplier" },
      { accountCode: ACCT.CASH, debit: new Decimal(0), credit: netPaidAmount, entityType: "SupplierPayment", entityId: payment.id, memo: `Cash out (${input.paymentMode})` },
    ];
    if (tdsAmount.gt(0)) {
      lines.push({ accountCode: ACCT.TDS_PAYABLE, debit: new Decimal(0), credit: tdsAmount, entityType: "SupplierPayment", entityId: payment.id, memo: `TDS deducted${input.tdsSection ? ` u/s ${input.tdsSection}` : ""}` });
    }
    await postJournalEntry(tx, {
      companyId: input.companyId,
      sourceType: "SUPPLIER_PAYMENT",
      sourceId: payment.id,
      memo: `Supplier payment ${paymentNumber} to ${supplier.name}`,
      entryDate: payment.paymentDate,
      postedById: input.userId,
      lines,
    });

    // 6b. Reconcile invoice statuses — linked payments earmark their
    // invoice; unlinked payments allocate FIFO across open invoices.
    await reconcileSupplierInvoiceStatuses(tx, input.supplierId, input.companyId);

    // 7. Log action
    await logAction(tx, {
      userId: input.userId,
      companyId: input.companyId,
      action: "SUPPLIER_PAYMENT_CREATE",
      entityType: "SupplierPayment",
      entityId: payment.id,
      after: { paymentNumber, supplierId: input.supplierId, amount: amount.toString(), tdsAmount: tdsAmount.toString(), netPaidAmount: netPaidAmount.toString(), paymentMode: input.paymentMode, purchaseOrderId: input.purchaseOrderId ?? null },
    });

    return payment;
  });

  // Auto-sync to Tally (best-effort, outside the transaction)
  void (async () => {
    try {
      const je = await prisma.journalEntry.findFirst({
        where: { sourceId: payment.id, sourceType: "SUPPLIER_PAYMENT" },
        select: { id: true },
      });
      if (je) await autoSyncEntryToTally(input.companyId, je.id);
    } catch { /* best-effort */ }
  })();

  return payment;
}

/**
 * Void a mis-entered supplier payment — the row stays (status → VOID) for
 * the audit trail but is excluded from every payment sum; the posted GL
 * entry is reversed (Dr Cash / Cr AP) so the books net out. Side effects
 * of the original payment are undone in the same transaction:
 *   - Supplier.balanceOwed is incremented back
 *   - Invoices marked PAID solely by this payment re-open to APPROVED
 */
export async function voidSupplierPayment(input: {
  paymentId: string;
  companyId: string;
  userId?: string;
  reason?: string;
}) {
  const result = await withSerializableTransaction(async (tx) => {
    const payment = await tx.supplierPayment.findFirst({
      where: { id: input.paymentId, companyId: input.companyId },
    });
    if (!payment) throw new ServiceError("Payment not found", 404);
    if (payment.status === "VOID") throw new ServiceError("Payment is already void");

    // 1. Mark the payment void
    await tx.supplierPayment.update({
      where: { id: payment.id },
      data: {
        status: "VOID",
        voidedAt: new Date(),
        voidedById: input.userId ?? null,
        voidReason: input.reason ?? null,
      },
    });

    // 2. Restore the supplier's outstanding balance
    const supplier = await tx.supplier.findFirst({ where: { id: payment.supplierId } });
    if (supplier) {
      await tx.supplier.update({
        where: { id: supplier.id },
        data: { balanceOwed: new Decimal(supplier.balanceOwed).plus(payment.amount) },
      });
    }

    // 3. Reverse the GL entry posted at creation
    const je = await tx.journalEntry.findFirst({
      where: { sourceType: "SUPPLIER_PAYMENT", sourceId: payment.id },
      select: { id: true },
    });
    if (je) {
      await reverseJournalEntry(tx, je.id, {
        postedById: input.userId,
        memo: `Void supplier payment ${payment.paymentNumber}${input.reason ? ` — ${input.reason}` : ""}`,
      });
    }

    // 4. Re-open invoices that were marked PAID only because of this payment
    await reconcileSupplierInvoiceStatuses(tx, payment.supplierId, input.companyId);

    await logAction(tx, {
      userId: input.userId,
      companyId: input.companyId,
      action: "SUPPLIER_PAYMENT_VOID",
      entityType: "SupplierPayment",
      entityId: payment.id,
      before: { status: "ACTIVE" },
      after: { status: "VOID", reason: input.reason ?? null },
    });

    return { paymentNumber: payment.paymentNumber };
  });

  return result;
}

export async function getSupplierPayments(opts: {
  companyId: string;
  supplierId?: string;
  purchaseOrderId?: string;
  scope?: Record<string, unknown>;
}) {
  return prisma.supplierPayment.findMany({
    where: {
      companyId: opts.companyId,
      ...(opts.scope ?? {}),
      ...(opts.supplierId ? { supplierId: opts.supplierId } : {}),
      ...(opts.purchaseOrderId ? { purchaseOrderId: opts.purchaseOrderId } : {}),
    },
    include: {
      supplier: { select: { id: true, name: true, gstin: true } },
      purchaseOrder: { select: { id: true, poNumber: true, total: true } },
      invoice: { select: { id: true, invoiceNumber: true, totalAmount: true } },
      createdBy: { select: { id: true, name: true } },
    },
    orderBy: { paymentDate: "desc" },
  });
}

export async function getSupplierOutstanding(companyId: string, supplierId?: string) {
  // Calculate outstanding balance per supplier using the Supplier.balanceOwed field.
  // This is kept in sync by createSupplierPayment (decremented) and the
  // procurement/receipt flow (incremented when goods are received on credit).
  const suppliers = await prisma.supplier.findMany({
    where: {
      companyId,
      deletedAt: null,
      ...(supplierId ? { id: supplierId } : {}),
    },
    select: {
      id: true,
      name: true,
      gstin: true,
      balanceOwed: true,
    },
    orderBy: { name: "asc" },
    take: 200,
  });

  return suppliers.map((s) => ({
    supplierId: s.id,
    name: s.name,
    gstin: s.gstin,
    balanceOwed: new Decimal(s.balanceOwed),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment run — batch AP pay. A finance head working the pending list pays
// each supplier once per run instead of clicking through N dialogs; each item
// still posts its own payment + JE via createSupplierPayment (per-item tx —
// a failure on row 3 doesn't strand rows 1–2's committed payments). The
// bankFile is a disbursement CSV the treasurer uploads to the bank portal.
// ─────────────────────────────────────────────────────────────────────────────
export async function createPaymentRun(input: {
  companyId: string;
  userId?: string;
  paymentMode: string;
  paymentDate?: Date;
  items: {
    supplierId: string;
    amount: Decimal | number | string;
    tdsAmount?: Decimal | number | string;
    tdsSection?: string;
    invoiceId?: string;
    purchaseOrderId?: string;
    referenceNo?: string;
    notes?: string;
  }[];
}) {
  if (input.items.length === 0) throw new ServiceError("Payment run needs at least one item");
  if (input.items.length > 100) throw new ServiceError("A payment run is capped at 100 items");

  const results: { index: number; supplierId: string; paymentNumber?: string; amount: string; netPaid?: string; ok: boolean; error?: string }[] = [];
  const supplierCache = new Map<string, { name: string; bankName: string | null; bankAccountNo: string | null; bankIfsc: string | null; upiId: string | null }>();

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i]!;
    try {
      const payment = await createSupplierPayment({
        ...item,
        companyId: input.companyId,
        userId: input.userId,
        paymentMode: input.paymentMode,
        paymentDate: input.paymentDate,
        // Run items are deliberate batch entries — two POs for the same
        // supplier at the same amount are legitimate, not a double-click.
        skipDoubleSubmitGuard: true,
      });
      results.push({ index: i, supplierId: item.supplierId, paymentNumber: payment.paymentNumber, amount: payment.amount.toString(), netPaid: payment.netPaidAmount.toString(), ok: true });
    } catch (err) {
      results.push({ index: i, supplierId: item.supplierId, amount: String(item.amount), ok: false, error: err instanceof Error ? err.message : "Failed" });
    }
    // Bank-file row needs supplier details regardless of success
    if (!supplierCache.has(item.supplierId)) {
      const s = await prisma.supplier.findUnique({
        where: { id: item.supplierId },
        select: { name: true, bankName: true, bankAccountNo: true, bankIfsc: true, upiId: true },
      });
      if (s) supplierCache.set(item.supplierId, s);
    }
  }

  const bankFile = results
    .filter((r) => r.ok)
    .map((r) => {
      const s = supplierCache.get(r.supplierId);
      const net = new Decimal(r.netPaid ?? r.amount);
      return [r.paymentNumber, s?.name ?? r.supplierId, s?.bankName ?? "", s?.bankAccountNo ?? "", s?.bankIfsc ?? "", s?.upiId ?? "", net.toFixed(2)].join(",");
    });

  return {
    results,
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    bankFileHeader: "PaymentNumber,Beneficiary,BankName,AccountNo,IFSC,UPI,Amount",
    bankFile: bankFile.join("\n"),
  };
}
