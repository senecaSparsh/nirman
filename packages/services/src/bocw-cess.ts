// ─────────────────────────────────────────────────────────────────────────
//  BOCW CESS (D27) — Building & Other Construction Workers' Welfare Cess.
//
//  The BOCW Cess Act 1996 charges 1–2% of construction cost (rate set by
//  the state welfare board) on every construction establishment with 10+
//  building workers. Since Nov 2025 it is employer self-assessed — the
//  builder computes and deposits it, and late payment carries 2%/month
//  interest. It is a per-project liability (registration is per site), so
//  it lives on the project hub, not in company-level statutory payments.
//
//  Assessed due = Project.bocwCessRate% × Project.totalProjectCost.
//  recordBocwCessPayment posts Dr 6500 BOCW Cess Expense / Cr 1000 Cash.
//  Payments are capped at the outstanding assessed amount when the
//  assessment is computable (rate set and cost computed); when it isn't,
//  the self-assessed amount is recorded as declared.
//  Void reverses the JE and re-opens the liability.
// ─────────────────────────────────────────────────────────────────────────

import { prisma, type Prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { withSerializableTransaction } from "./transaction";
import { postJournalEntry, reverseJournalEntry, ACCT } from "./gl-posting";
import { ServiceError } from "./errors";
import { logAction } from "./audit";

/** What a project owes: assessed due (if computable), paid to date, outstanding. */
export async function bocwCessStatus(
  companyId: string,
  projectId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const project = await client.project.findFirst({
    where: { id: projectId, companyId, deletedAt: null },
    select: { id: true, name: true, bocwCessRate: true, bocwCessRegNo: true, totalProjectCost: true },
  });
  if (!project) throw new ServiceError("Project not found", 404);

  const rate = project.bocwCessRate == null ? null : new Decimal(project.bocwCessRate);
  const cost = project.totalProjectCost == null ? null : new Decimal(project.totalProjectCost);
  const assessedDue = rate != null && cost != null ? rate.div(100).times(cost) : null;

  const paidAgg = await client.bocwCessPayment.aggregate({
    where: { companyId, projectId, status: "POSTED" },
    _sum: { amount: true },
  });
  const paid = new Decimal(paidAgg._sum.amount ?? 0);
  const outstanding = assessedDue == null ? null : Decimal.max(0, assessedDue.minus(paid));

  return { project, rate, assessedDue, paid, outstanding };
}

export async function recordBocwCessPayment(input: {
  companyId: string;
  projectId: string;
  amount: Decimal | number | string;
  paymentDate?: Date | string;
  challanNo?: string;
  notes?: string;
  userId?: string;
}) {
  const amount = new Decimal(input.amount);
  if (!amount.gt(0)) throw new ServiceError("Amount must be greater than zero", 400);

  return withSerializableTransaction(async (tx) => {
    const { project, rate, outstanding } = await bocwCessStatus(input.companyId, input.projectId, tx);
    if (rate == null) {
      throw new ServiceError("BOCW cess rate is not set on this project — set the state welfare-board rate first.", 400);
    }
    if (outstanding != null && amount.gt(outstanding)) {
      throw new ServiceError(`Payment ${amount} exceeds the outstanding cess of ${outstanding} (assessed due − paid)`, 400);
    }

    // Same double-submit guard as statutory challans — a duplicate POST
    // within 15s with no challan number is a retry, not a second payment.
    const recentDupe = input.challanNo ? null : await tx.bocwCessPayment.findFirst({
      where: {
        companyId: input.companyId,
        projectId: input.projectId,
        amount: new Decimal(input.amount),
        createdAt: { gte: new Date(Date.now() - 15_000) },
      },
      select: { id: true },
    });
    if (recentDupe) {
      throw new ServiceError(
        "An identical cess payment was recorded moments ago — if this is a genuinely separate payment, wait a few seconds and retry.",
        409,
      );
    }

    const paymentDate = input.paymentDate ? new Date(input.paymentDate) : new Date();
    const row = await tx.bocwCessPayment.create({
      data: {
        companyId: input.companyId,
        projectId: input.projectId,
        amount,
        paymentDate,
        challanNo: input.challanNo ?? null,
        notes: input.notes ?? null,
        createdById: input.userId ?? null,
      },
    });

    await postJournalEntry(tx, {
      companyId: input.companyId,
      sourceType: "BOCW_CESS_PAYMENT",
      sourceId: row.id,
      entryDate: paymentDate,
      memo: `BOCW cess — ${project.name}${input.challanNo ? ` — challan ${input.challanNo}` : ""}`,
      postedById: input.userId,
      lines: [
        { accountCode: ACCT.BOCW_CESS_EXPENSE, debit: amount, credit: new Decimal(0), entityType: "BocwCessPayment", entityId: row.id, memo: "BOCW cess assessed paid" },
        { accountCode: ACCT.CASH, debit: new Decimal(0), credit: amount, entityType: "BocwCessPayment", entityId: row.id, memo: "Welfare-board remittance" },
      ],
    });

    await logAction(tx, {
      userId: input.userId,
      action: "BOCW_CESS_PAYMENT",
      entityType: "BocwCessPayment",
      entityId: row.id,
      after: { projectId: input.projectId, amount: amount.toString(), challanNo: input.challanNo ?? null },
    });
    return row;
  });
}

export async function voidBocwCessPayment(input: { paymentId: string; companyId?: string; userId?: string; reason?: string }) {
  return withSerializableTransaction(async (tx) => {
    const row = await tx.bocwCessPayment.findUnique({ where: { id: input.paymentId } });
    if (!row) throw new ServiceError("Cess payment not found", 404);
    if (input.companyId && row.companyId !== input.companyId) throw new ServiceError("Cess payment not found", 404);
    if (row.status === "VOID") throw new ServiceError("Already voided", 409);

    const je = await tx.journalEntry.findFirst({
      where: { sourceType: "BOCW_CESS_PAYMENT", sourceId: row.id, status: "POSTED" },
      select: { id: true },
    });
    if (je) {
      await reverseJournalEntry(tx, je.id, { postedById: input.userId, memo: `BOCW cess payment voided${input.reason ? `: ${input.reason}` : ""}` });
    }
    const updated = await tx.bocwCessPayment.update({
      where: { id: row.id },
      data: { status: "VOID", voidReason: input.reason ?? null },
    });
    await logAction(tx, {
      userId: input.userId,
      action: "BOCW_CESS_PAYMENT_VOID",
      entityType: "BocwCessPayment",
      entityId: row.id,
      after: { status: "VOID", reason: input.reason ?? null },
    });
    return updated;
  });
}
