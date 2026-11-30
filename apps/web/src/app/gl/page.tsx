import { Suspense } from "react";
import { connection } from "next/server";
import { prisma } from "@nirman/db";
import { trialBalance, getTallySyncStats, getIntegrationConfig } from "@nirman/services";
import { getCompany, toNum, getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";
import { GeneralLedgerView } from "@/components/finance/general-ledger-view";
import { TallySyncPanel } from "@/components/finance/tally-sync-panel";
import { GstReportsPanel } from "@/components/finance/gst-reports-panel";

import { NoAccess } from "@/components/no-access";
export const metadata = { title: "General Ledger · Nirman" };

export default function GeneralLedgerPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="General Ledger"
        description="Double-entry bookkeeping and GST posting. Every transaction posts a balanced journal entry automatically."
      />
      <Suspense fallback={<PageLoading label="Loading trial balance…" />}>
        <GeneralLedgerContent />
      </Suspense>
    </div>
  );
}

async function GeneralLedgerContent() {
  await connection();
  const __effPerms = await getUserPermissions();
  const company = await getCompany();

  if (!__effPerms.includes(PERM.FINANCE_VIEW)) {
    return (
      <NoAccess what="the general ledger" permission={PERM.FINANCE_VIEW} />
    );
  }

  const [tb, accounts, tallyStats, tallyConfig, projects] = await Promise.all([
    trialBalance(company.id),
    prisma.glAccount.findMany({
    where: { companyId: company.id }, take: 500, orderBy: { code: "asc" } }),
    getTallySyncStats(company.id),
    getIntegrationConfig({ companyId: company.id, key: "TALLY" }),
    prisma.project.findMany({ where: { companyId: company.id, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 200 }),
  ]);

  const accountRows = accounts.map((a) => ({
    code: a.code,
    name: a.name,
    type: a.type,
    isSystem: a.isSystem,
  }));

  const tbRows = tb.accounts.map((a) => ({
    code: a.code,
    name: a.name,
    type: a.type,
    debit: toNum(a.debit),
    credit: toNum(a.credit),
    balance: toNum(a.balance),
  }));

  return (
    <>
      <GeneralLedgerView
        accounts={accountRows}
        trialBalance={tbRows}
        totalDebit={toNum(tb.totalDebit)}
        totalCredit={toNum(tb.totalCredit)}
        isBalanced={tb.isBalanced}
        canManage={__effPerms.includes(PERM.FINANCE_MANAGE)}
        glLockedUntil={company.glLockedUntil ? company.glLockedUntil.toISOString() : null}
        projects={projects.map((p) => ({ id: p.id, name: p.name }))}
      />
      {__effPerms.includes(PERM.FINANCE_VIEW) && (
        <GstReportsPanel />
      )}
      {__effPerms.includes(PERM.FINANCE_MANAGE) && (
        <TallySyncPanel stats={{ ...tallyStats, configured: !!tallyConfig?.enabled }} />
      )}
    </>
  );
}
