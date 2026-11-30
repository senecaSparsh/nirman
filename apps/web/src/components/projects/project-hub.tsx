"use client";

import { useEffect, useMemo, useState } from "react";
import { useFetch } from "@/lib/use-fetch";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Package, Truck, Home, LandPlot, Wallet, Wrench,
  ArrowRight, TrendingUp, Clock,
  Plus, MapPin, AlertTriangle,
  ShieldCheck, KeyRound, FileText, Landmark,
} from "lucide-react";
import type { ProjectFormValues } from "@/components/projects/project-form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { SitePourLive } from "@/components/projects/site-pour-live";
import type { SiteProgress } from "@/lib/site-pour";
import { DataTable } from "@/components/ui/data-table";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { statusColor, StatusPill } from "@/components/page";
import { formatCurrency, formatNumber, formatDate, cn, toNum} from "@/lib/utils";
import { ProjectDetailActions } from "./project-detail-actions";
import { PhasesSection, type PhaseRow } from "./phases-section";
import { BuiltUnitFormDialog } from "@/components/built-units/built-unit-form-dialog";
import { LegalDocsSection } from "@/components/legal/legal-docs-section";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { ProjectCostFormDialog } from "@/components/finance/project-cost-form-dialog";
import { EscrowWithdrawalDialog } from "@/components/projects/escrow-withdrawal-dialog";
import { BocwCessPaymentDialog } from "@/components/projects/bocw-cess-payment-dialog";
import { useTabParam } from "@/lib/use-tab-param";
import { useTrackRecent } from "@/lib/use-recently-viewed";
import { useHydratedDate } from "@/lib/use-hydrated-date";
import type {
  PurchaseOrderRow, TransferRow, BuiltUnitRow, LandParcelRow,
  StockMovementRow, ProjectCostRow, MaterialIssueListRow,
} from "@/lib/types";

// ───────────────────────────────────────────────────────────
//  Types for project hub data
// ───────────────────────────────────────────────────────────

export type ProjectHubData = {
  project: {
    id: string;
    name: string;
    type: string;
    status: string;
    address: string | null;
    description: string | null;
    startDate: string | null;
    endDate: string | null;
    totalBudget: number | null;
    totalProjectCost: number | null;
    costPerSqft: number | null;
    totalSellableArea: number | null;
    reraNumber: string | null;
    reraRegistrationDate: string | null;
    reraValidityDate: string | null;
    reraWebsiteUrl: string | null;
    // RERA escrow — designated account + computed 70% position
    escrowBankName?: string | null;
    escrowAccountNo?: string | null;
    escrowCollected?: number;
    escrowLedgerBalance?: number;
    escrowWithdrawnTotal?: number;
    escrowRequired?: number;
    escrowWithdrawals?: {
      id: string; withdrawalNo: number; amount: number; purpose: string;
      engineerName: string; architectName: string; caName: string;
      certificateUrl: string | null; certifiedCumulativeLimit: number | null;
      status: string; createdAt: string;
    }[];
    escrowSpent?: number;
    // BOCW cess (D27) — state welfare-board assessment + payments
    bocwCessRate?: number | null;
    bocwCessRegNo?: string | null;
    bocwAssessedDue?: number | null;
    bocwPaid?: number;
    bocwOutstanding?: number | null;
    bocwPayments?: {
      id: string; amount: number; paymentDate: string;
      challanNo: string | null; notes: string | null; status: string;
    }[];
    lciThreshold: number | null;
    // Possession tracking
    isPossessed?: boolean;
    possessionDate?: string | null;
    possessionNotes?: string | null;
  };
  stats: {
    builtUnitCount: number;
    availableUnits: number;
    soldUnits: number;
    landParcelCount: number;
    stockLocationCount: number;
    materialIssueCount: number;
    openPOCount: number;
    openRequisitionCount: number;
    equipmentCount: number;
  };
  pnl: {
    totalCost: number;
    revenue: number;
    profit: number;
    margin: number;
  };
  purchaseOrders: PurchaseOrderRow[];
  transfers: TransferRow[];
  builtUnits: BuiltUnitRow[];
  landParcels: LandParcelRow[];
  stockMovements: StockMovementRow[];
  projectCosts: ProjectCostRow[];
  materialIssues: MaterialIssueListRow[];
  phases: PhaseRow[];
  stockLocations: { id: string; name: string; type: string; address: string | null }[];
  equipment: {
    id: string;
    assetTag: string;
    name: string;
    category: string | null;
    status: string;
    currentValue: number;
    assignedAt: string | null;
  }[];
  // ── New: Construction tab data ──────────────────────────────
  boqItems: {
    id: string;
    description: string;
    unit: string;
    qty: number;
    rate: number;
    amount: number;
    category: string | null;
  }[];
  wbsNodes: {
    id: string;
    name: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    progressPct: number;
    parentNodeName: string | null;
  }[];
  sitePour?: SiteProgress | null;
  workOrders: {
    id: string;
    woNumber: string;
    subcontractorName: string;
    status: string;
    totalValue: number;
    raBillCount: number;
    startDate: string | null;
  }[];
  mbEntries: {
    id: string;
    mbNumber: string;
    description: string;
    qty: number;
    unit: string;
    status: string;
    date: string;
  }[];
  // ── New: DPRs tab data ──────────────────────────────────────
  dprs: {
    id: string;
    reportDate: string;
    workType: string | null;
    approvalStatus: string;
    labourCount: number;
    notes: string | null;
    submittedByName: string | null;
  }[];
  // ── New: Variance tab data ──────────────────────────────────
  variance: {
    budgetTotal: number;
    actualTotal: number;
    variancePct: number;
    materialIssuesTotal: number;
    labourCostTotal: number;
    workOrderTotal: number;
    otherCostsTotal: number;
    landCostTotal: number;
  };
  // ── Legal documents (permissions, licenses, NOCs, certificates, ATS) ──
  legalDocs?: import("@/components/legal/legal-docs-section").LegalDocRow[];
  canManageLegal?: boolean;
  canManageFinance?: boolean;
  canManage?: boolean;
  canReallocate?: boolean;
  quickActionPerms?: {
    canCreatePO?: boolean;
    canIssueMaterials?: boolean;
    canManageUnits?: boolean;
    canCreateSale?: boolean;
    canAddCost?: boolean;
  };
};

const MOVEMENT_VARIANT: Record<string, "default" | "success" | "warning" | "muted" | "danger"> = {
  PURCHASE_RECEIPT: "success", TRANSFER_IN: "default", TRANSFER_OUT: "warning",
  ISSUE_TO_PROJECT: "warning", ADJUSTMENT_IN: "success", ADJUSTMENT_OUT: "danger",
  RETURN: "muted", SALE: "default", OPENING_BALANCE: "default",
};

const TYPE_LABELS: Record<string, string> = {
  RESIDENTIAL: "Residential", COMMERCIAL: "Commercial", WAREHOUSE: "Warehouse",
  MALL: "Mall / Retail", LAND: "Land Development", OTHER: "Other",
};

const COST_TYPE_LABELS: Record<string, string> = {
  LABOUR: "Labour", OVERHEAD: "Overhead", EQUIPMENT: "Equipment",
  CONTRACTOR: "Contractor", PERMIT: "Permit", TRANSFER_DUTY: "Transfer Duty", OTHER: "Other",
};

const UNIT_TYPE_LABELS: Record<string, string> = {
  BHK_1: "1 BHK", BHK_2: "2 BHK", BHK_3: "3 BHK", BHK_4: "4 BHK",
  SHOP: "Shop", OFFICE: "Office", WAREHOUSE_UNIT: "Warehouse Unit", OTHER: "Other",
};

export function ProjectHub({
  data,
  editInitial,
}: {
  data: ProjectHubData;
  editInitial: ProjectFormValues;
}) {
  const [tab, setTab] = useTabParam(
    ["overview","procurement","stock","construction","units","land","finance","equipment","legal"] as const,
    "overview",
  );
  const { project, stats, pnl } = data;
  const trackRecent = useTrackRecent();
  const router = useRouter();
  const [possessionSubmitting, setPossessionSubmitting] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [withdrawalOpen, setWithdrawalOpen] = useState(false);
  const [cessOpen, setCessOpen] = useState(false);
  const now = useHydratedDate();

  const reraDays = useMemo(() => {
    if (!project.reraValidityDate) return null;
    return Math.ceil((new Date(project.reraValidityDate).getTime() - (now?.getTime() ?? 0)) / (1000 * 60 * 60 * 24));
  }, [project.reraValidityDate, now]);

  async function handleTogglePossession() {
    setPossessionSubmitting(true);
    try {
      const res = await fetch(`/api/projects/${project.id}/possession`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPossessed: !project.isPossessed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update possession");
      }
      toast.success(project.isPossessed ? "Possession revoked" : "Possession marked");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update possession");
    } finally {
      setPossessionSubmitting(false);
    }
  }

  useEffect(() => {
    trackRecent({ type: "project", id: project.id, label: project.name, href: `/projects/${project.id}` });
  }, [project.id, project.name, trackRecent]);

  return (
    <div className="space-y-5">
      {/* Back link + action buttons on the same row */}
      <div className="flex items-center justify-between">
        <Button asChild variant="ghost" size="sm">
          <Link href="/projects">← Projects</Link>
        </Button>
        <div className="flex items-center gap-2">
          <QuickActionsMenu perms={data.quickActionPerms} />
          <ProjectDetailActions projectId={project.id} initial={editInitial} editOpen={editOpen} setEditOpen={setEditOpen} canManage={data.canManage ?? false} canReallocate={data.canReallocate ?? false} />
        </div>
      </div>

      {/* Header — badges + meta sit in the description slot, right under the title */}
      <PageHeader
        title={project.name}
        description={
          <div className="flex flex-wrap items-center gap-4 text-caption text-muted-foreground">
            <StatusPill status={project.status} />
            <Badge variant="outline">{TYPE_LABELS[project.type] ?? project.type}</Badge>
            {project.reraNumber ? (
              <Badge variant="outline" className="border-success/40 text-success gap-1">
                <ShieldCheck className="h-3 w-3" /> RERA: {project.reraNumber}
              </Badge>
            ) : (
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-warning/40 px-2 py-0.5 text-caption font-medium text-warning transition-colors hover:bg-warning/10"
                title="Register RERA number"
              >
                <ShieldCheck className="h-3 w-3" /> RERA: Not registered
              </button>
            )}
            {project.address && <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{project.address}</span>}
            {(project.startDate || project.endDate) && <span className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{formatDate(project.startDate)} → {formatDate(project.endDate)}</span>}
          </div>
        }
        stats={[
          { label: "Budget", value: project.totalBudget ? formatCurrency(project.totalBudget) : "—", hint: "Total approved budget for this project." },
          { label: "Cost", value: project.totalProjectCost ? formatCurrency(project.totalProjectCost) : "—", hint: "Actual cost incurred to date (land + material + labour + overhead)." },
          { label: "Cost/Sq.Ft", value: project.costPerSqft ? formatCurrency(project.costPerSqft) : "—", hint: "Cost per square foot of sellable area." },
          { label: "Area", value: project.totalSellableArea ? `${formatNumber(project.totalSellableArea, 0)} Sq.Ft` : "—", hint: "Total sellable area across all built units." },
          { label: "LCI %", value: project.lciThreshold != null ? `${project.lciThreshold}%` : "Default", hint: "Low-Cost Item threshold — items below this % of budget are auto-procured without PO." },
          { label: "Revenue", value: formatCurrency(pnl.revenue), tone: "success", hint: "Revenue from unit sales and other income." },
          { label: "Profit", value: formatCurrency(pnl.profit), tone: pnl.profit >= 0 ? "success" : "danger", hint: `Net profit — ${pnl.margin.toFixed(1)}% margin.` },
        ]}
      />

      {/* RERA expiry warning */}
      {project.reraNumber && reraDays !== null && (() => {
        const days = reraDays;
        if (days > 30) return null;
        const isExpired = days < 0;
        return (
          <div className={cn(
            "flex items-start gap-2 rounded-md border px-3 py-2",
            isExpired ? "border-danger/30 bg-danger-soft/20" : "border-warning/30 bg-warning-soft/30",
          )}>
            <ShieldCheck className={cn("h-4 w-4 shrink-0 mt-0.5", isExpired ? "text-danger" : "text-warning")} />
            <div className="min-w-0">
              <p className={cn("text-body font-medium", isExpired ? "text-danger" : "text-warning")}>
                {isExpired
                  ? `RERA registration expired ${Math.abs(days)} days ago`
                  : `RERA registration expires in ${days} days`}
              </p>
              <p className="text-caption text-muted-foreground">
                {isExpired
                  ? "This project's RERA registration has lapsed. Renew immediately — selling units without active RERA registration is illegal."
                  : "Renew RERA registration before it lapses. Selling units without active RERA registration is illegal."}
                {project.reraWebsiteUrl && (
                  <> · <a href={project.reraWebsiteUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">RERA website</a></>
                )}
              </p>
            </div>
          </div>
        );
      })()}

      {/* RERA escrow position — 70% of buyer collections must sit in the
          designated account; withdrawals need engineer + architect + CA
          certification. Shown for RERA-registered projects or once money
          starts moving. */}
      {(project.reraNumber || (project.escrowCollected ?? 0) > 0) && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-surface-muted/40 px-3 py-2">
          <Landmark className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
          <div className="min-w-0 flex-1 text-caption">
            <div className="font-medium text-foreground">RERA escrow — 70% rule</div>
            {project.escrowBankName ? (
              <div className="text-muted-foreground">
                Designated: {project.escrowBankName}{project.escrowAccountNo ? ` · A/C …${project.escrowAccountNo.slice(-4)}` : ""}
              </div>
            ) : (
              <button type="button" onClick={() => setEditOpen(true)} className="text-warning hover:underline">
                No escrow account designated — set it in project settings
              </button>
            )}
            <div className="text-muted-foreground">
              Cleared collections {formatCurrency(project.escrowCollected ?? 0)} · 70% designated-account deposit target {formatCurrency(project.escrowRequired ?? 0)} (not a current-balance requirement)
            </div>
            {project.escrowLedgerBalance != null && (
              <div className="text-muted-foreground">
                Current escrow ledger balance {formatCurrency(project.escrowLedgerBalance)} (after posted withdrawals)
              </div>
            )}
            {(project.escrowSpent ?? 0) > 0 && (() => {
              const required = project.escrowRequired ?? 0;
              const spent = project.escrowSpent ?? 0;
              const pct = required > 0 ? Math.round((spent / required) * 100) : 0;
              return (
                <div className="text-muted-foreground">
                  Construction spend {formatCurrency(spent)} · {pct}% of the escrowed requirement — context only; the signed certificate sets the withdrawal cap
                  {required > 0 && spent < required * 0.5 && (
                    <span className="text-warning"> · low recorded construction spend vs escrowed collections</span>
                  )}
                </div>
              );
            })()}
            <div className="text-muted-foreground">
              Withdrawals require engineer + architect + CA certification (Sec. 4(2)(l)(D))
            </div>
            {(project.escrowWithdrawals ?? []).length > 0 && (
              <div className="mt-1 space-y-0.5">
                {(project.escrowWithdrawals ?? []).map((w) => (
                  <div key={w.id} className="flex items-baseline justify-between gap-2 text-muted-foreground">
                    <span className={w.status === "VOID" ? "line-through opacity-60" : ""}>
                      #{w.withdrawalNo} {formatCurrency(w.amount)} — {w.purpose}{w.certifiedCumulativeLimit != null ? ` · Cap ${formatCurrency(w.certifiedCumulativeLimit)}` : " · legacy cap not recorded"}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs">
                      {w.engineerName} · {w.architectName} · {w.caName}
                      {data.canManageFinance && w.certificateUrl?.toLowerCase().startsWith("https://") && (
                        <a href={w.certificateUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open signed certificate for withdrawal #${w.withdrawalNo}`} className="text-primary hover:underline">Certificate</a>
                      )}
                      {w.status !== "VOID" && data.canManageFinance && (
                        <button
                          type="button"
                          className="text-destructive hover:underline"
                          onClick={async () => {
                            const reason = window.prompt("Reason for voiding withdrawal #" + w.withdrawalNo);
                            if (!reason) return;
                            const res = await fetch(`/api/projects/${project.id}/escrow-withdrawal`, {
                              method: "DELETE",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ withdrawalId: w.id, voidReason: reason }),
                            });
                            if (res.ok) { toast.success("Withdrawal voided — ledger reversed"); router.refresh(); }
                            else { const d = await res.json().catch(() => ({})); toast.error(d.error ?? "Failed to void"); }
                          }}
                        >
                          void
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-1 flex gap-3">
              {data.canManageFinance && project.escrowAccountNo && (project.escrowLedgerBalance ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setWithdrawalOpen(true)}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Record certified withdrawal
                </button>
              )}
              {project.escrowAccountNo && (
                <a
                  href={`/print/escrow-statement/${project.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Print statement
                </a>
              )}
            </div>
            <EscrowWithdrawalDialog
              open={withdrawalOpen}
              onOpenChange={setWithdrawalOpen}
              projectId={project.id}
              escrowBalance={project.escrowLedgerBalance ?? 0}
              alreadyWithdrawn={project.escrowWithdrawnTotal ?? 0}
            />
          </div>
        </div>
      )}

      {/* BOCW cess (D27) — 1–2% of construction cost owed to the state
          welfare board (BOCW Cess Act 1996), self-assessed per project.
          Shows the ledgered estimate until a rate is configured, then the
          assessed due vs payments. */}
      {(project.bocwCessRate != null || (project.escrowSpent ?? 0) > 0) && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-surface-muted/40 px-3 py-2">
          <Landmark className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
          <div className="min-w-0 flex-1 text-caption">
            <div className="font-medium text-foreground">BOCW cess — welfare board</div>
            {project.bocwCessRegNo && (
              <div className="text-muted-foreground">Registration: {project.bocwCessRegNo}</div>
            )}
            {project.bocwCessRate != null ? (
              <>
                <div className="text-muted-foreground">
                  Rate {project.bocwCessRate}% of construction cost
                  {project.bocwAssessedDue != null && <> · assessed due {formatCurrency(project.bocwAssessedDue)}</>}
                  {project.bocwAssessedDue == null && <span className="text-warning"> · project cost not computed yet</span>}
                </div>
                <div className="text-muted-foreground">
                  Paid {formatCurrency(project.bocwPaid ?? 0)}
                  {project.bocwOutstanding != null && (
                    <>
                      {" · outstanding "}{formatCurrency(project.bocwOutstanding)}
                      {project.bocwOutstanding > 0 && (
                        <span className="text-warning"> — late payment draws 2%/month interest</span>
                      )}
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="text-muted-foreground">
                Est. BOCW cess {formatCurrency(Math.round((project.escrowSpent ?? 0) * 0.01 * 100) / 100)} (1% of construction cost to date) ·{" "}
                <button type="button" onClick={() => setEditOpen(true)} className="text-warning hover:underline">
                  set the cess rate in project settings
                </button>
              </div>
            )}
            {(project.bocwPayments ?? []).length > 0 && (
              <div className="mt-1 space-y-0.5">
                {(project.bocwPayments ?? []).map((p) => (
                  <div key={p.id} className="flex items-baseline justify-between gap-2 text-muted-foreground">
                    <span className={p.status === "VOID" ? "line-through opacity-60" : ""}>
                      {formatCurrency(p.amount)} — {p.paymentDate.slice(0, 10)}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs">
                      {p.challanNo ?? "no challan"}
                      {p.status !== "VOID" && (
                        <button
                          type="button"
                          className="text-destructive hover:underline"
                          onClick={async () => {
                            const reason = window.prompt("Reason for voiding this cess payment");
                            if (!reason) return;
                            const res = await fetch(`/api/projects/${project.id}/bocw-cess`, {
                              method: "DELETE",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ paymentId: p.id, voidReason: reason }),
                            });
                            if (res.ok) { toast.success("Cess payment voided — ledger reversed"); router.refresh(); }
                            else { const d = await res.json().catch(() => ({})); toast.error(d.error ?? "Failed to void"); }
                          }}
                        >
                          void
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {project.bocwCessRate != null && (
              <div className="mt-1 flex gap-3">
                <button
                  type="button"
                  onClick={() => setCessOpen(true)}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Record cess payment
                </button>
              </div>
            )}
            <BocwCessPaymentDialog
              open={cessOpen}
              onOpenChange={setCessOpen}
              projectId={project.id}
              outstanding={project.bocwOutstanding ?? null}
            />
          </div>
        </div>
      )}

      {/* Possession status */}
      <div className="flex items-center gap-2">
        <span
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-medium"
          style={{
            backgroundColor: project.isPossessed ? "color-mix(in srgb, var(--color-go, #22c55e) 10%, transparent)" : "color-mix(in srgb, var(--color-signal, #f59e0b) 10%, transparent)",
            color: project.isPossessed ? "var(--color-go, #22c55e)" : "var(--color-signal-dark, #f59e0b)",
          }}
        >
          <KeyRound className="h-3 w-3" />
          {project.isPossessed ? "Possession Taken" : "Possession Pending"}
          {project.possessionDate ? ` · ${formatDate(project.possessionDate)}` : ""}
        </span>
        <button
          onClick={handleTogglePossession}
          disabled={possessionSubmitting}
          className="text-caption text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {project.isPossessed ? "Revoke" : "Mark Possessed"}
        </button>
      </div>

      {/* Tabs */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="procurement">Procurement <CountBadge n={stats.openPOCount} /></TabsTrigger>
          <TabsTrigger value="stock">Stock <CountBadge n={data.materialIssues.length} /></TabsTrigger>
          <TabsTrigger value="construction">Construction <CountBadge n={data.boqItems.length + data.workOrders.length + data.dprs.length} /></TabsTrigger>
          <TabsTrigger value="units">Units <CountBadge n={stats.builtUnitCount} /></TabsTrigger>
          <TabsTrigger value="land">Land <CountBadge n={stats.landParcelCount} /></TabsTrigger>
          <TabsTrigger value="finance">Analytics <CountBadge n={data.projectCosts.length} /></TabsTrigger>
          <TabsTrigger value="equipment">Equipment <CountBadge n={stats.equipmentCount} /></TabsTrigger>
          <TabsTrigger value="legal">Legal <CountBadge n={data.legalDocs?.length ?? 0} /></TabsTrigger>
        </TabsList>

        <TabsContent value="overview"><OverviewTab data={data} /></TabsContent>
        <TabsContent value="procurement"><ProcurementTab data={data} /></TabsContent>
        <TabsContent value="stock"><StockTab data={data} /></TabsContent>
        <TabsContent value="construction"><ConstructionTab data={data} /></TabsContent>
        <TabsContent value="units"><UnitsTab data={data} /></TabsContent>
        <TabsContent value="land"><LandTab data={data} /></TabsContent>
        <TabsContent value="finance"><FinanceTab data={data} /></TabsContent>
        <TabsContent value="equipment"><EquipmentTab data={data} /></TabsContent>
        <TabsContent value="legal">
          <LegalDocsSection
            docs={data.legalDocs ?? []}
            projectId={data.project.id}
            canManage={data.canManageLegal ?? false}
            context="PROJECT"
          />
          <div className="mt-3 rounded-lg border p-3">
            <AttachmentList entityType="Project" entityId={data.project.id} maxAttachments={20} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Helper components
// ───────────────────────────────────────────────────────────

function CountBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-caption font-medium text-muted-foreground">{n}</span>;
}

const QUICK_ACTIONS = [
  { href: "/procurement", label: "New Purchase Order", icon: Truck, perm: "canCreatePO" as const },
  { href: "/stock?tab=issues", label: "Issue Materials", icon: Package, perm: "canIssueMaterials" as const },
  { href: "/units", label: "Add Built Units", icon: Home, perm: "canManageUnits" as const },
  { href: "/sales", label: "Record a Sale", icon: TrendingUp, perm: "canCreateSale" as const },
  { href: "/finance", label: "Add Project Cost", icon: Wallet, perm: "canAddCost" as const },
  { href: "/equipment", label: "Assign Equipment", icon: Wrench, perm: "canManageUnits" as const },
] as const;

function QuickActionsMenu({ perms }: { perms?: ProjectHubData["quickActionPerms"] }) {
  const [open, setOpen] = useState(false);
  // Filter actions by the role's permissions. Each action declares a
  // required permission key; only show it if the role has that permission.
  const visibleActions = QUICK_ACTIONS.filter((a) => {
    if (!a.perm) return true;
    return perms?.[a.perm] ?? false;
  });
  if (visibleActions.length === 0) return null;
  return (
    <div className="relative shrink-0">
      <Button
        size="sm"
        variant="outline"
        className="h-8 gap-1.5"
        onClick={() => setOpen((v) => !v)}
      >
        <Plus className="size-4" /> Quick Actions
      </Button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="overlay-in absolute right-0 top-full z-50 mt-1 min-w-52 rounded-lg border border-border bg-elevated p-1 shadow-overlay">
            {visibleActions.map((a) => {
              const Icon = a.icon;
              return (
                <Link
                  key={a.href}
                  href={a.href}
                  className="flex items-center gap-2.5 rounded-md px-3 py-2 text-body text-foreground transition-colors hover:bg-muted/60"
                >
                  <Icon className="size-4 text-muted-foreground" />
                  {a.label}
                </Link>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function OverviewTab({ data }: { data: ProjectHubData }) {
  const { stats, project, pnl } = data;
  const budget = project.totalBudget ?? 0;
  const actualCost = pnl.totalCost || project.totalProjectCost || 0;
  const isOverBudget = budget > 0 && actualCost > budget;

  return (
    <div className="space-y-6">
      {/* ── Two-column: Activity feed + Context sidebar ─────────── */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Activity feed — recent stock movements as a timeline */}
        <div className="lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-label text-muted-foreground">Recent Activity</h2>
            <Link href="/stock?tab=movements" className="text-caption text-muted-foreground transition-colors hover:text-foreground">View all →</Link>
          </div>

          {data.stockMovements.length === 0 ? (
            <EmptyState icon={<Package className="h-5 w-5" />} title="No movements" description="Stock movements for this project will appear here." />
          ) : (
            <div className="relative">
              <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border" />
              <div className="space-y-0.5">
                {data.stockMovements.slice(0, 10).map((m) => {
                  const isIn = ["PURCHASE_RECEIPT", "TRANSFER_IN", "ADJUSTMENT_IN", "RETURN", "OPENING_BALANCE"].includes(m.movementType);
                  const dotColor =
                    m.movementType === "PURCHASE_RECEIPT" || m.movementType === "ADJUSTMENT_IN" ? "bg-success" :
                    m.movementType === "ADJUSTMENT_OUT" ? "bg-danger" :
                    m.movementType === "ISSUE_TO_PROJECT" || m.movementType === "TRANSFER_OUT" ? "bg-warning" :
                    "bg-foreground/40";
                  return (
                    <div key={m.id} className="relative flex items-start gap-4 rounded-lg p-2.5 pl-0 transition-colors hover:bg-muted/30">
                      <span className={`relative z-10 mt-1.5 h-3.5 w-3.5 shrink-0 rounded-full border-2 border-background ${dotColor}`} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="truncate text-body font-medium text-foreground">{m.materialName}</span>
                          <span className={`shrink-0 text-caption tnum ${isIn ? "text-success" : "text-foreground"}`}>
                            {isIn ? "+" : "−"}{formatNumber(m.qty, 3)} {m.unit}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-baseline gap-2 text-caption text-muted-foreground">
                          <span>{m.movementLabel}</span>
                          <span>·</span>
                          <span className="truncate">{m.fromLocationName ?? "—"} → {m.toLocationName ?? "—"}</span>
                          <span className="ml-auto shrink-0 tnum">{formatDate(m.timestamp)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Context sidebar — single card with divided sections */}
        <div className="space-y-4">
          {/* Site pour — the slab's progress as a figure: wet band at the
              real WBS position, cement-bag readout from issued stock. */}
          {data.sitePour && (
            <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
              <SitePourLive
                projectId={project.id}
                initial={data.sitePour}
                title={`${project.name} — site progress`}
                className="[&_.iso-plate]:border-0 [&_.iso-figure]:m-0 [&_.iso-plate]:rounded-none [&_.iso-plate]:py-6"
              />
            </div>
          )}
          {/* Inventory */}
          <div className="rounded-lg border border-border bg-card p-4 shadow-raised">
            <h2 className="mb-3 text-label text-muted-foreground">Inventory</h2>
            <div className="divide-y divide-border">
              <ContextLink href={`/units?project=${project.id}`} label="Built Units" value={stats.builtUnitCount} />
              <ContextLink href={`/land?project=${project.id}`} label="Land Parcels" value={stats.landParcelCount} />
              <ContextLink href="/procurement?tab=indents" label="Indents" value={stats.openRequisitionCount} />
              <ContextLink href="/procurement" label="Open POs" value={stats.openPOCount} />
              <ContextLink href="/equipment" label="Equipment" value={stats.equipmentCount} />
            </div>
          </div>

          {/* Budget overrun alert */}
          {isOverBudget && (
            <div className="rounded-lg border border-danger/30 bg-danger-soft/40 p-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <div className="min-w-0">
                  <p className="text-body font-medium text-danger">Over budget</p>
                  <p className="text-caption text-muted-foreground">
                    {formatCurrency(actualCost - budget)} over the {formatCurrency(budget)} budget.
                  </p>
                  <Link href="/finance" className="mt-1 inline-flex items-center gap-1 text-caption font-medium text-brand-strong hover:underline">
                    Review costs <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>
            </div>
          )}

          {/* Stock locations */}
          {data.stockLocations.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-4 shadow-raised">
              <h2 className="mb-3 text-label text-muted-foreground">Stock Locations</h2>
              <div className="divide-y divide-border">
                {data.stockLocations.map((loc) => (
                  <div key={loc.id} className="flex items-center justify-between py-2">
                    <span className="truncate text-body text-foreground">{loc.name}</span>
                    <Badge variant={loc.type === "COMPANY_WAREHOUSE" ? "default" : "muted"}>
                      {loc.type === "COMPANY_WAREHOUSE" ? "Warehouse" : "Site"}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Phases — full width below the two-column area */}
        {data.phases.length > 0 && (
          <div className="lg:col-span-3">
            <PhasesSection projectId={project.id} phases={data.phases} />
          </div>
        )}
      </div>
    </div>
  );
}

function ContextLink({ href, label, value }: { href: string; label: string; value: number }) {
  return (
    <Link href={href} className="group flex items-center justify-between py-2 transition-colors hover:bg-muted/40 -mx-4 px-4">
      <span className="text-body text-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <span className="text-body font-semibold tnum text-foreground">{value}</span>
        <ArrowRight className="h-3 w-3 text-muted-foreground/30 transition-colors group-hover:text-foreground" />
      </div>
    </Link>
  );
}

// ───────────────────────────────────────────────────────────
//  Procurement tab — POs + Transfers for this project
// ───────────────────────────────────────────────────────────

function ProcurementTab({ data }: { data: ProjectHubData }) {
  const projectPOs = data.purchaseOrders.filter((p) => p.projectId === data.project.id || p.procurementScope === "COMPANY");
  const projectTransfers = data.transfers;
  const [view, setView] = useState<"pos" | "transfers">("pos");

  const toggle = (
    <div className="inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
      <button
        onClick={() => setView("pos")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "pos" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        POs <span className="tnum">({projectPOs.length})</span>
      </button>
      <button
        onClick={() => setView("transfers")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "transfers" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Transfers <span className="tnum">({projectTransfers.length})</span>
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      {view === "pos" ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={projectPOs}
            storageKey="project-pos"
            searchable
            searchPlaceholder="Search POs…"
            hideable
            exportFileName="project-pos"
            initialSort={{ key: "createdAt", direction: "desc" }}
            onRowClick={(po) => window.open(`/procurement/${po.id}`, "_self")}
            showTotals
            sumColumns={["total"]}
            totalFormat={(_k, sum) => formatCurrency(sum)}
            toolbarLeading={toggle}
            toolbarTrailing={
              <Link href="/procurement">
                <Button size="sm" className="h-7 gap-1.5">
                  <Plus className="size-3.5" /> New PO
                </Button>
              </Link>
            }
            columns={[
                {
                  key: "poNumber",
                  label: "PO #",
                  sortable: true,
                  render: (po) => <span className="font-mono text-caption font-medium text-foreground">{po.poNumber}</span>,
                },
                {
                  key: "supplierName",
                  label: "Supplier",
                  sortable: true,
                  render: (po) => <span className="font-medium text-foreground">{po.supplierName}</span>,
                },
                {
                  key: "status",
                  label: "Status",
                  sortable: true,
                  render: (po) => <StatusPill status={po.status} />,
                },
                {
                  key: "total",
                  label: "Total",
                  align: "right",
                  sortable: true,
                  render: (po) => <span className="tnum font-medium text-foreground">{formatCurrency(po.total)}</span>,
                  exportValue: (po) => po.total,
                },
                {
                  key: "expectedDate",
                  label: "Expected",
                  sortable: true,
                  render: (po) => <span className="text-caption text-muted-foreground">{formatDate(po.expectedDate)}</span>,
                },
              ]}
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={projectTransfers}
            storageKey="project-transfers"
            searchable
            searchPlaceholder="Search transfers…"
            hideable
            initialSort={{ key: "transferDate", direction: "desc" }}
            toolbarLeading={toggle}
            columns={[
                {
                  key: "route",
                  label: "Route",
                  sortable: false,
                  render: (t) => (
                    <span className="min-w-0 truncate">
                      <span className="font-medium text-foreground">{t.fromLocationName}</span>
                      <ArrowRight className="mx-1.5 inline h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-medium text-foreground">{t.toLocationName}</span>
                    </span>
                  ),
                },
                {
                  key: "status",
                  label: "Status",
                  sortable: true,
                  render: (t) => <StatusPill status={t.status} />,
                },
                {
                  key: "lineCount",
                  label: "Lines",
                  align: "right",
                  sortable: true,
                  render: (t) => <span className="tnum text-muted-foreground">{t.lineCount}</span>,
                },
                {
                  key: "transferDate",
                  label: "Date",
                  sortable: true,
                  render: (t) => <span className="text-caption text-muted-foreground">{formatDate(t.transferDate)}</span>,
                },
              ]}
          />
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Stock tab — movements + material issues
// ───────────────────────────────────────────────────────────

function StockTab({ data }: { data: ProjectHubData }) {
  const [view, setView] = useState<"issues" | "movements" | "valuation">("issues");
  // Valuation is lazy — only fetched once the user switches to that view,
  // then cached so switching back is instant.
  const { data: valuation, loading: valuationLoading } = useFetch<
    { locationName: string; totalValue: number; items: { materialName: string; materialCode: string; qty: number; mac: number; value: number }[] }[]
  >(view === "valuation" ? `/api/site-stock-valuation?projectId=${data.project.id}` : null);



  const toggle = (
    <div className="inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
      <button
        onClick={() => setView("issues")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "issues" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Issues <span className="tnum">({data.materialIssues.length})</span>
      </button>
      <button
        onClick={() => setView("movements")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "movements" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Movements <span className="tnum">({data.stockMovements.length})</span>
      </button>
      <button
        onClick={() => setView("valuation")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "valuation" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Valuation
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      {view === "issues" ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.materialIssues}
            storageKey="project-issues"
            searchable
            searchPlaceholder="Search issues…"
            hideable
            exportFileName="project-issues"
            initialSort={{ key: "issueDate", direction: "desc" }}
            showTotals
            sumColumns={["totalCost"]}
            totalFormat={(_k, sum) => formatCurrency(sum)}
            toolbarLeading={toggle}
            toolbarTrailing={
              <Link href="/stock?tab=issues">
                <Button size="sm" className="h-7 gap-1.5">
                  <Plus className="size-3.5" /> Issue Materials
                </Button>
              </Link>
            }
            columns={[
              {
                key: "issueNumber",
                label: "Issue #",
                sortable: true,
                render: (i) => <span className="font-mono text-caption font-medium text-foreground">{i.issueNumber || "—"}</span>,
              },
              {
                key: "fromLocationName",
                label: "From Location",
                sortable: true,
                render: (i) => <span className="font-medium text-foreground">{i.fromLocationName}</span>,
              },
              {
                key: "builtUnitName",
                label: "Unit",
                sortable: true,
                render: (i) => i.builtUnitName ? <span className="rounded bg-brand/10 px-1.5 py-0.5 text-micro font-medium text-brand">{i.builtUnitName}</span> : <span className="text-faint">—</span>,
              },
              {
                key: "lineCount",
                label: "Lines",
                align: "right",
                sortable: true,
                render: (i) => <span className="tnum text-muted-foreground">{i.lineCount}</span>,
              },
              {
                key: "totalCost",
                label: "Cost",
                align: "right",
                sortable: true,
                render: (i) => <span className="tnum font-medium text-danger">−{formatCurrency(i.totalCost)}</span>,
                exportValue: (i) => i.totalCost,
              },
              {
                key: "issueDate",
                label: "Date",
                sortable: true,
                render: (i) => <span className="text-caption text-muted-foreground">{formatDate(i.issueDate)}</span>,
              },
              {
                key: "subcontractorName",
                label: "Subcontractor",
                sortable: true,
                render: (i) => <span className="text-caption text-muted-foreground">{i.subcontractorName ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "phaseName",
                label: "Phase",
                sortable: true,
                render: (i) => <span className="text-caption text-muted-foreground">{i.phaseName ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "vehicleNumber",
                label: "Vehicle",
                sortable: true,
                render: (i) => i.vehicleNumber ? <span className="font-mono text-caption text-muted-foreground">{i.vehicleNumber}</span> : <span className="text-faint">—</span>,
                defaultHidden: true,
              },
              {
                key: "notes",
                label: "Notes",
                sortable: false,
                render: (i) => <span className="text-caption text-muted-foreground truncate">{i.notes ?? "—"}</span>,
                defaultHidden: true,
              },
            ]}
          />
        </div>
      ) : view === "movements" ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.stockMovements}
            storageKey="project-movements"
            searchable
            searchPlaceholder="Search movements…"
            hideable
            exportFileName="project-movements"
            initialSort={{ key: "timestamp", direction: "desc" }}
            toolbarLeading={toggle}
            columns={[
              {
                key: "materialName",
                label: "Material",
                sortable: true,
                render: (m) => <span className="font-medium text-foreground">{m.materialName}</span>,
              },
              {
                key: "movementLabel",
                label: "Type",
                sortable: true,
                render: (m) => <Badge variant={MOVEMENT_VARIANT[m.movementType] ?? "muted"}>{m.movementLabel}</Badge>,
              },
              {
                key: "route",
                label: "Route",
                sortable: false,
                render: (m) => (
                  <span className="truncate text-caption text-muted-foreground">
                    {m.fromLocationName ?? "—"}
                    <ArrowRight className="mx-1 inline h-3 w-3" />
                    {m.toLocationName ?? "—"}
                  </span>
                ),
              },
              {
                key: "qty",
                label: "Qty",
                align: "right",
                sortable: true,
                render: (m) => {
                  const isIn = ["PURCHASE_RECEIPT", "TRANSFER_IN", "ADJUSTMENT_IN", "RETURN", "OPENING_BALANCE"].includes(m.movementType);
                  const isOut = ["TRANSFER_OUT", "ISSUE_TO_PROJECT", "ADJUSTMENT_OUT", "SALE"].includes(m.movementType);
                  return (
                    <span className={`tnum font-medium ${isIn ? "text-success" : isOut ? "text-foreground" : "text-muted-foreground"}`}>
                      {isIn ? "+" : isOut ? "−" : ""}{formatNumber(m.qty, 3)} <span className="text-caption font-normal text-muted-foreground">{m.unit}</span>
                    </span>
                  );
                },
                exportValue: (m) => m.qty,
              },
              {
                key: "unitCost",
                label: "Unit Cost",
                align: "right",
                sortable: true,
                render: (m) => <span className="tnum text-muted-foreground">{m.unitCost > 0 ? formatCurrency(m.unitCost) : "—"}</span>,
                exportValue: (m) => m.unitCost,
                defaultHidden: true,
              },
              {
                key: "timestamp",
                label: "Date",
                sortable: true,
                render: (m) => <span className="text-caption text-muted-foreground">{formatDate(m.timestamp)}</span>,
              },
            ]}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {toggle}
          {valuationLoading ? (
            <div className="py-8 text-center text-muted-foreground">Loading stock valuation…</div>
          ) : !valuation || valuation.length === 0 ? (
            <EmptyState icon={<Package className="h-5 w-5" />} title="No stock at site" description="Stock received at this project's locations will show here with its moving average cost valuation." />
          ) : (
            valuation.map((loc) => (
              <div key={loc.locationName} className="rounded-lg border border-border bg-card shadow-raised overflow-hidden">
                <div className="border-b border-border px-4 py-2.5 flex items-center justify-between">
                  <span className="font-medium">{loc.locationName}</span>
                  <span className="tnum text-body font-bold">{formatCurrency(loc.totalValue)}</span>
                </div>
                {loc.items.length > 0 ? (
                  <Table>
                    <THead>
                      <TR className="hover:bg-transparent">
                        <TH>Material</TH>
                        <TH className="text-right">Qty</TH>
                        <TH className="text-right">MAC</TH>
                        <TH className="text-right">Value</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {loc.items.map((item) => (
                        <TR key={item.materialCode}>
                          <TD>
                            <div className="font-medium">{item.materialName}</div>
                            <div className="font-mono text-caption text-muted-foreground">{item.materialCode}</div>
                          </TD>
                          <TD className="tnum text-right">{formatNumber(item.qty, 3)}</TD>
                          <TD className="tnum text-right text-muted-foreground">{formatCurrency(item.mac)}</TD>
                          <TD className="tnum text-right font-medium">{formatCurrency(item.value)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                ) : (
                  <div className="py-4 text-center text-caption text-muted-foreground">No items in stock</div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Units tab — built units for this project
// ───────────────────────────────────────────────────────────

function UnitsTab({ data }: { data: ProjectHubData }) {
  const units = data.builtUnits;
  const [formOpen, setFormOpen] = useState(false);

  return (
    <div className="space-y-4">
      {units.length === 0 ? (
        <EmptyState
          icon={<Home className="h-5 w-5" />}
          title="No built units"
          description="Add built units (flats, shops, offices) to this project — multiple rows per entry."
          action={
            <Button size="sm" className="gap-1.5" onClick={() => setFormOpen(true)}>
              <Plus className="size-3.5" /> Add Units
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={units}
            storageKey="project-units"
            searchable
            searchPlaceholder="Search units…"
            hideable
            exportFileName="project-units"
            initialSort={{ key: "unitNumber", direction: "asc" }}
            onRowClick={(u) => window.open(`/units?unit=${u.id}`, "_self")}
            toolbarTrailing={
              <Button size="sm" className="h-7 gap-1.5" onClick={() => setFormOpen(true)}>
                <Plus className="size-3.5" /> Add Units
              </Button>
            }
            columns={[
              {
                key: "unitNumber",
                label: "Unit #",
                sortable: true,
                render: (u) => <span className="font-semibold text-foreground">{u.unitNumber}</span>,
              },
              {
                key: "unitType",
                label: "Type",
                sortable: true,
                render: (u) => <span className="text-muted-foreground">{UNIT_TYPE_LABELS[u.unitType] ?? u.unitType}</span>,
              },
              {
                key: "floor",
                label: "Floor",
                align: "right",
                sortable: true,
                render: (u) => <span className="tnum text-muted-foreground">{u.floor ?? "—"}</span>,
              },
              {
                key: "wing",
                label: "Wing",
                sortable: true,
                render: (u) => <span className="text-muted-foreground">{u.wing ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "phaseName",
                label: "Phase",
                sortable: true,
                render: (u) => <span className="text-caption text-muted-foreground">{u.phaseName ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "status",
                label: "Status",
                sortable: true,
                render: (u) => <StatusPill status={u.status} />,
              },
              {
                key: "area",
                label: "Area",
                align: "right",
                sortable: true,
                render: (u) => <span className="tnum text-muted-foreground">{formatNumber(u.area, 0)} <span className="text-caption font-normal text-muted-foreground">{u.areaUnit}</span></span>,
                exportValue: (u) => u.area,
              },
              {
                key: "productionCost",
                label: "Prod. Cost",
                align: "right",
                sortable: true,
                render: (u) => <span className="tnum text-muted-foreground">{u.productionCost > 0 ? formatCurrency(u.productionCost) : "—"}</span>,
                exportValue: (u) => u.productionCost,
                defaultHidden: true,
              },
              {
                key: "askingPrice",
                label: "Asking",
                align: "right",
                sortable: true,
                render: (u) => <span className="tnum font-medium text-foreground">{u.askingPrice ? formatCurrency(u.askingPrice) : "—"}</span>,
                exportValue: (u) => u.askingPrice ?? 0,
              },
              {
                key: "salePrice",
                label: "Sold Price",
                align: "right",
                sortable: true,
                sortValue: (u) => u.salePrice ?? 0,
                render: (u) =>
                  u.salePrice != null ? (
                    <span className="tnum font-medium text-foreground">{formatCurrency(u.salePrice)}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (u) => u.salePrice ?? "",
              },
              {
                key: "saleProfit",
                label: "Profit",
                align: "right",
                sortable: true,
                sortValue: (u) => u.saleProfit ?? 0,
                render: (u) =>
                  u.saleProfit != null ? (
                    <span className={cn("tnum font-medium", u.saleProfit >= 0 ? "text-success" : "text-danger")}>
                      {u.saleProfit >= 0 ? "+" : ""}{formatCurrency(u.saleProfit)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (u) => u.saleProfit ?? "",
              },
              {
                key: "customerName",
                label: "Buyer",
                render: (u) =>
                  u.customerName ? (
                    <span className="text-foreground">{u.customerName}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (u) => u.customerName ?? "",
              },
              {
                key: "saleDate",
                label: "Sale Date",
                sortable: true,
                sortValue: (u) => (u.saleDate ? new Date(u.saleDate).getTime() : 0),
                render: (u) =>
                  u.saleDate ? (
                    <span className="tnum text-muted-foreground">{formatDate(u.saleDate)}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (u) => (u.saleDate ? formatDate(u.saleDate) : ""),
              },
            ]}
          />
        </div>
      )}
      <BuiltUnitFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        projects={[{ id: data.project.id, name: data.project.name, type: data.project.type as "RESIDENTIAL", status: data.project.status as "PLANNED" }]}
        phases={data.phases.map((p) => ({ id: p.id, projectId: data.project.id, name: p.name, status: p.status }))}
        defaults={{ projectId: data.project.id }}
      />
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Land tab — land parcels for this project
// ───────────────────────────────────────────────────────────

function LandTab({ data }: { data: ProjectHubData }) {
  const parcels = data.landParcels;

  return (
    <div className="space-y-4">
      {parcels.length === 0 ? (
        <EmptyState
          icon={<LandPlot className="h-5 w-5" />}
          title="No land parcels"
          description="Land parcels linked to this project will appear here. Record a land purchase to create one."
          action={
            <Link href="/land">
              <Button size="sm" className="gap-1.5">
                <Plus className="size-3.5" /> Record Land Purchase
              </Button>
            </Link>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={parcels}
            storageKey="project-land"
            searchable
            searchPlaceholder="Search parcels…"
            hideable
            exportFileName="project-land"
            initialSort={{ key: "number", direction: "asc" }}
            onRowClick={(p) => window.open(`/land/${p.id}`, "_self")}
            toolbarTrailing={
              <Link href="/land">
                <Button size="sm" className="h-7 gap-1.5">
                  <Plus className="size-3.5" /> Manage Land
                </Button>
              </Link>
            }
            columns={[
              {
                key: "number",
                label: "Parcel #",
                sortable: true,
                render: (p) => (
                  <div className="min-w-0">
                    <span className="font-mono text-caption font-medium text-foreground">{p.number}</span>
                    {p.parentParcelNumber && (
                      <span className="ml-2 text-micro text-muted-foreground">from {p.parentParcelNumber}</span>
                    )}
                  </div>
                ),
              },
              {
                key: "status",
                label: "Status",
                sortable: true,
                render: (p) => <StatusPill status={p.status} />,
              },
              {
                key: "area",
                label: "Area",
                align: "right",
                sortable: true,
                render: (p) => <span className="tnum text-muted-foreground">{formatNumber(p.area, 0)} <span className="text-caption font-normal text-muted-foreground">{p.areaUnit}</span></span>,
                exportValue: (p) => p.area,
              },
              {
                key: "acquisitionCost",
                label: "Acquisition",
                align: "right",
                sortable: true,
                render: (p) => <span className="tnum text-muted-foreground">{formatCurrency(p.acquisitionCost)}</span>,
                exportValue: (p) => p.acquisitionCost,
              },
              {
                key: "currentValuation",
                label: "Valuation",
                align: "right",
                sortable: true,
                render: (p) => <span className="tnum font-medium text-foreground">{formatCurrency(p.currentValuation)}</span>,
                exportValue: (p) => p.currentValuation,
              },
              {
                key: "askingPrice",
                label: "Asking",
                align: "right",
                sortable: true,
                render: (p) => <span className="tnum text-muted-foreground">{p.askingPrice ? formatCurrency(p.askingPrice) : "—"}</span>,
                exportValue: (p) => p.askingPrice ?? 0,
                defaultHidden: true,
              },
              {
                key: "childCount",
                label: "Sub-parcels",
                align: "right",
                sortable: true,
                render: (p) => <span className="tnum text-muted-foreground">{p.childCount > 0 ? p.childCount : "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "salePrice",
                label: "Sold Price",
                align: "right",
                sortable: true,
                sortValue: (p) => p.salePrice ?? 0,
                render: (p) =>
                  p.salePrice != null ? (
                    <span className="tnum font-medium text-foreground">{formatCurrency(p.salePrice)}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (p) => p.salePrice ?? "",
              },
              {
                key: "saleProfit",
                label: "Profit",
                align: "right",
                sortable: true,
                sortValue: (p) => p.saleProfit ?? 0,
                render: (p) =>
                  p.saleProfit != null ? (
                    <span className={cn("tnum font-medium", p.saleProfit >= 0 ? "text-success" : "text-danger")}>
                      {p.saleProfit >= 0 ? "+" : ""}{formatCurrency(p.saleProfit)}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (p) => p.saleProfit ?? "",
              },
              {
                key: "customerName",
                label: "Buyer",
                render: (p) =>
                  p.customerName ? (
                    <span className="text-foreground">{p.customerName}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (p) => p.customerName ?? "",
              },
              {
                key: "saleDate",
                label: "Sale Date",
                sortable: true,
                sortValue: (p) => (p.saleDate ? new Date(p.saleDate).getTime() : 0),
                render: (p) =>
                  p.saleDate ? (
                    <span className="tnum text-muted-foreground">{formatDate(p.saleDate)}</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                exportValue: (p) => (p.saleDate ? formatDate(p.saleDate) : ""),
              },
            ]}
          />
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Finance tab — project costs + P&L breakdown
// ───────────────────────────────────────────────────────────

function FinanceTab({ data }: { data: ProjectHubData }) {
  const costs = data.projectCosts;
  const { variance, project, pnl } = data;
  const budget = project.totalBudget ?? 0;
  const actual = variance.actualTotal;
  const isOverBudget = budget > 0 && actual > budget;
  const varianceAmt = actual - budget;
  const variancePct = budget > 0 ? (varianceAmt / budget) * 100 : 0;
  const [view, setView] = useState<"costs" | "breakdown">("costs");
  const [costFormOpen, setCostFormOpen] = useState(false);

  // ── Cost breakdown bars (unique — header only shows total) ──
  const costBreakdown = [
    { label: "Material Issues", amount: variance.materialIssuesTotal, color: "bg-warning" },
    { label: "Work Orders", amount: variance.workOrderTotal, color: "bg-brand" },
    { label: "Labour Cost", amount: variance.labourCostTotal, color: "bg-success" },
    { label: "Land Cost", amount: variance.landCostTotal, color: "bg-muted-foreground" },
    { label: "Other Costs", amount: variance.otherCostsTotal, color: "bg-foreground/40" },
  ].filter((c) => c.amount > 0);
  const maxCost = Math.max(...costBreakdown.map((c) => c.amount), 1);

  // ── Unit sales snapshot (unique — Units tab only lists, doesn't summarize) ──
  const units = data.builtUnits;
  // "Sold" = has an active sale (unit may be RESERVED during staged sale flow)
  const soldUnits = units.filter((u) => u.saleId != null);
  const availableUnits = units.filter((u) => u.status === "AVAILABLE" && u.saleId == null);
  const soldPct = units.length > 0 ? (soldUnits.length / units.length) * 100 : 0;
  const avgSalePrice = soldUnits.length > 0 ? soldUnits.reduce((s, u) => s + toNum((u.askingPrice ?? 0)), 0) / soldUnits.length : 0;
  const soldArea = soldUnits.reduce((s, u) => s + toNum(u.area), 0);
  const revPerSqft = soldArea > 0 ? pnl.revenue / soldArea : 0;

  // ── Procurement spend (unique — Procurement tab only lists POs) ──
  const pos = data.purchaseOrders.filter((p) => p.projectId === project.id || p.procurementScope === "COMPANY");
  const poTotal = pos.reduce((s, p) => s + toNum(p.total), 0);
  const openPOs = pos.filter((p) => ["DRAFT", "APPROVED", "ORDERED", "PARTIAL"].includes(p.status));
  const receivedPOs = pos.filter((p) => p.status === "RECEIVED");
  // Top supplier by total spend
  const supplierTotals = new Map<string, number>();
  for (const p of pos) supplierTotals.set(p.supplierName, (supplierTotals.get(p.supplierName) ?? 0) + p.total);
  const topSupplier = [...supplierTotals.entries()].sort((a, b) => b[1] - a[1])[0];

  // ── Work order health (unique — Construction tab only lists WOs) ──
  const wos = data.workOrders;
  const woTotal = wos.reduce((s, w) => s + toNum(w.totalValue), 0);
  const completedWOs = wos.filter((w) => w.status === "COMPLETED" || w.status === "CLOSED");
  const activeWOs = wos.filter((w) => ["DRAFT", "APPROVED", "IN_PROGRESS"].includes(w.status));
  const totalRABills = wos.reduce((s, w) => s + w.raBillCount, 0);

  const toggle = (
    <div className="inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
      <button
        onClick={() => setView("costs")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "costs" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Costs <span className="tnum">({costs.length})</span>
      </button>
      <button
        onClick={() => setView("breakdown")}
        className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
          view === "breakdown" ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Breakdown
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Over-budget alert — only unique variance info not in the header */}
      {isOverBudget && (
        <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft/40 p-3">
          <AlertTriangle className="h-4 w-4 shrink-0 text-danger" />
          <p className="text-body text-foreground">
            <span className="font-medium text-danger">{formatCurrency(varianceAmt)} over budget</span>
            <span className="text-muted-foreground"> — actual is {variancePct.toFixed(1)}% above the {formatCurrency(budget)} budget.</span>
            <Link href="/cost-control?tab=budget-variance" className="ml-2 font-medium text-brand hover:underline">Review line-by-line →</Link>
          </p>
        </div>
      )}

      {/* Insight cards — 2×2 grid, equal height */}
      <div className="grid auto-rows-fr gap-4 sm:grid-cols-2">
        {/* Cost Breakdown — how total cost splits (header only shows the total) */}
        <div className="flex flex-col rounded-lg border border-border bg-card p-4 shadow-raised">
          <div className="flex items-center justify-between">
            <h2 className="text-label text-muted-foreground">Cost Breakdown</h2>
            <Link href="/cost-control?tab=budget-variance" className="text-caption font-medium text-brand hover:underline">Variance Detail →</Link>
          </div>
          <div className="mt-4 flex flex-1 flex-col justify-center space-y-2.5">
            {costBreakdown.length === 0 ? (
              <p className="text-caption text-muted-foreground">No cost data yet.</p>
            ) : (
              costBreakdown.map((c) => (
                <div key={c.label}>
                  <div className="mb-1 flex items-baseline justify-between">
                    <span className="text-body text-foreground">{c.label}</span>
                    <span className="text-body font-semibold tnum text-foreground">{formatCurrency(c.amount)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className={`h-full ${c.color}`} style={{ width: `${(c.amount / maxCost) * 100}%` }} />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Unit Sales Snapshot — Units tab only lists, this summarizes */}
        <div className="flex flex-col rounded-lg border border-border bg-card p-4 shadow-raised">
          <div className="flex items-center justify-between">
            <h2 className="text-label text-muted-foreground">Unit Sales</h2>
            <Link href={`/units?project=${project.id}`} className="text-caption font-medium text-brand hover:underline">View Units →</Link>
          </div>
          <div className="mt-4 grid flex-1 grid-cols-3 content-center gap-4">
            <div className="text-center">
              <div className="text-label text-muted-foreground">Sold</div>
              <div className="text-section font-semibold tnum text-foreground">{soldUnits.length}</div>
              <div className="text-caption tnum text-muted-foreground">{soldPct.toFixed(0)}% of {units.length}</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">Available</div>
              <div className="text-section font-semibold tnum text-foreground">{availableUnits.length}</div>
              <div className="text-caption tnum text-muted-foreground">&nbsp;</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">Avg Sale</div>
              <div className="text-section font-semibold tnum text-success">{avgSalePrice > 0 ? formatCurrency(avgSalePrice) : "—"}</div>
              <div className="text-caption tnum text-muted-foreground">{revPerSqft > 0 ? `${formatCurrency(revPerSqft)}/sq.ft` : "\u00a0"}</div>
            </div>
          </div>
        </div>

        {/* Procurement Spend — Procurement tab only lists POs */}
        <div className="flex flex-col rounded-lg border border-border bg-card p-4 shadow-raised">
          <div className="flex items-center justify-between">
            <h2 className="text-label text-muted-foreground">Procurement Spend</h2>
            <Link href={`/procurement?project=${project.id}`} className="text-caption font-medium text-brand hover:underline">View POs →</Link>
          </div>
          <div className="mt-4 grid flex-1 grid-cols-3 content-center gap-4">
            <div className="text-center">
              <div className="text-label text-muted-foreground">Total POs</div>
              <div className="text-section font-semibold tnum text-foreground">{formatCurrency(poTotal)}</div>
              <div className="text-caption tnum text-muted-foreground">{pos.length} orders</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">Open</div>
              <div className="text-section font-semibold tnum text-warning">{openPOs.length}</div>
              <div className="text-caption tnum text-muted-foreground">{receivedPOs.length} received</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">Top Supplier</div>
              <div className="text-body font-semibold text-foreground truncate">{topSupplier ? topSupplier[0] : "—"}</div>
              <div className="text-caption tnum text-muted-foreground">{topSupplier ? formatCurrency(topSupplier[1]) : "\u00a0"}</div>
            </div>
          </div>
        </div>

        {/* Work Order Health — Construction tab only lists WOs */}
        <div className="flex flex-col rounded-lg border border-border bg-card p-4 shadow-raised">
          <div className="flex items-center justify-between">
            <h2 className="text-label text-muted-foreground">Work Order Health</h2>
            <Link href={`/work-orders?project=${project.id}`} className="text-caption font-medium text-brand hover:underline">View WOs →</Link>
          </div>
          <div className="mt-4 grid flex-1 grid-cols-3 content-center gap-4">
            <div className="text-center">
              <div className="text-label text-muted-foreground">Total Value</div>
              <div className="text-section font-semibold tnum text-foreground">{formatCurrency(woTotal)}</div>
              <div className="text-caption tnum text-muted-foreground">{wos.length} orders</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">Active</div>
              <div className="text-section font-semibold tnum text-warning">{activeWOs.length}</div>
              <div className="text-caption tnum text-muted-foreground">{completedWOs.length} completed</div>
            </div>
            <div className="text-center">
              <div className="text-label text-muted-foreground">RA Bills</div>
              <div className="text-section font-semibold tnum text-foreground">{totalRABills}</div>
              <div className="text-caption tnum text-muted-foreground">&nbsp;</div>
            </div>
          </div>
        </div>
      </div>

      {/* Analysis links */}
      <div className="flex justify-center gap-4">
        <Link href="/cost-control?tab=profit-center" className="text-caption font-medium text-brand hover:underline">Profit Center →</Link>
        <Link href="/cost-control?tab=project-control" className="text-caption font-medium text-brand hover:underline">EVM Analysis →</Link>
        <Link href="/material-reconciliation" className="text-caption font-medium text-brand hover:underline">Material Reconciliation →</Link>
      </div>

      {/* Toggle: Costs table | Breakdown detail */}
      {view === "costs" ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={costs}
            storageKey="project-costs"
            searchable
            searchPlaceholder="Search costs…"
            hideable
            exportFileName="project-costs"
            initialSort={{ key: "date", direction: "desc" }}
            showTotals
            sumColumns={["amount"]}
            totalFormat={(_k, sum) => formatCurrency(sum)}
            toolbarLeading={toggle}
            toolbarTrailing={
              <Button size="sm" className="h-7 gap-1.5" onClick={() => setCostFormOpen(true)}>
                <Plus className="size-3.5" /> Add Cost
              </Button>
            }
            columns={[
              {
                key: "costType",
                label: "Type",
                sortable: true,
                render: (c) => <span className="font-medium text-foreground">{COST_TYPE_LABELS[c.costType] ?? c.costType}</span>,
              },
              {
                key: "amount",
                label: "Amount",
                align: "right",
                sortable: true,
                render: (c) => <span className="tnum font-medium text-danger">−{formatCurrency(c.amount)}</span>,
                exportValue: (c) => c.amount,
              },
              {
                key: "date",
                label: "Date",
                sortable: true,
                render: (c) => <span className="text-caption text-muted-foreground">{formatDate(c.date)}</span>,
              },
              {
                key: "vendor",
                label: "Vendor",
                sortable: true,
                render: (c) => <span className="text-caption text-muted-foreground">{c.vendor ?? "—"}</span>,
              },
              {
                key: "subcontractorName",
                label: "Subcontractor",
                sortable: true,
                render: (c) => <span className="text-caption text-muted-foreground">{c.subcontractorName ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "notes",
                label: "Notes",
                sortable: false,
                render: (c) => <span className="text-caption text-muted-foreground truncate">{c.notes ?? "—"}</span>,
                defaultHidden: true,
              },
              {
                key: "receiptUrl",
                label: "Receipt",
                sortable: false,
                render: (c) => c.receiptUrl ? (
                  <a
                    href={c.receiptUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center text-brand hover:text-brand-strong"
                    title="View receipt"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <FileText className="h-3.5 w-3.5" />
                  </a>
                ) : <span className="text-faint">—</span>,
                exportValue: (c) => c.receiptUrl ?? "",
                defaultHidden: true,
              },
            ]}
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={costBreakdown}
            storageKey="project-cost-breakdown"
            exportFileName="project-cost-breakdown"
            toolbarLeading={toggle}
            columns={[
              {
                key: "label",
                label: "Cost Category",
                sortable: true,
                render: (c) => <span className="font-medium text-foreground">{c.label}</span>,
              },
              {
                key: "amount",
                label: "Amount",
                align: "right",
                sortable: true,
                render: (c) => <span className="tnum font-semibold text-foreground">{formatCurrency(c.amount)}</span>,
                exportValue: (c) => c.amount,
              },
              {
                key: "pct",
                label: "% of Total",
                align: "right",
                sortable: true,
                render: (c) => <span className="tnum text-muted-foreground">{actual > 0 ? ((c.amount / actual) * 100).toFixed(1) : "—"}%</span>,
                exportValue: (c) => actual > 0 ? ((c.amount / actual) * 100) : 0,
              },
            ]}
          />
        </div>
      )}
      <ProjectCostFormDialog
        open={costFormOpen}
        onOpenChange={setCostFormOpen}
        projects={[{ id: project.id, name: project.name, type: project.type, status: project.status }]}
        defaults={{ projectId: project.id }}
      />
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Equipment tab — equipment assigned to this project
// ───────────────────────────────────────────────────────────

function EquipmentTab({ data }: { data: ProjectHubData }) {
  const equipment = data.equipment;
  const totalValue = equipment.reduce((s, e) => s + toNum(e.currentValue), 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-4 text-body text-muted-foreground">
          <span>{equipment.length} items</span>
          <span>·</span>
          <span>Total value: {formatCurrency(totalValue)}</span>
        </div>
        <Link href="/equipment"><Button size="sm" variant="outline"><Plus className="h-4 w-4" /> Manage Equipment</Button></Link>
      </div>

      {equipment.length === 0 ? (
        <EmptyState
          icon={<Wrench className="h-5 w-5" />}
          title="No equipment assigned"
          description="Equipment assigned to this project's site will appear here."
          action={
            <Link href="/equipment">
              <Button size="sm" variant="outline" className="gap-1.5">
                <Plus className="size-3.5" /> Manage Equipment
              </Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {equipment.map((e) => {
            const sc = statusColor(e.status);
            return (
              <div
                key={e.id}
                className="group relative rounded-lg border border-border bg-card p-3.5 transition-all hover:border-foreground/20 hover:shadow-sm"
                style={{ borderLeft: `3px solid ${sc}` }}
              >
                {/* Header: asset tag + name + status dot */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-micro text-muted-foreground">{e.assetTag}</div>
                    <div className="mt-0.5 truncate text-body font-medium text-foreground">{e.name}</div>
                  </div>
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: sc }} />
                </div>

                {/* Category */}
                {e.category && (
                  <div className="mt-1 text-caption text-muted-foreground">{e.category}</div>
                )}

                {/* Current value — the primary metric */}
                <div className="mt-3 text-body font-semibold tnum text-foreground">{formatCurrency(e.currentValue)}</div>

                {/* Assigned date */}
                <div className="mt-1 text-caption text-muted-foreground">
                  {e.assignedAt ? `Assigned ${formatDate(e.assignedAt)}` : "Not assigned"}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────
//  Construction tab — BOQ + WBS + Work Orders + Measurement Book
// ───────────────────────────────────────────────────────────

function ConstructionTab({ data }: { data: ProjectHubData }) {
  const [view, setView] = useState<"boq" | "wbs" | "wos" | "mb" | "dprs">("boq");

  const segments = [
    { key: "boq" as const, label: "BOQ", count: data.boqItems.length },
    { key: "wbs" as const, label: "WBS", count: data.wbsNodes.length },
    { key: "wos" as const, label: "Work Orders", count: data.workOrders.length },
    { key: "mb" as const, label: "MB", count: data.mbEntries.length },
    { key: "dprs" as const, label: "DPRs", count: data.dprs.length },
  ];

  const toggle = (
    <div className="inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
      {segments.map((s) => (
        <button
          key={s.key}
          onClick={() => setView(s.key)}
          className={`rounded px-2.5 py-1 text-caption font-medium transition-colors ${
            view === s.key ? "bg-brand-soft text-brand-strong" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {s.label} <span className="tnum">({s.count})</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      {view === "boq" && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.boqItems}
              storageKey="project-boq"
              searchable
              searchPlaceholder="Search BOQ…"
              hideable
              exportFileName="project-boq"
              showTotals
              sumColumns={["amount"]}
              totalFormat={(_k, sum) => formatCurrency(sum)}
              toolbarLeading={toggle}
              toolbarTrailing={
                <Link href={`/boq?project=${data.project.id}`}>
                  <Button size="sm" variant="outline" className="h-7">View BOQ</Button>
                </Link>
              }
              columns={[
                {
                  key: "description",
                  label: "Description",
                  sortable: true,
                  render: (item) => <span className="font-medium text-foreground">{item.description}</span>,
                },
                {
                  key: "qty",
                  label: "Qty",
                  align: "right",
                  sortable: true,
                  render: (item) => <span className="tnum text-muted-foreground">{formatNumber(item.qty, 2)} {item.unit}</span>,
                  exportValue: (item) => item.qty,
                },
                {
                  key: "rate",
                  label: "Rate",
                  align: "right",
                  sortable: true,
                  render: (item) => <span className="tnum text-muted-foreground">@ {formatCurrency(item.rate)}</span>,
                  exportValue: (item) => item.rate,
                },
                {
                  key: "amount",
                  label: "Amount",
                  align: "right",
                  sortable: true,
                  render: (item) => <span className="tnum font-semibold text-foreground">{formatCurrency(item.amount)}</span>,
                  exportValue: (item) => item.amount,
                },
              ]}
          />
        </div>
      )}

      {view === "wbs" && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.wbsNodes}
              storageKey="project-wbs"
              searchable
              searchPlaceholder="Search WBS…"
              hideable
              exportFileName="project-wbs"
              toolbarLeading={toggle}
              toolbarTrailing={
                <Link href={`/wbs?project=${data.project.id}`}>
                  <Button size="sm" variant="outline" className="h-7">View WBS</Button>
                </Link>
              }
              columns={[
                {
                  key: "name",
                  label: "Activity",
                  sortable: true,
                  render: (node) => (
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">{node.name}</span>
                      {node.parentNodeName && (
                        <span className="ml-2 text-caption text-muted-foreground">under {node.parentNodeName}</span>
                      )}
                    </div>
                  ),
                },
                {
                  key: "status",
                  label: "Status",
                  sortable: true,
                  render: (node) => <StatusPill status={node.status} />,
                },
                {
                  key: "progressPct",
                  label: "Progress",
                  align: "right",
                  sortable: true,
                  render: (node) => (
                    <div className="w-24 shrink-0">
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full bg-foreground" style={{ width: `${Math.min(100, node.progressPct)}%` }} />
                      </div>
                      <div className="mt-0.5 text-micro text-muted-foreground tnum text-right">{node.progressPct.toFixed(0)}%</div>
                    </div>
                  ),
                  exportValue: (node) => node.progressPct,
                },
              ]}
          />
        </div>
      )}

      {view === "wos" && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.workOrders}
              storageKey="project-work-orders"
              searchable
              searchPlaceholder="Search work orders…"
              hideable
              exportFileName="project-work-orders"
              showTotals
              sumColumns={["totalValue"]}
              totalFormat={(_k, sum) => formatCurrency(sum)}
              onRowClick={(wo) => window.open(`/work-orders/${wo.id}`, "_self")}
              toolbarLeading={toggle}
              toolbarTrailing={
                <Link href={`/work-orders?project=${data.project.id}`}>
                  <Button size="sm" variant="outline" className="h-7">View All</Button>
                </Link>
              }
              columns={[
                {
                  key: "woNumber",
                  label: "WO #",
                  sortable: true,
                  render: (wo) => <span className="font-mono text-caption font-medium text-foreground">{wo.woNumber}</span>,
                },
                {
                  key: "subcontractorName",
                  label: "Subcontractor",
                  sortable: true,
                  render: (wo) => <span className="font-medium text-foreground">{wo.subcontractorName}</span>,
                },
                {
                  key: "status",
                  label: "Status",
                  sortable: true,
                  render: (wo) => <StatusPill status={wo.status} />,
                },
                {
                  key: "raBillCount",
                  label: "RA Bills",
                  align: "right",
                  sortable: true,
                  render: (wo) => <span className="tnum text-muted-foreground">{wo.raBillCount}</span>,
                },
                {
                  key: "totalValue",
                  label: "Value",
                  align: "right",
                  sortable: true,
                  render: (wo) => <span className="tnum font-medium text-foreground">{formatCurrency(wo.totalValue)}</span>,
                  exportValue: (wo) => wo.totalValue,
                },
              ]}
          />
        </div>
      )}

      {view === "mb" && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.mbEntries}
              storageKey="project-mb"
              searchable
              searchPlaceholder="Search MB entries…"
              hideable
              exportFileName="project-mb"
              initialSort={{ key: "date", direction: "desc" }}
              toolbarLeading={toggle}
              toolbarTrailing={
                <Link href={`/measurement-book?project=${data.project.id}`}>
                  <Button size="sm" variant="outline" className="h-7">View MB</Button>
                </Link>
              }
              columns={[
                {
                  key: "mbNumber",
                  label: "MB #",
                  sortable: true,
                  render: (mb) => <span className="font-mono text-caption font-medium text-foreground">{mb.mbNumber}</span>,
                },
                {
                  key: "description",
                  label: "Description",
                  sortable: true,
                  render: (mb) => <span className="font-medium text-foreground">{mb.description}</span>,
                },
                {
                  key: "qty",
                  label: "Qty",
                  align: "right",
                  sortable: true,
                  render: (mb) => <span className="tnum text-muted-foreground">{formatNumber(mb.qty, 2)} {mb.unit}</span>,
                  exportValue: (mb) => mb.qty,
                },
                {
                  key: "status",
                  label: "Status",
                  sortable: true,
                  render: (mb) => <StatusPill status={mb.status} />,
                },
                {
                  key: "date",
                  label: "Date",
                  sortable: true,
                  render: (mb) => <span className="text-caption text-muted-foreground">{formatDate(mb.date)}</span>,
                },
              ]}
          />
        </div>
      )}

      {view === "dprs" && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
          <DataTable
            data={data.dprs}
            storageKey="project-dprs"
            searchable
              searchPlaceholder="Search DPRs…"
              hideable
              exportFileName="project-dprs"
              initialSort={{ key: "reportDate", direction: "desc" }}
              onRowClick={(dpr) => window.open(`/dprs?id=${dpr.id}`, "_self")}
              toolbarLeading={toggle}
              toolbarTrailing={
                <Link href={`/dprs?project=${data.project.id}`}>
                  <Button size="sm" className="h-7 gap-1.5">
                    <Plus className="size-3.5" /> New DPR
                  </Button>
                </Link>
              }
              columns={[
                {
                  key: "reportDate",
                  label: "Date",
                  sortable: true,
                  render: (dpr) => <span className="tnum text-caption text-muted-foreground">{formatDate(dpr.reportDate)}</span>,
                },
                {
                  key: "workType",
                  label: "Work Type",
                  sortable: true,
                  render: (dpr) => <span className="font-medium text-foreground">{dpr.workType ?? "General work"}</span>,
                },
                {
                  key: "labourCount",
                  label: "Workers",
                  align: "right",
                  sortable: true,
                  render: (dpr) => <span className="tnum text-muted-foreground">{dpr.labourCount}</span>,
                },
                {
                  key: "approvalStatus",
                  label: "Approval",
                  sortable: true,
                  render: (dpr) => <StatusPill status={dpr.approvalStatus} />,
                },
                {
                  key: "submittedByName",
                  label: "Submitted By",
                  sortable: true,
                  render: (dpr) => <span className="text-caption text-muted-foreground">{dpr.submittedByName ?? "—"}</span>,
                  defaultHidden: true,
                },
                {
                  key: "notes",
                  label: "Summary",
                  sortable: false,
                  render: (dpr) => <span className="text-caption text-muted-foreground truncate">{dpr.notes ?? "—"}</span>,
                  defaultHidden: true,
                },
              ]}
          />
        </div>
      )}
    </div>
  );
}
