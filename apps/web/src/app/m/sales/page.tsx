import { prisma } from "@nirman/db";
import { Suspense } from "react";
import { toNum, getCurrentUser, scopeWhere, getActionPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { MobileListPage } from "@/components/mobile/v2/list-page";
import { loadQuickActionContext } from "@/lib/quick-action-server";
import type { LeadRow } from "@/lib/types";
import { MobileSalesHub } from "./MobileSalesHub";
import { SalesInteractive } from "./sales-interactive";
import { DepartmentActivityFeed } from "@/components/department-activity-feed";
import { NextActionCardView } from "@/components/mobile/v2/guidance";
import { listNextDefs } from "@/lib/flow-map";

/**
 * /m/sales — Sales Collection page.
 *
 * Purpose: a salesperson opens this to collect money. The page is
 * organized around "what's owed to me" — not "list of all sales".
 *
 * The page answers three questions:
 *   1. How much is outstanding across all deals?  → Collection banner
 *   2. Which deals need payment right now?        → Outstanding cards (sorted by amount due)
 *   3. What's already been collected?             → Settled summary
 *
 * Each outstanding card has an inline "Record Payment" action.
 * A "New Sale" button is at the top for starting a new deal.
 */
export default function MobileSalesPage() {
  return (
    <MobileListPage perm={PERM.SALES_VIEW} managePerm={PERM.SALES_MANAGE} scopeAware what="sales" permission="sales.view">
      {async ({ company, perms, canManage }) => {
        const currentUser = await getCurrentUser();
        const actions = await getActionPermissions();
        const canCreateSale = actions?.canCreateMaterialSale ?? perms.includes(PERM.SALES_MANAGE);
        const [sales, leads, projects, units, salesMembers, qaCtx] = await Promise.all([
          prisma.assetSale.findMany({
            where: {...await scopeWhere("AssetSale"),  companyId: company.id, status: "ACTIVE" },
            orderBy: { saleDate: "desc" },
            take: 50,
            include: {
              customer: { select: { id: true, name: true, phone: true } },
              builtUnit: { select: { unitNumber: true, unitType: true, project: { select: { name: true } } } },
              project: { select: { name: true } },
              payments: { where: { status: { not: "VOID" }, OR: [{ chequeStatus: null }, { chequeStatus: "CLEARED" }] }, select: { amount: true, interestAmount: true } }}}),
          prisma.lead.findMany({
            where: {...await scopeWhere("Lead"),  companyId: company.id, deletedAt: null },
            orderBy: [{ nextFollowUpAt: "asc" }, { createdAt: "desc" }],
            take: 50,
            include: {
              project: { select: { id: true, name: true } },
              interestedUnit: { select: { id: true, unitNumber: true } },
              assignedTo: { select: { id: true, name: true } },
              activities: { orderBy: { occurredAt: "desc" }, take: 1 },
              _count: { select: { activities: true } }}}),
          prisma.project.findMany({
            where: { ...await scopeWhere("Project"), companyId: company.id, deletedAt: null, status: { in: ["PLANNED", "ACTIVE"] } },
            orderBy: { name: "asc" },
            select: { id: true, name: true }}),
          prisma.builtUnit.findMany({
            where: {...await scopeWhere("BuiltUnit"),  deletedAt: null, status: { in: ["AVAILABLE", "HOLD"] }, saleId: null, project: { companyId: company.id, deletedAt: null } },
            orderBy: [{ project: { name: "asc" } }, { unitNumber: "asc" }],
            take: 100,
            select: { id: true, unitNumber: true, unitType: true, projectId: true, project: { select: { name: true } } }}),
          prisma.userCompany.findMany({
            where: { companyId: company.id, role: { in: ["OWNER", "ADMIN", "PROJECT_DIRECTOR", "SALES_MANAGER"] }, user: { active: true, isHidden: { not: true } } },
            orderBy: { user: { name: "asc" } },
            select: { user: { select: { id: true, name: true } } }}),
          loadQuickActionContext("sales"),
        ]);

        const items = sales.map((s) => {
          const totalPaid = s.payments.reduce((sum, p) => sum + toNum(p.amount) - toNum(p.interestAmount), 0);
          const salePrice = toNum(s.salePrice);
          const balance = salePrice + toNum(s.gstAmount) - totalPaid;
          const assetLabel = s.builtUnit
            ? `${s.builtUnit.unitNumber} · ${s.builtUnit.project.name}`
            : s.assetType === "LAND"
              ? `Land${s.project ? ` · ${s.project.name}` : ""}`
              : s.assetType === "PROJECT"
                ? `Project · ${s.project?.name ?? "—"}`
                : (s.project?.name ?? "Sale");
          return {
            id: s.id,
            saleNumber: s.saleNumber,
            customerName: s.customer.name,
            customerId: s.customer.id,
            customerPhone: s.customer.phone,
            assetLabel,
            saleDate: s.saleDate.toISOString(),
            salePrice,
            totalPaid,
            balance,
            paymentStatus: s.paymentStatus,
            saleStage: s.saleStage};
        });

        const leadRows: LeadRow[] = leads.map((lead) => ({
          id: lead.id,
          name: lead.name,
          phone: lead.phone,
          email: lead.email,
          source: lead.source,
          stage: lead.stage,
          priority: lead.priority,
          score: lead.score,
          budgetMin: lead.budgetMin == null ? null : toNum(lead.budgetMin),
          budgetMax: lead.budgetMax == null ? null : toNum(lead.budgetMax),
          interestedUnitType: lead.interestedUnitType,
          notes: lead.notes,
          projectId: lead.projectId,
          projectName: lead.project?.name ?? null,
          interestedUnitId: lead.interestedUnitId,
          interestedUnitLabel: lead.interestedUnit ? `Unit ${lead.interestedUnit.unitNumber}` : null,
          assignedToId: lead.assignedToId,
          assignedToName: lead.assignedTo?.name ?? null,
          convertedCustomerId: lead.convertedCustomerId,
          nextFollowUpAt: lead.nextFollowUpAt?.toISOString() ?? null,
          lastContactAt: lead.lastContactAt?.toISOString() ?? null,
          lostReason: lead.lostReason,
          convertedAt: lead.convertedAt?.toISOString() ?? null,
          createdAt: lead.createdAt.toISOString(),
          activityCount: lead._count.activities,
          latestActivity: lead.activities[0] ? {
            type: lead.activities[0].type,
            note: lead.activities[0].note,
            outcome: lead.activities[0].outcome,
            occurredAt: lead.activities[0].occurredAt.toISOString()} : null}));

        // Aggregate stats
        const totalValue = items.reduce((s, x) => s + toNum(x.salePrice), 0);
        const totalCollected = items.reduce((s, x) => s + toNum(x.totalPaid), 0);
        const totalOutstanding = items.reduce((s, x) => s + toNum(x.balance), 0);
        const outstandingCount = items.filter((x) => x.balance > 0).length;
        const settledCount = items.filter((x) => x.balance <= 0).length;
        const collectionPct = totalValue > 0 ? Math.round((totalCollected / totalValue) * 100) : 0;
        const listNext = listNextDefs("assetSale")[0];

        return (
          <>
            <DepartmentActivityFeed department="sales" />
            {listNext && canManage && outstandingCount > 0 ? (
              <NextActionCardView
                label={listNext.label(outstandingCount)}
                actionVerb="Show"
                reason={listNext.reason}
                tone="signal"
                href="/m/sales?tab=collections"
              />
            ) : null}
            {/* ── Quick actions — persona-aware, editable (same shared
                bar as site/hr/accounts/inventory). Lands the product
                tour's step 1 for the sales persona. ── */}
            <Suspense fallback={null}>
              <SalesInteractive persona={qaCtx.persona} savedLayouts={qaCtx.savedLayouts} extraActions={qaCtx.extraActions} permissions={qaCtx.permissions} />
            </Suspense>
            <MobileSalesHub
            leads={leadRows}
            sales={items}
            stats={{ totalValue, totalCollected, totalOutstanding, outstandingCount, settledCount, collectionPct }}
            projects={projects}
            units={units.map((unit) => ({
              id: unit.id,
              projectId: unit.projectId,
              projectName: unit.project.name,
              label: `Unit ${unit.unitNumber} · ${unit.unitType.replaceAll("_", " ")}`}))}
            assignees={salesMembers.map((membership) => membership.user)}
            canManage={canManage}
            canCreate={canCreateSale}
            currentUserId={currentUser?.id ?? null}
          />
        </>
        );
      }}
    </MobileListPage>
  );
}
