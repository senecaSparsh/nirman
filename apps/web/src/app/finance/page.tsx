import { Suspense } from "react";
import { connection } from "next/server";
import { prisma } from "@nirman/db";
import {
  materialInventoryValue,
  unsoldAssetValue,
  projectPnl,
  seedChartOfAccounts,
  getExpenseBudgetVariance,
  statutoryOutstanding,
  STATUTORY_KINDS,
  type ExpenseBudgetVariance} from "@nirman/services";
import { getActingRole, getCompany, toNum, scopeWhere, getCurrentUser, getUserPermissions, getUserScope } from "@/lib/server";
import { canAutoApprove, canWaiveSelfApproval } from "@nirman/services";
import { PERM } from "@/lib/roles";
import { formatCurrency } from "@/lib/utils";
import { saleDuesSummary } from "@/lib/sale-dues";
import { PageHeader } from "@/components/page-header";
import { RefreshButton } from "@/components/refresh-button";
import { FinanceView } from "@/components/finance/finance-view";
import { SupplierInvoicesView } from "@/components/finance/supplier-invoices-view";
import { ExpensesView } from "@/components/expenses/expenses-view";
import { ExpenseClaimsView } from "@/components/expenses/expense-claims-view";
import { PettyCashView } from "@/components/expenses/petty-cash-view";
import { RecurringExpensesView } from "@/components/expenses/recurring-expenses-view";
import { ExpenseBudgetsView } from "@/components/expenses/expense-budgets-view";
import { SupplierPaymentsView } from "@/components/finance/supplier-payments-view";
import { StatutoryPaymentsView } from "@/components/finance/statutory-payments-view";
import { PageLoading } from "@/components/page-loading";
import { FinanceTabs } from "@/components/finance/finance-tabs";
import { OutstandingActionCard } from "@/components/finance/outstanding-action-card";
import { CashRunwayCard } from "@/components/finance/cash-runway-card";
import type { ProjectCostRow, AuditLogRow, ProjectOption, ExpenseRow, ExpenseCategoryRow, GlAccountOption } from "@/lib/types";

import { NoAccess } from "@/components/no-access";
import { DepartmentActivityFeed } from "@/components/department-activity-feed";
export default function FinancePage({
  searchParams}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <div className="space-y-6">
      <Suspense fallback={<PageLoading label="Loading finance…" variant="list" />}>
        <FinanceContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function FinanceContent({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await connection();
  const { tab } = await searchParams;
  const actingRole = await getActingRole();
  const __effPerms = await getUserPermissions();
  const company = await getCompany();
  const currentUser = await getCurrentUser();

  if (!__effPerms.includes(PERM.FINANCE_VIEW)) {
    return (
      <NoAccess what="finance" permission={PERM.FINANCE_VIEW} />
    );
  }

  const [projects, projectCosts, expenses, auditLogs, inventoryVal, unsoldAssets, subcontractors, suppliers, purchaseOrders] = await Promise.all([
    prisma.project.findMany({
      take: 200,
      where: { companyId: company.id, deletedAt: null, ...await scopeWhere("Project") },
      orderBy: { name: "asc" },
      select: { id: true, name: true, type: true, status: true }}),
    prisma.projectCost.findMany({
      take: 500,
      where: {...await scopeWhere("ProjectCost"),  project: { companyId: company.id } },
      orderBy: { date: "desc" },
      include: { project: { select: { name: true } }, subcontractor: { select: { name: true } } }}),
    prisma.expense.findMany({
      take: 500,
      where: {...await scopeWhere("Expense"),  companyId: company.id },
      orderBy: { date: "desc" },
      include: { project: { select: { name: true } } }}),
    // Audit feed: company-wide log rows aren't project-bound, so a
    // project-scoped viewer would see every other project's activity here.
    // The dedicated /audit page is department-gated; mirror that — only
    // non-PROJECT scopes see this feed.
    (await getUserScope()).scopeType === "PROJECT"
      ? Promise.resolve([])
      : prisma.auditLog.findMany({
          where: { companyId: company.id },
          orderBy: { timestamp: "desc" },
          take: 50,
          include: { user: { select: { name: true } } }}),
    materialInventoryValue(company.id),
    unsoldAssetValue(company.id),
    prisma.subcontractor.findMany({
      take: 200,
      where: { deletedAt: null, companyId: company.id },
      orderBy: { name: "asc" },
      select: { id: true, name: true, trade: true }}),
    prisma.supplier.findMany({
      take: 200,
      where: { deletedAt: null, companyId: company.id },
      orderBy: { name: "asc" },
      select: { id: true, name: true, gstin: true, phone: true, email: true, address: true, balanceOwed: true, leadTimeDays: true }}),
    prisma.purchaseOrder.findMany({
      take: 200,
      where: { ...await scopeWhere("PurchaseOrder"), companyId: company.id, status: { in: ["APPROVED", "ORDERED", "PARTIAL", "RECEIVED"] } },
      orderBy: { poNumber: "desc" },
      select: { id: true, poNumber: true, supplierId: true }}),
  ]);

  // Compute P&L for each project
  const pnlResults = await Promise.all(
    projects.map(async (p) => {
      const pnl = await projectPnl(p.id);
      return {
        projectId: p.id,
        projectName: p.name,
        totalCost: toNum(pnl.total),
        revenue: toNum(pnl.revenue),
        profit: toNum(pnl.profit),
        margin: toNum(pnl.margin)};
    }),
  );

  // Total revenue from sales
  const sales = await prisma.assetSale.findMany({
    take: 200,
    where: {...await scopeWhere("AssetSale"),  companyId: company.id, status: "ACTIVE" },
    select: { salePrice: true, gstAmount: true, tdsAmount: true, payments: { where: { status: { not: "VOID" } }, select: { amount: true, interestAmount: true } } }});
  // Single source of truth for booked/collected/dues — the Sales header,
  // bookings board and this page previously each derived their own number.
  const duesSummary = saleDuesSummary(
    sales.map((sale) => ({
      salePrice: toNum(sale.salePrice),
      gstAmount: toNum(sale.gstAmount),
      tdsAmount: toNum(sale.tdsAmount),
      payments: sale.payments.map((p) => ({ amount: toNum(p.amount), interestAmount: toNum(p.interestAmount) })),
    })),
  );
  const totalRevenue = duesSummary.booked;
  const totalCollected = duesSummary.collected;
  const outstandingSaleCount = duesSummary.salesWithDues;

  const projectCostRows: ProjectCostRow[] = projectCosts.map((c) => ({
    id: c.id,
    projectId: c.projectId,
    projectName: c.project.name,
    costType: c.costType,
    amount: toNum(c.amount),
    date: c.date.toISOString(),
    vendor: c.vendor,
    subcontractorId: c.subcontractorId,
    subcontractorName: c.subcontractor?.name ?? null,
    notes: c.notes,
    receiptUrl: c.receiptUrl}));

  const expenseRows = expenses.map((e) => ({
    id: e.id,
    projectId: e.projectId,
    projectName: e.project?.name ?? null,
    category: e.category,
    amount: toNum(e.amount),
    date: e.date.toISOString(),
    notes: e.notes}));

  const auditRows: AuditLogRow[] = auditLogs.map((log) => ({
    id: log.id,
    userId: log.userId,
    userName: log.user?.name ?? null,
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId,
    details: log.after ? JSON.stringify(log.after) : null,
    before: log.before as Record<string, unknown> | null,
    after: log.after as Record<string, unknown> | null,
    timestamp: log.timestamp.toISOString()}));

  const projectOptions: ProjectOption[] = projects.map((p) => ({
    id: p.id, name: p.name, type: p.type, status: p.status}));

  const totalCosts = projectCostRows.reduce((s, c) => s + toNum(c.amount), 0);
  const totalExpenses = expenseRows.reduce((s, e) => s + toNum(e.amount), 0);
  const outstanding = duesSummary.dues;

  // Cash actually available right now — the runway projection starts here,
  // not from zero.
  const cashAgg = await prisma.journalLine.aggregate({
    _sum: { debit: true, credit: true },
    where: {
      journalEntry: { companyId: company.id, status: "POSTED", reversalOfId: null },
      account: { code: "1000" },
    },
  });
  const cashOnHand = toNum(cashAgg._sum.debit ?? 0) - toNum(cashAgg._sum.credit ?? 0);

  const perms = {
    canCreateExpense: __effPerms.includes(PERM.EXPENSE_CREATE),
    canManageCosts: __effPerms.includes(PERM.FINANCE_MANAGE),
    canDelete: __effPerms.includes(PERM.FINANCE_MANAGE)};

  // ── Conditional data fetching for expense-related tabs ──
  // Only fetch when the tab is active to keep the page light.
  const activeTab = tab ?? "overview";
  const needExpenses = activeTab === "expenses";
  const needClaims = activeTab === "claims";
  const needPettyCash = activeTab === "petty-cash";
  const needRecurring = activeTab === "recurring";
  const needBudgets = activeTab === "budgets";
  const needSupplierPayments = activeTab === "supplier-payments";
  const needStatutory = activeTab === "statutory";

  // Shared lookups for expense tabs
  const [expenseCategories, glAccounts, users] = await Promise.all([
    prisma.expenseCategory.findMany({ where: { companyId: company.id }, orderBy: { name: "asc" } }),
    (async () => {
      let accounts = await prisma.glAccount.findMany({ where: { companyId: company.id }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true, isSystem: true } });
      if (accounts.length === 0) { await seedChartOfAccounts(company.id); accounts = await prisma.glAccount.findMany({ where: { companyId: company.id }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true, isSystem: true } }); }
      return accounts;
    })(),
    prisma.user.findMany({ where: { memberships: { some: { companyId: company.id } }, isHidden: { not: true } }, orderBy: { name: "asc" }, select: { id: true, name: true }, take: 200 }),
  ]);

  const categoryRows: ExpenseCategoryRow[] = expenseCategories.map((c) => ({ id: c.id, name: c.name, glAccountCode: c.glAccountCode, description: c.description, isActive: c.isActive }));
  const glAccountOptions: GlAccountOption[] = glAccounts.map((a) => ({ code: a.code, name: a.name, type: a.type, isSystem: a.isSystem }));
  const employeeOptions = users.map((u) => ({ id: u.id, name: u.name }));

  // Fetch expense tab data conditionally
  const expenseData = needExpenses ? await prisma.expense.findMany({
    take: 500, where: {...await scopeWhere("Expense"),  companyId: company.id }, orderBy: { date: "desc" },
    include: { project: { select: { id: true, name: true } }, categoryMaster: { select: { id: true, name: true, glAccountCode: true } }, supplier: { select: { id: true, name: true } }, approvedBy: { select: { id: true, name: true } }, submittedBy: { select: { id: true, name: true } }, createdBy: { select: { id: true, name: true } } }}) : [];

  const expenseViewRows: ExpenseRow[] = expenseData.map((e) => ({
    id: e.id, projectId: e.projectId, projectName: e.project?.name ?? null,
    categoryId: e.categoryId, categoryName: e.categoryMaster?.name ?? null, category: e.category,
    amount: toNum(e.amount), subtotal: toNum(e.subtotal), cgst: toNum(e.cgst), sgst: toNum(e.sgst), igst: toNum(e.igst),
    tdsAmount: toNum(e.tdsAmount), tdsSection: e.tdsSection, supplierId: e.supplierId, supplierName: e.supplier?.name ?? null,
    payeeName: e.payeeName, paymentMode: e.paymentMode, bankAccount: e.bankAccount,
    chequeNo: e.chequeNo, chequeDate: e.chequeDate?.toISOString() ?? null, chequePhotoUrl: e.chequePhotoUrl,
    referenceNo: e.referenceNo, receiptUrl: e.receiptUrl, status: e.status,
    submittedById: e.submittedById, submittedByName: e.submittedBy?.name ?? null,
    submittedAt: e.submittedAt?.toISOString() ?? null,
    approvedById: e.approvedById, approvedByName: e.approvedBy?.name ?? null,
    approvedAt: e.approvedAt?.toISOString() ?? null, rejectedReason: e.rejectedReason,
    glPostedAt: e.glPostedAt?.toISOString() ?? null, createdByName: e.createdBy?.name ?? null,
    date: e.date.toISOString(), notes: e.notes}));

  // Fetch claims tab data conditionally
  const claimsData = needClaims ? await prisma.expenseClaim.findMany({
    take: 200, where: {...await scopeWhere("ExpenseClaim"),  companyId: company.id }, orderBy: { createdAt: "desc" },
    include: { claimant: { select: { id: true, name: true } }, project: { select: { id: true, name: true } }, lines: { select: { id: true, amount: true } } }}) : [];

  // Fetch petty cash tab data conditionally
  const pettyCashData = needPettyCash ? await prisma.pettyCashFloat.findMany({
    take: 200, where: {...await scopeWhere("PettyCashFloat"),  companyId: company.id }, orderBy: { name: "asc" },
    include: { project: { select: { id: true, name: true } }, custodian: { select: { id: true, name: true } }, topUps: { orderBy: { date: "desc" }, take: 20, include: { createdBy: { select: { name: true } } } } }}) : [];

  // Fetch recurring expenses tab data conditionally
  const recurringData = needRecurring ? await prisma.recurringExpense.findMany({
    take: 200, where: {...await scopeWhere("RecurringExpense"),  companyId: company.id }, orderBy: { nextRunDate: "asc" },
    include: { project: { select: { id: true, name: true } }, categoryMaster: { select: { id: true, name: true } }, supplier: { select: { id: true, name: true } } }}) : [];

  // Fetch expense budgets tab data conditionally
  const budgetResult = needBudgets ? await Promise.all([
    prisma.expenseBudget.findMany({
      take: 200, where: {...await scopeWhere("ExpenseBudget"),  companyId: company.id }, orderBy: { periodStart: "desc" },
      include: { project: { select: { id: true, name: true } }, categoryMaster: { select: { id: true, name: true } } }}),
    getExpenseBudgetVariance(company.id),
  ]) : null;
  const budgetData = budgetResult?.[0] ?? [];
  const budgetVariance: ExpenseBudgetVariance[] = budgetResult?.[1] ?? [];

  // Fetch supplier payments tab data conditionally
  const supplierPaymentsData = needSupplierPayments ? await prisma.supplierPayment.findMany({
    take: 200, where: { ...await scopeWhere("SupplierPayment"), companyId: company.id }, orderBy: { paymentDate: "desc" },
    include: { supplier: { select: { id: true, name: true } }, purchaseOrder: { select: { poNumber: true } }, invoice: { select: { invoiceNumber: true } }, createdBy: { select: { name: true } } }}) : [];

  // Statutory tab: per-kind outstanding (live from GL) + remittance history.
  const statutoryOutstandingRows = needStatutory
    ? await Promise.all(STATUTORY_KINDS.map(async (k) => {
        const o = await statutoryOutstanding(company.id, k);
        return { kind: k, outstanding: Number(o.outstanding), itcAvailable: o.itcAvailable ? Number(o.itcAvailable) : undefined, outputGst: o.outputGst ? Number(o.outputGst) : undefined };
      }))
    : [];
  const statutoryPaymentsData = needStatutory ? await prisma.statutoryPayment.findMany({
    take: 200, where: { ...await scopeWhere("StatutoryPayment"), companyId: company.id }, orderBy: { paymentDate: "desc" } }) : [];

  // ── Cash runway — next 30 days. Answers "can I pay Friday's wages" ──
  // in  : installment balances with dueDate ≤ +30d (incl. overdue — still collectible)
  // out : undelivered value on POs due ≤ +30d + draft payroll + statutory outstanding
  const now = new Date();
  const in30 = new Date(now.getTime() + 30 * 86400000);
  const [dueInstallments, openPOs30, draftPayrolls, statutoryKinds] = await Promise.all([
    prisma.paymentScheduleItem.findMany({
      where: {
        status: { in: ["PENDING", "DUE", "PARTIAL"] },
        dueDate: { lte: in30 },
        paymentSchedule: { assetSale: { companyId: company.id, status: { not: "CANCELLED" }, ...await scopeWhere("AssetSale") } },
      },
      select: { totalAmount: true, paidAmount: true },
    }),
    prisma.purchaseOrder.findMany({
      take: 200,
      where: {
        companyId: company.id,
        status: { in: ["ORDERED", "PARTIAL"] },
        expectedDate: { lte: in30 },
        ...await scopeWhere("PurchaseOrder"),
      },
      select: { lines: { select: { qtyOrdered: true, qtyReceived: true, unitCost: true, gstRate: true } } },
    }),
    prisma.payrollPeriod.findMany({
      where: { companyId: company.id, status: { in: ["DRAFT", "PROCESSED"] } },
      select: { totalNet: true },
    }),
    Promise.all(STATUTORY_KINDS.map(async (k) => toNum((await statutoryOutstanding(company.id, k)).outstanding))),
  ]);
  const expectedIn30 = dueInstallments.reduce((s, i) => s + Math.max(0, toNum(i.totalAmount) - toNum(i.paidAmount)), 0);
  const poCommitment30 = openPOs30.reduce(
    (s, po) => s + po.lines.reduce((l, li) => l + Math.max(0, toNum(li.qtyOrdered) - toNum(li.qtyReceived)) * toNum(li.unitCost) * (1 + toNum(li.gstRate) / 100), 0),
    0,
  );
  const draftPayrollNet = draftPayrolls.reduce((s, p) => s + toNum(p.totalNet), 0);
  const statutoryDueTotal = statutoryKinds.reduce((s, v) => s + v, 0);
  const committedOut30 = poCommitment30 + draftPayrollNet + statutoryDueTotal;
  // 194-IA tracker — every sale where the buyer withheld TDS, so the CA can
  // chase 26QB acks / Form 16B and reconcile the TDS_RECEIVABLE GL balance.
  const tdsSalesData = needStatutory ? await prisma.assetSale.findMany({
    where: { ...await scopeWhere("AssetSale"), companyId: company.id, status: { not: "CANCELLED" }, tdsAmount: { gt: 0 } },
    select: {
      id: true, saleNumber: true, salePrice: true, stampDutyValue: true,
      tdsAmount: true, tdsCertificateNo: true, tdsReconciledAt: true, status: true,
      customer: { select: { name: true } },
    },
    orderBy: { saleDate: "desc" },
  }) : [];

  return (
    <>
      <PageHeader
        title="Finance"
        description="Company position, project P&L, money flow, expenses, claims, petty cash, and supplier payments — all in one place."
        stats={[
          { label: "Inventory", value: formatCurrency(toNum(inventoryVal)), hint: "Current value of material stock on hand, valued at moving average cost." },
          { label: "Unsold Assets", value: formatCurrency(toNum(unsoldAssets.total)), hint: "Book value of unsold land parcels and built units still in inventory." },
          { label: "Booked Value", value: formatCurrency(totalRevenue), hint: "Contract value of active (non-cancelled) sales. This is booked value, not recognized revenue — revenue hits the P&L only when a sale completes (registry/ATS-BBA done). Until then collections sit as customer deposits (a liability)." },
          { label: "Collected", value: formatCurrency(totalCollected), hint: "Total payments received from customers across all active sales." },
          { label: "Outstanding", value: formatCurrency(outstanding), tone: outstanding > 0 ? "warning" : "muted", hint: "Contract value (incl. GST) minus TDS withheld by buyers and principal received — what customers still owe you." },
          { label: "Costs + Expenses", value: formatCurrency(totalCosts + totalExpenses), tone: "danger", hint: `${formatCurrency(totalCosts)} project costs + ${formatCurrency(totalExpenses)} operating expenses.` },
        ]}
        action={<RefreshButton />}
      />
      <DepartmentActivityFeed department="finance" />
      <CashRunwayCard
        openingCash={cashOnHand}
        expectedIn={expectedIn30}
        committedOut={committedOut30}
        statutoryDue={statutoryDueTotal}
        draftPayroll={draftPayrollNet}
        posInFlight={poCommitment30}
      />
      <OutstandingActionCard outstanding={outstanding} outstandingSaleCount={outstandingSaleCount} />
      <FinanceTabs
        overview={
          <FinanceView
            permissions={perms}
            projectPnls={pnlResults}
            projectCosts={projectCostRows}
            expenses={expenseRows}
            auditLogs={auditRows}
            projects={projectOptions}
            subcontractors={subcontractors.map((s) => ({ id: s.id, name: s.name, trade: s.trade }))}
          />
        }
        invoices={
          <SupplierInvoicesView
            suppliers={suppliers.map((s) => ({ id: s.id, name: s.name }))}
            purchaseOrders={purchaseOrders.map((p) => ({ id: p.id, poNumber: p.poNumber, supplierId: p.supplierId }))}
            permissions={{ canManage: __effPerms.includes(PERM.FINANCE_MANAGE), canSelfApprove: canAutoApprove(actingRole) }}
            currentUserId={currentUser?.id ?? null}
          />
        }
        expenses={
          <ExpensesView
            expenses={expenseViewRows}
            categories={categoryRows}
            projects={projectOptions}
            suppliers={suppliers.map((s) => ({ id: s.id, name: s.name }))}
            glAccounts={glAccountOptions}
            permissions={{ canCreate: __effPerms.includes(PERM.EXPENSE_CREATE), canApprove: __effPerms.includes(PERM.EXPENSE_APPROVE), canManage: __effPerms.includes(PERM.FINANCE_MANAGE), canView: true, canSelfApprove: canWaiveSelfApproval(actingRole) }}
            currentUserId={currentUser?.id ?? null}
          />
        }
        claims={
          <ExpenseClaimsView
            claims={claimsData.map((c) => ({
              id: c.id, claimantId: c.claimantId, claimantName: c.claimant.name,
              projectId: c.projectId, projectName: c.project?.name ?? null,
              status: c.status, totalAmount: toNum(c.totalAmount), description: c.description,
              submittedAt: c.submittedAt?.toISOString() ?? null, approvedAt: c.approvedAt?.toISOString() ?? null,
              paidAt: c.paidAt?.toISOString() ?? null, paymentMode: c.paymentMode, referenceNo: c.referenceNo,
              lineCount: c.lines.length, createdAt: c.createdAt.toISOString()}))}
            employees={employeeOptions}
            projects={projectOptions}
            categories={categoryRows}
            permissions={{ canCreate: __effPerms.includes(PERM.EXPENSE_CREATE), canApprove: __effPerms.includes(PERM.EXPENSE_APPROVE), canManage: __effPerms.includes(PERM.FINANCE_MANAGE), canSelfApprove: canWaiveSelfApproval(actingRole), canSelfReject: canAutoApprove(actingRole) }}
            currentUserId={currentUser?.id ?? null}
          />
        }
        pettyCash={
          <PettyCashView
            floats={pettyCashData.map((f) => ({
              id: f.id, name: f.name, projectId: f.projectId, projectName: f.project?.name ?? null,
              floatAmount: toNum(f.floatAmount), topUpTotal: toNum(f.topUpTotal), spentTotal: toNum(f.spentTotal),
              custodianId: f.custodianId, custodianName: f.custodian?.name ?? null,
              topUps: f.topUps.map((t) => ({
                id: t.id, amount: toNum(t.amount), paymentMode: t.paymentMode, referenceNo: t.referenceNo,
                notes: t.notes, date: t.date.toISOString(), createdByName: t.createdBy?.name ?? null}))}))}
            projects={projectOptions}
            employees={employeeOptions}
            categories={categoryRows}
            permissions={{ canManage: __effPerms.includes(PERM.FINANCE_MANAGE) }}
          />
        }
        recurring={
          <RecurringExpensesView
            items={recurringData.map((r) => ({
              id: r.id, category: r.category, categoryName: r.categoryMaster?.name ?? null,
              amount: toNum(r.amount), frequency: r.frequency,
              startDate: r.startDate.toISOString(), endDate: r.endDate?.toISOString() ?? null,
              nextRunDate: r.nextRunDate.toISOString(), lastRunDate: r.lastRunDate?.toISOString() ?? null,
              isActive: r.isActive, projectId: r.projectId, projectName: r.project?.name ?? null,
              payeeName: r.payeeName, supplierId: r.supplierId, supplierName: r.supplier?.name ?? null,
              paymentMode: r.paymentMode, notes: r.notes}))}
            projects={projectOptions}
            suppliers={suppliers.map((s) => ({ id: s.id, name: s.name }))}
            categories={categoryRows}
            permissions={{ canManage: __effPerms.includes(PERM.FINANCE_MANAGE) }}
          />
        }
        budgets={
          <ExpenseBudgetsView
            budgets={(() => {
              const varianceMap = new Map(budgetVariance.map((v) => [v.budgetId, v]));
              return budgetData.map((b) => {
                const v = varianceMap.get(b.id);
                return {
                  id: b.id, category: b.category, categoryName: b.categoryMaster?.name ?? null,
                  amount: toNum(b.amount), periodStart: b.periodStart.toISOString(), periodEnd: b.periodEnd.toISOString(),
                  projectId: b.projectId, projectName: b.project?.name ?? null, notes: b.notes,
                  actualAmount: v?.actualAmount ?? 0, variance: v?.variance ?? toNum(b.amount),
                  utilizationPct: v?.utilizationPct ?? 0};
              });
            })()}
            projects={projectOptions}
            categories={categoryRows}
            permissions={{ canManage: __effPerms.includes(PERM.FINANCE_MANAGE) }}
          />
        }
        statutory={
          <StatutoryPaymentsView
            outstanding={statutoryOutstandingRows}
            payments={statutoryPaymentsData.map((r) => ({
              id: r.id, kind: r.kind, amount: toNum(r.amount), itcUtilized: toNum(r.itcUtilized),
              period: r.period, paymentDate: r.paymentDate.toISOString(), referenceNo: r.referenceNo,
              notes: r.notes, status: r.status }))}
            tdsSales={tdsSalesData.map((s) => ({
              id: s.id, saleNumber: s.saleNumber, customerName: s.customer.name,
              salePrice: toNum(s.salePrice), stampDutyValue: s.stampDutyValue ? toNum(s.stampDutyValue) : null,
              tdsAmount: toNum(s.tdsAmount), tdsCertificateNo: s.tdsCertificateNo,
              tdsReconciledAt: s.tdsReconciledAt?.toISOString() ?? null, status: s.status,
            }))}
            canManage={__effPerms.includes(PERM.FINANCE_MANAGE)}
          />
        }
        supplierPayments={
          <SupplierPaymentsView
            payments={supplierPaymentsData.map((p) => ({
              id: p.id, paymentNumber: p.paymentNumber, supplierId: p.supplierId, supplierName: p.supplier?.name ?? "",
              purchaseOrderId: p.purchaseOrderId, poNumber: p.purchaseOrder?.poNumber ?? null,
              invoiceId: p.invoiceId, invoiceNumber: p.invoice?.invoiceNumber ?? null,
              amount: toNum(p.amount), tdsAmount: toNum(p.tdsAmount), tdsSection: p.tdsSection,
              netPaidAmount: toNum(p.netPaidAmount), paymentDate: p.paymentDate.toISOString(),
              paymentMode: p.paymentMode, referenceNo: p.referenceNo, chequePhotoUrl: p.chequePhotoUrl,
              notes: p.notes, createdByName: p.createdBy?.name ?? null}))}
            suppliers={suppliers.map((s) => ({ id: s.id, name: s.name, gstin: s.gstin, phone: s.phone, email: s.email, address: s.address, balanceOwed: toNum(s.balanceOwed), openPOs: 0, poCount: 0, leadTimeDays: s.leadTimeDays }))}
          />
        }
      />
    </>
  );
}
