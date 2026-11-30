"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useUrlQuery } from "@/lib/use-url-filter";
import { toast } from "sonner";
import {
  Check, X, Inbox, ArrowRight, Search, RefreshCw, Loader2,
  AlertTriangle, Clock, CalendarClock, ChevronDown, ChevronRight,
  TrendingDown, Package,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/empty-state";
import { Page, Section, StatusPill, Toolbar, ToolbarCount } from "@/components/page";
import { useConfirm } from "@/lib/use-confirm";
import { formatCurrency, formatDate, formatNumber, toNum} from "@/lib/utils";
import type { ApprovalPORow, ApprovalReqRow, ApprovalGatePassRow, ApprovalDprRow, ApprovalExpenseRow, ApprovalRaBillRow } from "@/lib/types";

// ── Urgency badge ──────────────────────────────────────────────

function UrgencyBadge({ urgency }: { urgency: string }) {
  if (urgency === "overdue") {
    return (
      <Badge variant="danger" className="gap-1">
        <AlertTriangle className="h-3 w-3" /> Overdue
      </Badge>
    );
  }
  if (urgency === "due_today") {
    return (
      <Badge variant="warning" className="gap-1">
        <Clock className="h-3 w-3" /> Due today
      </Badge>
    );
  }
  if (urgency === "due_this_week") {
    return (
      <Badge variant="muted" className="gap-1">
        <CalendarClock className="h-3 w-3" /> This week
      </Badge>
    );
  }
  return null;
}

// ── Budget context badge ───────────────────────────────────────

function BudgetBadge({
  budgetRemaining,
  utilizationPct,
  wouldExceedBudget,
}: {
  budgetRemaining: number | null;
  utilizationPct: number | null;
  wouldExceedBudget: boolean;
}) {
  if (budgetRemaining === null || utilizationPct === null) return null;

  const tone = wouldExceedBudget
    ? "danger"
    : utilizationPct >= 95
      ? "danger"
      : utilizationPct >= 80
        ? "warning"
        : "success";

  return (
    <div className="flex items-center gap-1.5">
      {wouldExceedBudget && (
        <Badge variant="danger" className="gap-1">
          <AlertTriangle className="h-3 w-3" /> Exceeds budget
        </Badge>
      )}
      <Badge variant={tone} className="tnum">
        {utilizationPct.toFixed(0)}% used · {formatCurrency(budgetRemaining)} left
      </Badge>
    </div>
  );
}

// ── Budget context detail line ─────────────────────────────────

function BudgetDetail({
  projectBudget,
  projectSpent,
  budgetRemaining,
  budgetUtilizationPct,
}: {
  projectBudget: number | null;
  projectSpent: number | null;
  budgetRemaining: number | null;
  budgetUtilizationPct: number | null;
}) {
  if (projectBudget === null) return null;
  return (
    <div className="flex items-center gap-3 text-caption text-muted-foreground">
      <span>
        Budget: <span className="tnum text-foreground font-medium">{formatCurrency(projectBudget)}</span>
      </span>
      <span>
        Spent: <span className="tnum text-foreground font-medium">{formatCurrency(projectSpent ?? 0)}</span>
      </span>
      <span>
        Remaining: <span className="tnum text-foreground font-medium">{formatCurrency(budgetRemaining ?? 0)}</span>
      </span>
      {budgetUtilizationPct !== null && (
        <span>
          Utilization: <span className="tnum text-foreground font-medium">{budgetUtilizationPct.toFixed(1)}%</span>
        </span>
      )}
    </div>
  );
}

/**
 * Approvals queue — lists POs (DRAFT) and requisitions (SUBMITTED)
 * awaiting approval. Approve/reject actions hit the existing
 * /api/purchase-orders/[id] and /api/requisitions/[id] PATCH endpoints
 * (which are permission-gated with po.approve / requisition.approve).
 *
 * After approving, the row collapses into a "done" state with a link
 * to view the approved item on its home page — so the user always
 * knows where to go next instead of hitting a dead end.
 */
export function ApprovalsView({
  purchaseOrders,
  requisitions,
  gatePasses = [],
  dprs = [],
  expenses = [],
  raBills = [],
  pendingClaimsCount = 0,
  pendingLeavesCount = 0,
  pendingSelfServiceCount = 0,
}: {
  purchaseOrders: ApprovalPORow[];
  requisitions: ApprovalReqRow[];
  gatePasses?: ApprovalGatePassRow[];
  dprs?: ApprovalDprRow[];
  expenses?: ApprovalExpenseRow[];
  raBills?: ApprovalRaBillRow[];
  /** Expense claims render via a sibling component (ClaimApprovalList)
      below this view — they're counted here so the "N items" toolbar
      total covers everything on the page, not just this view's sections. */
  pendingClaimsCount?: number;
  /** Leaves render in their own section below; the count belongs in the total. */
  pendingLeavesCount?: number;
  /** Self-service asks (advance + punch-fix) in their own section below. */
  pendingSelfServiceCount?: number;
}) {
  const router = useRouter();
  const [query, setQuery] = useUrlQuery("q");
  const [bulkApproving, setBulkApproving] = useState(false);
  const [confirm, confirmDialog] = useConfirm();

  // Batch money actions need a second thought — one stray click shouldn't
  // push every pending order/indent through unchecked.
  async function bulkApprovePOs(pos: ApprovalPORow[]) {
    const ok = await confirm({
      title: `Approve & order ${pos.length} purchase order${pos.length === 1 ? "" : "s"}?`,
      description: `This approves and marks ordered all ${pos.length} visible PO${pos.length === 1 ? "" : "s"} at once. The app doesn't contact suppliers. Reject individually if any need changes.`,
      confirmLabel: `Approve & order ${pos.length}`,
    });
    if (!ok) return;
    setBulkApproving(true);
    try {
      const res = await fetch("/api/approvals/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: pos.map((po) => ({ type: "po", id: po.id })) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Batch approve failed");
      const { succeeded, failed } = data.summary;
      if (succeeded > 0) toast.success(`Approved & ordered ${succeeded} PO${succeeded === 1 ? "" : "s"}`);
      if (failed > 0) toast.error(`${failed} PO${failed === 1 ? "" : "s"} failed to approve`);
    } catch {
      toast.error("Batch approve failed");
    } finally {
      setBulkApproving(false);
      router.refresh();
    }
  }

  async function bulkApproveReqs(reqs: ApprovalReqRow[]) {
    const ok = await confirm({
      title: `Approve ${reqs.length} material indent${reqs.length === 1 ? "" : "s"}?`,
      description: `This approves all ${reqs.length} visible indent${reqs.length === 1 ? "" : "s"} at once. Reject individually if any need changes.`,
      confirmLabel: `Approve ${reqs.length}`,
    });
    if (!ok) return;
    setBulkApproving(true);
    try {
      const res = await fetch("/api/approvals/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: reqs.map((r) => ({ type: "requisition", id: r.id })) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Batch approve failed");
      const { succeeded, failed } = data.summary;
      if (succeeded > 0) toast.success(`Approved ${succeeded} indent${succeeded === 1 ? "" : "s"}`);
      if (failed > 0) toast.error(`${failed} indent${failed === 1 ? "" : "s"} failed to approve`);
    } catch {
      toast.error("Batch approve failed");
    } finally {
      setBulkApproving(false);
      router.refresh();
    }
  }

  const filteredPOs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return purchaseOrders;
    return purchaseOrders.filter((po) =>
      po.poNumber.toLowerCase().includes(q) ||
      (po.supplierName ?? "").toLowerCase().includes(q) ||
      (po.projectName ?? "").toLowerCase().includes(q) ||
      (po.createdByName ?? "").toLowerCase().includes(q),
    );
  }, [purchaseOrders, query]);

  const filteredReqs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return requisitions;
    return requisitions.filter((r) =>
      r.reqNumber.toLowerCase().includes(q) ||
      (r.projectName ?? "").toLowerCase().includes(q) ||
      (r.requestedByName ?? "").toLowerCase().includes(q),
    );
  }, [requisitions, query]);

  const filteredGatePasses = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return gatePasses;
    return gatePasses.filter((gp) =>
      gp.gatePassNumber.toLowerCase().includes(q) ||
      gp.category.toLowerCase().includes(q) ||
      (gp.locationName ?? "").toLowerCase().includes(q) ||
      (gp.createdByName ?? "").toLowerCase().includes(q),
    );
  }, [gatePasses, query]);

  const filteredDprs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return dprs;
    return dprs.filter((d) =>
      (d.projectName ?? "").toLowerCase().includes(q) ||
      (d.submittedByName ?? "").toLowerCase().includes(q) ||
      (d.workSummary ?? "").toLowerCase().includes(q),
    );
  }, [dprs, query]);

  const filteredExpenses = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return expenses;
    return expenses.filter((e) =>
      e.category.toLowerCase().includes(q) ||
      (e.payeeName ?? "").toLowerCase().includes(q) ||
      (e.projectName ?? "").toLowerCase().includes(q) ||
      (e.submittedByName ?? "").toLowerCase().includes(q),
    );
  }, [expenses, query]);

  const empty = filteredPOs.length === 0 && filteredReqs.length === 0 && filteredGatePasses.length === 0 && filteredDprs.length === 0 && filteredExpenses.length === 0;
  const totalCount = purchaseOrders.length + requisitions.length + gatePasses.length + dprs.length + expenses.length + raBills.length + pendingClaimsCount + pendingLeavesCount + pendingSelfServiceCount;

  if (totalCount === 0) {
    return (
      <Page>
        <div className="flex items-center justify-end">
          <Button variant="outline" size="icon" onClick={() => router.refresh()} title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
        <EmptyState
          icon={<Inbox className="h-5 w-5" />}
          title="Nothing to approve"
          description="Items awaiting your sign-off will appear here."
        />
      </Page>
    );
  }

  return (
    <Page>
      <Toolbar attached={false}>
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search by no, supplier, project" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by no, supplier, project…" className="pl-8" />
        </div>
        <Button variant="outline" size="icon" onClick={() => router.refresh()} title="Refresh">
          <RefreshCw className="h-4 w-4" />
        </Button>
        <ToolbarCount>{totalCount} items</ToolbarCount>
      </Toolbar>

      {empty ? (
        <EmptyState
          icon={<Inbox className="h-5 w-5" />}
          title="No items match the search"
          description="Try a different search term."
        />
      ) : (
        <>
          {filteredPOs.length > 0 && (
            <Section
              title="Purchase Orders"
              action={
                <div className="flex items-center gap-2">
                  <Badge variant="muted">{filteredPOs.length}</Badge>
                  {filteredPOs.some((po) => po.canApprove) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkApproving}
                      onClick={() => bulkApprovePOs(filteredPOs.filter((po) => po.canApprove))}
                    >
                      {bulkApproving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Approve & order all
                    </Button>
                  )}
                </div>
              }
            >
              <div className="divide-y divide-border">
                {filteredPOs.map((po) => (
                  <POApprovalRow key={po.id} po={po} />
                ))}
              </div>
            </Section>
          )}

          {filteredReqs.length > 0 && (
            <Section
              title="Material Indents"
              action={
                <div className="flex items-center gap-2">
                  <Badge variant="muted">{filteredReqs.length}</Badge>
                  {filteredReqs.some((r) => r.canApprove) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={bulkApproving}
                      onClick={() => bulkApproveReqs(filteredReqs.filter((r) => r.canApprove))}
                    >
                      {bulkApproving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Approve All
                    </Button>
                  )}
                </div>
              }
            >
              <div className="divide-y divide-border">
                {filteredReqs.map((r) => (
                  <ReqApprovalRow key={r.id} req={r} />
                ))}
              </div>
            </Section>
          )}

          {filteredGatePasses.length > 0 && (
            <Section title="Gate Passes" action={<Badge variant="muted">{filteredGatePasses.length}</Badge>}>
              <div className="divide-y divide-border">
                {filteredGatePasses.map((gp) => (
                  <GatePassApprovalRow key={gp.id} gp={gp} />
                ))}
              </div>
            </Section>
          )}

          {filteredDprs.length > 0 && (
            <Section title="Daily Progress Reports" action={<Badge variant="muted">{filteredDprs.length}</Badge>}>
              <div className="divide-y divide-border">
                {filteredDprs.map((d) => (
                  <DprApprovalRow key={d.id} dpr={d} />
                ))}
              </div>
            </Section>
          )}

          {filteredExpenses.length > 0 && (
            <Section title="Expenses" action={<Badge variant="muted">{filteredExpenses.length}</Badge>}>
              <div className="divide-y divide-border">
                {filteredExpenses.map((e) => (
                  <ExpenseApprovalRow key={e.id} expense={e} />
                ))}
              </div>
            </Section>
          )}

          {raBills.length > 0 && (
            <Section title="RA Bills" action={<Badge variant="muted">{raBills.length}</Badge>}>
              <div className="divide-y divide-border">
                {raBills.map((b) => (
                  <RaBillApprovalRow key={b.id} raBill={b} />
                ))}
              </div>
            </Section>
          )}
        </>
      )}
      {confirmDialog}
    </Page>
  );
}

/**
 * Reject needs a reason — several APIs 400 without one (gate pass, DPR,
 * RA bill) and the requester deserves to know why for the rest. Shared
 * dialog so every row rejects the same way (the mobile queue always had
 * this; the desktop queue used to fire reasonless PATCHes).
 */
function RejectReasonDialog({
  open,
  onOpenChange,
  title,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  busy: boolean;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setReason("");
        onOpenChange(o);
      }}
      title={title}
      description="The requester will see this reason."
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this being rejected? (required)"
            rows={3}
            autoFocus
            aria-required
            aria-label="Rejection reason"
          />
          {!reason.trim() && (
            <p className="text-caption text-muted-foreground">A reason is required — the requester will see it.</p>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={!reason.trim() || busy} onClick={() => onConfirm(reason.trim())}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />} Reject
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function POApprovalRow({ po }: { po: ApprovalPORow }) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  async function act(action: "approve" | "reject", reason?: string) {
    if (action === "approve") {
      const ok = await confirm({
        title: `Approve & order ${po.poNumber}?`,
        description: `${formatCurrency(po.total)} to ${po.supplierName}.${po.wouldExceedBudget ? " This takes the project over budget." : ""} Approval marks it ordered. The app doesn't contact the supplier, so send the PO to them yourself.`,
        confirmLabel: "Approve & order",
      });
      if (!ok) return;
    }
    setActing(true);
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, rejectionReason: reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} PO`);
      }
      if (action === "approve") {
        toast.success(`PO ${po.poNumber} approved & ordered`, {
          description: "Marked as ordered. The app doesn't contact the supplier, so send them the PO yourself.",
          action: {
            label: "View PO",
            onClick: () => router.push(`/procurement?po=${po.id}`),
          },
        });
        setDone(true);
      } else {
        toast.success(`PO ${po.poNumber} rejected`);
        setRejected(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{po.poNumber}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{po.poNumber}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href={`/procurement?po=${po.id}`} className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View PO <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className={`p-4 ${po.wouldExceedBudget ? "bg-danger/5" : ""}`}>
      <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-foreground">{po.poNumber}</span>
          <StatusPill status={po.status} />
          <UrgencyBadge urgency={po.urgency} />
        </div>
        <div className="text-caption text-muted-foreground">
          {po.supplierName}
          {po.projectName ? ` · ${po.projectName}` : ""}
          {po.createdByName ? ` · raised by ${po.createdByName}` : ""}
        </div>
        <div className="text-caption text-muted-foreground">
          Created {formatDate(po.createdAt)}
          {po.expectedDate ? ` · expected ${formatDate(po.expectedDate)}` : ""}
        </div>
        <div className="text-caption">
          <span className="text-muted-foreground">Waiting on: </span>
          <span className="font-medium text-foreground">{po.waitingOn}</span>
        </div>
        {po.projectBudget !== null && (
          <BudgetDetail
            projectBudget={po.projectBudget}
            projectSpent={po.projectSpent}
            budgetRemaining={po.budgetRemaining}
            budgetUtilizationPct={po.budgetUtilizationPct}
          />
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="text-right">
          <div className="text-body font-semibold tnum text-foreground">
            {formatCurrency(po.total)}
          </div>
          <div className="text-caption text-muted-foreground">
            {po.lineCount} line{po.lineCount === 1 ? "" : "s"}
          </div>
        </div>
        {po.projectBudget !== null && (
          <BudgetBadge
            budgetRemaining={po.budgetRemaining}
            utilizationPct={po.budgetUtilizationPct}
            wouldExceedBudget={po.wouldExceedBudget}
          />
        )}
        {po.canApprove && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
            </Button>
            <Button size="sm" disabled={acting} onClick={() => act("approve")}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve & order
            </Button>
          </div>
        )}
        {confirmDialog}
        <RejectReasonDialog
          open={rejectOpen}
          onOpenChange={setRejectOpen}
          title={`Reject ${po.poNumber}`}
          busy={acting}
          onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
        />
      </div>
      </div>

      {/* Line details — the approver signs the amount; they should see what
          they're buying (same inspection affordance indents already had). */}
      {po.lineDetails.length > 0 && (
        <div className="mt-3">
          <button aria-expanded={showDetails}
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex items-center gap-1 text-caption text-brand-strong hover:underline"
          >
            {showDetails ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {showDetails ? "Hide line details" : `Show ${po.lineDetails.length} line${po.lineDetails.length === 1 ? "" : "s"} (qty & rates)`}
          </button>
          {showDetails && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-caption">
                <thead>
                  <tr className="text-left text-muted-foreground border-b border-border">
                    <th className="py-1.5 pr-4 font-medium">Material</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Qty</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Rate</th>
                    <th className="py-1.5 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {po.lineDetails.map((line, i) => (
                    <tr key={i}>
                      <td className="py-1.5 pr-4">
                        <div className="font-medium text-foreground">{line.materialName}</div>
                        <div className="text-muted-foreground">{line.materialCode} · {line.unit}</div>
                      </td>
                      <td className="py-1.5 pr-4 text-right tnum text-foreground">
                        {formatNumber(line.qtyOrdered)} {line.unit}
                      </td>
                      <td className="py-1.5 pr-4 text-right tnum text-foreground">
                        {formatCurrency(line.unitCost)}
                      </td>
                      <td className="py-1.5 text-right tnum text-foreground">
                        {formatCurrency(line.lineTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReqApprovalRow({ req }: { req: ApprovalReqRow }) {
  const router = useRouter();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  async function act(action: "approve" | "reject", reason?: string) {
    setActing(true);
    try {
      const res = await fetch(`/api/requisitions/${req.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, rejectReason: reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} indent`);
      }
      if (action === "approve") {
        toast.success(`Indent ${req.reqNumber} approved`, {
          description: "Collect vendor quotes — selecting a winner auto-creates the PO.",
          action: {
            label: "Collect Quotes",
            onClick: () => router.push(`/requisitions?req=${req.id}`),
          },
        });
        setDone(true);
      } else {
        toast.success(`Indent ${req.reqNumber} rejected`);
        setRejected(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{req.reqNumber}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{req.reqNumber}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href={`/requisitions?req=${req.id}`} className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            Collect Quotes <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  // Check if any line has low stock (currentStock < qtyRequested)
  const hasLowStock = req.lineDetails.some(
    (l) => l.currentStock !== null && toNum(l.currentStock) < toNum(l.qtyRequested),
  );

  return (
    <div className={`p-4 ${req.wouldExceedBudget ? "bg-danger/5" : ""}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="text-body font-semibold text-foreground">{req.reqNumber}</span>
            <StatusPill status={req.status} />
            <UrgencyBadge urgency={req.urgency} />
            {hasLowStock && (
              <Badge variant="warning" className="gap-1">
                <Package className="h-3 w-3" /> Low stock
              </Badge>
            )}
          </div>
          <div className="text-caption text-muted-foreground">
            {req.projectName}
            {req.phaseName ? ` · ${req.phaseName}` : ""}
            {req.requestedByName ? ` · raised by ${req.requestedByName}` : ""}
          </div>
          <div className="text-caption text-muted-foreground">
            Created {formatDate(req.createdAt)}
            {req.neededByDate ? ` · needed by ${formatDate(req.neededByDate)}` : ""}
          </div>
          <div className="text-caption">
            <span className="text-muted-foreground">Waiting on: </span>
            <span className="font-medium text-foreground">{req.waitingOn}</span>
          </div>
          {req.projectBudget !== null && (
            <BudgetDetail
              projectBudget={req.projectBudget}
              projectSpent={req.projectSpent}
              budgetRemaining={req.budgetRemaining}
              budgetUtilizationPct={req.budgetUtilizationPct}
            />
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <div className="text-right">
            <div className="text-body font-semibold tnum text-foreground">
              {req.totalQty.toLocaleString()} units
            </div>
            <div className="text-caption text-muted-foreground">
              {req.lineCount} line{req.lineCount === 1 ? "" : "s"}
            </div>
          </div>
          {req.projectBudget !== null && (
            <BudgetBadge
              budgetRemaining={req.budgetRemaining}
              utilizationPct={req.budgetUtilizationPct}
              wouldExceedBudget={req.wouldExceedBudget}
            />
          )}
          {req.canApprove && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
                {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
              </Button>
              <Button size="sm" disabled={acting} onClick={() => act("approve")}>
                {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve
              </Button>
            </div>
          )}
          <RejectReasonDialog
            open={rejectOpen}
            onOpenChange={setRejectOpen}
            title={`Reject ${req.reqNumber}`}
            busy={acting}
            onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
          />
        </div>
      </div>

      {/* Expandable line details with stock/rate context */}
      {req.lineDetails.length > 0 && (
        <div className="mt-3">
          <button aria-expanded={showDetails}
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex items-center gap-1 text-caption text-brand-strong hover:underline"
          >
            {showDetails ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {showDetails ? "Hide line details" : `Show ${req.lineDetails.length} line${req.lineDetails.length === 1 ? "" : "s"} (stock & rates)`}
          </button>
          {showDetails && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-caption">
                <thead>
                  <tr className="text-left text-muted-foreground border-b border-border">
                    <th className="py-1.5 pr-4 font-medium">Material</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Qty Requested</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Current Stock</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Last Rate</th>
                    <th className="py-1.5 pr-4 font-medium">Last Rate Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {req.lineDetails.map((line) => {
                    const lowStock = line.currentStock !== null && toNum(line.currentStock) < toNum(line.qtyRequested);
                    return (
                      <tr key={line.materialId}>
                        <td className="py-1.5 pr-4">
                          <div className="font-medium text-foreground">{line.materialName}</div>
                          <div className="text-muted-foreground">{line.materialCode} · {line.unit}</div>
                        </td>
                        <td className="py-1.5 pr-4 text-right tnum text-foreground">
                          {formatNumber(line.qtyRequested)} {line.unit}
                        </td>
                        <td className={`py-1.5 pr-4 text-right tnum ${lowStock ? "text-danger font-medium" : "text-foreground"}`}>
                          {line.currentStock !== null ? `${formatNumber(line.currentStock)} ${line.unit}` : "—"}
                          {lowStock && <TrendingDown className="inline h-3 w-3 ml-1" />}
                        </td>
                        <td className="py-1.5 pr-4 text-right tnum text-foreground">
                          {line.lastRate !== null ? formatCurrency(line.lastRate) : "—"}
                        </td>
                        <td className="py-1.5 pr-4 text-muted-foreground">
                          {line.lastRateDate ? formatDate(line.lastRateDate) : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GatePassApprovalRow({ gp }: { gp: ApprovalGatePassRow }) {
  const router = useRouter();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  async function act(action: "approve" | "reject", reason?: string) {
    setActing(true);
    try {
      const res = await fetch(`/api/gate-passes/${gp.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} gate pass`);
      }
      if (action === "approve") {
        toast.success(`Gate pass ${gp.gatePassNumber} approved`, {
          action: { label: "View Gate Passes", onClick: () => router.push("/gate-passes") },
        });
        setDone(true);
      } else {
        toast.success(`Gate pass ${gp.gatePassNumber} rejected`);
        setRejected(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{gp.gatePassNumber}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{gp.gatePassNumber}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href={`/gate-passes`} className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View Gate Passes <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-foreground">{gp.gatePassNumber}</span>
          <StatusPill status={gp.category} />
          <UrgencyBadge urgency={gp.urgency} />
        </div>
        <div className="text-caption text-muted-foreground">
          {gp.locationName}
          {gp.destination ? ` → ${gp.destination}` : ""}
          {gp.vehicleNumber ? ` · ${gp.vehicleNumber}` : ""}
          {gp.driverName ? ` · ${gp.driverName}` : ""}
          {gp.createdByName ? ` · raised by ${gp.createdByName}` : ""}
        </div>
        <div className="text-caption text-muted-foreground">
          Created {formatDate(gp.createdAt)} · {gp.lineCount} line{gp.lineCount === 1 ? "" : "s"}
        </div>
        <div className="text-caption">
          <span className="text-muted-foreground">Waiting on: </span>
          <span className="font-medium text-foreground">{gp.waitingOn}</span>
        </div>
      </div>
      {gp.canApprove && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
            {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
          </Button>
          <Button size="sm" disabled={acting} onClick={() => act("approve")}>
            {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve
          </Button>
        </div>
      )}
      <RejectReasonDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        title={`Reject ${gp.gatePassNumber}`}
        busy={acting}
        onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
      />
      </div>

      {/* What's actually leaving the gate — the approver should see it */}
      {gp.lineDetails.length > 0 && (
        <div className="mt-3">
          <button aria-expanded={showDetails}
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex items-center gap-1 text-caption text-brand-strong hover:underline"
          >
            {showDetails ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {showDetails ? "Hide contents" : `Show ${gp.lineDetails.length} line${gp.lineDetails.length === 1 ? "" : "s"} leaving`}
          </button>
          {showDetails && (
            <ul className="mt-2 space-y-1 text-caption">
              {gp.lineDetails.map((l, i) => (
                <li key={i} className="flex items-baseline justify-between gap-3">
                  <span className="text-foreground">{l.label}</span>
                  <span className="tnum text-muted-foreground">{formatNumber(l.qty)}{l.unit ? ` ${l.unit}` : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function DprApprovalRow({ dpr }: { dpr: ApprovalDprRow }) {
  const router = useRouter();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  async function act(action: "subAdminApprove" | "adminApprove" | "reject", reason?: string) {
    setActing(true);
    try {
      const res = await fetch(`/api/dprs/${dpr.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} DPR`);
      }
      if (action === "reject") {
        toast.success("DPR rejected");
        setRejected(true);
      } else {
        toast.success("DPR approved", {
          action: { label: "View DPRs", onClick: () => router.push("/dprs") },
        });
        setDone(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{dpr.projectName ?? "DPR"}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{dpr.projectName ?? "DPR"}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href={`/dprs`} className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View DPRs <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  const actionLabel = dpr.canApproveAdmin ? "Admin Approve" : "Approve";
  const actionName = dpr.canApproveAdmin ? "adminApprove" : "subAdminApprove";
  const canApprove = dpr.canApproveAdmin || dpr.canApproveSubAdmin;

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-foreground">{dpr.projectName ?? "DPR"}</span>
          <StatusPill status={dpr.approvalStatus} />
          <UrgencyBadge urgency={dpr.urgency} />
        </div>
        <div className="text-caption text-muted-foreground">
          {dpr.submittedByName ? `Submitted by ${dpr.submittedByName}` : ""}
          {dpr.workSummary ? ` · ${dpr.workSummary.slice(0, 80)}${dpr.workSummary.length > 80 ? "…" : ""}` : ""}
        </div>
        <div className="text-caption text-muted-foreground">
          Date {formatDate(dpr.date)} · {dpr.progressPct.toFixed(0)}% progress
          {dpr.photoCount > 0 ? ` · ${dpr.photoCount} photo${dpr.photoCount === 1 ? "" : "s"}` : ""}
        </div>
        <div className="text-caption">
          <span className="text-muted-foreground">Waiting on: </span>
          <span className="font-medium text-foreground">{dpr.waitingOn}</span>
        </div>
      </div>
      {canApprove && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
            {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
          </Button>
          <Button size="sm" disabled={acting} onClick={() => act(actionName as "subAdminApprove" | "adminApprove")}>
            {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} {actionLabel}
          </Button>
        </div>
      )}
      <RejectReasonDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        title={`Reject ${dpr.projectName ?? "DPR"}`}
        busy={acting}
        onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
      />
      </div>

      {/* Labour + materials — an approver is certifying that the work and
          workforce claimed for this date actually happened. */}
      {(dpr.laborLines.length > 0 || dpr.materialLines.length > 0) && (
        <div className="mt-3">
          <button aria-expanded={showDetails}
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex items-center gap-1 text-caption text-brand-strong hover:underline"
          >
            {showDetails ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {showDetails
              ? "Hide labour & materials"
              : `Show ${dpr.laborLines.length} labour line${dpr.laborLines.length === 1 ? "" : "s"}${dpr.materialLines.length > 0 ? `, ${dpr.materialLines.length} material${dpr.materialLines.length === 1 ? "" : "s"}` : ""}`}
          </button>
          {showDetails && (
            <div className="mt-2 overflow-x-auto">
              {dpr.laborLines.length > 0 && (
                <table className="w-full text-caption">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b border-border">
                      <th className="py-1.5 pr-4 font-medium">Worker / crew</th>
                      <th className="py-1.5 pr-4 font-medium text-right">Hours</th>
                      <th className="py-1.5 font-medium">Task</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {dpr.laborLines.map((l, i) => (
                      <tr key={i}>
                        <td className="py-1.5 pr-4 font-medium text-foreground">{l.who}</td>
                        <td className="py-1.5 pr-4 text-right tnum text-foreground">{formatNumber(l.hours)}</td>
                        <td className="py-1.5 text-muted-foreground">{l.task}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {dpr.materialLines.length > 0 && (
                <table className="w-full text-caption mt-2">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b border-border">
                      <th className="py-1.5 pr-4 font-medium">Material consumed</th>
                      <th className="py-1.5 font-medium text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {dpr.materialLines.map((m, i) => (
                      <tr key={i}>
                        <td className="py-1.5 pr-4 font-medium text-foreground">{m.material}</td>
                        <td className="py-1.5 text-right tnum text-foreground">{formatNumber(m.qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RaBillApprovalRow({ raBill }: { raBill: ApprovalRaBillRow }) {
  const router = useRouter();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  async function act(action: "approve" | "reject", reason?: string) {
    setActing(true);
    try {
      const res = await fetch(`/api/ra-bills/${raBill.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} RA bill`);
      }
      if (action === "approve") {
        toast.success("RA bill approved", {
          description: "Work order cumulative totals updated + GL posted.",
          action: { label: "View Work Orders", onClick: () => router.push("/work-orders") },
        });
        setDone(true);
      } else {
        toast.success("RA bill rejected");
        setRejected(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{raBill.raBillNumber}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{raBill.raBillNumber}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href="/work-orders" className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View Work Orders <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-foreground">{raBill.raBillNumber}</span>
          {raBill.workOrderNumber && (
            <span className="text-caption text-muted-foreground">· {raBill.workOrderNumber}</span>
          )}
        </div>
        <div className="text-caption text-muted-foreground">
          {raBill.projectName ?? ""}
          {raBill.submittedByName ? ` · raised by ${raBill.submittedByName}` : ""}
        </div>
        <div className="text-caption text-muted-foreground">
          Period {formatDate(raBill.periodFrom)} → {formatDate(raBill.periodTo)}
        </div>
        {/* Deductions are part of netPayable — show them, not just the total. */}
        {(raBill.retentionAmount > 0 || raBill.tdsAmount > 0 || raBill.advanceRecovery > 0 || raBill.otherDeductions > 0) && (
          <div className="text-caption text-muted-foreground">
            Less:
            {raBill.retentionAmount > 0 && ` retention ${formatCurrency(raBill.retentionAmount)}`}
            {raBill.tdsAmount > 0 && ` · TDS ${formatCurrency(raBill.tdsAmount)}`}
            {raBill.advanceRecovery > 0 && ` · advance ${formatCurrency(raBill.advanceRecovery)}`}
            {raBill.otherDeductions > 0 && ` · other ${formatCurrency(raBill.otherDeductions)}`}
          </div>
        )}
        <div className="text-caption">
          <span className="text-muted-foreground">Waiting on: </span>
          <span className="font-medium text-foreground">{raBill.waitingOn}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="text-right">
          <div className="text-body font-semibold tnum text-foreground">
            {formatCurrency(raBill.netPayable)}
          </div>
          <div className="text-caption text-muted-foreground tnum">
            Gross {formatCurrency(raBill.grossAmount)}
          </div>
        </div>
        {raBill.canApprove && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
            </Button>
            <Button size="sm" disabled={acting} onClick={() => act("approve")}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve
            </Button>
          </div>
        )}
        <RejectReasonDialog
          open={rejectOpen}
          onOpenChange={setRejectOpen}
          title={`Reject RA bill ${raBill.raBillNumber}`}
          busy={acting}
          onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
        />
      </div>
      </div>

      {/* Billed lines — the approver is signing work done against the WO;
          they should see the BOQ items and this-period quantities. */}
      {raBill.lines.length > 0 && (
        <div className="mt-3">
          <button aria-expanded={showDetails}
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex items-center gap-1 text-caption text-brand-strong hover:underline"
          >
            {showDetails ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {showDetails ? "Hide billed lines" : `Show ${raBill.lines.length} billed line${raBill.lines.length === 1 ? "" : "s"} (qty & rates)`}
          </button>
          {showDetails && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-caption">
                <thead>
                  <tr className="text-left text-muted-foreground border-b border-border">
                    <th className="py-1.5 pr-4 font-medium">Item</th>
                    <th className="py-1.5 pr-4 font-medium text-right">This period</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Cumulative</th>
                    <th className="py-1.5 pr-4 font-medium text-right">Rate</th>
                    <th className="py-1.5 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {raBill.lines.map((line, i) => (
                    <tr key={i}>
                      <td className="py-1.5 pr-4">
                        <div className="font-medium text-foreground">{line.item}</div>
                        {line.unit && <div className="text-muted-foreground">{line.unit}</div>}
                      </td>
                      <td className="py-1.5 pr-4 text-right tnum text-foreground">{formatNumber(line.thisQty)}</td>
                      <td className="py-1.5 pr-4 text-right tnum text-foreground">{formatNumber(line.totalQty)}</td>
                      <td className="py-1.5 pr-4 text-right tnum text-foreground">{formatCurrency(line.rate)}</td>
                      <td className="py-1.5 text-right tnum text-foreground">{formatCurrency(line.thisAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ExpenseApprovalRow({ expense }: { expense: ApprovalExpenseRow }) {
  const router = useRouter();
  const [acting, setActing] = useState(false);
  const [done, setDone] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  async function act(action: "approve" | "reject", reason?: string) {
    setActing(true);
    try {
      const res = await fetch(`/api/expenses/${expense.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reason ? { action, rejectionReason: reason } : { action }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? `Failed to ${action} expense`);
      }
      if (action === "approve") {
        toast.success(`Expense approved`, {
          action: { label: "View Expenses", onClick: () => router.push("/expenses") },
        });
        setDone(true);
      } else {
        toast.success(`Expense rejected`);
        setRejected(true);
      }
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  if (done || rejected) {
    return (
      <div className="flex items-center justify-between gap-4 p-4 bg-subtle/50">
        <div className="flex items-center gap-2 text-body text-muted-foreground">
          {done ? (
            <>
              <Check className="h-4 w-4 text-success" />
              <span className="font-medium text-foreground">{expense.categoryName ?? expense.category}</span>
              approved
            </>
          ) : (
            <>
              <X className="h-4 w-4 text-danger" />
              <span className="font-medium text-foreground">{expense.categoryName ?? expense.category}</span>
              rejected
            </>
          )}
        </div>
        {done && (
          <Link href={`/expenses`} className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View Expenses <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="flex items-start justify-between gap-4 p-4">
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-foreground">{expense.categoryName ?? expense.category}</span>
        </div>
        <div className="text-caption text-muted-foreground">
          {expense.payeeName ?? ""}
          {expense.supplierName ? ` · ${expense.supplierName}` : ""}
          {expense.projectName ? ` · ${expense.projectName}` : ""}
          {expense.submittedByName ? ` · raised by ${expense.submittedByName}` : ""}
        </div>
        <div className="text-caption text-muted-foreground">
          Date {formatDate(expense.date)}
          {expense.paymentMode ? ` · ${expense.paymentMode}` : ""}
          {expense.notes ? ` · ${expense.notes.slice(0, 80)}${expense.notes.length > 80 ? "…" : ""}` : ""}
        </div>
        {/* Tax breakdown — an approver needs the real split, not just the total */}
        {(toNum(expense.cgst) > 0 || toNum(expense.sgst) > 0 || toNum(expense.igst) > 0 || toNum(expense.tdsAmount) > 0) && (
          <div className="text-caption text-muted-foreground">
            Taxable {formatCurrency(expense.subtotal)}
            {toNum(expense.cgst) > 0 && ` · CGST ${formatCurrency(expense.cgst)}`}
            {toNum(expense.sgst) > 0 && ` · SGST ${formatCurrency(expense.sgst)}`}
            {toNum(expense.igst) > 0 && ` · IGST ${formatCurrency(expense.igst)}`}
            {toNum(expense.tdsAmount) > 0 && ` · TDS ${formatCurrency(expense.tdsAmount)}`}
          </div>
        )}
        {expense.receiptUrl && (
          <a href={expense.receiptUrl} target="_blank" rel="noopener noreferrer" className="text-caption text-brand-strong hover:underline inline-flex items-center gap-1">
            View receipt <ArrowRight className="h-3 w-3" />
          </a>
        )}
        <div className="text-caption">
          <span className="text-muted-foreground">Waiting on: </span>
          <span className="font-medium text-foreground">{expense.waitingOn}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="text-right">
          <div className="text-body font-semibold tnum text-foreground">
            {formatCurrency(expense.amount)}
          </div>
        </div>
        {expense.canApprove && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={acting} onClick={() => setRejectOpen(true)}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Reject
            </Button>
            <Button size="sm" disabled={acting} onClick={() => act("approve")}>
              {acting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve
            </Button>
          </div>
        )}
        <RejectReasonDialog
          open={rejectOpen}
          onOpenChange={setRejectOpen}
          title={`Reject expense — ${expense.categoryName ?? expense.category}`}
          busy={acting}
          onConfirm={(reason) => { setRejectOpen(false); act("reject", reason); }}
        />
      </div>
    </div>
  );
}
