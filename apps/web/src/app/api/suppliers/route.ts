import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import { logAction, ServiceError, postJournalEntry, ACCT } from "@nirman/services";
import { Prisma } from "@nirman/db";
import { PERM } from "@/lib/roles";
import { apiHandler, getCompany, json, requirePermission, requireEffectivePermission, supplierSchema, toNum } from "@/lib/server";
import { samePartyPhone } from "@/lib/import-sheet";
import { withSerializableTransaction } from "@nirman/services";
import type { z } from "zod";

type SupplierInput = z.infer<typeof supplierSchema>;

/**
 * Create a supplier, carrying a go-live payable when `openingBalance` is
 * set. Posts Dr Opening Equity (3100) / Cr Accounts Payable (2000) in the
 * same transaction — the supplier ledger and the GL can never diverge, and
 * later unlinked payments settle balanceOwed through the normal flow.
 */
async function createSupplier(
  tx: Prisma.TransactionClient,
  data: SupplierInput,
  companyId: string,
  userId: string,
) {
  const { openingBalance, ...rest } = data;
  const opening = openingBalance && openingBalance > 0 ? openingBalance : 0;
  const supplier = await tx.supplier.create({
    data: { ...rest, companyId, balanceOwed: opening },
  });
  if (opening > 0) {
    await postJournalEntry(tx, {
      companyId,
      sourceType: "OPENING",
      sourceId: supplier.id,
      memo: `Opening payable — ${supplier.name}`,
      postedById: userId,
      lines: [
        { accountCode: ACCT.OPENING_EQUITY, debit: opening, credit: 0 },
        { accountCode: ACCT.AP, debit: 0, credit: opening, entityType: "Supplier", entityId: supplier.id },
      ],
    });
  }
  await logAction(tx, {
    userId,
    companyId,
    action: "SUPPLIER_CREATE",
    entityType: "Supplier",
    entityId: supplier.id,
    after: { name: supplier.name, gstin: supplier.gstin, phone: supplier.phone, openingBalance: opening || undefined },
  });
  return supplier;
}

export const GET = apiHandler(async (req: NextRequest) => {
  await requireEffectivePermission(PERM.PROCUREMENT_VIEW);
  const company = await getCompany();
  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const suppliers = await prisma.supplier.findMany({
    take: 200,
    where: {
      companyId: company.id,
      deletedAt: null,
      ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: { name: "asc" },
    include: {
      _count: {
        select: {
          purchaseOrders: { where: { companyId: company.id, status: { in: ["DRAFT", "APPROVED", "ORDERED", "PARTIAL"] } } },
        },
      },
    },
  });
  return json(
    suppliers.map((s) => ({
      id: s.id,
      name: s.name,
      gstin: s.gstin,
      pan: s.pan,
      tdsSection: s.tdsSection,
      tdsRate: s.tdsRate != null ? toNum(s.tdsRate) : null,
      phone: s.phone,
      email: s.email,
      address: s.address,
      balanceOwed: toNum(s.balanceOwed),
      openPOs: s._count.purchaseOrders,
      leadTimeDays: s.leadTimeDays,
      isMsme: s.isMsme,
      udyamNo: s.udyamNo,
      bankName: s.bankName,
      bankAccountNo: s.bankAccountNo,
      bankIfsc: s.bankIfsc,
      upiId: s.upiId,
    })),
  );
});

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await requireEffectivePermission(PERM.PROCUREMENT_MANAGE);
  const body = await req.json();
  const parsed = supplierSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const created = await withSerializableTransaction(async (tx) => {
    const company = await getCompany();
    const existing = await tx.supplier.findFirst({
      where: { companyId: company.id, name: { equals: parsed.data.name, mode: "insensitive" }, deletedAt: null },
      select: { id: true, name: true },
    });
    if (existing) {
      throw new ServiceError(`Supplier "${existing.name}" already exists`, 409);
    }
    return createSupplier(tx, parsed.data, company.id, user.id);
  });
  revalidatePath("/suppliers");
  revalidatePath("/m/suppliers");
  return json(created, { status: 201 });
});

// ── Bulk CSV import ─────────────────────────────────────────────
// PUT /api/suppliers with { items: [...] } creates multiple suppliers
// in one pass. Skips duplicates (by name + phone) and returns a summary.

export const PUT = apiHandler(async (req: NextRequest) => {
  const user = await requirePermission(PERM.PROCUREMENT_MANAGE);
  const company = await getCompany();
  const body = await req.json();
  const items: unknown = body.items;
  if (!Array.isArray(items)) {
    return json({ error: "Expected { items: [...] } array" }, { status: 400 });
  }

  // dryRun reports what would be created without writing (the onboarding preview).
  const dryRun = body.dryRun === true;
  const results = {
    created: 0,
    wouldCreate: 0,
    skipped: 0,
    skippedRows: [] as { row: number; name: string }[],
    errors: [] as { row: number; error: string }[],
  };

  for (let i = 0; i < items.length; i++) {
    const row = i + 1;
    const parsed = supplierSchema.safeParse(items[i]);
    if (!parsed.success) {
      results.errors.push({ row, error: parsed.error.issues[0]?.message ?? "Invalid input" });
      continue;
    }
    // Same name is a duplicate only when the phone agrees (or one side has none) —
    // two different "Ramesh" suppliers must both land.
    const sameName = await prisma.supplier.findMany({
      where: { companyId: company.id, name: { equals: parsed.data.name, mode: "insensitive" }, deletedAt: null },
      select: { phone: true },
    });
    if (sameName.some((s) => samePartyPhone(s.phone, parsed.data.phone))) {
      results.skipped++;
      results.skippedRows.push({ row, name: parsed.data.name });
      continue;
    }
    if (dryRun) {
      results.wouldCreate++;
      continue;
    }
    try {
      await withSerializableTransaction(async (tx) => {
        await createSupplier(tx, parsed.data, company.id, user.id);
      });
      results.created++;
    } catch (err: unknown) {
      results.errors.push({ row: i + 1, error: err instanceof Error ? err.message : "Failed to create" });
    }
  }

  revalidatePath("/suppliers");
  revalidatePath("/m/suppliers");
  return json(results, { headers: dryRun ? { "X-Dry-Run": "1" } : undefined });
});
