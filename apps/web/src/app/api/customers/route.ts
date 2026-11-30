import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@nirman/db";
import { logAction } from "@nirman/services";
import { jsonBody, apiHandler, getCompany, json, customerSchema, requirePermission, requireEffectivePermission } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { samePartyPhone } from "@/lib/import-sheet";
import { withSerializableTransaction } from "@nirman/services";

export const GET = apiHandler(async () => {
  await requireEffectivePermission(PERM.SALES_VIEW);
  const company = await getCompany();
  const customers = await prisma.customer.findMany({
    take: 200,
    where: { companyId: company.id, deletedAt: null },
    orderBy: { name: "asc" },
    include: {
      _count: { select: { assetSales: { where: { companyId: company.id, status: "ACTIVE" } } } },
    },
  });
  return json(
    customers.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email,
      gstin: c.gstin,
      pan: c.pan,
      address: c.address,
      activeSales: c._count.assetSales,
    })),
  );
});

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await requireEffectivePermission(PERM.SALES_MANAGE);
  const body = await req.json();
  const parsed = customerSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const created = await withSerializableTransaction(async (tx) => {
    const company = await getCompany();
    const customer = await tx.customer.create({ data: { ...parsed.data, companyId: company.id } });
    await logAction(tx, {
      userId: user.id,
      action: "CUSTOMER_CREATE",
      entityType: "Customer",
      entityId: customer.id,
      after: { name: customer.name, phone: customer.phone, gstin: customer.gstin },
    });
    return customer;
  });
  revalidatePath("/sales");
  revalidatePath("/m/sales");
  revalidatePath("/m/customers");
    revalidatePath("/m/real-estate?tab=customers");
  return json(created, { status: 201 });
});

// ── Bulk CSV import ─────────────────────────────────────────────
// PUT /api/customers with { items: [...] } creates multiple customers
// in one pass. Skips duplicates (by name + phone) and returns a summary.

export const PUT = apiHandler(async (req: NextRequest) => {
  const user = await requirePermission(PERM.SALES_MANAGE);
  const company = await getCompany();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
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
    const parsed = customerSchema.safeParse(items[i]);
    if (!parsed.success) {
      results.errors.push({ row, error: parsed.error.issues[0]?.message ?? "Invalid input" });
      continue;
    }
    // Same name is a duplicate only when the phone agrees (or one side has none) —
    // two different "Ramesh" customers must both land.
    const sameName = await prisma.customer.findMany({
      where: { companyId: company.id, name: { equals: parsed.data.name, mode: "insensitive" }, deletedAt: null },
      select: { phone: true },
    });
    if (sameName.some((c) => samePartyPhone(c.phone, parsed.data.phone))) {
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
        const customer = await tx.customer.create({ data: { ...parsed.data, companyId: company.id } });
        await logAction(tx, {
          userId: user.id,
          companyId: company.id,
          action: "CUSTOMER_CREATE",
          entityType: "Customer",
          entityId: customer.id,
          after: { name: customer.name, phone: customer.phone, gstin: customer.gstin },
        });
      });
      results.created++;
    } catch (err: unknown) {
      results.errors.push({ row: i + 1, error: err instanceof Error ? err.message : "Failed to create" });
    }
  }

  revalidatePath("/sales");
  revalidatePath("/m/sales");
  revalidatePath("/m/customers");
    revalidatePath("/m/real-estate?tab=customers");
  return json(results, { headers: dryRun ? { "X-Dry-Run": "1" } : undefined });
});
