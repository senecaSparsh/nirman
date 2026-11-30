import { NextRequest } from "next/server";
import { prisma } from "@nirman/db";
import { PERM } from "@/lib/roles";
import { apiHandler, getCompany, json, requirePermission } from "@/lib/server";

/**
 * GET /api/gl/entries/[id] — full journal voucher: header (number, date,
 * source, memo, posted-by, reversal links) plus every line with its account,
 * so a ledger row can open into the complete balanced entry.
 *
 * postedById / reversalOfId are bare columns (no Prisma relations), so the
 * names/numbers are resolved with follow-up lookups.
 */
export const GET = apiHandler(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  await requirePermission(PERM.FINANCE_VIEW);
  const company = await getCompany();
  const { id } = await ctx.params;

  const entry = await prisma.journalEntry.findFirst({
    where: { id, companyId: company.id },
    select: {
      id: true,
      entryNumber: true,
      entryDate: true,
      sourceType: true,
      sourceId: true,
      memo: true,
      status: true,
      totalDebit: true,
      totalCredit: true,
      reversalOfId: true,
      postedById: true,
      lines: {
        select: {
          id: true,
          debit: true,
          credit: true,
          memo: true,
          entityType: true,
          entityId: true,
          account: { select: { code: true, name: true, type: true } },
        },
        orderBy: [{ debit: "desc" }, { credit: "desc" }],
      },
    },
  });
  if (!entry) return json({ error: "Journal entry not found" }, { status: 404 });

  const [postedBy, reversalOf, reversals] = await Promise.all([
    entry.postedById
      ? prisma.user.findUnique({ where: { id: entry.postedById }, select: { name: true } })
      : null,
    entry.reversalOfId
      ? prisma.journalEntry.findFirst({
          where: { id: entry.reversalOfId, companyId: company.id },
          select: { id: true, entryNumber: true },
        })
      : null,
    // Entries that reversed THIS one (usually 0 or 1 — the reverse endpoint
    // rejects double-reversal, but belt-and-suspenders for legacy data).
    prisma.journalEntry.findMany({
      where: { companyId: company.id, reversalOfId: entry.id },
      select: { id: true, entryNumber: true },
    }),
  ]);

  return json({
    id: entry.id,
    entryNumber: entry.entryNumber,
    entryDate: entry.entryDate.toISOString(),
    sourceType: entry.sourceType,
    sourceId: entry.sourceId,
    memo: entry.memo,
    status: entry.status,
    totalDebit: entry.totalDebit.toString(),
    totalCredit: entry.totalCredit.toString(),
    postedByName: postedBy?.name ?? null,
    reversalOf: reversalOf ?? null,
    reversedBy: reversals,
    lines: entry.lines.map((l) => ({
      id: l.id,
      accountCode: l.account.code,
      accountName: l.account.name,
      accountType: l.account.type,
      debit: l.debit.toString(),
      credit: l.credit.toString(),
      memo: l.memo,
      entityType: l.entityType,
      entityId: l.entityId,
    })),
  });
});
