"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowRight, Check, X, Package, Printer, Link2, IndianRupee, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { StatusPill } from "@/components/page";
import { formatCurrency, formatNumber, formatDate, toNum} from "@/lib/utils";
import { ReceiveGoodsDialog } from "./receive-goods-dialog";
import { SupplierPaymentFormDialog } from "./supplier-payment-form-dialog";
import { useFetch } from "@/lib/use-fetch";
import type { PurchaseOrderDetail, PurchaseOrderRow, SupplierRow } from "@/lib/types";

type PoPayment = { id: string; paymentNumber: string; amount: number; tdsAmount: number; tdsSection: string | null; netPaidAmount: number; paymentDate: string; paymentMode: string; referenceNo: string | null };

/**
 * Inline PO detail panel — the split-view sibling of
 * `PurchaseOrderDetailDialog`. Renders the same status/scope header,
 * action buttons, line items, totals, receipts, and payment history
 * without a modal overlay. Used inside the procurement SplitView.
 */
export function PurchaseOrderDetailPanel({
  po,
  canApprove = true,
  canManage = false,
  canReceiveGoods = false,
  suppliers = [],
  canManagePayments = false,
  currentUserId,
  canSelfApprove = false,
}: {
  po: PurchaseOrderRow;
  canApprove?: boolean;
  canManage?: boolean;
  canReceiveGoods?: boolean;
  suppliers?: SupplierRow[];
  canManagePayments?: boolean;
  currentUserId?: string | null;
  /** Tier-1 viewers (OWNER/ADMIN) may approve their own PO — no higher approver. */
  canSelfApprove?: boolean;
}) {
  const router = useRouter();
  const { data: detailData, loading, error: detailError, retry: refetchDetail } = useFetch<PurchaseOrderDetail & { error?: string }>(
    `/api/purchase-orders/${po.id}`,
  );
  const { data: paymentsData, retry: refetchPayments } = useFetch<PoPayment[]>(
    `/api/supplier-payments?purchaseOrderId=${po.id}`,
  );
  const payments: PoPayment[] = Array.isArray(paymentsData) ? paymentsData : [];
  const detail = detailData && !detailData.error ? detailData : null;
  const [recvOpen, setRecvOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [acting, setActing] = useState(false);
  const [approvalNotes, setApprovalNotes] = useState("");
  const [showApproveField, setShowApproveField] = useState(false);

  useEffect(() => {
    if (detailError) toast.error("Failed to load purchase order details");
  }, [detailError]);

  // Reset the approval-note UI when switching to a different PO.
  useEffect(() => {
    setShowApproveField(false);
    setApprovalNotes("");
  }, [po.id]);

  async function doAction(action: "approve" | "order" | "cancel" | "resubmit" | "shortClose") {
    setActing(true);
    try {
      const payload: Record<string, unknown> = { action };
      if (action === "approve") payload.approvalNotes = approvalNotes.trim() || undefined;
      const res = await fetch(`/api/purchase-orders/${po.id}`, {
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
        toast.success(`PO ${po.poNumber} approved & ordered`, {
          description: "Marked as ordered. The app doesn't contact the supplier, so send them the PO yourself.",
          action: { label: "Receive Goods", onClick: () => setRecvOpen(true) },
        });
      } else if (action === "resubmit") {
        toast.success(`PO ${po.poNumber} resubmitted`, {
          description: "It's back in draft — edit if needed, then ask an approver to review.",
        });
      } else if (action === "shortClose") {
        toast.success(`PO ${po.poNumber} short-closed`, {
          description: "The undelivered remainder is written off — re-order if the project still needs it.",
        });
      } else {
        toast.success(`PO ${action}d`);
      }
      setApprovalNotes("");
      setShowApproveField(false);
      refetchDetail();
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setActing(false);
    }
  }

  return (
    <div className="space-y-4 p-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <h2 className="text-title font-bold text-foreground truncate">{po.poNumber}</h2>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {po.supplierName} · {po.procurementScope === "COMPANY" ? "Company scope" : `Project: ${po.projectName ?? "—"}`}
          </p>
        </div>
        <a
          href={`/procurement/${po.id}`}
          className="inline-flex items-center gap-1 text-caption text-muted-foreground transition-colors hover:text-foreground"
          title="Open full page"
        >
          Open <ArrowRight className="h-3 w-3" />
        </a>
      </div>

      {loading ? (
        <p className="py-10 text-center text-body text-muted-foreground">Loading…</p>
      ) : detail ? (
        <div className="space-y-3">
          {/* Status + meta */}
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill status={detail.status} />
            <Badge variant="outline">{detail.procurementScope}</Badge>
            <span className="text-meta text-muted-foreground">
              Destination: {detail.destinationLocation.name}
            </span>
          </div>

          {/* Source links */}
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
            {/* Self-approval: hidden from the creator unless they're a tier-1
                approver (OWNER/ADMIN), where no higher reviewer exists. */}
            {detail.status === "DRAFT" && canApprove && (po.createdById !== currentUserId || canSelfApprove) && !showApproveField && (
              <Button size="sm" onClick={() => setShowApproveField(true)} disabled={acting}>
                <Check className="h-4 w-4" /> Approve & Order
              </Button>
            )}
            {detail.status === "REJECTED" && canManage && (
              <Button size="sm" onClick={() => doAction("resubmit")} disabled={acting}>
                <RotateCcw className="h-4 w-4" /> Resubmit
              </Button>
            )}
            {/* APPROVED is receivable — the receipt auto-marks it ORDERED. */}
            {(detail.status === "APPROVED" || detail.status === "ORDERED" || detail.status === "PARTIAL") && canReceiveGoods && (
              <Button size="sm" onClick={() => setRecvOpen(true)}>
                <Package className="h-4 w-4" /> Receive Goods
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
            {canManagePayments && (detail.status === "PARTIAL" || detail.status === "RECEIVED") && (
              <Button size="sm" variant="outline" onClick={() => setPayOpen(true)}>
                <IndianRupee className="h-4 w-4" /> Record Payment
              </Button>
            )}
          </div>

          {/* Inline approval notes */}
          {detail.status === "DRAFT" && canApprove && (po.createdById !== currentUserId || canSelfApprove) && showApproveField && (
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

          {/* Totals */}
          <div className="flex justify-end gap-5 text-body">
            <span className="tnum">Subtotal: <strong>{formatCurrency(detail.subtotal)}</strong></span>
            <span className="tnum">GST: <strong>{formatCurrency(detail.gstTotal)}</strong></span>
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

          {/* Payment history */}
          {payments.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-body font-medium">Supplier Payments</p>
                <span className="text-caption text-muted-foreground tnum">
                  Paid: {formatCurrency(payments.reduce((s, p) => s + toNum(p.amount), 0))} / {formatCurrency(detail.total)}
                </span>
              </div>
              <div className="rounded-lg border border-border/60">
                <Table>
                  <THead>
                    <TR className="hover:bg-transparent">
                      <TH>Payment No</TH>
                      <TH>Date</TH>
                      <TH>Mode</TH>
                      <TH>Reference</TH>
                      <TH className="text-right">Amount</TH>
                      <TH className="text-right">TDS</TH>
                      <TH className="text-right">Net Paid</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {payments.map((p) => (
                      <TR key={p.id}>
                        <TD className="font-mono text-caption">
                          <a href={`/print/supplier-payment/${p.id}`} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">{p.paymentNumber}</a>
                        </TD>
                        <TD>{formatDate(p.paymentDate)}</TD>
                        <TD><Badge variant="outline">{p.paymentMode}</Badge></TD>
                        <TD className="text-muted-foreground">{p.referenceNo ?? "—"}</TD>
                        <TD className="tnum text-right font-medium">{formatCurrency(p.amount)}</TD>
                        <TD className="tnum text-right text-muted-foreground">
                          {p.tdsAmount > 0 ? `${formatCurrency(p.tdsAmount)}${p.tdsSection ? ` (${p.tdsSection})` : ""}` : "—"}
                        </TD>
                        <TD className="tnum text-right font-medium">{formatCurrency(p.netPaidAmount)}</TD>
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
        </div>
      ) : (
        <p className="py-10 text-center text-body text-muted-foreground">Failed to load PO.</p>
      )}

      <ReceiveGoodsDialog open={recvOpen} onOpenChange={setRecvOpen} po={detail} />
      <SupplierPaymentFormDialog
        open={payOpen}
        onOpenChange={setPayOpen}
        suppliers={suppliers}
        purchaseOrderId={detail?.id}
        purchaseOrderNumber={detail?.poNumber}
        defaultSupplierId={detail?.supplierId}
        defaultAmount={detail ? Math.max(0, detail.total - payments.reduce((s, p) => s + toNum(p.amount), 0)) : undefined}
        onSuccess={() => {
          // Re-fetch payments so the history updates immediately
          if (detail) refetchPayments();
          router.refresh();
        }}
      />
    </div>
  );
}
