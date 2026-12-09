import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import {
  Wallet,
  RefreshCw,
  BookOpen,
  ArrowRight,
  Circle,
  ArrowDownLeft,
  Users} from "lucide-react";
import { prisma } from "@nirman/db";
import { getTallySyncStats, getSupplierOutstanding, getExpenseBudgetVariance, canWaiveSelfApproval } from "@nirman/services";
import { getCompany, getCurrentUser, toNum, scopeWhere, getEffectivePermissions, getUserRole, getScopedRolePermissions } from "@/lib/server";
import { DepartmentActivityFeed } from "@/components/department-activity-feed";
import { PERM } from "@/lib/roles";
import { loadQuickActionContext } from "@/lib/quick-action-server";
import { formatCurrency, formatCurrencyCompact, formatNumber } from "@/lib/utils";
import {
  MobileEmptyState,
  SectionHead,
  MobileStatCard} from "@/components/mobile/v2/primitives";
import { MobileHubPage } from "@/components/mobile/v2/hub-page";
import { TallySyncButton } from "@/components/mobile/tally-sync-button";
import { AttentionBannerCarousel, type AttentionBanner } from "@/components/mobile/v2/attention-banner-carousel";
import { AccountsInteractive } from "./accounts-interactive";
import { MobileAccountsHubTabs } from "./MobileAccountsHubTabs";
import { MobilePlannedView, type RecurringItem, type BudgetItem } from "./MobilePlannedView";
import type { MobileColumnSpec } from "@/components/mobile/v2/export-share-bar";

// ── List components (reused from their existing pages, unchanged) ──
import { MobileExpensesList, type ExpenseListItem } from "../expenses/MobileExpensesList";
import { MobileExpenseClaimsList, type ExpenseClaimListItem } from "../expense-claims/MobileExpenseClaimsList";
import { MobilePettyCashList, type PettyCashFloatListItem } from "../petty-cash/MobilePettyCashList";
import { MobileSupplierPaymentsList, type SupplierPaymentListItem } from "../supplier-payments/MobileSupplierPaymentsList";
import { MobileReceiptsList, type ReceiptListItem } from "../books/receipts/MobileReceiptsList";
import { MobileGlList, type GlListItem } from "../books/gl/MobileGlList";
import { MobileReseedAccountsButton } from "../books/gl/MobileReseedAccountsButton";

/**
 * /m/accounts — Accounts/Finance hub. Groups the dashboard, expenses,
 * expense claims, petty cash, supplier payments, receipts, and GL into
 * one tabbed page — same pattern as /m/stock.
 */
export default async function AccountsHomePage({
  searchParams}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const firstParam = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const tab = firstParam(params.tab);

  // Earlier builds stored the nested quick-action Cash/Books selector in the
  // page's primary `tab` key. Canonicalize those self-generated legacy URLs to
  // `qa` before the hub validates `tab`; otherwise the app correctly but
  // confusingly warns about a bad tab that it created itself.
  if ((tab === "cash" || tab === "books") && firstParam(params.qa) == null) {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "tab" || value == null) continue;
      for (const item of Array.isArray(value) ? value : [value]) qs.append(key, item);
    }
    qs.set("qa", tab);
    redirect(`/m/accounts?${qs.toString()}`);
  }

  return (
    <MobileHubPage perm={PERM.FINANCE_VIEW} what="accounts" permission="finance.view">
      {async ({ company, perms }) => {
        // ── Permission flags for FABs ──
        const canCreateExpense = perms.includes(PERM.EXPENSE_CREATE);
        const canCreateProjectCost = perms.includes(PERM.FINANCE_MANAGE);
        const canCreateClaim = perms.includes(PERM.EXPENSE_CREATE);
        const canManagePettyCash = perms.includes(PERM.FINANCE_MANAGE);
        const canManagePayments = perms.includes(PERM.FINANCE_MANAGE);

        // ── Fetch badge counts for the tab bar ──
        const needEmployees = canCreateClaim || canManagePettyCash;
        const needPayments = canManagePayments;
        const needCategories = canCreateClaim || canManagePayments;
        const currentUser = await getCurrentUser();
        const [pendingClaimsCount, projects, subcontractors, employees, paymentForm, expenseCategories] = await Promise.all([
          prisma.expenseClaim.count({
            where: { ...await scopeWhere("ExpenseClaim"), companyId: company.id, status: "SUBMITTED" }}).catch(() => 0),
          (canCreateExpense || canCreateProjectCost || canCreateClaim || canManagePettyCash)
            ? prisma.project.findMany({
                where: { ...await scopeWhere("Project"), companyId: company.id, deletedAt: null, status: { in: ["PLANNED", "ACTIVE"] } },
                select: { id: true, name: true },
                orderBy: { name: "asc" }})
            : [],
          canCreateProjectCost
            ? prisma.subcontractor.findMany({
                where: { companyId: company.id, deletedAt: null },
                select: { id: true, name: true, trade: true },
                orderBy: { name: "asc" }})
            : [],
          needEmployees
            ? prisma.user.findMany({
                where: { memberships: { some: { companyId: company.id } }, isHidden: { not: true } },
                orderBy: { name: "asc" },
                select: { id: true, name: true }})
            : [],
          needPayments
            ? (async () => {
                const [suppliers, purchaseOrders, invoices] = await Promise.all([
                  prisma.supplier.findMany({
                    where: { companyId: company.id, deletedAt: null },
                    select: { id: true, name: true, balanceOwed: true },
                    orderBy: { name: "asc" },
                    take: 200}),
                  prisma.purchaseOrder.findMany({
                    where: { ...await scopeWhere("PurchaseOrder"),
                      ...await scopeWhere("PurchaseOrder"),
                      companyId: company.id,
                      supplierId: { not: undefined as unknown as string },
                      status: { in: ["APPROVED", "ORDERED", "PARTIAL", "RECEIVED"] }},
                    select: { id: true, poNumber: true, supplierId: true, total: true, status: true },
                    orderBy: { createdAt: "desc" },
                    take: 100}),
                  prisma.supplierInvoice.findMany({
                    where: { ...await scopeWhere("SupplierInvoice"), companyId: company.id, status: { in: ["PENDING", "PARTIAL"] } },
                    select: { id: true, invoiceNumber: true, supplierId: true, totalAmount: true, status: true },
                    orderBy: { createdAt: "desc" },
                    take: 100}),
                ]);
                return {
                  suppliers: suppliers.map((s) => ({ id: s.id, name: s.name, balanceOwed: s.balanceOwed?.toString() ?? "0" })),
                  purchaseOrders: purchaseOrders.map((p) => ({ id: p.id, poNumber: p.poNumber, supplierId: p.supplierId, total: p.total.toString(), status: p.status })),
                  invoices: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, supplierId: i.supplierId, totalAmount: i.totalAmount.toString(), status: i.status }))};
              })()
            : { suppliers: [], purchaseOrders: [], invoices: [] },
          needCategories
            ? prisma.expenseCategory.findMany({
                where: { companyId: company.id, isActive: true },
                orderBy: { name: "asc" },
                select: { id: true, name: true, isActive: true }})
            : [],
        ]);

        const counts = {
          claims: pendingClaimsCount};

        // ── Render the active tab's content ──
        const validTabs = ["overview", "expenses", "claims", "petty-cash", "payments", "receipts", "planned", "gl"];
        const activeTab = validTabs.includes(tab ?? "") ? tab! : "overview";

        let content: React.ReactNode;
        if (activeTab === "expenses") {
          content = <AccountsExpensesTab />;
        } else if (activeTab === "claims") {
          content = <AccountsClaimsTab />;
        } else if (activeTab === "petty-cash") {
          content = <AccountsPettyCashTab />;
        } else if (activeTab === "payments") {
          content = <AccountsPaymentsTab />;
        } else if (activeTab === "receipts") {
          content = <AccountsReceiptsTab />;
        } else if (activeTab === "planned") {
          content = (
            <AccountsPlannedTab
              projects={projects.map((p) => ({ id: p.id, name: p.name }))}
              categories={expenseCategories.map((c) => ({ id: c.id, name: c.name }))}
              suppliers={paymentForm.suppliers.map((s) => ({ id: s.id, name: s.name }))}
              canManage={canManagePayments}
            />
          );
        } else if (activeTab === "gl") {
          content = <AccountsGlTab />;
        } else {
          content = <AccountsOverviewContent />;
        }

        return (
          <MobileAccountsHubTabs
            activeTab={activeTab}
            counts={counts}
            projects={projects}
            subcontractors={subcontractors}
            employees={employees}
            suppliers={paymentForm.suppliers}
            purchaseOrders={paymentForm.purchaseOrders}
            invoices={paymentForm.invoices}
            canCreateExpense={canCreateExpense}
            canCreateProjectCost={canCreateProjectCost}
            canCreateClaim={canCreateClaim}
            canManagePettyCash={canManagePettyCash}
            canManagePayments={canManagePayments}
            expenseCategories={expenseCategories.map((c) => ({ id: c.id, name: c.name, isActive: c.isActive }))}
            currentUserId={currentUser?.id ?? null}
          >
            {content}
          </MobileAccountsHubTabs>
        );
      }}
    </MobileHubPage>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * OVERVIEW TAB — the existing Accounts dashboard (unchanged content)
 * ═══════════════════════════════════════════════════════════════════════════ */
async function AccountsOverviewContent() {
  await connection();
  const company = await getCompany();

  const [
    tallyStats,
    recentReceipts,
    allSupplierOutstanding,
    draftPayroll,
    recentExpenses,
    recentProjectCosts,
    qaCtx,
    pendingFinanceApprovals,
    approvedRaBills,
  ] = await Promise.all([
    getTallySyncStats(company.id).catch(() => ({
      total: 0, synced: 0, failed: 0, pending: 0, imported: 0, variance: 0})),
    prisma.assetSalePayment
      .findMany({
        where: { assetSale: { companyId: company.id } },
        orderBy: { paymentDate: "desc" },
        take: 5,
        include: {
          assetSale: { select: { customer: { select: { name: true } } } }}})
      .catch(() => []),
    // Use the same service function as Settings page for consistency
    getSupplierOutstanding(company.id).catch(() => []),
    prisma.payrollPeriod
      .findFirst({
        where: { companyId: company.id, status: "DRAFT", year: { lte: new Date().getFullYear() + 1 } },
        orderBy: [{ year: "desc" }, { month: "desc" }],
        select: { id: true, month: true, year: true, totalNet: true }})
      .catch(() => null),
    prisma.expense
      .findMany({
        where: { companyId: company.id },
        orderBy: { date: "desc" },
        take: 5,
        select: {
          id: true,
          category: true,
          amount: true,
          date: true,
          project: { select: { name: true } }}})
      .catch(() => []),
    prisma.projectCost
      .findMany({
        where: { project: { companyId: company.id } },
        orderBy: { date: "desc" },
        take: 5,
        select: {
          id: true,
          costType: true,
          amount: true,
          date: true,
          project: { select: { name: true } }}})
      .catch(() => []),
    loadQuickActionContext("accounts"),
    // Finance-category approvals — count only what this user can action:
    // expense.approve gates expenses + claims, ra.approve gates RA bills,
    // and tier-2 approvers can't approve their own submissions.
    (async () => {
      const user = await getCurrentUser();
      const selfOk = canWaiveSelfApproval(await getUserRole());
      const notOwn = selfOk ? {} : { not: user?.id };
      const effPerms = [
        ...(await getEffectivePermissions()),
        ...(await getScopedRolePermissions()),
      ];
      const canApproveExpense = effPerms.includes(PERM.EXPENSE_APPROVE);
      const canApproveRa = effPerms.includes(PERM.RA_APPROVE);
      const [e, c, b] = await Promise.all([
        canApproveExpense ? prisma.expense.count({ where: { companyId: company.id, status: "PENDING", submittedById: notOwn, ...await scopeWhere("Expense") } }) : 0,
        canApproveExpense ? prisma.expenseClaim.count({ where: { companyId: company.id, status: "SUBMITTED", claimantId: notOwn, ...await scopeWhere("ExpenseClaim") } }) : 0,
        canApproveRa ? prisma.raBill.count({ where: { companyId: company.id, status: "SUBMITTED", submittedById: notOwn, ...await scopeWhere("RaBill") } }) : 0,
      ]);
      return e + c + b;
    })().catch(() => 0),
    prisma.raBill.findMany({
      where: { ...await scopeWhere("RaBill"), companyId: company.id, status: "APPROVED" },
      select: { id: true, raBillNumber: true, netPayable: true,
        workOrder: { select: { subcontractor: { select: { name: true } } } } },
      orderBy: { netPayable: "desc" },
      take: 200,
    }).catch(() => []),
  ]);

  // Only suppliers with outstanding balance > 0 are "payable"
  const payableSuppliers = allSupplierOutstanding
    .filter((s) => toNum(s.balanceOwed) > 0)
    .sort((a, b) => toNum(b.balanceOwed) - toNum(a.balanceOwed));
  // Approved-but-unpaid RA bills are subcontractor payables — supplier cards
  // only cover material vendors (the AP credit posts at RA approval).
  const raBySub = new Map<string, number>();
  for (const b of approvedRaBills) {
    const name = b.workOrder.subcontractor.name;
    raBySub.set(name, (raBySub.get(name) ?? 0) + toNum(b.netPayable));
  }
  const raPayables = [...raBySub.entries()]
    .map(([name, payable]) => ({ name, payable }))
    .filter((r) => r.payable > 0.01)
    .sort((a, b) => b.payable - a.payable);
  const raPayableTotal = raPayables.reduce((s, r) => s + r.payable, 0);
  const totalPayables = payableSuppliers.reduce(
    (s, x) => s + toNum(x.balanceOwed),
    0,
  ) + raPayableTotal;
  // Largest single payable across both subledgers — supplier or subcontractor.
  const topPayable = [
    ...(payableSuppliers[0]
      ? [{ name: payableSuppliers[0].name, amount: toNum(payableSuppliers[0].balanceOwed), href: "/m/suppliers" }]
      : []),
    ...(raPayables[0]
      ? [{ name: raPayables[0].name, amount: raPayables[0].payable, href: "/m/work-orders" }]
      : []),
  ].sort((a, b) => b.amount - a.amount)[0] ?? null;
  const payableCount = payableSuppliers.length + raPayables.length;
  const totalReceipts = recentReceipts.reduce(
    (s, r) => s + toNum(r.amount),
    0,
  );

  // ── Compute outflow (expenses + project costs) ──
  const totalExpenses = recentExpenses.reduce((s, e) => s + toNum(e.amount), 0);
  const totalProjectCosts = recentProjectCosts.reduce(
    (s, c) => s + toNum(c.amount),
    0,
  );
  const totalOutflow = totalExpenses + totalProjectCosts;
  const netFlow = totalReceipts - totalOutflow;

  // ── Build attention banners ──
  const attentionBanners: AttentionBanner[] = [];

  // Tally sync failures (highest severity)
  if (tallyStats.failed > 0) {
    attentionBanners.push({
      id: "tally-failed",
      title: `${tallyStats.failed} Tally sync failure${tallyStats.failed !== 1 ? "s" : ""}`,
      subtitle: `Journal entries failed to sync — review and retry`,
      href: "/m/accounts?tab=gl",
      severity: "out",
      qtyText: String(tallyStats.failed),
      category: "Tally Sync"});
  }

  // Tally pending
  if (tallyStats.pending > 0) {
    attentionBanners.push({
      id: "tally-pending",
      title: `${tallyStats.pending} entr${tallyStats.pending !== 1 ? "ies" : "y"} pending Tally sync`,
      subtitle: `Sync now to push to Tally ERP`,
      href: "/m/accounts?tab=gl",
      severity: "low",
      qtyText: String(tallyStats.pending),
      category: "Tally Sync"});
  }

  // Outstanding payables — one per top vendor
  for (const s of payableSuppliers.slice(0, 3)) {
    attentionBanners.push({
      id: s.supplierId,
      title: s.name,
      subtitle: `Outstanding payable · ${formatCurrency(toNum(s.balanceOwed))}`,
      href: "/m/suppliers",
      severity: "low",
      qtyText: formatCurrency(toNum(s.balanceOwed)),
      category: "Payable"});
  }

  // Approved-but-unpaid RA bills — subcontractors waiting on payment
  for (const r of raPayables.slice(0, 2)) {
    attentionBanners.push({
      id: `ra-pay-${r.name}`,
      title: r.name,
      subtitle: `Approved RA bills · ${formatCurrency(r.payable)}`,
      href: "/m/reports/pending-payments",
      severity: "low",
      qtyText: formatCurrency(r.payable),
      category: "Payable"});
  }

  // Draft payroll
  if (draftPayroll) {
    const monthName = new Date(
      2000,
      draftPayroll.month - 1,
      1,
    ).toLocaleString("en-IN", { month: "short" });
    attentionBanners.push({
      id: "draft-payroll",
      title: `Payroll draft — ${monthName} ${draftPayroll.year}`,
      subtitle: draftPayroll.totalNet
        ? `Net payable: ${formatCurrency(toNum(draftPayroll.totalNet))}`
        : `Awaiting approval to process`,
      href: "/m/accounts?tab=gl",
      severity: "low",
      qtyText: "Draft",
      category: "Payroll"});
  }

  // If no alerts, show green "all caught up"
  if (attentionBanners.length === 0) {
    attentionBanners.push({
      id: "clear",
      title: "All caught up!",
      subtitle: `${formatCurrency(totalReceipts)} received recently · no pending syncs · no outstanding payables`,
      href: "/m/accounts",
      severity: "clear",
      qtyText: "✓",
      category: "Everything looks good"});
  }

  const totalPending =
    tallyStats.failed + tallyStats.pending + (draftPayroll ? 1 : 0);

  return (
    <div>
      {/* ── 1. Attention banner carousel ── */}
      <AttentionBannerCarousel
        banners={attentionBanners}
        approvalsCount={pendingFinanceApprovals}
      />

      <DepartmentActivityFeed department="finance" />

      {/* ── 2. Cash / Books toggle + quick actions ── */}
      <Suspense fallback={null}>
        <AccountsInteractive persona={qaCtx.persona} savedLayouts={qaCtx.savedLayouts} extraActions={qaCtx.extraActions} permissions={qaCtx.permissions} />
      </Suspense>

      {/* ── 3. Today — compact 3-line summary with status flags ──
          Replaces the old CashFlowSnapshot bars, pending queue, and
          recent receipts list. One scannable block with colored dot
          flags: green=healthy, amber=attention, red=urgent, grey=no data. */}
      <SectionHead title="Today" />
      <div
        className="rounded-[0.625rem] border overflow-hidden mb-4"
        style={{
          borderColor: "var(--color-line)",
          backgroundColor: "var(--color-paper)"}}
      >
        {/* Cash position line — flag: green if net positive, red if negative */}
        <Link
          href="/m/reports/cash-flow"
          className="flex items-center gap-2.5 px-3 py-3 text-m-body press"
          style={{ borderBottom: "1px solid var(--color-line)" }}
        >
          <Circle
            className="size-2 shrink-0 fill-current"
            style={{
              color: netFlow >= 0 ? "var(--color-go)" : "var(--color-stop)"}}
          />
          <ArrowDownLeft className="size-4 shrink-0" style={{ color: "var(--color-go)" }} />
          <span className="flex-1 text-m-body" style={{ color: "var(--color-ink-950)" }}>
            <span className="font-bold tabular-nums">{formatCurrencyCompact(totalReceipts)}</span> in
            <span style={{ color: "var(--color-ink-500)" }}> · </span>
            <span className="font-bold tabular-nums">{formatCurrencyCompact(totalOutflow)}</span> out
            <span style={{ color: "var(--color-ink-500)" }}> · </span>
            <span className="font-bold tabular-nums" style={{ color: netFlow >= 0 ? "var(--color-go)" : "var(--color-stop)" }}>
              {netFlow >= 0 ? "+" : ""}{formatCurrencyCompact(netFlow)}
            </span>
            <span style={{ color: "var(--color-ink-500)" }}> net</span>
          </span>
          <ArrowRight className="size-3.5 shrink-0" style={{ color: "var(--color-ink-300)" }} />
        </Link>

        {/* Top payable line — flag: amber if outstanding, green if none */}
        <Link
          href={topPayable ? topPayable.href : "/m/accounts?tab=payments"}
          className="flex items-center gap-2.5 px-3 py-3 text-m-body press"
          style={{ borderBottom: "1px solid var(--color-line)" }}
        >
          <Circle
            className="size-2 shrink-0 fill-current"
            style={{
              color: topPayable ? "var(--color-signal-dark)" : "var(--color-go)"}}
          />
          <Users className="size-4 shrink-0" style={{ color: "var(--color-ink-500)" }} />
          <span className="flex-1 text-m-body truncate" style={{ color: "var(--color-ink-950)" }}>
            {topPayable ? (
              <>
                <span className="font-bold">{topPayable.name}</span>
                <span style={{ color: "var(--color-ink-500)" }}> owes </span>
                <span className="font-bold tabular-nums">{formatCurrency(topPayable.amount)}</span>
                {payableCount > 1 && (
                  <span style={{ color: "var(--color-ink-500)" }}> · {payableCount - 1} more · {formatCurrencyCompact(totalPayables)} total</span>
                )}
              </>
            ) : (
              <span style={{ color: "var(--color-go)" }}>No outstanding payables</span>
            )}
          </span>
          <ArrowRight className="size-3.5 shrink-0" style={{ color: "var(--color-ink-300)" }} />
        </Link>

        {/* Pending line — flag: red if failures, amber if pending, green if clear */}
        <Link
          href={tallyStats.failed > 0 ? "/m/accounts?tab=gl" : tallyStats.pending > 0 ? "/m/accounts?tab=gl" : draftPayroll ? "/m/accounts?tab=gl" : "/m/accounts"}
          className="flex items-center gap-2.5 px-3 py-3 text-m-body press"
        >
          <Circle
            className="size-2 shrink-0 fill-current"
            style={{
              color: tallyStats.failed > 0 ? "var(--color-stop)"
                : totalPending > 0 ? "var(--color-signal)"
                : "var(--color-go)"}}
          />
          <RefreshCw className="size-4 shrink-0" style={{ color: "var(--color-ink-500)" }} />
          <span className="flex-1 text-m-body" style={{ color: "var(--color-ink-950)" }}>
            {totalPending > 0 ? (
              <>
                {tallyStats.failed > 0 && (
                  <><span className="font-bold tabular-nums" style={{ color: "var(--color-stop)" }}>{tallyStats.failed}</span> sync failure{tallyStats.failed !== 1 ? "s" : ""} </>
                )}
                {tallyStats.pending > 0 && (
                  <>{tallyStats.failed > 0 && " · "}<span className="font-bold tabular-nums">{tallyStats.pending}</span> pending sync </>
                )}
                {draftPayroll && (
                  <>{(tallyStats.failed > 0 || tallyStats.pending > 0) && " · "}Payroll draft</>
                )}
                <span style={{ color: "var(--color-ink-500)" }}> needs action</span>
              </>
            ) : (
              <span style={{ color: "var(--color-go)" }}>All caught up — books in sync</span>
            )}
          </span>
          {/* Tally sync button — inline when there's something to sync */}
          {(tallyStats.pending > 0 || tallyStats.failed > 0) && (
            <TallySyncButton pendingCount={tallyStats.pending} />
          )}
          {totalPending === 0 && (
            <ArrowRight className="size-3.5 shrink-0" style={{ color: "var(--color-ink-300)" }} />
          )}
        </Link>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   TAB CONTENT COMPONENTS — each fetches its own data and renders the
   existing list component. Server-rendered per tab switch.
   ═══════════════════════════════════════════════════════════════════════════ */

/** Expenses tab — mirrors /m/expenses */
async function AccountsExpensesTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();
  const canCreate = __effPerms.includes(PERM.EXPENSE_CREATE);
  const canView = true; // already gated by FINANCE_VIEW above

  const BATCH_SIZE = 40;
  const expenses = await prisma.expense.findMany({
    where: { ...await scopeWhere("Expense"),...await scopeWhere("Expense"),  companyId: company.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: BATCH_SIZE + 1,
    include: {
      project: { select: { id: true, name: true } },
      categoryMaster: { select: { id: true, name: true } },
      supplier: { select: { id: true, name: true } }}});

  const hasMore = expenses.length > BATCH_SIZE;
  const batch = hasMore ? expenses.slice(0, BATCH_SIZE) : expenses;
  const last = batch[batch.length - 1];
  const nextCursor = hasMore && last
    ? `${last.createdAt.toISOString()}|${last.id}`
    : null;

  const rows: ExpenseListItem[] = batch.map((e) => ({
    id: e.id,
    category: e.category,
    amount: toNum(e.amount),
    date: e.date.toISOString(),
    projectName: e.project?.name ?? null,
    notes: e.notes ?? null,
    status: e.status,
    paymentMode: e.paymentMode,
    payeeName: e.payeeName,
    supplierName: e.supplier?.name ?? null,
    receiptUrl: e.receiptUrl}));

  const totalAmount = rows.reduce((s, e) => s + toNum(e.amount), 0);
  const categories = new Set(rows.map((e) => e.category));

  return (
    <MobileExpensesList
      items={rows}
      totalAmount={totalAmount}
      categoryCount={categories.size}
      canView={canView}
      canCreate={canCreate}
      loadMoreUrl="/api/mobile/list/expenses"
      initialCursor={nextCursor}
      exportTitle="Expenses"
      exportRows={rows as unknown as Record<string, unknown>[]}
      exportColumns={[
        { key: "category", label: "Category" },
        { key: "amount", label: "Amount", format: "currency" },
        { key: "date", label: "Date", format: "date" },
        { key: "status", label: "Status" },
        { key: "paymentMode", label: "Payment Mode" },
        { key: "projectName", label: "Project" },
        { key: "supplierName", label: "Vendor" },
        { key: "payeeName", label: "Payee" },
        { key: "notes", label: "Notes" },
      ] as MobileColumnSpec[]}
      exportSummary={`${rows.length} expenses · ${categories.size} categories`}
    />
  );
}

/** Claims tab — mirrors /m/expense-claims */
async function AccountsClaimsTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();
  const canApprove = __effPerms.includes(PERM.EXPENSE_APPROVE);
  const canCreate = __effPerms.includes(PERM.EXPENSE_CREATE);

  const BATCH_SIZE = 40;
  const claims = await prisma.expenseClaim.findMany({
    where: { ...await scopeWhere("ExpenseClaim"),...await scopeWhere("ExpenseClaim"),  companyId: company.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: BATCH_SIZE + 1,
    include: {
      claimant: { select: { id: true, name: true } },
      project: { select: { id: true, name: true } }}});

  const hasMore = claims.length > BATCH_SIZE;
  const batch = hasMore ? claims.slice(0, BATCH_SIZE) : claims;
  const last = batch[batch.length - 1];
  const nextCursor = hasMore && last
    ? `${last.createdAt.toISOString()}|${last.id}`
    : null;

  const rows: ExpenseClaimListItem[] = batch.map((c) => ({
    id: c.id,
    claimantName: c.claimant?.name ?? "—",
    projectName: c.project?.name ?? null,
    status: c.status,
    totalAmount: toNum(c.totalAmount),
    submittedAt: c.submittedAt?.toISOString() ?? c.createdAt.toISOString(),
    description: c.description ?? null}));

  const totalAmount = rows.reduce((s, c) => s + toNum(c.totalAmount), 0);
  const pendingCount = rows.filter((c) => c.status === "SUBMITTED").length;

  return (
    <MobileExpenseClaimsList
      items={rows}
      totalAmount={totalAmount}
      pendingCount={pendingCount}
      canApprove={canApprove}
      canCreate={canCreate}
      loadMoreUrl="/api/mobile/list/expense-claims"
      initialCursor={nextCursor}
    />
  );
}

/** Petty Cash tab — mirrors /m/petty-cash */
async function AccountsPettyCashTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();
  const canManage = __effPerms.includes(PERM.FINANCE_MANAGE);
  const canSpend = __effPerms.includes(PERM.EXPENSE_CREATE);

  const floats = await prisma.pettyCashFloat.findMany({
    where: { ...await scopeWhere("PettyCashFloat"),...await scopeWhere("PettyCashFloat"),  companyId: company.id },
    orderBy: { name: "asc" },
    include: {
      project: { select: { id: true, name: true } },
      custodian: { select: { id: true, name: true } },
      topUps: { orderBy: { date: "desc" }, take: 5 }}});

  const currentUser = await getCurrentUser();
  const rows: PettyCashFloatListItem[] = floats.map((f) => ({
    id: f.id,
    name: f.name,
    projectName: f.project?.name ?? null,
    custodianId: f.custodianId,
    custodianName: f.custodian?.name ?? null,
    floatAmount: toNum(f.floatAmount),
    topUpTotal: toNum(f.topUpTotal),
    spentTotal: toNum(f.spentTotal),
    topUpCount: f.topUps.length,
    lastTopUpDate: f.topUps[0]?.date.toISOString() ?? null}));

  // floatAmount is the running balance (already net of top-ups + spends)
  const totalBalance = rows.reduce((s, f) => s + toNum(f.floatAmount), 0);
  const totalTopUps = rows.reduce((s, f) => s + toNum(f.topUpTotal), 0);

  return (
    <MobilePettyCashList
      items={rows}
      totalBalance={totalBalance}
      totalTopUps={totalTopUps}
      canManage={canManage}
      canSpend={canSpend}
      currentUserId={currentUser?.id ?? null}
    />
  );
}

/** Supplier Payments tab — mirrors /m/supplier-payments */
async function AccountsPaymentsTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();
  const canManage = __effPerms.includes(PERM.FINANCE_MANAGE);
  const canViewProcurement = __effPerms.includes(PERM.PROCUREMENT_VIEW);

  const BATCH_SIZE = 40;
  const payments = await prisma.supplierPayment.findMany({
    where: { ...await scopeWhere("SupplierPayment"), companyId: company.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: BATCH_SIZE + 1,
    include: {
      supplier: { select: { id: true, name: true } },
      purchaseOrder: { select: { id: true, poNumber: true } },
      invoice: { select: { invoiceNumber: true } }}});

  const hasMore = payments.length > BATCH_SIZE;
  const batch = hasMore ? payments.slice(0, BATCH_SIZE) : payments;
  const last = batch[batch.length - 1];
  const nextCursor = hasMore && last
    ? `${last.createdAt.toISOString()}|${last.id}`
    : null;

  const rows: SupplierPaymentListItem[] = batch.map((p) => ({
    id: p.id,
    paymentNumber: p.paymentNumber,
    supplierName: p.supplier.name,
    supplierId: p.supplier.id,
    poId: p.purchaseOrder?.id ?? null,
    poNumber: p.purchaseOrder?.poNumber ?? null,
    invoiceNumber: p.invoice?.invoiceNumber ?? null,
    amount: toNum(p.amount),
    paymentDate: p.paymentDate.toISOString(),
    paymentMode: p.paymentMode,
    status: p.status}));

  const totalAmount = rows.reduce((s, p) => s + toNum((p.status === "VOID" ? 0 : p.amount)), 0);

  return (
    <MobileSupplierPaymentsList
      items={rows}
      totalAmount={totalAmount}
      canManage={canManage}
      canViewProcurement={canViewProcurement}
      loadMoreUrl="/api/mobile/list/supplier-payments"
      initialCursor={nextCursor}
    />
  );
}

/** Receipts tab — mirrors /m/books/receipts */
async function AccountsReceiptsTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();

  const [assetPayments, materialPayments] = await Promise.all([
    prisma.assetSalePayment.findMany({
      where: { ...await scopeWhere("AssetSalePayment"), assetSale: { companyId: company.id }, status: "RECEIVED" },
      orderBy: { paymentDate: "desc" },
      take: 50,
      include: { assetSale: { select: { customer: { select: { name: true } }, saleNumber: true } } }}).catch(() => []),
    prisma.materialSalePayment.findMany({
      where: { ...await scopeWhere("MaterialSalePayment"), sale: { companyId: company.id }, status: { not: "VOID" }, direction: "IN" },
      orderBy: { paymentDate: "desc" },
      take: 50,
      include: { sale: { select: { customer: { select: { name: true } }, saleNumber: true, partyName: true } } }}).catch(() => []),
  ]);

  const items: ReceiptListItem[] = [
    ...assetPayments.map((r) => ({
      id: r.id, kind: "ASSET" as const, customerName: r.assetSale.customer.name,
      saleNumber: r.assetSale.saleNumber, mode: r.mode, amount: toNum(r.amount),
      paymentDate: r.paymentDate.toISOString()})),
    ...materialPayments.map((r) => ({
      id: r.id, kind: "MATERIAL" as const, customerName: r.sale.partyName ?? r.sale.customer.name,
      saleNumber: r.sale.saleNumber, mode: r.paymentMode, amount: toNum(r.amount),
      paymentDate: r.paymentDate.toISOString()})),
  ].sort((a, b) => +new Date(b.paymentDate) - +new Date(a.paymentDate));

  const total = items.reduce((s, r) => s + toNum(r.amount), 0);
  const avg = items.length > 0 ? total / items.length : 0;

  return (
    <div>
      <div className="grid grid-cols-3 gap-1.5 mb-4">
        <MobileStatCard label="Total Received" value={formatCurrencyCompact(total)} icon={Wallet} tone="go" />
        <MobileStatCard label="Count" value={formatNumber(items.length, 0)} icon={Wallet} />
        <MobileStatCard label="Average" value={formatCurrencyCompact(avg)} icon={Wallet} />
      </div>
      {items.length === 0 ? (
        <MobileEmptyState icon={Wallet} title="No payments received" hint="Record payments from the Sales section" />
      ) : (
        <MobileReceiptsList
          items={items}
          exportTitle="Receipts"
          exportRows={items as unknown as Record<string, unknown>[]}
          exportColumns={[
            { key: "saleNumber", label: "Receipt Number" },
            { key: "customerName", label: "Customer" },
            { key: "kind", label: "Type" },
            { key: "amount", label: "Amount", format: "currency" },
            { key: "paymentDate", label: "Date" },
            { key: "mode", label: "Mode" },
          ] as MobileColumnSpec[]}
          exportSummary={`${items.length} receipts · ${formatCurrencyCompact(total)} total`}
        />
      )}
    </div>
  );
}

/** GL tab — mirrors /m/books/gl */
async function AccountsGlTab() {
  const company = await getCompany();
  const __effPerms = await getEffectivePermissions();
  if (!__effPerms.includes(PERM.FINANCE_VIEW)) notFound();

  const accounts = await prisma.glAccount.findMany({
    where: { companyId: company.id },
    orderBy: { code: "asc" },
    include: {
      journalLines: {
        where: { journalEntry: { companyId: company.id } },
        select: { debit: true, credit: true }}}});

  const rows = accounts
    .map((a) => {
      const debit = a.journalLines.reduce((s, l) => s + toNum(l.debit), 0);
      const credit = a.journalLines.reduce((s, l) => s + toNum(l.credit), 0);
      const balance = debit - credit;
      return { code: a.code, name: a.name, type: a.type, debit, credit, balance };
    })
    .filter((r) => r.debit !== 0 || r.credit !== 0);

  const totalDebit = rows.reduce((s, r) => s + toNum(r.debit), 0);
  const totalCredit = rows.reduce((s, r) => s + toNum(r.credit), 0);

  const serialized: GlListItem[] = rows.map((r) => ({
    code: r.code, name: r.name, type: r.type,
    debit: r.debit, credit: r.credit, balance: r.balance}));

  return (
    <div>
      <div className="grid grid-cols-2 gap-2 mb-4">
        <MobileStatCard label="Total Debit" value={formatCurrencyCompact(totalDebit)} icon={BookOpen} />
        <MobileStatCard label="Total Credit" value={formatCurrencyCompact(totalCredit)} icon={BookOpen} tone="go" />
      </div>
      {accounts.length === 0 && (
        <div className="mb-4 flex justify-end">
          <MobileReseedAccountsButton />
        </div>
      )}
      {totalDebit !== totalCredit && (
        <div
          className="mb-4 rounded-[0.5rem] border-2 px-3 py-2 text-m-caption font-semibold"
          style={{
            borderColor: "color-mix(in srgb, var(--color-stop) 30%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--color-stop) 5%, transparent)",
            color: "var(--color-stop)"}}
        >
          Out of balance by {formatCurrencyCompact(Math.abs(totalDebit - totalCredit))}
        </div>
      )}
      {rows.length === 0 ? (
        <MobileEmptyState icon={BookOpen} title="No journal entries" hint="Post transactions to see balances" />
      ) : (
        <MobileGlList
          items={serialized}
          exportTitle="Trial Balance"
          exportRows={serialized as unknown as Record<string, unknown>[]}
          exportColumns={[
            { key: "code", label: "Code" },
            { key: "name", label: "Account" },
            { key: "type", label: "Type" },
            { key: "debit", label: "Debit", format: "currency" },
            { key: "credit", label: "Credit", format: "currency" },
            { key: "balance", label: "Balance", format: "currency" },
          ] as MobileColumnSpec[]}
          exportSummary={`${serialized.length} accounts`}
        />
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * PLANNED TAB — recurring expenses + expense budgets with variance
 * ═══════════════════════════════════════════════════════════════════════════ */
async function AccountsPlannedTab({
  projects,
  categories,
  suppliers,
  canManage,
}: {
  projects: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  canManage: boolean;
}) {
  await connection();
  const company = await getCompany();

  const [recurringRows, budgetRows, variance] = await Promise.all([
    prisma.recurringExpense.findMany({
      where: { companyId: company.id, ...await scopeWhere("RecurringExpense", {}) },
      orderBy: { nextRunDate: "asc" },
      take: 300,
      include: {
        project: { select: { id: true, name: true } },
        categoryMaster: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
      },
    }),
    prisma.expenseBudget.findMany({
      where: { companyId: company.id, ...await scopeWhere("ExpenseBudget", {}) },
      orderBy: { periodStart: "desc" },
      take: 300,
      include: {
        project: { select: { id: true, name: true } },
        categoryMaster: { select: { id: true, name: true } },
      },
    }),
    getExpenseBudgetVariance(company.id).catch(() => []),
  ]);

  const varianceMap = new Map(variance.map((v) => [v.budgetId, v]));

  const recurring: RecurringItem[] = recurringRows.map((r) => ({
    id: r.id,
    category: r.category,
    categoryName: r.categoryMaster?.name ?? null,
    amount: toNum(r.amount),
    frequency: r.frequency,
    startDate: r.startDate.toISOString(),
    endDate: r.endDate?.toISOString() ?? null,
    nextRunDate: r.nextRunDate.toISOString(),
    lastRunDate: r.lastRunDate?.toISOString() ?? null,
    isActive: r.isActive,
    projectName: r.project?.name ?? null,
    payeeName: r.payeeName,
    supplierName: r.supplier?.name ?? null,
    paymentMode: r.paymentMode,
  }));

  const budgets: BudgetItem[] = budgetRows.map((b) => {
    const v = varianceMap.get(b.id);
    return {
      id: b.id,
      category: b.category,
      categoryName: b.categoryMaster?.name ?? null,
      amount: toNum(b.amount),
      periodStart: b.periodStart.toISOString(),
      periodEnd: b.periodEnd.toISOString(),
      projectName: b.project?.name ?? null,
      actualAmount: v?.actualAmount ?? 0,
      variance: v?.variance ?? toNum(b.amount),
      utilizationPct: v?.utilizationPct ?? 0,
    };
  });

  return (
    <MobilePlannedView
      recurring={recurring}
      budgets={budgets}
      projects={projects}
      categories={categories}
      suppliers={suppliers}
      canManage={canManage}
    />
  );
}
