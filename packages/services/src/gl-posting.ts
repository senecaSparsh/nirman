import { prisma, type Prisma } from "@nirman/db";
import Decimal from "decimal.js";
import { logAction } from "./audit";
import { ServiceError } from "./errors";
import { nextSequenceNumber } from "./sequence";
import { consumePeriodOverride, isWithinLockedPeriod } from "./period-lock";

/**
 * General Ledger Posting Service — the accounting layer behind the costing.
 *
 * The stock ledger tracks quantities + MAC; the GL tracks the money. Every
 * financial mutation posts a BALANCED double-entry JournalEntry (Σ debits =
 * Σ credits). This lets an accountant close the books and produce a trial
 * balance, and it's where GST (input tax credit / output tax) is recorded.
 *
 * Posting happens INSIDE the same Prisma transaction as the source mutation
 * (e.g. receiveGoods posts the receipt journal entry in the same tx that
 * records the stock movement). If the mutation rolls back, the posting rolls
 * back too — the books never diverge from reality.
 *
 * Default chart of accounts (construction-industry):
 *   1000 Cash/Bank              (ASSET)
 *   1200 Accounts Receivable    (ASSET)
 *   1300 Inventory - Materials  (ASSET)
 *   1400 Input GST / ITC        (ASSET)   — recoverable tax paid on purchases
 *   1500 WIP - Project Costs    (ASSET)   — materials + labour capitalised into a project
 *   1700 Unsold Assets - Land   (ASSET)
 *   1800 Unsold Assets - Units  (ASSET)
 *   2000 Accounts Payable       (LIABILITY)
 *   2100 Output GST             (LIABILITY) — tax collected on sales, owed to the tax authority
 *   2400 TDS Payable            (LIABILITY) — tax deducted at source on subcontractor/supplier payments
 *   2500 Customer Deposits      (LIABILITY) — unearned revenue from property bookings
 *   2600 Retention Payable      (LIABILITY) — retention held from subcontractor RA bills
 *   4000 Sales Revenue          (REVENUE)
 *   5000 Cost of Goods Sold     (EXPENSE)
 *   6000 Operating Expenses     (EXPENSE)
 */

export const CHART_OF_ACCOUNTS = [
  { code: "1000", name: "Cash / Bank", type: "ASSET" as const },
  { code: "1050", name: "Petty Cash", type: "ASSET" as const },
  { code: "1060", name: "RERA Escrow Account", type: "ASSET" as const },
  { code: "1200", name: "Accounts Receivable", type: "ASSET" as const },
  { code: "1300", name: "Inventory - Materials", type: "ASSET" as const },
  { code: "1400", name: "Input GST / ITC", type: "ASSET" as const },
  { code: "1500", name: "WIP - Project Costs", type: "ASSET" as const },
  { code: "1600", name: "Advances to Subcontractors", type: "ASSET" as const },
  { code: "1650", name: "Advances to Employees", type: "ASSET" as const },
  { code: "1660", name: "Vendor Refunds Receivable", type: "ASSET" as const },
  { code: "1700", name: "Unsold Assets - Land", type: "ASSET" as const },
  { code: "1800", name: "Unsold Assets - Built Units", type: "ASSET" as const },
  { code: "1900", name: "Equipment & Fixtures", type: "ASSET" as const },
  { code: "1910", name: "Accumulated Depreciation - Equipment", type: "ASSET" as const },
  { code: "1950", name: "Inter-Company Receivable", type: "ASSET" as const },
  { code: "1960", name: "TDS Receivable - Rent", type: "ASSET" as const },
  { code: "1961", name: "TDS Receivable - Sales", type: "ASSET" as const },
  { code: "2000", name: "Accounts Payable", type: "LIABILITY" as const },
  { code: "2050", name: "Inter-Company Payable", type: "LIABILITY" as const },
  { code: "2100", name: "Output GST", type: "LIABILITY" as const },
  { code: "2200", name: "Salaries Payable", type: "LIABILITY" as const },
  { code: "2250", name: "PF Payable", type: "LIABILITY" as const },
  { code: "2300", name: "Security Deposits Payable", type: "LIABILITY" as const },
  { code: "2350", name: "ESI Payable", type: "LIABILITY" as const },
  { code: "2400", name: "TDS Payable", type: "LIABILITY" as const },
  { code: "2450", name: "Profession Tax Payable", type: "LIABILITY" as const },
  { code: "2500", name: "Customer Deposits - Unearned Revenue", type: "LIABILITY" as const },
  { code: "2600", name: "Retention Payable - Subcontractor", type: "LIABILITY" as const },
  { code: "2700", name: "Broker Commission Payable", type: "LIABILITY" as const },
  { code: "2800", name: "Reimbursements Payable", type: "LIABILITY" as const },
  { code: "3000", name: "Retained Earnings", type: "EQUITY" as const },
  { code: "3100", name: "Opening Balance Equity", type: "EQUITY" as const },
  { code: "4000", name: "Sales Revenue", type: "REVENUE" as const },
  { code: "4100", name: "Cost Recovery - Scrap Sales", type: "CONTRA_EXPENSE" as const },
  { code: "4200", name: "Inter-Company Sales Revenue", type: "REVENUE" as const },
  { code: "4300", name: "Round-Off Income/Expense", type: "REVENUE" as const },
  { code: "4400", name: "Gain on Asset Disposal", type: "REVENUE" as const },
  { code: "4450", name: "Late Payment Interest Income", type: "REVENUE" as const },
  { code: "5000", name: "Cost of Goods Sold", type: "EXPENSE" as const },
  { code: "5100", name: "Purchase Price Variance", type: "EXPENSE" as const },
  { code: "5500", name: "Inventory Shrinkage Expense", type: "EXPENSE" as const },
  { code: "6000", name: "Operating Expenses", type: "EXPENSE" as const },
  { code: "6100", name: "Salaries & Wages Expense", type: "EXPENSE" as const },
  { code: "6200", name: "Brokerage & Commission Expense", type: "EXPENSE" as const },
  { code: "6300", name: "Loss on Asset Disposal", type: "EXPENSE" as const },
  { code: "6400", name: "Depreciation Expense", type: "EXPENSE" as const },
  { code: "6450", name: "Bad Debts Written Off", type: "EXPENSE" as const },
  { code: "6500", name: "BOCW Cess Expense", type: "EXPENSE" as const },
];

/** Account code constants — used by posting functions so codes are typo-proof. */
export const ACCT = {
  CASH: "1000",
  PETTY_CASH: "1050",
  // RERA-designated project account — allottee money for escrowed projects
  // sits here, not in operating cash (S.4(2)(l)(D): 70% must stay for
  // construction until certified withdrawn).
  ESCROW: "1060",
  AR: "1200",
  INVENTORY: "1300",
  INPUT_GST: "1400",
  WIP: "1500",
  ADVANCE_TO_SUB: "1600",
  ADVANCE_TO_EMP: "1650",
  VENDOR_REFUND_RECEIVABLE: "1660",
  LAND_ASSET: "1700",
  UNIT_ASSET: "1800",
  EQUIPMENT_ASSET: "1900",
  ACCUM_DEPRECIATION: "1910", // Contra-asset: accumulated depreciation on equipment
  IC_RECEIVABLE: "1950",
  IC_SALES_REVENUE: "4200",
  TDS_RECEIVABLE: "1960",
  TDS_RECEIVABLE_SALES: "1961",
  AP: "2000",
  IC_PAYABLE: "2050",
  OUTPUT_GST: "2100",
  SALARIES_PAYABLE: "2200",
  PF_PAYABLE: "2250",
  SECURITY_DEPOSITS_PAYABLE: "2300",
  ESI_PAYABLE: "2350",
  TDS_PAYABLE: "2400",
  PROFESSION_TAX_PAYABLE: "2450",
  CUSTOMER_DEPOSIT: "2500",
  RETENTION_PAYABLE: "2600",
  BROKER_PAYABLE: "2700",
  REIMBURSEMENTS_PAYABLE: "2800",
  RETAINED_EARNINGS: "3000",
  OPENING_EQUITY: "3100",
  SALES_REVENUE: "4000",
  COST_RECOVERY: "4100",
  ROUND_OFF: "4300",
  GAIN_ON_DISPOSAL: "4400",
  INTEREST_INCOME: "4450",
  BAD_DEBTS: "6450",
  COGS: "5000",
  PPV: "5100",
  INVENTORY_SHRINKAGE: "5500",
  OPERATING_EXPENSE: "6000",
  SALARIES_EXPENSE: "6100",
  BROKERAGE_EXPENSE: "6200",
  LOSS_ON_DISPOSAL: "6300",
  DEPRECIATION_EXPENSE: "6400",
  BOCW_CESS_EXPENSE: "6500",
} as const;

/**
 * Seed the default chart of accounts for a company. Idempotent — skips
 * accounts that already exist. Call on first boot (or from a migration).
 * Safe to re-run.
 */
export async function seedChartOfAccounts(companyId: string) {
  for (const a of CHART_OF_ACCOUNTS) {
    await prisma.glAccount.upsert({
      where: { companyId_code: { companyId, code: a.code } },
      create: { companyId, code: a.code, name: a.name, type: a.type, isSystem: true },
      update: { name: a.name, type: a.type, isSystem: true },
    });
  }
}

/**
 * Ensure a single system account exists for a tenant — for account codes
 * added to the chart AFTER a company's books were already seeded. Idempotent
 * upsert; safe to call inside any posting transaction.
 */
export async function ensureGlAccount(
  tx: Prisma.TransactionClient,
  companyId: string,
  code: string,
) {
  const def = CHART_OF_ACCOUNTS.find((a) => a.code === code);
  if (!def) throw new ServiceError(`No chart-of-accounts definition for code ${code}`, 500);
  await tx.glAccount.upsert({
    where: { companyId_code: { companyId, code } },
    create: { companyId, code, name: def.name, type: def.type, isSystem: true },
    update: {},
  });
}

/** Default expense categories a construction company needs from day one. */
const DEFAULT_EXPENSE_CATEGORIES = [
  { name: "Travel & Fuel", gl: "6000" },
  { name: "Meals & Refreshments", gl: "6000" },
  { name: "Tools & Consumables", gl: "6000" },
  { name: "Site Materials (Minor)", gl: "6000" },
  { name: "Transport & Freight", gl: "6000" },
  { name: "Mobile & Internet", gl: "6000" },
  { name: "Office Supplies", gl: "6000" },
  { name: "Staff Welfare", gl: "6100" },
] as const;

/**
 * Seed the minimum a fresh company needs to be usable: chart of accounts,
 * expense categories, and a default warehouse stock location. Idempotent —
 * safe to re-run; skips rows that already exist.
 *
 * Why at creation time (not lazily): the first financial posting may come
 * from ANY approval path (a claim approval, a GRN) — if the GL isn't
 * seeded yet, that posting fails with "missing GL accounts". Seeding at
 * bootstrap means the tenant is functional before anyone opens /finance.
 */
export async function seedCompanyDefaults(companyId: string) {
  await seedChartOfAccounts(companyId);

  for (const c of DEFAULT_EXPENSE_CATEGORIES) {
    const existing = await prisma.expenseCategory.findFirst({
      where: { companyId, name: c.name },
      select: { id: true },
    });
    if (!existing) {
      await prisma.expenseCategory.create({
        data: { companyId, name: c.name, glAccountCode: c.gl, isActive: true },
      });
    }
  }

  const hasLocation = await prisma.stockLocation.findFirst({
    where: { companyId, deletedAt: null },
    select: { id: true },
  });
  if (!hasLocation) {
    await prisma.stockLocation.create({
      data: { companyId, type: "COMPANY_WAREHOUSE", name: "Main Store" },
    });
  }

  // Every project needs a site store — created automatically for new
  // projects (POST /api/projects), this backfills any that predate that.
  const projectsWithoutStore = await prisma.project.findMany({
    where: {
      companyId,
      deletedAt: null,
      stockLocations: { none: { type: "PROJECT_SITE", deletedAt: null } },
    },
    select: { id: true, name: true },
  });
  for (const p of projectsWithoutStore) {
    await prisma.stockLocation.create({
      data: { companyId, projectId: p.id, type: "PROJECT_SITE", name: `${p.name} Site Store` },
    });
  }
}

export interface JournalLineInput {
  accountCode: string;
  debit: Decimal | number | string;
  credit: Decimal | number | string;
  entityType?: string;
  entityId?: string;
  memo?: string;
}

export interface PostJournalInput {
  companyId: string;
  sourceType: string;
  sourceId?: string;
  /** Links a reversal JE to the exact entry it reverses — multi-JE docs can't
   *  dedupe on doc-level sourceId alone. */
  reversalOfId?: string;
  memo?: string;
  postedById?: string;
  lines: JournalLineInput[];
  entryDate?: Date; // optional — defaults to now; used by backfill scripts to post historical entries
}

/**
 * Post a balanced journal entry inside a transaction. Validates Σ debits =
 * Σ credits (throws on imbalance — never silently post an unbalanced entry).
 * Returns the created JournalEntry.
 */
export async function postJournalEntry(
  tx: Prisma.TransactionClient,
  input: PostJournalInput,
) {
  const lines = input.lines.map((l) => ({
    accountCode: l.accountCode,
    debit: new Decimal(l.debit),
    credit: new Decimal(l.credit),
    entityType: l.entityType,
    entityId: l.entityId,
    memo: l.memo,
  }));

  const totalDebit = lines.reduce((s, l) => s.plus(l.debit), new Decimal(0));
  const totalCredit = lines.reduce((s, l) => s.plus(l.credit), new Decimal(0));
  if (!totalDebit.equals(totalCredit)) {
    throw new ServiceError(
      `Unbalanced journal entry: debits ${totalDebit} ≠ credits ${totalCredit} (${input.sourceType})`,
    );
  }
  // An entry with no movement is meaningless — reject it.
  if (totalDebit.isZero()) {
    return null;
  }

  // Defensive: ensure all account codes exist in GlAccount before creating lines.
  // If the database was reset (db:push) without re-seeding, or a company was
  // seeded before an account was added to the chart, the posting would fail
  // the FK constraint on JournalLine.accountId. Self-heal known system
  // accounts via ensureGlAccount (idempotent upsert); a code that isn't in
  // CHART_OF_ACCOUNTS at all is a caller bug — still throw for that.
  // Also resolves accountCode → accountId (GlAccount PK changed from code to
  // id for multi-tenant support — each company has its own chart).
  const accountCodes = [...new Set(lines.map((l) => l.accountCode))];
  const glAccounts = await tx.glAccount.findMany({
    where: { companyId: input.companyId, code: { in: accountCodes } },
    select: { id: true, code: true },
  });
  if (glAccounts.length < accountCodes.length) {
    const found = new Set(glAccounts.map((g) => g.code));
    const missing = accountCodes.filter((c) => !found.has(c));
    const unknown = missing.filter((c) => !CHART_OF_ACCOUNTS.some((a) => a.code === c));
    if (unknown.length > 0) {
      throw new ServiceError(
        `Unknown GL account code(s) [${unknown.join(", ")}] — not in the chart of accounts. Add a CHART_OF_ACCOUNTS entry or fix the caller.`,
      );
    }
    // Seed the missing system accounts into this company's chart, then re-read.
    for (const code of missing) {
      await ensureGlAccount(tx, input.companyId, code);
    }
    const healed = await tx.glAccount.findMany({
      where: { companyId: input.companyId, code: { in: accountCodes } },
      select: { id: true, code: true },
    });
    glAccounts.length = 0;
    glAccounts.push(...healed);
  }
  const codeToId = new Map(glAccounts.map((g) => [g.code, g.id]));

  const d = input.entryDate ?? new Date();

  // Period lock — once the CA files the month's returns, no entry may post
  // into it again. Reversals are dated today, so they pass; a backdated
  // edit into a filed month is what this stops.
  const company = await tx.company.findUnique({ where: { id: input.companyId }, select: { glLockedUntil: true } });
  if (company?.glLockedUntil && isWithinLockedPeriod(d, company.glLockedUntil)) {
    // Soft lock: a one-shot ClosedPeriodOverride granted by an OWNER lets this
    // one entry through and is consumed + audited here.
    const overridden = await consumePeriodOverride(tx, {
      companyId: input.companyId,
      entryDate: d,
      actorId: input.postedById,
    });
    if (!overridden) {
      throw new ServiceError(
        `Books locked through ${company.glLockedUntil.toISOString().slice(0, 10)} — cannot post an entry dated ${d.toISOString().slice(0, 10)}. An OWNER can grant a one-time override (with a logged reason) or unlock the period.`,
        423,
      );
    }
  }

  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = `JE-${ymd}-`;
  const entryNumber = await nextSequenceNumber(tx, prefix, 5);

  const entry = await tx.journalEntry.create({
    data: {
      entryNumber,
      entryDate: d,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      reversalOfId: input.reversalOfId ?? null,
      memo: input.memo,
      companyId: input.companyId,
      postedById: input.postedById,
      status: "POSTED",
      totalDebit,
      totalCredit,
      lines: {
        create: lines.map((l) => ({
          accountId: codeToId.get(l.accountCode)!,
          debit: l.debit,
          credit: l.credit,
          entityType: l.entityType,
          entityId: l.entityId,
          memo: l.memo,
        })),
      },
    },
    include: { lines: true },
  });

  await logAction(tx, {
    userId: input.postedById,
    companyId: input.companyId,
    action: "JOURNAL_ENTRY_POST",
    entityType: "JournalEntry",
    entityId: entry.id,
    after: { entryNumber, sourceType: input.sourceType, sourceId: input.sourceId, totalDebit: totalDebit.toString() },
  });

  return entry;
}

/**
 * Reverse a previously posted journal entry by creating a mirror entry
 * with debits and credits swapped. Used when a source transaction is
 * deleted (e.g. project cost removed) — the original entry stays as a
 * historical record, and the reversal brings the books back in line.
 *
 * The `sourceId` of the reversal is set to the original entry's `sourceId`
 * so they can be paired in reports.
 */
export async function reverseJournalEntry(
  tx: Prisma.TransactionClient,
  originalEntryId: string,
  opts: { postedById?: string; memo?: string },
) {
  const original = await tx.journalEntry.findUnique({
    where: { id: originalEntryId },
    include: { lines: { include: { account: { select: { code: true } } } } },
  });
  if (!original) throw new ServiceError("Journal entry not found — cannot reverse", 404);
  // A reversal is itself a JE with an _REVERSAL source type — reversing it
  // again would un-reverse (the original event posts twice). Block at the
  // boundary rather than trusting every caller's status guard.
  if (original.sourceType.endsWith("_REVERSAL")) {
    throw new ServiceError("Cannot reverse a reversal entry — void the source document instead", 400);
  }
  // Only one reversal per entry — dedupe on the reversal link, not the doc
  // sourceId (one doc can carry several JEs: revenue + COGS, e.g.).
  const alreadyReversed = await tx.journalEntry.findFirst({
    where: { reversalOfId: original.id },
    select: { id: true, entryNumber: true },
  });
  if (alreadyReversed) {
    throw new ServiceError(`Journal entry ${original.entryNumber} is already reversed (${alreadyReversed.entryNumber})`, 409);
  }
  if (original.status !== "POSTED") {
    throw new ServiceError(`Cannot reverse a journal entry in status ${original.status}`, 400);
  }
  if (original.lines.length === 0) return null;

  // Swap debits and credits
  const reversedLines: JournalLineInput[] = original.lines.map((l) => ({
    accountCode: l.account.code,
    debit: l.credit,
    credit: l.debit,
    entityType: l.entityType ?? undefined,
    entityId: l.entityId ?? undefined,
  }));

  return postJournalEntry(tx, {
    companyId: original.companyId,
    sourceType: `${original.sourceType}_REVERSAL`,
    sourceId: original.sourceId ?? undefined,
    reversalOfId: original.id,
    memo: opts.memo ?? `Reversal of ${original.entryNumber}`,
    postedById: opts.postedById,
    lines: reversedLines,
  });
}

// ───────────────────────────────────────────────────────────
//  Domain-specific posting helpers. Each mirrors a business event
//  and encodes the correct double-entry. Call these from inside the
//  matching service transaction so the books post atomically.
// ───────────────────────────────────────────────────────────

/**
 * PO Receipt: capitalise materials into inventory, recognise recoverable
 * input GST, and credit the supplier (Accounts Payable) for the full amount.
 *
 *   Dr Inventory - Materials   (subtotal = Σ qty × unitCost)
 *   Dr Input GST / ITC          (gst      = Σ qty × unitCost × gstRate/100)
 *   Cr Accounts Payable         (total    = subtotal + gst)
 */
export async function postPurchaseReceipt(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    purchaseOrderId: string;
    goodsReceiptId: string;
    postedById?: string;
    lines: { materialId: string; qty: Decimal; unitCost: Decimal; gstRate: Decimal }[];
  },
) {
  let subtotal = new Decimal(0);
  let gst = new Decimal(0);
  for (const l of opts.lines) {
    const lineSubtotal = new Decimal(l.qty).times(new Decimal(l.unitCost));
    const lineGst = lineSubtotal.times(new Decimal(l.gstRate)).div(100).toDecimalPlaces(2);
    subtotal = subtotal.plus(lineSubtotal);
    gst = gst.plus(lineGst);
  }
  const total = subtotal.plus(gst);

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PO_RECEIPT",
    sourceId: opts.goodsReceiptId,
    memo: `Goods receipt against PO`,
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.INVENTORY, debit: subtotal, credit: 0, entityType: "PurchaseOrder", entityId: opts.purchaseOrderId, memo: "Materials received" },
      { accountCode: ACCT.INPUT_GST, debit: gst, credit: 0, memo: "Input GST (ITC)" },
      { accountCode: ACCT.AP, debit: 0, credit: total, entityType: "PurchaseOrder", entityId: opts.purchaseOrderId, memo: "Payable to supplier" },
    ],
  });
}

/**
 * Material Issue to project: move cost from inventory into WIP.
 *
 *   Dr WIP - Project Costs   (totalCost = Σ qty × MAC)
 *   Cr Inventory - Materials  (totalCost)
 */
export async function postMaterialIssue(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    materialIssueId: string;
    projectId: string;
    postedById?: string;
    totalCost: Decimal;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_ISSUE",
    sourceId: opts.materialIssueId,
    memo: "Materials issued to project",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.WIP, debit: opts.totalCost, credit: 0, entityType: "Project", entityId: opts.projectId },
      { accountCode: ACCT.INVENTORY, debit: 0, credit: opts.totalCost, entityType: "MaterialIssue", entityId: opts.materialIssueId },
    ],
  });
}

/**
 * WIP Capitalization: move completed production costs from WIP into the
 * finished asset account. This is the MISSING DEBIT side of the unit sale —
 * postAssetSale credits UNIT_ASSET (1800) on sale, but nothing ever debited
 * it. This function is called when a unit transitions to AVAILABLE, moving
 * its accumulated production cost from WIP (1500) to Unsold Assets - Units
 * (1800).
 *
 *   Dr Unsold Assets - Units  (1800)   [costBasis]
 *   Cr WIP - Project Costs    (1500)   [costBasis]
 *
 * Idempotent by design — the caller checks `BuiltUnit.capitalizedAmount`
 * and only posts the delta (productionCost - capitalizedAmount). If the
 * delta is zero, postJournalEntry returns null (no entry posted).
 */
export async function postWipCapitalization(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    builtUnitId: string;
    projectId: string;
    costBasis: Decimal;
    postedById?: string;
    entryDate?: Date; // optional — used by backfill to post historical entries
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "WIP_CAPITALIZATION",
    sourceId: opts.builtUnitId,
    memo: "WIP capitalized — unit completed",
    postedById: opts.postedById,
    entryDate: opts.entryDate,
    lines: [
      { accountCode: ACCT.UNIT_ASSET, debit: opts.costBasis, credit: 0, entityType: "BuiltUnit", entityId: opts.builtUnitId },
      { accountCode: ACCT.WIP, debit: 0, credit: opts.costBasis, entityType: "Project", entityId: opts.projectId },
    ],
  });
}

/**
 * Renovation Capitalization: move capitalised renovation costs from WIP into
 * the asset account (LAND_ASSET for land parcels, UNIT_ASSET for built units).
 * Called by completeRenovation() — the individual renovation costs were already
 * posted to WIP via postRenovationCost() as they were incurred. This function
 * moves them out of WIP and into the permanent asset account.
 *
 *   Dr Unsold Assets - Land  (1700)   [capitalisedCost]   — for land parcels
 *   Dr Unsold Assets - Units (1800)   [capitalisedCost]   — for built units
 *   Cr WIP - Project Costs    (1500)   [capitalisedCost]
 *
 * Only called for capitalisable renovation types (not REPAIR, which is expensed).
 */
export async function postRenovationCapitalization(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    renovationProjectId: string;
    assetType: "LAND" | "BUILT_UNIT";
    assetId: string;
    projectId?: string | null;
    amount: Decimal;
    postedById?: string;
  },
) {
  const assetAccount = opts.assetType === "LAND" ? ACCT.LAND_ASSET : ACCT.UNIT_ASSET;
  const entityType = opts.assetType === "LAND" ? "LandParcel" : "BuiltUnit";
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "RENOVATION_CAPITALIZATION",
    sourceId: opts.renovationProjectId,
    memo: `Renovation capitalised — ${opts.assetType === "LAND" ? "land parcel" : "built unit"}`,
    postedById: opts.postedById,
    lines: [
      { accountCode: assetAccount, debit: opts.amount, credit: 0, entityType, entityId: opts.assetId },
      { accountCode: ACCT.WIP, debit: 0, credit: opts.amount, entityType: "RenovationProject", entityId: opts.renovationProjectId },
    ],
  });
}

/**
 * Scrap Generation: record the value of internally generated scrap material
 * added to stock. The scrap is valued at a user-specified (or auto-calculated)
 * unit cost, typically lower than the source material's MAC.
 *
 * For project-linked scrap: credit WIP (1500) — the scrap value is recovered
 * from the project's work-in-progress, reducing the project's capitalized cost.
 *
 * For standalone scrap (no project): credit OPERATING_EXPENSE (6000) — the
 * scrap value is treated as a contra-expense (reduction of operating costs),
 * NOT as revenue. Revenue is recognized at SALE time via postMaterialSale()
 * which credits COST_RECOVERY (4100). Crediting revenue at generation time
 * would violate the revenue recognition principle.
 *
 *   Dr Inventory - Materials  (1300)   [totalValue]
 *   Cr WIP - Project Costs    (1500)   [totalValue]   — if project-linked
 *   Cr Operating Expenses     (6000)   [totalValue]   — if standalone
 */
export async function postScrapGeneration(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    scrapGenerationId: string;
    projectId?: string;
    totalValue: Decimal;
    postedById?: string;
  },
) {
  const value = new Decimal(opts.totalValue);
  if (value.isZero()) return null;

  const creditAccount = opts.projectId ? ACCT.WIP : ACCT.OPERATING_EXPENSE;

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SCRAP_GENERATION",
    sourceId: opts.scrapGenerationId,
    memo: opts.projectId
      ? "Scrap generated — cost recovered from WIP"
      : "Scrap material generated — cost recovery",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.INVENTORY, debit: value, credit: 0, entityType: "ScrapGeneration", entityId: opts.scrapGenerationId },
      { accountCode: creditAccount, debit: 0, credit: value, entityType: opts.projectId ? "Project" : "ScrapGeneration", entityId: opts.projectId ?? opts.scrapGenerationId },
    ],
  });
}

/**
 * Material Issue to department (cost center): move cost from inventory into
 * Operating Expenses. Department issues are NOT capitalised — a department is
 * an ongoing operational cost center (Boiler, Dryer, Workshop, …), not a
 * build, so its consumption is expensed in the period it occurs.
 *
 *   Dr Operating Expenses     (totalCost = Σ qty × MAC)
 *   Cr Inventory - Materials  (totalCost)
 */
export async function postMaterialIssueToDepartment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    materialIssueId: string;
    departmentId: string;
    postedById?: string;
    totalCost: Decimal;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_ISSUE_DEPARTMENT",
    sourceId: opts.materialIssueId,
    memo: "Materials issued to department",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.OPERATING_EXPENSE, debit: opts.totalCost, credit: 0, entityType: "Department", entityId: opts.departmentId },
      { accountCode: ACCT.INVENTORY, debit: 0, credit: opts.totalCost, entityType: "MaterialIssue", entityId: opts.materialIssueId },
    ],
  });
}

/**
 * Asset Sale: recognise revenue + receivable, and relieve the asset at cost (COGS).
 *
 *   Dr Accounts Receivable        (salePrice + gstAmount)
 *   Cr Sales Revenue              (salePrice)
 *   Cr Output GST                 (gstAmount)         — only if gstAmount > 0
 *   Dr Cost of Goods Sold         (costBasis)
 *   Cr Unsold Assets (Land/Unit)  (costBasis)
 */
export async function postAssetSale(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    assetType: "LAND" | "BUILT_UNIT" | "PROJECT";
    salePrice: Decimal;
    costBasis: Decimal;
    gstAmount?: Decimal;
    postedById?: string;
  },
) {
  const assetAcct = opts.assetType === "LAND" ? ACCT.LAND_ASSET : ACCT.UNIT_ASSET;
  const gst = opts.gstAmount ? new Decimal(opts.gstAmount) : new Decimal(0);
  const receivable = new Decimal(opts.salePrice).plus(gst);
  // Revenue leg (with Output GST if applicable)
  const revenueLines: JournalLineInput[] = [
    { accountCode: ACCT.AR, debit: receivable, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Receivable from customer" },
    { accountCode: ACCT.SALES_REVENUE, debit: 0, credit: opts.salePrice, memo: "Sales revenue" },
  ];
  if (gst.gt(0)) {
    revenueLines.push({ accountCode: ACCT.OUTPUT_GST, debit: 0, credit: gst, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Output GST on sale" });
  }
  await postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "ASSET_SALE",
    sourceId: opts.assetSaleId,
    memo: `Sale of ${opts.assetType === "LAND" ? "land" : "built unit"}`,
    postedById: opts.postedById,
    lines: revenueLines,
  });
  // COGS leg (relieve the asset at its cost basis)
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "ASSET_SALE_COGS",
    sourceId: opts.assetSaleId,
    memo: `COGS on ${opts.assetType === "LAND" ? "land" : "unit"} sale`,
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.COGS, debit: opts.costBasis, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId },
      { accountCode: assetAcct, debit: 0, credit: opts.costBasis, entityType: "AssetSale", entityId: opts.assetSaleId },
    ],
  });
}

/**
 * Payment received against an asset sale: settle the receivable into cash.
 *
 *   Dr Cash / Bank        (amount)
 *   Cr Accounts Receivable (amount)
 */
/**
 * The cash account a sale's money lands in. RERA-designated projects hold
 * allottee receipts in the escrow account (1060) — S.4(2)(l)(D) keeps 70%
 * there until certified withdrawn — not in operating cash. Falls back to
 * Cash / Bank when the project has no designated account.
 */
async function saleCashAccount(tx: Prisma.TransactionClient, assetSaleId: string): Promise<string> {
  const sale = await tx.assetSale.findUnique({
    where: { id: assetSaleId },
    select: { project: { select: { escrowAccountNo: true } } },
  });
  return sale?.project?.escrowAccountNo ? ACCT.ESCROW : ACCT.CASH;
}

export async function postPaymentReceived(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    paymentId: string;
    amount: Decimal;
    /** Economic date of the payment — a backdated collection posts a
     *  backdated entry (the period lock rejects dates in locked months). */
    entryDate?: Date;
    postedById?: string;
  },
) {
  const cashAccount = await saleCashAccount(tx, opts.assetSaleId);
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PAYMENT_RECEIVED",
    sourceId: opts.paymentId,
    memo: "Payment received against sale",
    entryDate: opts.entryDate,
    postedById: opts.postedById,
    lines: [
      { accountCode: cashAccount, debit: opts.amount, credit: 0, entityType: "AssetSalePayment", entityId: opts.paymentId },
      { accountCode: ACCT.AR, debit: 0, credit: opts.amount, entityType: "AssetSale", entityId: opts.assetSaleId },
    ],
  });
}

/**
 * Late-payment interest received on a sale installment: interest income is
 * recognised immediately (accrual — it was earned over the overdue period),
 * never parked in customer deposits.
 *
 *   Dr Cash / Bank                    (interest)
 *   Cr 4450 Late Payment Interest Income
 */
export async function postLateInterestReceived(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    paymentId: string;
    amount: Decimal;
    /** GST rate on the underlying supply (e.g. 5 on CLP under-construction).
     *  Delayed-payment interest is consideration → GST-taxable; the collected
     *  amount is treated as GST-inclusive and split base/output-GST. */
    gstRate?: Decimal | number;
    entryDate?: Date; // see postPaymentReceived — the collection's real date
    postedById?: string;
  },
) {
  // GST-inclusive split: for a CLP sale at 5%, interest of ₹100 carries
  // ₹4.76 output GST + ₹95.24 income. Completed/registered units (gstRate 0)
  // book the full amount as income — no supply, no GST.
  const rate = new Decimal(opts.gstRate ?? 0);
  const gstLeg = rate.gt(0)
    ? opts.amount.times(rate).div(rate.plus(100)).toDecimalPlaces(2)
    : new Decimal(0);
  const incomeLeg = opts.amount.minus(gstLeg);
  const cashAccount = await saleCashAccount(tx, opts.assetSaleId);

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PAYMENT_RECEIVED",
    sourceId: opts.paymentId,
    memo: "Late-payment interest received",
    entryDate: opts.entryDate,
    postedById: opts.postedById,
    lines: [
      { accountCode: cashAccount, debit: opts.amount, credit: 0, entityType: "AssetSalePayment", entityId: opts.paymentId, memo: "Late interest collected" },
      { accountCode: ACCT.INTEREST_INCOME, debit: 0, credit: incomeLeg, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "RERA late-payment interest" },
      ...(gstLeg.gt(0)
        ? [{ accountCode: ACCT.OUTPUT_GST, debit: 0 as const, credit: gstLeg, entityType: "AssetSale" as const, entityId: opts.assetSaleId, memo: "GST on delayed-payment interest" }]
        : []),
    ],
  });
}

/**
 * Waived installment on a COMPLETED sale — the AR was booked at completion,
 * so the write-off must close the receivable leg: Dr Bad Debts / Cr AR.
 */
export async function postBadDebtWriteOff(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    amount: Decimal;
    memo?: string;
    postedById?: string;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "ASSET_SALE",
    sourceId: opts.assetSaleId,
    memo: opts.memo ?? "Installment waived — bad debt write-off",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.BAD_DEBTS, debit: opts.amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Installment waived" },
      { accountCode: ACCT.AR, debit: 0, credit: opts.amount, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Receivable released" },
    ],
  });
}

/**
 * Customer deposit received against an asset sale: record the cash inflow as a
 * LIABILITY (unearned revenue). Revenue + COGS are NOT recognised yet — that
 * happens in `postAssetSale` when the sale completes.
 *
 *   Dr Cash / Bank            (depositAmount)
 *   Cr Customer Deposits       (depositAmount)
 */
export async function postDepositReceived(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    amount: Decimal;
    entryDate?: Date; // the deposit's real receipt date when backdated
    postedById?: string;
  },
) {
  const cashAccount = await saleCashAccount(tx, opts.assetSaleId);
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "ASSET_SALE_DEPOSIT",
    sourceId: opts.assetSaleId,
    memo: "Customer deposit received (sale pending)",
    entryDate: opts.entryDate,
    postedById: opts.postedById,
    lines: [
      { accountCode: cashAccount, debit: opts.amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Deposit cash received" },
      { accountCode: ACCT.CUSTOMER_DEPOSIT, debit: 0, credit: opts.amount, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Customer deposit liability" },
    ],
  });
}

/**
 * Refund a customer deposit when a sale is cancelled before completion.
 * Reverses the original deposit entry.
 *
 *   Dr Customer Deposits       (depositAmount)
 *   Cr Cash / Bank             (depositAmount)
 */
export async function postDepositRefund(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    amount: Decimal;
    postedById?: string;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "ASSET_SALE_DEPOSIT_REFUND",
    sourceId: opts.assetSaleId,
    memo: "Customer deposit refunded (sale cancelled)",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.CUSTOMER_DEPOSIT, debit: opts.amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Reverse deposit liability" },
      { accountCode: await saleCashAccount(tx, opts.assetSaleId), debit: 0, credit: opts.amount, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Deposit refund to customer" },
    ],
  });
}

/**
 * Reverse a payment received against an asset sale (e.g. cheque bounce after
 * completion). Reverses the original postPaymentReceived entry.
 *
 *   Dr Accounts Receivable     (amount)  — restore the receivable
 *   Cr Cash / Bank             (amount)  — remove the phantom cash
 */
export async function postPaymentReversal(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    paymentId: string;
    amount: Decimal;
    postedById?: string;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PAYMENT_REVERSAL",
    sourceId: opts.paymentId,
    memo: "Payment reversed (cheque bounce after completion)",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.AR, debit: opts.amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Restore receivable (cheque bounced)" },
      { accountCode: await saleCashAccount(tx, opts.assetSaleId), debit: 0, credit: opts.amount, entityType: "AssetSalePayment", entityId: opts.paymentId, memo: "Reverse cash from bounced cheque" },
    ],
  });
}

/**
 * Payment received against a material sale: settle the receivable into cash.
 *
 *   Dr Cash / Bank        (amount)
 *   Cr Accounts Receivable (amount)
 */
export async function postMaterialSalePayment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    materialSaleId: string;
    paymentId: string;
    amount: Decimal;
    /** Buyer-side TDS deducted from the payment — recoverable via 26AS.
     *  The receivable settles the full AR; cash gets only what arrived. */
    tdsAmount?: Decimal | number;
    entryDate?: Date; // the collection's real date when backdated
    postedById?: string;
  },
) {
  const tds = new Decimal(opts.tdsAmount ?? 0);
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_SALE_PAYMENT",
    sourceId: opts.paymentId,
    memo: tds.gt(0) ? "Payment received against material sale (net of buyer TDS)" : "Payment received against material sale",
    entryDate: opts.entryDate,
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.CASH, debit: opts.amount, credit: 0, entityType: "MaterialSalePayment", entityId: opts.paymentId },
      ...(tds.gt(0) ? [{ accountCode: ACCT.TDS_RECEIVABLE_SALES, debit: tds, credit: new Decimal(0), entityType: "MaterialSalePayment", entityId: opts.paymentId }] : []),
      { accountCode: ACCT.AR, debit: 0, credit: opts.amount.plus(tds), entityType: "MaterialSale", entityId: opts.materialSaleId },
    ],
  });
}

/**
 * Material Sale: sell inventory items to a customer.
 * Relieve inventory at MAC (COGS), recognise revenue + receivable + output GST.
 *
 *   Dr Accounts Receivable        (totalAmount = subtotal + gstTotal)
 *   Cr Sales Revenue              (subtotal)
 *   Cr Output GST                 (gstTotal)           — only if gstTotal > 0
 *   Dr Cost of Goods Sold         (totalCost = Σ qty × MAC)
 *   Cr Inventory - Materials      (totalCost)
 */
export async function postMaterialSale(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    materialSaleId: string;
    subtotal: Decimal;
    gstTotal: Decimal;
    roundOff?: Decimal;
    totalCost: Decimal;
    /** Portion of subtotal from scrap-material lines — credited to Cost Recovery instead of Sales Revenue */
    scrapSubtotal?: Decimal;
    postedById?: string;
  },
) {
  const gst = new Decimal(opts.gstTotal);
  const roundOff = new Decimal(opts.roundOff ?? 0);
  const receivable = new Decimal(opts.subtotal).plus(gst).plus(roundOff);
  const scrapSubtotal = new Decimal(opts.scrapSubtotal ?? 0);
  const regularSubtotal = new Decimal(opts.subtotal).minus(scrapSubtotal);
  // Revenue leg — split scrap revenue (Cost Recovery) from regular sales revenue
  const revenueLines: JournalLineInput[] = [
    { accountCode: ACCT.AR, debit: receivable, credit: 0, entityType: "MaterialSale", entityId: opts.materialSaleId, memo: "Receivable from material sale" },
  ];
  if (regularSubtotal.gt(0)) {
    revenueLines.push({ accountCode: ACCT.SALES_REVENUE, debit: 0, credit: regularSubtotal, memo: "Material sales revenue" });
  }
  if (scrapSubtotal.gt(0)) {
    revenueLines.push({ accountCode: ACCT.COST_RECOVERY, debit: 0, credit: scrapSubtotal, memo: "Scrap sale — cost recovery" });
  }
  if (gst.gt(0)) {
    revenueLines.push({ accountCode: ACCT.OUTPUT_GST, debit: 0, credit: gst, entityType: "MaterialSale", entityId: opts.materialSaleId, memo: "Output GST on material sale" });
  }
  if (!roundOff.isZero()) {
    // Positive roundOff → credit round-off income; negative → debit round-off expense
    if (roundOff.gt(0)) {
      revenueLines.push({ accountCode: ACCT.ROUND_OFF, debit: 0, credit: roundOff, memo: "Round-off on material sale" });
    } else {
      revenueLines.push({ accountCode: ACCT.ROUND_OFF, debit: roundOff.abs(), credit: 0, memo: "Round-off on material sale" });
    }
  }
  await postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_SALE",
    sourceId: opts.materialSaleId,
    memo: "Material inventory sale",
    postedById: opts.postedById,
    lines: revenueLines,
  });
  // COGS leg (relieve inventory at MAC)
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_SALE_COGS",
    sourceId: opts.materialSaleId,
    memo: "COGS on material sale",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.COGS, debit: opts.totalCost, credit: 0, entityType: "MaterialSale", entityId: opts.materialSaleId },
      { accountCode: ACCT.INVENTORY, debit: 0, credit: opts.totalCost, entityType: "MaterialSale", entityId: opts.materialSaleId },
    ],
  });
}

/**
 * Material Sale Return (credit note): reverses ONLY the returned portion —
 * revenue, output GST, and COGS are credited back proportionally. The kept
 * portion of the sale stays on the books untouched.
 *
 *   Dr Sales Revenue                  (returned regular subtotal)
 *   Dr Cost Recovery                  (returned scrap subtotal)
 *   Dr Output GST                     (returned gst)
 *   Cr Accounts Receivable            (returned total)
 *
 *   Dr Inventory                      (returned cost at sale-time MAC)
 *   Cr Cost of Goods Sold             (returned cost)
 */
export async function postMaterialSaleReturn(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    saleReturnId: string;
    materialSaleId: string;
    subtotal: Decimal;
    gstTotal: Decimal;
    totalCost: Decimal;
    scrapSubtotal?: Decimal;
    postedById?: string;
  },
) {
  const gst = new Decimal(opts.gstTotal);
  const receivable = new Decimal(opts.subtotal).plus(gst);
  const scrapSubtotal = new Decimal(opts.scrapSubtotal ?? 0);
  const regularSubtotal = new Decimal(opts.subtotal).minus(scrapSubtotal);

  const revenueLines: JournalLineInput[] = [
    { accountCode: ACCT.AR, debit: 0, credit: receivable, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId, memo: "Credit note — receivable reversed" },
  ];
  if (regularSubtotal.gt(0)) {
    revenueLines.push({ accountCode: ACCT.SALES_REVENUE, debit: regularSubtotal, credit: 0, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId, memo: "Revenue reversed on return" });
  }
  if (scrapSubtotal.gt(0)) {
    revenueLines.push({ accountCode: ACCT.COST_RECOVERY, debit: scrapSubtotal, credit: 0, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId, memo: "Scrap cost-recovery reversed on return" });
  }
  if (gst.gt(0)) {
    revenueLines.push({ accountCode: ACCT.OUTPUT_GST, debit: gst, credit: 0, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId, memo: "Output GST reversed on return" });
  }
  await postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "MATERIAL_SALE_RETURN",
    sourceId: opts.saleReturnId,
    memo: `Credit note for material sale return`,
    postedById: opts.postedById,
    lines: revenueLines,
  });
  if (new Decimal(opts.totalCost).gt(0)) {
    await postJournalEntry(tx, {
      companyId: opts.companyId,
      sourceType: "MATERIAL_SALE_RETURN_COGS",
      sourceId: opts.saleReturnId,
      memo: "COGS reversal on material sale return",
      postedById: opts.postedById,
      lines: [
        { accountCode: ACCT.INVENTORY, debit: opts.totalCost, credit: 0, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId },
        { accountCode: ACCT.COGS, debit: 0, credit: opts.totalCost, entityType: "MaterialSaleReturn", entityId: opts.saleReturnId },
      ],
    });
  }
}

/**
 * Project Cost (labour/overhead/etc.): capitalise into WIP, credit cash.
 *
 *   Dr WIP - Project Costs   (amount)
 *   Cr Cash / Bank            (amount)
 */
export async function postProjectCost(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    projectCostId: string;
    projectId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PROJECT_COST",
    sourceId: opts.projectCostId,
    memo: "Project cost capitalised into WIP",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.WIP, debit: opts.amount, credit: 0, entityType: "Project", entityId: opts.projectId },
      { accountCode: ACCT.CASH, debit: 0, credit: opts.amount, entityType: "ProjectCost", entityId: opts.projectCostId },
    ],
  });
}

/**
 * RA Bill Approval (subcontractor billing): capitalise the gross contractor
 * work into WIP, and credit the payable side — net payable to AP, TDS to TDS
 * Payable, retention to Retention Payable, advance recovery + other deductions
 * to AP (reducing the subcontractor's payable).
 *
 *   Dr WIP - Project Costs          (grossAmount)
 *   Cr Accounts Payable             (netPayable + advanceRecovery + otherDeductions)
 *   Cr TDS Payable                  (tdsAmount)
 *   Cr Retention Payable            (retentionAmount)
 */
export async function postRaBillApproval(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    raBillId: string;
    projectId: string;
    grossAmount: Decimal | number | string;
    netPayable: Decimal | number | string;
    tdsAmount: Decimal | number | string;
    retentionAmount: Decimal | number | string;
    advanceRecovery: Decimal | number | string;
    otherDeductions: Decimal | number | string;
    postedById?: string;
  },
) {
  const gross = new Decimal(opts.grossAmount);
  const net = new Decimal(opts.netPayable);
  const tds = new Decimal(opts.tdsAmount);
  const retention = new Decimal(opts.retentionAmount);
  const advance = new Decimal(opts.advanceRecovery);
  const other = new Decimal(opts.otherDeductions);
  // AP credit = net payable + other deductions (advance recovery goes to the advance asset account)
  const apCredit = net.plus(other);

  const lines: JournalLineInput[] = [
    { accountCode: ACCT.WIP, debit: gross, credit: 0, entityType: "RaBill", entityId: opts.raBillId, memo: "Contractor expense capitalised" },
  ];
  if (apCredit.gt(0)) {
    lines.push({ accountCode: ACCT.AP, debit: 0, credit: apCredit, entityType: "RaBill", entityId: opts.raBillId, memo: "Net payable + other deductions" });
  }
  if (advance.gt(0)) {
    lines.push({ accountCode: ACCT.ADVANCE_TO_SUB, debit: 0, credit: advance, entityType: "RaBill", entityId: opts.raBillId, memo: "Advance recovery — reduces advance asset" });
  }
  if (tds.gt(0)) {
    lines.push({ accountCode: ACCT.TDS_PAYABLE, debit: 0, credit: tds, entityType: "RaBill", entityId: opts.raBillId, memo: "TDS deducted at source" });
  }
  if (retention.gt(0)) {
    lines.push({ accountCode: ACCT.RETENTION_PAYABLE, debit: 0, credit: retention, entityType: "RaBill", entityId: opts.raBillId, memo: "Retention held" });
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "RA_BILL_APPROVAL",
    sourceId: opts.raBillId,
    memo: `RA Bill approval — contractor expense`,
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Renovation Cost: capitalise into WIP (for RENOVATION/ADDITION/VALUE_ADD)
 * or expense it (for REPAIR). Credit cash.
 *
 *   Capitalised:  Dr WIP - Project Costs   (amount)
 *                 Cr Cash / Bank            (amount)
 *   Expensed:     Dr Operating Expenses     (amount)
 *                 Cr Cash / Bank            (amount)
 */
export async function postRenovationCost(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    renovationCostId: string;
    renovationProjectId: string;
    projectId: string;
    amount: Decimal | number | string;
    capitalise: boolean; // true = capitalise into WIP, false = expense
    postedById?: string;
  },
) {
  const debitAccount = opts.capitalise ? ACCT.WIP : ACCT.OPERATING_EXPENSE;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "RENOVATION_COST",
    sourceId: opts.renovationCostId,
    memo: opts.capitalise ? "Renovation cost capitalised into WIP" : "Repair cost expensed",
    postedById: opts.postedById,
    lines: [
      { accountCode: debitAccount, debit: opts.amount, credit: 0, entityType: "RenovationProject", entityId: opts.renovationProjectId },
      { accountCode: ACCT.CASH, debit: 0, credit: opts.amount, entityType: "RenovationCost", entityId: opts.renovationCostId },
    ],
  });
}

/**
 * Operating Expense: expense it (not capitalised), credit cash or AP.
 *
 * Tax-aware, category-aware posting:
 *   Dr <expenseAccount>           (subtotal)        — defaults to 6000 Operating Expenses
 *   Dr Input GST / ITC  (1400)    (gstTotal)        — if GST present (recoverable)
 *   Cr Cash / Bank     (1000)     (paidAmount)      — when paid via cash/bank
 *   Cr Accounts Payable (2000)    (payableAmount)   — when on credit (payViaAp)
 *   Cr TDS Payable     (2400)     (tdsAmount)       — if TDS deducted from vendor payment
 *
 * `amount` is the grand total (subtotal + gst). For backward compatibility,
 * if subtotal/gst/tds are omitted, the entire `amount` is expensed and paid
 * in cash (the original behaviour).
 */
export async function postExpense(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    expenseId: string;
    amount: Decimal | number | string;
    /** Subtotal (ex-tax) portion. Defaults to `amount` (legacy behaviour). */
    subtotal?: Decimal | number | string;
    /** Total GST (CGST+SGST+IGST). Defaults to 0. Debited to Input GST/ITC. */
    gstTotal?: Decimal | number | string;
    /** TDS deducted. Defaults to 0. Credited to TDS Payable. */
    tdsAmount?: Decimal | number | string;
    /** Which TDS section — lands on the JE memo for challan reconciliation. */
    tdsSection?: string | null;
    /** GL expense account code for the subtotal. Defaults to 6000 Operating Expenses. */
    expenseAccountCode?: string;
    /** When true, credit Accounts Payable instead of Cash (vendor on credit). */
    payViaAp?: boolean;
    postedById?: string;
  },
) {
  const total = new Decimal(opts.amount);
  const subtotal = opts.subtotal != null ? new Decimal(opts.subtotal) : total;
  const gstTotal = opts.gstTotal != null ? new Decimal(opts.gstTotal) : new Decimal(0);
  const tdsAmount = opts.tdsAmount != null ? new Decimal(opts.tdsAmount) : new Decimal(0);
  const expenseAccount = opts.expenseAccountCode ?? ACCT.OPERATING_EXPENSE;

  // The credit (cash or AP) = total - tds. TDS goes to TDS Payable.
  const creditTotal = total.minus(tdsAmount);
  const creditAccount = opts.payViaAp ? ACCT.AP : ACCT.CASH;

  const lines: JournalLineInput[] = [
    { accountCode: expenseAccount, debit: subtotal, credit: 0, entityType: "Expense", entityId: opts.expenseId },
  ];
  if (gstTotal.gt(0)) {
    lines.push({ accountCode: ACCT.INPUT_GST, debit: gstTotal, credit: 0, entityType: "Expense", entityId: opts.expenseId });
  }
  if (tdsAmount.gt(0)) {
    lines.push({ accountCode: ACCT.TDS_PAYABLE, debit: 0, credit: tdsAmount, entityType: "Expense", entityId: opts.expenseId, memo: `TDS deducted${opts.tdsSection ? ` u/s ${opts.tdsSection.split("-")[0]}` : ""}` });
  }
  lines.push({ accountCode: creditAccount, debit: 0, credit: creditTotal, entityType: "Expense", entityId: opts.expenseId });

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EXPENSE",
    sourceId: opts.expenseId,
    memo: opts.payViaAp ? "Operating expense (on credit)" : "Operating expense",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Supplier Return (completed): relieve the payable at the billed price,
 * relieve inventory at moving-average cost (what physically left the
 * ledger), reverse the input GST on the billed amount, and plug the
 * price-vs-MAC basis difference to Purchase Price Variance.
 *
 *   Dr Accounts Payable        (total = billed subtotal + gst)
 *   Dr Purchase Price Variance (qty × (MAC − PO price))   — when MAC > PO
 *   Cr Inventory - Materials   (qty × MAC)
 *   Cr Input GST / ITC          (gst on billed price)
 *   Cr Purchase Price Variance (qty × (PO − MAC))          — when PO > MAC
 *
 * Without the PPV leg, returning stock bought at a price different from
 * today's MAC leaves GL inventory permanently different from the stock
 * ledger — the reconciliation flags it as unexplained drift.
 */
export async function postSupplierReturn(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    supplierReturnId: string;
    postedById?: string;
    lines: { qty: Decimal; unitCost: Decimal; gstRate: Decimal; mac?: Decimal }[];
  },
) {
  let billedSubtotal = new Decimal(0);
  let inventoryValue = new Decimal(0);
  let gst = new Decimal(0);
  for (const l of opts.lines) {
    const lineSubtotal = new Decimal(l.qty).times(new Decimal(l.unitCost));
    const lineGst = lineSubtotal.times(new Decimal(l.gstRate)).div(100).toDecimalPlaces(2);
    billedSubtotal = billedSubtotal.plus(lineSubtotal);
    inventoryValue = inventoryValue.plus(new Decimal(l.qty).times(new Decimal(l.mac ?? l.unitCost)));
    gst = gst.plus(lineGst);
  }
  const total = billedSubtotal.plus(gst);
  const ppv = inventoryValue.minus(billedSubtotal);

  const lines: JournalLineInput[] = [
    { accountCode: ACCT.AP, debit: total, credit: 0, entityType: "SupplierReturn", entityId: opts.supplierReturnId },
    { accountCode: ACCT.INVENTORY, debit: 0, credit: inventoryValue, entityType: "SupplierReturn", entityId: opts.supplierReturnId, memo: "Stock returned at moving-average cost" },
    { accountCode: ACCT.INPUT_GST, debit: 0, credit: gst, memo: "Reverse input GST" },
  ];
  if (ppv.gt(0)) {
    lines.push({ accountCode: ACCT.PPV, debit: ppv, credit: 0, entityType: "SupplierReturn", entityId: opts.supplierReturnId, memo: "Returned stock cost more than billed price" });
  } else if (ppv.lt(0)) {
    lines.push({ accountCode: ACCT.PPV, debit: 0, credit: ppv.abs(), entityType: "SupplierReturn", entityId: opts.supplierReturnId, memo: "Returned stock cost less than billed price" });
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SUPPLIER_RETURN",
    sourceId: opts.supplierReturnId,
    memo: "Return to supplier — credit note",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Supplier Payment: pay down accounts payable.
 *
 *   Dr Accounts Payable   (amount)      — reduces what we owe the supplier
 *   Cr Cash / Bank         (netPaid)    — money leaves the bank
 *   Cr TDS Payable         (tdsAmount)  — tax deducted at source, owed to tax authority
 *
 * When tdsAmount is 0, this simplifies to the standard Dr AP / Cr Cash.
 */
export async function postSupplierPayment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    supplierPaymentId: string;
    supplierId: string;
    amount: Decimal;
    tdsAmount?: Decimal;
    netPaidAmount?: Decimal;
    entryDate?: Date; // the payment's real date when backdated
    postedById?: string;
  },
) {
  const tds = opts.tdsAmount ?? new Decimal(0);
  const netPaid = opts.netPaidAmount ?? opts.amount;
  const lines: JournalLineInput[] = [
    { accountCode: ACCT.AP, debit: opts.amount, credit: 0, entityType: "SupplierPayment", entityId: opts.supplierPaymentId, memo: "Payable paid down" },
    { accountCode: ACCT.CASH, debit: 0, credit: netPaid, entityType: "SupplierPayment", entityId: opts.supplierPaymentId, memo: "Cash paid to supplier" },
  ];
  if (tds.gt(0)) {
    lines.push({ accountCode: ACCT.TDS_PAYABLE, debit: 0, credit: tds, entityType: "SupplierPayment", entityId: opts.supplierPaymentId, memo: "TDS deducted" });
  }
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SUPPLIER_PAYMENT",
    sourceId: opts.supplierPaymentId,
    memo: "Payment to supplier",
    entryDate: opts.entryDate,
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Supplier Invoice Approval: recognise the AP liability for an approved invoice.
 *
 * For services invoices (no GRN linked — no inventory was booked at receipt):
 *   Dr Operating Expense      (subtotal)
 *   Dr Input GST              (gstAmount)
 *   Cr Accounts Payable       (totalAmount)
 *
 * For goods invoices where a GRN already booked Dr Inventory / Cr AP, only the
 * variance (invoice total − GRN total) is posted to avoid double-counting AP.
 * A positive variance posts Dr Purchase Price Variance / Dr Input GST / Cr AP;
 * a negative variance posts the reverse.
 */
export async function postSupplierInvoice(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    supplierInvoiceId: string;
    subtotal: Decimal;
    gstAmount: Decimal;
    totalAmount: Decimal;
    isServicesInvoice: boolean; // true = no GRN, post full amount
    varianceTotal?: Decimal; // for goods invoices: invoice total − GRN total
    varianceSubtotal?: Decimal;
    varianceGst?: Decimal;
    postedById?: string;
  },
) {
  const lines: JournalLineInput[] = [];

  if (opts.isServicesInvoice) {
    // Full invoice — no GRN booked anything yet
    lines.push({ accountCode: ACCT.OPERATING_EXPENSE, debit: opts.subtotal, credit: 0, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Supplier invoice — expense" });
    if (opts.gstAmount.gt(0)) {
      lines.push({ accountCode: ACCT.INPUT_GST, debit: opts.gstAmount, credit: 0, memo: "Input GST (ITC)" });
    }
    lines.push({ accountCode: ACCT.AP, debit: 0, credit: opts.totalAmount, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Payable to supplier" });
  } else {
    // Goods invoice — only post the variance
    const variance = opts.varianceTotal ?? new Decimal(0);
    if (variance.eq(0)) return null; // no variance, nothing to post

    const varSub = opts.varianceSubtotal ?? new Decimal(0);
    const varGst = opts.varianceGst ?? new Decimal(0);

    if (variance.gt(0)) {
      // Invoice > GRN: additional cost. Expensed as Purchase Price Variance —
      // invoices carry no per-line material split, so repricing on-hand MAC
      // would need an invented allocation; a visible P&L line is honest and
      // keeps the GL↔stock-ledger invariant exact.
      lines.push({ accountCode: ACCT.PPV, debit: varSub, credit: 0, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Invoice price variance" });
      if (varGst.gt(0)) {
        lines.push({ accountCode: ACCT.INPUT_GST, debit: varGst, credit: 0, memo: "Input GST variance" });
      }
      lines.push({ accountCode: ACCT.AP, debit: 0, credit: variance, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Additional payable" });
    } else {
      // Invoice < GRN: reverse excess
      const absVar = variance.abs();
      const absSub = varSub.abs();
      const absGst = varGst.abs();
      lines.push({ accountCode: ACCT.AP, debit: absVar, credit: 0, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Reverse excess AP" });
      lines.push({ accountCode: ACCT.PPV, debit: 0, credit: absSub, entityType: "SupplierInvoice", entityId: opts.supplierInvoiceId, memo: "Invoice price variance (favourable)" });
      if (absGst.gt(0)) {
        lines.push({ accountCode: ACCT.INPUT_GST, debit: 0, credit: absGst, memo: "Reverse excess GST" });
      }
    }
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SUPPLIER_INVOICE",
    sourceId: opts.supplierInvoiceId,
    memo: "Supplier invoice approved",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Land Purchase: capitalise the land as an unsold asset, credit cash and/or AP.
 *
 * For immediate purchases (full payment at creation):
 *   Dr Unsold Assets - Land   (totalCost)
 *   Cr Cash / Bank             (totalCost)
 *
 * For staged purchases (BOOKED with token amount, balance paid later):
 *   Dr Unsold Assets - Land   (totalCost)
 *   Cr Cash / Bank             (cashPaid)      — token amount paid now
 *   Cr Accounts Payable        (totalCost − cashPaid) — balance owed to seller
 *
 * Subsequent payments via recordLandPurchasePayment() post:
 *   Dr Accounts Payable        (paymentAmount)
 *   Cr Cash / Bank             (paymentAmount)
 */
export async function postLandPurchase(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    landPurchaseId: string;
    totalCost: Decimal;
    cashPaid?: Decimal;
    /** Parcels whose cost feeds a project's WIP — set per parcel so a
     *  subdivided purchase can split its cost across projects (and land bank).
     *  Unit costing counts LandParcel.acquisitionCost per parcel.projectId,
     *  so each project-linked portion must debit WIP for the GL to agree.
     *  The non-project remainder stays a held Land Asset (1700). */
    wipAllocations?: { parcelId: string; amount: Decimal | number | string }[];
    postedById?: string;
  },
) {
  const cashPaid = opts.cashPaid ?? opts.totalCost;
  const payable = new Decimal(opts.totalCost).minus(new Decimal(cashPaid));

  const wipAllocations = opts.wipAllocations ?? [];
  const wipTotal = wipAllocations.reduce(
    (s, a) => s.plus(new Decimal(a.amount)),
    new Decimal(0),
  );
  const landBank = new Decimal(opts.totalCost).minus(wipTotal);

  const lines: JournalLineInput[] = [];
  for (const a of wipAllocations) {
    const amount = new Decimal(a.amount);
    if (amount.lte(0)) continue;
    lines.push({ accountCode: ACCT.WIP, debit: amount, credit: 0, entityType: "LandParcel", entityId: a.parcelId, memo: "Land capitalised into project WIP" });
  }
  if (landBank.gt(0)) {
    lines.push({ accountCode: ACCT.LAND_ASSET, debit: landBank, credit: 0, entityType: "LandPurchase", entityId: opts.landPurchaseId, memo: wipAllocations.length ? "Land bank portion (non-project parcels)" : "Land acquisition capitalised" });
  }
  lines.push({ accountCode: ACCT.CASH, debit: 0, credit: new Decimal(cashPaid), entityType: "LandPurchase", entityId: opts.landPurchaseId, memo: "Cash paid for land" });
  if (payable.gt(0)) {
    lines.push({ accountCode: ACCT.AP, debit: 0, credit: payable, entityType: "LandPurchase", entityId: opts.landPurchaseId, memo: "Balance payable to seller (staged purchase)" });
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "LAND_PURCHASE",
    sourceId: opts.landPurchaseId,
    memo: payable.gt(0) ? "Land acquisition capitalised (staged — token paid, balance on AP)" : "Land acquisition capitalised",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Land Cost Component accrual — capitalise an additional land cost
 * (one-off or a recurring occurrence that has fallen due) into the
 * Land Asset account, crediting Cash. Called with the DELTA only
 * (the amount by which postedAmount increased since last posting),
 * so each occurrence posts its own balanced entry as it accrues.
 *
 *   Dr Unsold Assets - Land   (delta)
 *   Cr Cash / Bank             (delta)
 */
export async function postLandCostComponent(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    landCostComponentId: string;
    landPurchaseId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.lte(0)) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "LAND_COST_COMPONENT",
    sourceId: opts.landCostComponentId,
    memo: "Land cost component accrual capitalised",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.LAND_ASSET, debit: amount, credit: 0, entityType: "LandPurchase", entityId: opts.landPurchaseId, memo: "Additional land cost capitalised" },
      { accountCode: ACCT.CASH, debit: 0, credit: amount, entityType: "LandCostComponent", entityId: opts.landCostComponentId, memo: "Cash paid for land cost" },
    ],
  });
}

/**
 * Payroll (processed): recognise the GROSS salary expense + employer PF
 * (an additional expense on top of gross), and book separate liabilities
 * for net pay, PF, ESI, profession tax, and TDS. This is the correct
 * gross-expense accounting treatment — the employer's wage cost is the
 * gross amount, and deductions (PF, ESI, profession tax, TDS) are
 * liabilities payable to the government, not reductions of the expense.
 * Employer PF is an additional employer cost (not deducted from the
 * employee's gross), so it's debited as extra salary expense and credited
 * to PF Payable alongside the employee portion.
 *
 *   Dr WIP - Project Costs         (project-tagged labour, per project)
 *   Dr Salaries & Wages Expense   (totalGross + employerPf − project labour)
 *   Cr Salaries Payable            (totalNet)
 *   Cr PF Payable                  (totalPF + employerPf)  — employee + employer PF
 *   Cr ESI Payable                 (totalESI)              — if totalESI > 0
 *   Cr Profession Tax Payable      (totalProfessionTax)    — if > 0
 *   Cr TDS Payable                 (totalTDS)             — if totalTDS > 0
 *   Cr Advances to Employees       (totalAdvanceRecovery) — if > 0
 *   Cr Salaries Payable            (otherDeductions)      — residual, if > 0
 *
 * Where otherDeductions = totalDeductions − PF − ESI − professionTax − TDS
 * − advanceRecovery (loans, penalties etc. — these are held in Salaries
 * Payable until settled, not as separate statutory liabilities). Advance
 * recoveries are different: the employee already received the cash at
 * issue, so the recovery reduces the Advances-to-Employees asset —
 * crediting a payable would leave a phantom balance that never settles.
 */
export async function postPayroll(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    payrollPeriodId: string;
    totalGross: Decimal | number | string;
    totalNet: Decimal | number | string;
    totalPF?: Decimal | number | string;
    totalEmployerPf?: Decimal | number | string;
    totalESI?: Decimal | number | string;
    totalProfessionTax?: Decimal | number | string;
    totalTDS?: Decimal | number | string;
    totalDeductions?: Decimal | number | string;
    /** Employee-advance recoveries inside totalDeductions — credited to the
     * Advances-to-Employees asset, not to a payable. */
    totalAdvanceRecovery?: Decimal | number | string;
    /** Gross-pay shares allocated to projects via attendance day-weights.
     *  These debit WIP (capitalised into the project) instead of Salaries
     *  Expense — the matching ProjectCost(LABOUR) rows carry the same amounts,
     *  so WIP GL and unit costing stay in lock-step. */
    projectLabour?: Map<string, Decimal>;
    postedById?: string;
  },
) {
  const totalGross = new Decimal(opts.totalGross);
  const totalNet = new Decimal(opts.totalNet);
  if (totalGross.isZero() && new Decimal(opts.totalEmployerPf ?? 0).isZero()) return null;

  const totalPF = new Decimal(opts.totalPF ?? 0);
  const totalEmployerPf = new Decimal(opts.totalEmployerPf ?? 0);
  const totalESI = new Decimal(opts.totalESI ?? 0);
  const totalProfessionTax = new Decimal(opts.totalProfessionTax ?? 0);
  const totalTDS = new Decimal(opts.totalTDS ?? 0);
  const totalDeductions = new Decimal(opts.totalDeductions ?? 0);
  const totalAdvanceRecovery = new Decimal(opts.totalAdvanceRecovery ?? 0);
  // Other deductions = totalDeductions − PF − ESI − professionTax − TDS
  // − advance recoveries (those credit the advance asset, not a payable)
  const otherDeductions = totalDeductions
    .minus(totalPF)
    .minus(totalESI)
    .minus(totalProfessionTax)
    .minus(totalTDS)
    .minus(totalAdvanceRecovery);

  // Employer PF is an additional expense on top of gross salary
  const totalExpense = totalGross.plus(totalEmployerPf);
  // Total PF payable = employee portion + employer portion
  const totalPfPayable = totalPF.plus(totalEmployerPf);

  // Project-tagged labour capitalises into WIP per project; only the
  // unallocated remainder (plus employer PF) stays as P&L salary expense.
  const labourToWip = [...(opts.projectLabour?.entries() ?? [])]
    .filter(([, amt]) => amt.gt(0));
  const wipTotal = labourToWip.reduce((s, [, amt]) => s.plus(amt), new Decimal(0));
  const expensePortion = totalExpense.minus(wipTotal);

  const lines: JournalLineInput[] = [];
  for (const [projectId, amt] of labourToWip) {
    lines.push({ accountCode: ACCT.WIP, debit: amt, credit: 0, entityType: "Project", entityId: projectId, memo: "Site labour capitalised to project" });
  }
  if (expensePortion.gt(0)) {
    lines.push({ accountCode: ACCT.SALARIES_EXPENSE, debit: expensePortion, credit: 0, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "Salary expense + employer PF (non-project)" });
  }
  lines.push({ accountCode: ACCT.SALARIES_PAYABLE, debit: 0, credit: totalNet, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "Net pay payable to employees" });
  if (totalPfPayable.gt(0)) {
    lines.push({ accountCode: ACCT.PF_PAYABLE, debit: 0, credit: totalPfPayable, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "PF payable to EPFO (employee + employer)" });
  }
  if (totalESI.gt(0)) {
    lines.push({ accountCode: ACCT.ESI_PAYABLE, debit: 0, credit: totalESI, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "ESI payable to ESIC" });
  }
  if (totalProfessionTax.gt(0)) {
    lines.push({ accountCode: ACCT.PROFESSION_TAX_PAYABLE, debit: 0, credit: totalProfessionTax, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "Profession tax payable to state" });
  }
  if (totalTDS.gt(0)) {
    lines.push({ accountCode: ACCT.TDS_PAYABLE, debit: 0, credit: totalTDS, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "TDS payable to Income Tax" });
  }
  if (totalAdvanceRecovery.gt(0)) {
    lines.push({ accountCode: ACCT.ADVANCE_TO_EMP, debit: 0, credit: totalAdvanceRecovery, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "Advance recovery — reduces advance asset" });
  }
  if (otherDeductions.gt(0)) {
    lines.push({ accountCode: ACCT.SALARIES_PAYABLE, debit: 0, credit: otherDeductions, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId, memo: "Other deductions (loans/advances)" });
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PAYROLL",
    sourceId: opts.payrollPeriodId,
    memo: "Payroll processed — gross salary expense",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Payroll settlement (paid): clear the Salaries Payable liability and
 * credit cash. Called when a PROCESSED payroll is marked PAID.
 *
 *   Dr Salaries Payable   (totalNet)
 *   Cr Cash / Bank         (totalNet)
 */
export async function postPayrollPayment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    payrollPeriodId: string;
    totalNet: Decimal | number | string;
    postedById?: string;
  },
) {
  const totalNet = new Decimal(opts.totalNet);
  if (totalNet.isZero()) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "PAYROLL_PAYMENT",
    sourceId: opts.payrollPeriodId,
    memo: "Payroll settled — salaries paid",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.SALARIES_PAYABLE, debit: totalNet, credit: 0, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId },
      { accountCode: ACCT.CASH, debit: 0, credit: totalNet, entityType: "PayrollPeriod", entityId: opts.payrollPeriodId },
    ],
  });
}

/**
 * Full-and-final accrual — an employee's exit settlement is booked the moment
 * it's agreed, even before the money moves: Dr Salaries & Wages (the cost is
 * labour, whether or not it went through a payroll period) / Cr Salaries
 * Payable. Settlement clears 2200 against Cash.
 */
export async function postFinalSettlementAccrual(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    employeeId: string;
    amount: Decimal;
    memo?: string;
    postedById?: string;
  },
) {
  if (opts.amount.lte(0)) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EMPLOYEE_EXIT",
    sourceId: opts.employeeId,
    memo: opts.memo ?? "Full-and-final settlement accrued",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.SALARIES_EXPENSE, debit: opts.amount, credit: 0, entityType: "Employee", entityId: opts.employeeId, memo: "Final settlement cost" },
      { accountCode: ACCT.SALARIES_PAYABLE, debit: 0, credit: opts.amount, entityType: "Employee", entityId: opts.employeeId, memo: "Settlement payable" },
    ],
  });
}

/** Cash leg of the F&F: Dr Salaries Payable / Cr Cash. */
export async function postFinalSettlementPayment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    employeeId: string;
    amount: Decimal;
    memo?: string;
    postedById?: string;
  },
) {
  if (opts.amount.lte(0)) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EMPLOYEE_EXIT",
    sourceId: opts.employeeId,
    memo: opts.memo ?? "Full-and-final settlement paid",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.SALARIES_PAYABLE, debit: opts.amount, credit: 0, entityType: "Employee", entityId: opts.employeeId, memo: "Settlement cleared" },
      { accountCode: ACCT.CASH, debit: 0, credit: opts.amount, entityType: "Employee", entityId: opts.employeeId, memo: "Settlement paid" },
    ],
  });
}

/**
 * Direct Purchase: capitalise materials into inventory, recognise input GST,
 * and credit Accounts Payable — same double-entry as a PO receipt but without
 * a formal PurchaseOrder. Used by the express/local purchase flow.
 *
 *   Dr Inventory - Materials   (subtotal = Σ qty × unitCost)
 *   Dr Input GST / ITC          (gst      = Σ qty × unitCost × gstRate/100)
 *   Cr Accounts Payable         (total    = subtotal + gst)
 */
export async function postDirectPurchase(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    directPurchaseId: string;
    postedById?: string;
    /** Credit AP when a supplier record exists (payable can be settled via
     *  SupplierPayment). A supplier-less purchase is a cash-market spot buy —
     *  there is no payment path for it, so crediting AP would leave an
     *  unpayable orphan on the payables ledger. */
    supplierId?: string | null;
    /** Paise-level rounding adjustment on the supplier bill — posts to the
     *  round-off account so AP/CASH equals the actual bill amount. */
    roundOff?: Decimal;
    lines: { qty: Decimal; unitCost: Decimal; gstRate: Decimal }[];
  },
) {
  let subtotal = new Decimal(0);
  let gst = new Decimal(0);
  for (const l of opts.lines) {
    const lineSubtotal = new Decimal(l.qty).times(new Decimal(l.unitCost));
    const lineGst = lineSubtotal.times(new Decimal(l.gstRate)).div(100).toDecimalPlaces(2);
    subtotal = subtotal.plus(lineSubtotal);
    gst = gst.plus(lineGst);
  }
  const roundOff = new Decimal(opts.roundOff ?? 0);
  const total = subtotal.plus(gst).plus(roundOff);
  if (total.isZero()) return null;

  const settleLeg = opts.supplierId
    ? { accountCode: ACCT.AP, debit: new Decimal(0), credit: total, entityType: "DirectPurchase", entityId: opts.directPurchaseId, memo: "Payable to supplier" }
    : { accountCode: ACCT.CASH, debit: new Decimal(0), credit: total, entityType: "DirectPurchase", entityId: opts.directPurchaseId, memo: "Paid in cash (spot purchase, no supplier)" };

  const lines: { accountCode: string; debit: Decimal; credit: Decimal; entityType?: string; entityId?: string; memo?: string }[] = [
    { accountCode: ACCT.INVENTORY, debit: subtotal, credit: new Decimal(0), entityType: "DirectPurchase", entityId: opts.directPurchaseId, memo: "Materials received (direct purchase)" },
    { accountCode: ACCT.INPUT_GST, debit: gst, credit: new Decimal(0), memo: "Input GST (ITC)" },
    settleLeg,
  ];
  if (!roundOff.isZero()) {
    // Positive roundOff on a purchase = extra cost → debit round-off;
    // negative = we owe less → credit round-off.
    lines.push({
      accountCode: ACCT.ROUND_OFF,
      debit: roundOff.gt(0) ? roundOff : new Decimal(0),
      credit: roundOff.gt(0) ? new Decimal(0) : roundOff.abs(),
      memo: "Round-off on direct purchase",
    });
  }

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "DIRECT_PURCHASE",
    sourceId: opts.directPurchaseId,
    memo: "Direct purchase — materials received",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Stock Count Adjustment: post the inventory variance to the GL.
 * Positive variance (stock appeared) → Dr Inventory, Cr Operating Expense (gain).
 * Negative variance (stock missing)  → Dr Inventory Shrinkage (5500), Cr Inventory.
 *
 * Losses are booked to a dedicated Inventory Shrinkage account (5500) so they
 * can be tracked separately from general operating expenses — useful for
 * insurance claims, audit trails, and shrinkage KPIs.
 *
 * The MAC of the adjusted stock is used as the unit cost so the GL reflects
 * the actual carrying value of the variance.
 */
export async function postStockAdjustment(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    stockCountId: string;
    postedById?: string;
    lines: { materialId: string; variance: Decimal; unitCost: Decimal }[];
  },
) {
  let gains = new Decimal(0);
  let losses = new Decimal(0);
  for (const l of opts.lines) {
    const v = new Decimal(l.variance);
    if (v.isZero()) continue;
    const value = v.abs().times(new Decimal(l.unitCost));
    if (v.gt(0)) gains = gains.plus(value);
    else losses = losses.plus(value);
  }
  if (gains.isZero() && losses.isZero()) return null;

  const lines: JournalLineInput[] = [];
  if (gains.gt(0)) {
    lines.push({ accountCode: ACCT.INVENTORY, debit: gains, credit: 0, entityType: "StockCount", entityId: opts.stockCountId, memo: "Stock count gain" });
    lines.push({ accountCode: ACCT.OPERATING_EXPENSE, debit: 0, credit: gains, entityType: "StockCount", entityId: opts.stockCountId, memo: "Inventory gain on count" });
  }
  if (losses.gt(0)) {
    lines.push({ accountCode: ACCT.INVENTORY_SHRINKAGE, debit: losses, credit: 0, entityType: "StockCount", entityId: opts.stockCountId, memo: "Inventory shrinkage (stock count loss)" });
    lines.push({ accountCode: ACCT.INVENTORY, debit: 0, credit: losses, entityType: "StockCount", entityId: opts.stockCountId, memo: "Stock count loss" });
  }
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "STOCK_ADJUSTMENT",
    sourceId: opts.stockCountId,
    memo: "Stock count reconciliation adjustment",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Equipment Acquisition: capitalise the equipment as a fixed asset and
 * credit cash (or AP if purchased on credit).
 *
 *   Dr Equipment & Fixtures   (acquisitionCost)
 *   Cr Cash / Bank             (acquisitionCost)
 */
/**
 * Transfer Shortage: record the GL impact of stock lost in transit.
 * The shortage qty left source via TRANSFER_OUT but never arrived at destination.
 * We write it off as inventory shrinkage at source.
 *
 *   Dr Inventory Shrinkage (5500)   shortageValue
 *   Cr Inventory - Materials (1300)  shortageValue
 */
/**
 * Inter-Company Stock Transfer GL Posting.
 *
 * When stock moves between companies at a transfer price (TP = source MAC + freight
 * + handling + markup), two journal entries are posted:
 *
 * SOURCE company (seller):
 *   Dr Inter-Company Receivable    transferPriceTotal
 *   Cr Inventory - Materials        sourceCostTotal (at source MAC)
 *   Cr Inter-Company Sales Revenue  markup (the true margin billed)
 *   Cr Cost Recovery                freight + handling billed (reimbursements, not margin)
 *
 * DESTINATION company (buyer):
 *   Dr Inventory - Materials        transferPriceTotal (at TP = new MAC)
 *   Cr Inter-Company Payable        transferPriceTotal
 *
 * `transferUnitPrice` is already all-in — computeTransferPrice allocates the
 * header freight + handling into each line's unit price (cost-weighted) — so
 * the GL total is Σ qty × TP and must NOT add the header charges again.
 *
 * Note: No GST is charged on inter-company stock transfers (same PAN/group).
 * If GST is applicable in a specific scenario, it should be added separately.
 */
export async function postInterCompanyTransfer(
  tx: Prisma.TransactionClient,
  opts: {
    transferId: string;
    sourceCompanyId: string;
    destCompanyId: string;
    postedById?: string;
    lines: {
      materialId: string;
      qty: Decimal;
      sourceUnitCost: Decimal;  // source MAC
      transferUnitPrice: Decimal; // TP per unit (all-in: cost + freight + handling + markup)
    }[];
    /** The margin component of the billed TP — true inter-company markup. */
    markup?: Decimal;
    /** The freight + handling component of the billed TP — cost recovery, not margin. */
    costRecovery?: Decimal;
  },
) {
  let sourceCostTotal = new Decimal(0);
  let transferPriceTotal = new Decimal(0);
  for (const l of opts.lines) {
    const qty = new Decimal(l.qty);
    sourceCostTotal = sourceCostTotal.plus(qty.times(new Decimal(l.sourceUnitCost)));
    transferPriceTotal = transferPriceTotal.plus(qty.times(new Decimal(l.transferUnitPrice)));
  }
  const markupTotal = transferPriceTotal.minus(sourceCostTotal);
  const costRecovery = new Decimal(opts.costRecovery ?? 0);
  // True margin = billed premium minus the reimbursements riding inside the TP.
  // Any rounding residue lands on markup so the entry always balances.
  const markupRevenue = markupTotal.minus(costRecovery);

  // ── Source company entry (sale at TP) ──
  const sourceLines: JournalLineInput[] = [
    { accountCode: ACCT.IC_RECEIVABLE, debit: transferPriceTotal, credit: 0, entityType: "StockTransfer", entityId: opts.transferId, memo: "Inter-company transfer sale" },
    { accountCode: ACCT.INVENTORY, debit: 0, credit: sourceCostTotal, entityType: "StockTransfer", entityId: opts.transferId, memo: "Stock issued for inter-company transfer" },
  ];
  if (markupRevenue.gt(0)) {
    sourceLines.push({ accountCode: ACCT.IC_SALES_REVENUE, debit: 0, credit: markupRevenue, entityType: "StockTransfer", entityId: opts.transferId, memo: "Inter-company transfer markup revenue" });
  }
  if (costRecovery.gt(0)) {
    sourceLines.push({ accountCode: ACCT.COST_RECOVERY, debit: 0, credit: costRecovery, entityType: "StockTransfer", entityId: opts.transferId, memo: "Inter-company freight/handling recovery" });
  }
  await postJournalEntry(tx, {
    companyId: opts.sourceCompanyId,
    sourceType: "STOCK_TRANSFER",
    sourceId: opts.transferId,
    memo: `Inter-company transfer (source) — ${opts.transferId}`,
    postedById: opts.postedById,
    lines: sourceLines,
  });

  // ── Destination company entry (purchase at TP) ──
  const destLines: JournalLineInput[] = [
    { accountCode: ACCT.INVENTORY, debit: transferPriceTotal, credit: 0, entityType: "StockTransfer", entityId: opts.transferId, memo: "Stock received from inter-company transfer" },
    { accountCode: ACCT.IC_PAYABLE, debit: 0, credit: transferPriceTotal, entityType: "StockTransfer", entityId: opts.transferId, memo: "Inter-company transfer payable" },
  ];
  await postJournalEntry(tx, {
    companyId: opts.destCompanyId,
    sourceType: "STOCK_TRANSFER",
    sourceId: opts.transferId,
    memo: `Inter-company transfer (destination) — ${opts.transferId}`,
    postedById: opts.postedById,
    lines: destLines,
  });
}

export async function postTransferShortage(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    transferId: string;
    postedById?: string;
    lines: { materialId: string; shortageQty: Decimal; unitCost: Decimal }[];
  },
) {
  let totalLoss = new Decimal(0);
  for (const l of opts.lines) {
    const qty = new Decimal(l.shortageQty);
    if (qty.isZero()) continue;
    totalLoss = totalLoss.plus(qty.times(new Decimal(l.unitCost)));
  }
  if (totalLoss.isZero()) return null;

  const lines: JournalLineInput[] = [
    { accountCode: ACCT.INVENTORY_SHRINKAGE, debit: totalLoss, credit: 0, entityType: "StockTransfer", entityId: opts.transferId, memo: "Transfer shortage (lost in transit)" },
    { accountCode: ACCT.INVENTORY, debit: 0, credit: totalLoss, entityType: "StockTransfer", entityId: opts.transferId, memo: "Transfer shortage stock write-off" },
  ];
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "STOCK_TRANSFER_SHORTAGE",
    sourceId: opts.transferId,
    memo: "Stock transfer shortage write-off",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Post opening-balance stock — the GL leg of a day-1/onboarding stock load.
 *
 *   Dr Inventory - Materials   (qty × unitCost)
 *   Cr Opening Balance Equity  (qty × unitCost)
 *
 * The stock leg is an OPENING_BALANCE movement recorded by the caller — this
 * function posts only the journal so both halves always stay paired.
 */
export async function postOpeningStock(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    materialId: string;
    qty: Decimal;
    unitCost: Decimal;
    postedById?: string;
  },
) {
  const value = new Decimal(opts.qty).times(new Decimal(opts.unitCost));
  if (value.lte(0)) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "OPENING",
    sourceId: opts.materialId,
    memo: "Opening stock balance",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.INVENTORY, debit: value, credit: 0, entityType: "Material", entityId: opts.materialId, memo: "Opening stock" },
      { accountCode: ACCT.OPENING_EQUITY, debit: 0, credit: value, entityType: "Material", entityId: opts.materialId, memo: "Opening stock offset" },
    ],
  });
}
export async function postEquipmentAcquisition(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    equipmentId: string;
    acquisitionCost: Decimal | number | string;
    postedById?: string;
  },
) {
  const cost = new Decimal(opts.acquisitionCost);
  if (cost.isZero()) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EQUIPMENT_ACQUISITION",
    sourceId: opts.equipmentId,
    memo: "Equipment acquired — capitalised as fixed asset",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.EQUIPMENT_ASSET, debit: cost, credit: 0, entityType: "Equipment", entityId: opts.equipmentId, memo: "Equipment capitalised" },
      { accountCode: ACCT.CASH, debit: 0, credit: cost, entityType: "Equipment", entityId: opts.equipmentId, memo: "Cash paid for equipment" },
    ],
  });
}

/**
 * Equipment Maintenance: expense the maintenance cost, credit cash.
 *
 *   Dr Operating Expenses   (cost)
 *   Cr Cash / Bank           (cost)
 */
export async function postEquipmentMaintenance(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    equipmentId: string;
    maintenanceId: string;
    cost: Decimal | number | string;
    postedById?: string;
  },
) {
  const cost = new Decimal(opts.cost);
  if (cost.isZero()) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EQUIPMENT_MAINTENANCE",
    sourceId: opts.maintenanceId,
    memo: "Equipment maintenance expensed",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.OPERATING_EXPENSE, debit: cost, credit: 0, entityType: "EquipmentMaintenance", entityId: opts.maintenanceId, memo: "Maintenance cost" },
      { accountCode: ACCT.CASH, debit: 0, credit: cost, entityType: "EquipmentMaintenance", entityId: opts.maintenanceId, memo: "Cash paid for maintenance" },
    ],
  });
}

/**
 * Post periodic depreciation for a single equipment asset.
 *
 * GL entry:
 *   Dr Depreciation Expense (6400)   depreciationAmount
 *   Cr Accumulated Depreciation (1910)  depreciationAmount
 *
 * This is the book entry for periodic depreciation. It does NOT change the
 * Equipment.currentValue — that field tracks the net book value which is
 * acquisitionCost − accumulatedDepreciation. The caller should update
 * Equipment.currentValue separately if needed.
 *
 * @param tx Prisma transaction client
 * @param opts.companyId Company owning the equipment
 * @param opts.equipmentId Equipment ID
 * @param opts.depreciationAmount Amount to depreciate (must be > 0)
 * @param opts.period Label for the period (e.g. "2026-03" for March 2026)
 * @param opts.postedById Optional user ID
 */
export async function postDepreciation(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    equipmentId: string;
    depreciationAmount: Decimal;
    period: string;
    postedById?: string;
  },
): Promise<void> {
  const amount = new Decimal(opts.depreciationAmount);
  if (!amount.gt(0)) return; // No depreciation to post

  await postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EQUIPMENT_DEPRECIATION",
    sourceId: opts.equipmentId,
    memo: `Depreciation for period ${opts.period}`,
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.DEPRECIATION_EXPENSE, debit: amount, credit: new Decimal(0), entityType: "Equipment", entityId: opts.equipmentId, memo: `Depreciation ${opts.period}` },
      { accountCode: ACCT.ACCUM_DEPRECIATION, debit: new Decimal(0), credit: amount, entityType: "Equipment", entityId: opts.equipmentId, memo: `Accumulated depreciation ${opts.period}` },
    ],
  });
}

/**
 * Equipment Retirement: relieve the fixed asset account at the equipment's
 * current (depreciated) value and recognise any disposal gain/loss against
 * cash received (defaults to 0 if no scrap value).
 *
 *   Dr Cash / Bank                  (scrapValue)
 *   Dr Loss on Asset Disposal (loss) (max(0, currentValue − scrapValue))
 *   Cr Equipment & Fixtures          (currentValue)
 *   Cr Gain on Asset Disposal (gain) (max(0, scrapValue − currentValue))
 */
export async function postEquipmentRetirement(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    equipmentId: string;
    currentValue: Decimal | number | string;
    scrapValue?: Decimal | number | string;
    postedById?: string;
  },
) {
  const currentValue = new Decimal(opts.currentValue);
  if (currentValue.isZero()) return null;
  const scrap = new Decimal(opts.scrapValue ?? 0);
  const loss = currentValue.gt(scrap) ? currentValue.minus(scrap) : new Decimal(0);
  const gain = scrap.gt(currentValue) ? scrap.minus(currentValue) : new Decimal(0);

  const lines: JournalLineInput[] = [
    { accountCode: ACCT.EQUIPMENT_ASSET, debit: 0, credit: currentValue, entityType: "Equipment", entityId: opts.equipmentId, memo: "Equipment retired" },
  ];
  if (scrap.gt(0)) {
    lines.push({ accountCode: ACCT.CASH, debit: scrap, credit: 0, entityType: "Equipment", entityId: opts.equipmentId, memo: "Scrap value received" });
  }
  if (loss.gt(0)) {
    lines.push({ accountCode: ACCT.LOSS_ON_DISPOSAL, debit: loss, credit: 0, entityType: "Equipment", entityId: opts.equipmentId, memo: "Loss on disposal" });
  }
  if (gain.gt(0)) {
    lines.push({ accountCode: ACCT.GAIN_ON_DISPOSAL, debit: 0, credit: gain, entityType: "Equipment", entityId: opts.equipmentId, memo: "Gain on disposal" });
  }
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EQUIPMENT_RETIREMENT",
    sourceId: opts.equipmentId,
    memo: "Equipment retired from service",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Equipment Sale: sell a fixed asset to a third party.
 * Disposal accounting — NOT the inventory pattern (no COGS / sales revenue;
 * the difference between proceeds and book value is gain/loss on disposal):
 *
 *   Dr Cash / Bank                    (salePrice + gst)
 *   Cr Equipment & Fixtures           (currentValue)
 *   Cr Output GST                     (gst if > 0)
 *   Cr Gain on Asset Disposal         (salePrice − currentValue, if positive)
 *   Dr Loss on Asset Disposal         (currentValue − salePrice, if positive)
 */
/**
 * Journal lines for a fixed-asset disposal. NOT the inventory-sale pattern —
 * there is no COGS or sales revenue; proceeds are cash in, the asset is
 * relieved at book value, and the difference is gain/loss on disposal.
 * Exported so the line set is unit-testable: debits must equal credits for
 * every (salePrice, currentValue) pair, else postJournalEntry rejects.
 */
export function buildEquipmentSaleLines(input: {
  equipmentId: string;
  salePrice: Decimal;
  currentValue: Decimal;
  gst: Decimal;
}): JournalLineInput[] {
  const { equipmentId, salePrice, currentValue, gst } = input;
  const lines: JournalLineInput[] = [];

  // Cash leg — total consideration received (price + GST)
  lines.push({ accountCode: ACCT.CASH, debit: salePrice.plus(gst), credit: 0, entityType: "Equipment", entityId: equipmentId, memo: "Equipment sale proceeds" });
  if (gst.gt(0)) {
    lines.push({ accountCode: ACCT.OUTPUT_GST, debit: 0, credit: gst, entityType: "Equipment", entityId: equipmentId, memo: "Output GST on equipment sale" });
  }

  // Asset relief — remove the fixed asset at book value
  if (currentValue.gt(0)) {
    lines.push({ accountCode: ACCT.EQUIPMENT_ASSET, debit: 0, credit: currentValue, entityType: "Equipment", entityId: equipmentId, memo: "Equipment relieved on sale" });
  }

  // Gain or loss on disposal
  const gain = salePrice.minus(currentValue);
  if (gain.gt(0)) {
    lines.push({ accountCode: ACCT.GAIN_ON_DISPOSAL, debit: 0, credit: gain, entityType: "Equipment", entityId: equipmentId, memo: "Gain on equipment sale" });
  } else if (gain.lt(0)) {
    lines.push({ accountCode: ACCT.LOSS_ON_DISPOSAL, debit: gain.abs(), credit: 0, entityType: "Equipment", entityId: equipmentId, memo: "Loss on equipment sale" });
  }
  return lines;
}

export async function postEquipmentSale(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    equipmentId: string;
    salePrice: Decimal | number | string;
    currentValue: Decimal | number | string;
    gstAmount?: Decimal | number | string;
    postedById?: string;
  },
) {
  const salePrice = new Decimal(opts.salePrice);
  const currentValue = new Decimal(opts.currentValue);
  const gst = new Decimal(opts.gstAmount ?? 0);
  if (salePrice.isZero() && currentValue.isZero()) return null;

  const lines = buildEquipmentSaleLines({ equipmentId: opts.equipmentId, salePrice, currentValue, gst });

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "EQUIPMENT_SALE",
    sourceId: opts.equipmentId,
    memo: "Equipment sold",
    postedById: opts.postedById,
    lines,
  });
}

/**
 * Security Deposit Received (tenancy activation): debit cash, credit the
 * security deposit liability (refundable to tenant on termination).
 *
 *   Dr Cash / Bank                    (deposit)
 *   Cr Security Deposits Payable       (deposit)
 */
export async function postSecurityDepositReceived(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    tenancyId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero()) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SECURITY_DEPOSIT_RECEIVED",
    sourceId: opts.tenancyId,
    memo: "Security deposit received from tenant",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.CASH, debit: amount, credit: 0, entityType: "Tenancy", entityId: opts.tenancyId, memo: "Deposit received" },
      { accountCode: ACCT.SECURITY_DEPOSITS_PAYABLE, debit: 0, credit: amount, entityType: "Tenancy", entityId: opts.tenancyId, memo: "Refundable deposit liability" },
    ],
  });
}

/**
 * Security Deposit Refunded (tenancy termination): reverse the deposit
 * liability, credit cash.
 *
 *   Dr Security Deposits Payable   (deposit)
 *   Cr Cash / Bank                  (deposit)
 */
export async function postSecurityDepositRefunded(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    tenancyId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero()) return null;
  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SECURITY_DEPOSIT_REFUNDED",
    sourceId: opts.tenancyId,
    memo: "Security deposit refunded to tenant",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.SECURITY_DEPOSITS_PAYABLE, debit: amount, credit: 0, entityType: "Tenancy", entityId: opts.tenancyId, memo: "Deposit liability cleared" },
      { accountCode: ACCT.CASH, debit: 0, credit: amount, entityType: "Tenancy", entityId: opts.tenancyId, memo: "Deposit refunded" },
    ],
  });
}

// ───────────────────────────────────────────────────────────
//  Reporting — trial balance + account ledger
// ───────────────────────────────────────────────────────────

/**
 * Trial balance: per account, sum of all posted journal lines.
 * Returns { code, name, type, debit, credit } with the running balance
 * (debit-positive for assets/expenses, credit-positive for liabilities/equity/revenue).
 *
 * Uses SQL groupBy for O(1) memory regardless of journal line count —
 * the aggregation happens in Postgres, not in JS.
 */
export async function trialBalance(companyId: string) {
  // Aggregate debit/credit sums per account at the DB level.
  const grouped = await prisma.journalLine.groupBy({
    by: ["accountId"],
    where: { journalEntry: { companyId, status: "POSTED" } },
    _sum: { debit: true, credit: true },
    orderBy: { accountId: "asc" },
  });

  // Fetch account metadata for the accounts that have entries.
  const accountIds = grouped.map((g) => g.accountId);
  const accounts = await prisma.glAccount.findMany({
    where: { id: { in: accountIds } },
    select: { id: true, code: true, name: true, type: true },
  });
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const result = grouped.map((g) => {
    const acct = accountMap.get(g.accountId);
    const debit = new Decimal(g._sum.debit ?? 0);
    const credit = new Decimal(g._sum.credit ?? 0);
    // Balance: for assets/expenses, balance = debit - credit; for liabilities/equity/revenue, credit - debit.
    const isDebitNormal = acct?.type === "ASSET" || acct?.type === "EXPENSE";
    const balance = isDebitNormal ? debit.minus(credit) : credit.minus(debit);
    return {
      code: acct?.code ?? "???",
      name: acct?.name ?? "Unknown",
      type: acct?.type ?? "UNKNOWN",
      debit,
      credit,
      balance,
    };
  });

  const totalDebit = result.reduce((s, a) => s.plus(a.debit), new Decimal(0));
  const totalCredit = result.reduce((s, a) => s.plus(a.credit), new Decimal(0));
  return { accounts: result, totalDebit, totalCredit, isBalanced: totalDebit.equals(totalCredit) };
}

/**
 * Account ledger: posted journal lines for a single account, newest first.
 * Supports cursor-based pagination + optional date range filter.
 *
 * Pass `cursor` (a journal line ID) to fetch the next page after that line.
 * Pass `limit` (default 100, max 500) to control page size.
 * Pass `startDate`/`endDate` to filter by entry date.
 */
export async function accountLedger(
  companyId: string,
  accountCode: string,
  opts?: {
    cursor?: string;
    limit?: number;
    startDate?: Date;
    endDate?: Date;
  },
) {
  const limit = Math.min(opts?.limit ?? 100, 500);
  // Resolve accountCode → accountId (GlAccount PK is now id, not code)
  const account = await prisma.glAccount.findUnique({
    where: { companyId_code: { companyId, code: accountCode } },
    select: { id: true },
  });
  if (!account) return { lines: [], hasMore: false, nextCursor: null };

  const where: Prisma.JournalLineWhereInput = {
    accountId: account.id,
    journalEntry: {
      companyId,
      status: "POSTED",
      ...(opts?.startDate || opts?.endDate
        ? {
            entryDate: {
              ...(opts?.startDate ? { gte: opts.startDate } : {}),
              ...(opts?.endDate ? { lte: opts.endDate } : {}),
            },
          }
        : {}),
    },
  };

  // Cursor pagination: fetch lines after the cursor line's (entryDate, id).
  // We use take+1 to detect if there are more rows.
  let cursorObj: { id: string } | undefined;
  if (opts?.cursor) {
    // The cursor is a journal line ID — we need to find its entry date to
    // paginate correctly. But since we order by entryDate desc, we can
    // use skip+take with cursor for a simpler approach.
    cursorObj = { id: opts.cursor };
  }

  const lines = await prisma.journalLine.findMany({
    where,
    include: { journalEntry: { select: { id: true, entryNumber: true, entryDate: true, sourceType: true, memo: true } } },
    orderBy: { journalEntry: { entryDate: "desc" } },
    take: limit + 1, // +1 to check if there are more
    ...(cursorObj
      ? { skip: 1, cursor: cursorObj }
      : {}),
  });

  const hasMore = lines.length > limit;
  const page = hasMore ? lines.slice(0, limit) : lines;
  const nextCursor = hasMore && page.length > 0 ? page[page.length - 1]!.id : null;

  return {
    lines: page.map((l) => ({
      id: l.id,
      journalEntryId: l.journalEntry.id,
      entryNumber: l.journalEntry.entryNumber,
      entryDate: l.journalEntry.entryDate,
      sourceType: l.journalEntry.sourceType,
      memo: l.memo ?? l.journalEntry.memo,
      debit: new Decimal(l.debit),
      credit: new Decimal(l.credit),
      entityType: l.entityType,
      entityId: l.entityId,
    })),
    hasMore,
    nextCursor,
  };
}

/**
 * NRV Write-Down: recognise an impairment loss when an asset's net
 * realizable value falls below its cost basis (IAS 2: lower of cost or NRV).
 *
 * For BuiltUnits: Dr OPERATING_EXPENSE (6000), Cr UNIT_ASSET (1800)
 * For LandParcels: Dr OPERATING_EXPENSE (6000), Cr LAND_ASSET (1700)
 *
 * Only posts the DELTA — if a previous write-down exists, only the
 * incremental amount is posted. If NRV has recovered, no reversal
 * entry is posted here (reversal is a manual accounting decision).
 *
 * Called by flagNrvWriteDowns() alongside the DB field update.
 */
export async function postNrvWriteDown(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    entityType: "BUILT_UNIT" | "LAND";
    entityId: string;
    writeDownAmount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.writeDownAmount);
  if (amount.isZero() || amount.isNegative()) return null;

  const creditAccount = opts.entityType === "BUILT_UNIT" ? ACCT.UNIT_ASSET : ACCT.LAND_ASSET;

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "NRV_WRITE_DOWN",
    sourceId: opts.entityId,
    memo: `NRV write-down — ${opts.entityType === "BUILT_UNIT" ? "built unit" : "land parcel"} impaired to NRV`,
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.OPERATING_EXPENSE, debit: amount, credit: 0, entityType: opts.entityType, entityId: opts.entityId, memo: "Impairment loss (NRV < cost)" },
      { accountCode: creditAccount, debit: 0, credit: amount, entityType: opts.entityType, entityId: opts.entityId, memo: "Asset written down to NRV" },
    ],
  });
}

/**
 * NRV Recovery: reverse a previous NRV write-down when NRV has recovered
 * (IAS 2.33 — reversal of a write-down is required when the circumstances
 * that caused it no longer exist, capped at the original write-down).
 *
 *   Dr UNIT_ASSET (1800) / LAND_ASSET (1700)   (restore carrying amount)
 *   Cr OPERATING_EXPENSE (6000)               (reverse impairment loss)
 *
 * Callers pass the recovered amount — typically the prior write-down or
 * the portion of it that is no longer needed.
 */
export async function postNrvRecovery(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    entityType: "BUILT_UNIT" | "LAND";
    entityId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero() || amount.isNegative()) return null;

  const debitAccount = opts.entityType === "BUILT_UNIT" ? ACCT.UNIT_ASSET : ACCT.LAND_ASSET;

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "NRV_RECOVERY",
    sourceId: opts.entityId,
    memo: `NRV write-down recovery — ${opts.entityType === "BUILT_UNIT" ? "built unit" : "land parcel"} NRV recovered`,
    postedById: opts.postedById,
    lines: [
      { accountCode: debitAccount, debit: amount, credit: 0, entityType: opts.entityType, entityId: opts.entityId, memo: "Restore asset to recovered NRV" },
      { accountCode: ACCT.OPERATING_EXPENSE, debit: 0, credit: amount, entityType: opts.entityType, entityId: opts.entityId, memo: "Reversal of impairment loss" },
    ],
  });
}

/**
 * Sale Expense (seller-borne): when a sale expense head is marked
 * "borne by SELLER", the seller absorbs the cost. This posts:
 *   Dr Operating Expense   (amount)
 *   Cr Cash / Bank          (amount)
 *
 * Expenses borne by CLIENT are added to the receivable (the client pays
 * them on top of the deal price) — no separate GL posting needed since
 * they're collected via AssetSalePayment. NA = no posting.
 */
export async function postSaleExpense(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    saleExpenseId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero() || amount.isNegative()) return null;

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "SALE_EXPENSE",
    sourceId: opts.saleExpenseId,
    memo: "Sale expense borne by seller",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.OPERATING_EXPENSE, debit: amount, credit: 0, entityType: "SaleExpense", entityId: opts.saleExpenseId, memo: "Sale expense (seller-borne)" },
      { accountCode: ACCT.CASH, debit: 0, credit: amount, entityType: "SaleExpense", entityId: opts.saleExpenseId, memo: "Cash paid for sale expense" },
    ],
  });
}

/**
 * Broker Commission (accrued): when a sale has a broker commission,
 * accrue the liability. The commission is recognised as an expense
 * with a payable to the broker (settled later when commissionPaid = true).
 *   Dr Brokerage & Commission Expense  (amount)
 *   Cr Broker Commission Payable        (amount)
 *
 * If commissionIsPartOfDeal = true, the commission is netted from the
 * sale proceeds (the broker gets paid from the sale collection) — still
 * accrued the same way, just settled from the receivable collection.
 */
export async function postBrokerCommission(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    amount: Decimal | number | string;
    /** Section 194H TDS on the commission (2% ≥ ₹20k/yr per payee). When
     *  present the payable splits: broker gets amount−tds, TDS Payable holds
     *  the deducted slice until the company deposits it. */
    tdsAmount?: Decimal | number | string | null;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero() || amount.isNegative()) return null;
  const tds = opts.tdsAmount != null ? new Decimal(opts.tdsAmount) : new Decimal(0);
  const netPayable = amount.minus(tds);
  if (netPayable.isNegative()) throw new ServiceError("Commission TDS exceeds the commission", 400);

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "BROKER_COMMISSION",
    sourceId: opts.assetSaleId,
    memo: "Broker commission accrued",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.BROKERAGE_EXPENSE, debit: amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Broker commission expense" },
      { accountCode: ACCT.BROKER_PAYABLE, debit: 0, credit: netPayable, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Commission payable to broker (net of TDS)" },
      ...(tds.gt(0) ? [{ accountCode: ACCT.TDS_PAYABLE, debit: 0, credit: tds, entityType: "AssetSale" as const, entityId: opts.assetSaleId, memo: "TDS u/s 194H deducted on commission" }] : []),
    ],
  });
}

/**
 * Broker Commission Paid: settle the broker payable with cash.
 *   Dr Broker Commission Payable  (amount)
 *   Cr Cash / Bank                 (amount)
 */
export async function postBrokerCommissionPaid(
  tx: Prisma.TransactionClient,
  opts: {
    companyId: string;
    assetSaleId: string;
    amount: Decimal | number | string;
    postedById?: string;
  },
) {
  const amount = new Decimal(opts.amount);
  if (amount.isZero() || amount.isNegative()) return null;

  return postJournalEntry(tx, {
    companyId: opts.companyId,
    sourceType: "BROKER_COMMISSION_PAID",
    sourceId: opts.assetSaleId,
    memo: "Broker commission paid",
    postedById: opts.postedById,
    lines: [
      { accountCode: ACCT.BROKER_PAYABLE, debit: amount, credit: 0, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Settle broker payable" },
      { accountCode: ACCT.CASH, debit: 0, credit: amount, entityType: "AssetSale", entityId: opts.assetSaleId, memo: "Cash paid to broker" },
    ],
  });
}
