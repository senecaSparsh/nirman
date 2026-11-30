"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { Check, X, Package, Printer, Link2, Plus, RotateCcw, CalendarClock } from "lucide-react";
import { TrackedCallButton } from "@/components/calls/TrackedCallButton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { StatusPill } from "@/components/page";
import { PipelineStepper, type PipelineStep } from "@/components/ui/pipeline-stepper";
import { formatCurrency, formatNumber, formatDate, toNum} from "@/lib/utils";
import { ReceiveGoodsDialog } from "./receive-goods-dialog";
import { PoAddLineDialog } from "./po-add-line-dialog";
import { useTrackRecent } from "@/lib/use-recently-viewed";
import { AttachmentList } from "@/components/attachments/attachment-list";
import type { PurchaseOrderDetail } from "@/lib/types";

/**
 * Desktop PO detail view — the page-form sibling of
 * `PurchaseOrderDetailDialog`. Renders the same status/scope header,
 * action buttons (approve / order / cancel / receive / print), line
 * items, totals, and goods-receipt history. Used by `/procurement/[id]`
 * so deep links from the command palette, supplier/material cockpits,
 * and the project hub resolve to a real page instead of 404.
 */
export function PurchaseOrderDetailView({
  po,
  canApprove,
  canManage = false,
  canReceiveGoods = false,
}: {
  po: PurchaseOrderDetail;
  canApprove: boolean;
  canManage?: boolean;
  canReceiveGoods?: boolean;
}) {
  const router = useRouter();
  const [detail, setDetail] = useState<PurchaseOrderDetail>(po);
  const [recvOpen, setRecvOpen] = useState(false);
  const [addLineOpen, setAddLineOpen] = useState(false);
  const [acting, setActing] = useState(false);
  const trackRecent = useTrackRecent();

  useEffect(() => {
    trackRecent({ type: "po", id: po.id, label: po.poNumber, href: `/procurement/${po.id}` });
  }, [po.id, po.poNumber, trackRecent]);
  const [approvalNotes, setApprovalNotes] = useState("");
  const [showApproveField, setShowApproveField] = useState(false);
  const [etaOpen, setEtaOpen] = useState(false);
  const [etaValue, setEtaValue] = useState("");

  async function doAction(
    action: "approve" | "order" | "cancel" | "resubmit" | "shortClose" | "updateEta",
    extra?: Record<string, unknown>,
  ) {
    setActing(true);
    try {
      const payload: Record<string, unknown> = { action, ...extra };
      if (action === "approve") payload.approvalNotes = approvalNotes.trim() || undefined;
      const res = await fetch(`/api/purchase-orders/${detail.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Action failed");
      if (action === "order") {
        toast.success("Order placed with supplier", {
          description: "Marked as ordered. The app doesn't contact the supplier, so send them the PO yourself. Receive goods when they arrive.",
          action: { label: "Receive Goods", onClick: () => setRecvOpen(true) },
        });
      } else if (action === "approve") {
        toast.success(`PO ${detail.poNumber} approved & ordered`, {
          description: "Marked as ordered. The app doesn't contact the supplier, so send them the PO yourself.",
          action: { label: "Receive Goods", onClick: () => setRecvOpen(true) },
        });
      } else if (action === "cancel") {
        toast.success(`PO ${detail.poNumber} cancelled`);
      } else if (action === "resubmit") {
        toast.success(`PO ${detail.poNumber} resubmitted`, {
          description: "It's back in draft — edit if needed, then ask an approver to review.",
        });
      } else if (action === "shortClose") {
        toast.success(`PO ${detail.poNumber} short-closed`, {
          description: "The undelivered remainder is written off — re-order if the project still needs it.",
        });
      } else if (action === "updateEta") {
        toast.success("Delivery expectation updated", {
          description: extra?.expectedDate
            ? `Expected ${formatDate(String(extra.expectedDate))}`
            : "ETA cleared — the supplier has not committed a date",
        });
        setEtaOpen(false);
      }
      setApprovalNotes("");
      setShowApproveField(false);
      // Re-fetch detail
      const r2 = await fetch(`/api/purchase-orders/${detail.id}`);
      if (!r2.ok) throw new Error("Failed to re-fetch purchase order details");
      const d2 = await r2.json();
      if (!d2.error) setDetail(d2);
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  // APPROVED is receivable — receiving auto-marks it ORDERED (the truck's
  // arrival proves the order was communicated). Add Line stays stricter
  // (service only allows ORDERED/PARTIAL).
  const isReceivable = detail.status === "APPROVED" || detail.status === "ORDERED" || detail.status === "PARTIAL";
  const canAddLine = detail.status === "ORDERED" || detail.status === "PARTIAL";
  // Render-time reference — Date.now() in a render expression trips
  // react-hooks/purity; a lazy initializer computes it once per mount.
  const [nowTs] = useState(() => Date.now());
  const overdueDays = detail.expectedDate
    ? Math.max(0, Math.floor((nowTs - new Date(detail.expectedDate).getTime()) / 86_400_000))
    : 0;

  // Pipeline position: Indent → Quote → PO → GRN → Issue
  const pipelineSteps: PipelineStep[] = [
    {
      label: "Indent",
      state: detail.sourceRequisition ? "done" : "skipped",
      href: detail.sourceRequisition
        ? `/requisitions?req=${detail.sourceRequisition.id}`
        : undefined,
    },
    { label: "Quote", state: detail.sourceRequisition ? "done" : "skipped" },
    { label: "PO", state: "current" },
    {
      label: "GRN",
      state: detail.receipts.length > 0 ? "done" : "pending",
    },
    { label: "Issue", state: "pending" },
  ];

  return (
    <div className="space-y-5">
      {/* Status + meta */}
      <div className="flex flex-wrap items-center gap-3">
        <StatusPill status={detail.status} />
        <Badge variant="outline">{detail.procurementScope}</Badge>
        {detail.destinationLocation && (
          <span className="text-meta text-muted-foreground">
            Destination: {detail.destinationLocation.name}
          </span>
        )}
        {detail.expectedDate && (
          <span className={overdueDays > 0 ? "text-meta font-medium text-danger" : "text-meta text-muted-foreground"}>
            Expected {formatDate(detail.expectedDate)}{overdueDays > 0 ? ` · ${overdueDays}d overdue` : ""}
          </span>
        )}
      </div>

      {/* Pipeline position */}
      <PipelineStepper steps={pipelineSteps} />

      {/* Source links — traceability to requisition + project */}
      <div className="flex flex-wrap items-center gap-3 text-meta">
        {detail.sourceRequisition && (
          <Link
            href={`/requisitions?req=${detail.sourceRequisition.id}`}
            className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <Link2 className="h-3 w-3" />
            From requisition {detail.sourceRequisition.reqNumber}
          </Link>
        )}
        {detail.projectId && detail.projectName && (
          <Link
            href={`/projects/${detail.projectId}`}
            className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <Link2 className="h-3 w-3" />
            Project: {detail.projectName}
          </Link>
        )}
        {detail.supplier.phone && (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            Supplier phone: {detail.supplier.phone}
            {canManage && (
              <TrackedCallButton
                phone={detail.supplier.phone}
                relatedSupplierId={detail.supplier.id}
                relatedProjectId={detail.projectId ?? undefined}
                compact
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-foreground transition-colors hover:bg-accent"
                style={{}}
              />
            )}
          </span>
        )}
        {detail.supplier.gstin && (
          <span className="text-muted-foreground">GSTIN: {detail.supplier.gstin}</span>
        )}
      </div>

      {/* Approval / rejection audit trail */}
      {detail.approvedAt && detail.approvedByName && (
        <div className="rounded-md border border-emerald-200 dark:border-emerald-900/40 bg-emerald-50 dark:bg-emerald-900/10 p-3 text-meta">
          <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
            <Check className="h-3.5 w-3.5" /> Approved by {detail.approvedByName} on {formatDate(detail.approvedAt)}
          </div>
          {detail.approvalNotes && (
            <div className="mt-1 text-muted-foreground">Notes: {detail.approvalNotes}</div>
          )}
        </div>
      )}
      {detail.rejectedAt && detail.rejectedByName && (
        <div className="rounded-md border border-red-200 dark:border-red-900/40 bg-red-50 dark:bg-red-900/10 p-3 text-meta">
          <div className="flex items-center gap-1.5 text-red-700 dark:text-red-400 font-medium">
            <X className="h-3.5 w-3.5" /> Rejected by {detail.rejectedByName} on {formatDate(detail.rejectedAt)}
          </div>
          {detail.rejectionReason && (
            <div className="mt-1 text-muted-foreground">Reason: {detail.rejectionReason}</div>
          )}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap gap-2">
        {detail.status === "DRAFT" && canApprove && !showApproveField && (
          <Button size="sm" onClick={() => setShowApproveField(true)} disabled={acting}>
            <Check className="h-4 w-4" /> Approve & Order
          </Button>
        )}
        {detail.status === "REJECTED" && canManage && (
          <Button size="sm" onClick={() => doAction("resubmit")} disabled={acting}>
            <RotateCcw className="h-4 w-4" /> Resubmit
          </Button>
        )}
        {isReceivable && canReceiveGoods && (
          <Button size="sm" onClick={() => setRecvOpen(true)}>
            <Package className="h-4 w-4" /> Receive Goods
          </Button>
        )}
        {isReceivable && canManage && (
          <Button size="sm" variant="outline" onClick={() => { setEtaValue(detail.expectedDate ? detail.expectedDate.slice(0, 10) : ""); setEtaOpen(true); }}>
            <CalendarClock className="h-4 w-4" /> Update ETA
          </Button>
        )}
        {canAddLine && canManage && (
          <Button size="sm" variant="outline" onClick={() => setAddLineOpen(true)}>
            <Plus className="h-4 w-4" /> Add Line
          </Button>
        )}
        {(detail.status === "DRAFT" || detail.status === "ORDERED") && canManage && (
          <Button size="sm" variant="outline" onClick={() => { if (window.confirm("Cancel this purchase order? This cannot be undone.")) doAction("cancel"); }} disabled={acting} className="text-muted-foreground hover:text-danger">
            <X className="h-4 w-4" /> Cancel PO
          </Button>
        )}
        {detail.status === "PARTIAL" && canManage && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => { if (window.confirm("Short-close this PO? The undelivered remainder is written off — the received stock stays real. Re-order if the project still needs it.")) doAction("shortClose"); }}
            disabled={acting}
            className="text-muted-foreground hover:text-amber-600"
          >
            <Package className="h-4 w-4" /> Short-close
          </Button>
        )}
        <a
          href={`/print/purchase-order/${detail.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-body font-medium text-foreground transition-colors hover:bg-accent"
          title="Print purchase order"
        >
          <Printer className="h-4 w-4" /> Print PO
        </a>
      </div>

      {/* Inline approval notes (appears when approving) */}
      {detail.status === "DRAFT" && canApprove && showApproveField && (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
          <label className="text-meta text-muted-foreground">Approval notes (optional)</label>
          <textarea aria-label="Approval Notes"
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-body outline-none focus:ring-2 focus:ring-ring"
            value={approvalNotes}
            onChange={(e) => setApprovalNotes(e.target.value)}
            placeholder="e.g. Budget confirmed, within approved limit…"
            rows={2}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => { setShowApproveField(false); setApprovalNotes(""); }}>Cancel</Button>
            <Button size="sm" onClick={() => doAction("approve")} disabled={acting}>
              {acting ? "Approving…" : "Confirm Approve & Order"}
            </Button>
          </div>
        </div>
      )}

      {/* Inline ETA update (appears when updating the delivery date) */}
      {isReceivable && canManage && etaOpen && (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
          <label className="text-meta text-muted-foreground">
            New expected delivery date — the supplier&rsquo;s committed date after your call
          </label>
          <input aria-label="Eta Value"
            type="date"
            className="w-full max-w-56 rounded-md border border-border bg-background px-3 py-2 text-body outline-none focus:ring-2 focus:ring-ring"
            value={etaValue}
            onChange={(e) => setEtaValue(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setEtaOpen(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={() => doAction("updateEta", { expectedDate: etaValue ? new Date(`${etaValue}T00:00:00`).toISOString() : null })}
              disabled={acting}
            >
              {acting ? "Saving…" : "Save ETA"}
            </Button>
          </div>
        </div>
      )}

      {/* Line items */}
      <div className="rounded-lg border border-border/60">
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Material</TH>
              <TH className="text-right">Ordered</TH>
              <TH className="text-right">Received</TH>
              <TH className="text-right">Remaining</TH>
              <TH className="text-right">Unit Cost</TH>
              <TH className="text-right">Line Total</TH>
            </TR>
          </THead>
          <TBody>
            {detail.lines.map((l) => (
              <TR key={l.id}>
                <TD>
                  <div className="font-medium">{l.materialName}</div>
                  <div className="font-mono text-caption text-muted-foreground">{l.materialCode}</div>
                </TD>
                <TD className="tnum text-right">{formatNumber(l.qtyOrdered, 3)} {l.unit}</TD>
                <TD className="text-right">
                  {toNum(l.qtyReceived) >= toNum(l.qtyOrdered) ? (
                    <Badge variant="success" className="px-1.5 py-0 tnum">{formatNumber(l.qtyReceived, 3)}</Badge>
                  ) : l.qtyReceived > 0 ? (
                    <Badge variant="warning" className="px-1.5 py-0 tnum">{formatNumber(l.qtyReceived, 3)}</Badge>
                  ) : (
                    <span className="tnum text-muted-foreground">0</span>
                  )}
                </TD>
                <TD className="tnum text-right">{formatNumber(l.remaining, 3)} {l.unit}</TD>
                <TD className="tnum text-right">{formatCurrency(l.unitCost)}</TD>
                <TD className="tnum text-right font-medium">{formatCurrency(l.lineTotal)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>

      {/* Charges & Freight */}
      {(detail.charges.length > 0 || detail.freightTotal > 0 || detail.loadingTotal > 0 || detail.packingTotal > 0 || detail.insuranceTotal > 0 || detail.discountTotal > 0 || detail.miscChargesTotal > 0) && (
        <div className="space-y-1.5">
          <p className="text-body font-medium">Charges & Freight</p>
          <div className="rounded-lg border border-border/60 overflow-hidden">
            <Table>
              <TBody>
                {detail.charges.map((c) => (
                  <TR key={c.id}>
                    <TD className="font-medium">{c.heading}{c.notes ? <span className="ml-1 text-muted-foreground text-sm">— {c.notes}</span> : null}</TD>
                    <TD className="text-right tnum">{formatCurrency(c.amount)}</TD>
                  </TR>
                ))}
                {detail.freightTotal > 0 && !detail.charges.some((c) => c.heading.includes("Freight")) ? (
                  <TR><TD className="font-medium">Freight / Transportation</TD><TD className="text-right tnum">{formatCurrency(detail.freightTotal)}</TD></TR>
                ) : null}
                {detail.loadingTotal > 0 && !detail.charges.some((c) => c.heading.includes("Loading")) ? (
                  <TR><TD className="font-medium">Loading / Unloading</TD><TD className="text-right tnum">{formatCurrency(detail.loadingTotal)}</TD></TR>
                ) : null}
                {detail.packingTotal > 0 && !detail.charges.some((c) => c.heading.includes("Packing")) ? (
                  <TR><TD className="font-medium">Packing & Forwarding</TD><TD className="text-right tnum">{formatCurrency(detail.packingTotal)}</TD></TR>
                ) : null}
                {detail.insuranceTotal > 0 && !detail.charges.some((c) => c.heading.includes("Insurance")) ? (
                  <TR><TD className="font-medium">Transit Insurance</TD><TD className="text-right tnum">{formatCurrency(detail.insuranceTotal)}</TD></TR>
                ) : null}
                {detail.discountTotal > 0 ? (
                  <TR><TD className="font-medium text-go">Discount</TD><TD className="text-right tnum text-go">−{formatCurrency(detail.discountTotal)}</TD></TR>
                ) : null}
              </TBody>
            </Table>
          </div>
        </div>
      )}

      {/* Totals */}
      <div className="flex justify-end gap-5 text-body">
        <span className="tnum">Subtotal: <strong>{formatCurrency(detail.subtotal)}</strong></span>
        <span className="tnum">GST: <strong>{formatCurrency(detail.gstTotal)}</strong></span>
        {detail.miscChargesTotal > 0 ? <span className="tnum">Misc: <strong>{formatCurrency(detail.miscChargesTotal)}</strong></span> : null}
        <span className="tnum text-base">Total: <strong>{formatCurrency(detail.total)}</strong></span>
      </div>

      {/* Receipts history */}
      {detail.receipts.length > 0 && (
        <div className="space-y-2">
          <p className="text-body font-medium">Goods Receipts</p>
          <div className="rounded-lg border border-border/60">
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Date</TH>
                  <TH>Inspection</TH>
                  <TH>Lines</TH>
                  <TH>Delivery</TH>
                  <TH>Docs</TH>
                  <TH>Notes</TH>
                  <TH className="w-16">Challan</TH>
                </TR>
              </THead>
              <TBody>
                {detail.receipts.map((r) => (
                  <TR key={r.id}>
                    <TD>{formatDate(r.receiptDate)}</TD>
                    <TD>
                      <StatusPill status={r.inspectionStatus} />
                      {r.inspectionNotes && (
                        <p className="mt-0.5 max-w-[160px] truncate text-micro text-muted-foreground" title={r.inspectionNotes}>
                          {r.inspectionNotes}
                        </p>
                      )}
                    </TD>
                    <TD className="tnum">{r.lineCount}</TD>
                    <TD className="text-caption text-muted-foreground">
                      {r.deliveryMode || r.vehicleNumber || r.driverName ? (
                        <div className="space-y-0.5">
                          {r.deliveryMode && <div className="text-micro">{r.deliveryMode.replaceAll("_", " ").toLowerCase()}</div>}
                          {r.vehicleNumber && <div className="font-mono text-micro">{r.vehicleNumber}</div>}
                          {r.driverName && <div className="text-micro">{r.driverName}</div>}
                          {r.transporterName && <div className="text-micro text-muted-foreground">{r.transporterName}</div>}
                        </div>
                      ) : "—"}
                    </TD>
                    <TD className="text-caption text-muted-foreground">
                      {(r.challanNumber || r.invoiceNumber || r.ewayBillNumber || r.lrNumber || r.packageCount != null) ? (
                        <div className="space-y-0.5">
                          {r.challanNumber && <div className="text-micro">Challan: <span className="font-mono">{r.challanNumber}</span></div>}
                          {r.invoiceNumber && <div className="text-micro">Invoice: <span className="font-mono">{r.invoiceNumber}</span></div>}
                          {r.ewayBillNumber && <div className="text-micro">E-Way: <span className="font-mono">{r.ewayBillNumber}</span></div>}
                          {r.lrNumber && <div className="text-micro">LR: <span className="font-mono">{r.lrNumber}</span></div>}
                          {r.packageCount != null && <div className="text-micro">{r.packageCount} pkg</div>}
                        </div>
                      ) : "—"}
                    </TD>
                    <TD className="max-w-[200px] truncate text-muted-foreground">{r.notes ?? "—"}</TD>
                    <TD>
                      <a
                        href={`/print/goods-receipt/${r.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center text-muted-foreground hover:text-foreground"
                        title="Print challan"
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </a>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </div>
      )}

      {detail.notes && (
        <div className="rounded-lg bg-muted/50 p-3 text-body">
          <span className="font-medium">Notes: </span>{detail.notes}
        </div>
      )}

      <AttachmentList
        entityType="PurchaseOrder"
        entityId={detail.id}
        extraDocuments={detail.receipts
          .filter((r) => r.receivingPhotoUrl)
          .map((r) => ({
            url: r.receivingPhotoUrl,
            label: `Receiving photo — ${formatDate(r.receiptDate)}`,
            category: "GRN",
          }))}
      />

      <ReceiveGoodsDialog open={recvOpen} onOpenChange={setRecvOpen} po={detail} />
      <PoAddLineDialog
        open={addLineOpen}
        onOpenChange={setAddLineOpen}
        poId={detail.id}
        onAdded={async () => {
          const r2 = await fetch(`/api/purchase-orders/${detail.id}`);
          if (r2.ok) {
            const d2 = await r2.json();
            if (!d2.error) setDetail(d2);
          }
          router.refresh();
        }}
      />
    </div>
  );
}