"use client";

import { useEffect, useState } from "react";
import { useFetch } from "@/lib/use-fetch";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import {Banknote, X, Printer, CheckCircle2, XCircle, HandCoins, MessageCircle, FileText, ExternalLink, CalendarClock, AlertCircle, Zap, Undo2, Slash} from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { StatusPill } from "@/components/page";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PhotoUploader } from "@/components/ui/photo-uploader";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { formatCurrency, formatDate, formatNumber, formatEnumLabel } from "@/lib/utils";
import { PaymentDialog } from "./payment-dialog";
import { DepositDialog } from "./deposit-dialog";
import { CompleteSaleDialog } from "./complete-sale-dialog";
import { EditScheduleDialog } from "./edit-schedule-dialog";
import { EditSaleDialog } from "./edit-sale-dialog";
import { useTrackRecent } from "@/lib/use-recently-viewed";
import { useApiAction } from "@/lib/use-api-action";
import { useHydratedDate } from "@/lib/use-hydrated-date";
import type { AssetSaleDetail, AssetSaleRow } from "@/lib/types";

export function SaleDetailDialog({
  open,
  onOpenChange,
  sale,
  permissions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sale: AssetSaleRow | null;
  permissions?: { canCreateSale?: boolean; canManage?: boolean };
}) {
  const router = useRouter();
  const { data: detailData, loading, error: detailError, retry: refreshDetail } = useFetch<AssetSaleDetail & { error?: string }>(
    open && sale ? `/api/sales/${sale.id}` : null,
  );
  // Local copy so optimistic status updates (mutateAction) render instantly;
  // synced back whenever fresh detail arrives.
  const [detail, setDetail] = useState<AssetSaleDetail | null>(null);
  useEffect(() => {
    if (detailData && !detailData.error) setDetail(detailData);
  }, [detailData]);
  useEffect(() => {
    if (detailError) toast.error("Failed to load sale details");
  }, [detailError]);
  const [payOpen, setPayOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [completeOpen, setCompleteOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [scheduleEditOpen, setScheduleEditOpen] = useState(false);
  const [saleEditOpen, setSaleEditOpen] = useState(false);
  const [acting, setActing] = useState(false);
  const [demanding, setDemanding] = useState<string | null>(null);
  const [waiving, setWaiving] = useState<string | null>(null);
  const [chequeActionLoading, setChequeActionLoading] = useState(false);
  const [docUploading, setDocUploading] = useState(false);
  const [issuingAtsLink, setIssuingAtsLink] = useState(false);
  const [collectItem, setCollectItem] = useState<{ id: string; installmentNo: number; description: string; amount: number; paidAmount: number; accruedInterest?: number } | null>(null);
  const { mutate: mutateAction } = useApiAction();
  const trackRecent = useTrackRecent();
  const now = useHydratedDate();

  async function uploadDocument(documentType: "ATS" | "BBA" | "REGISTRY" | "ALLOTMENT", photos: { url: string; fileName?: string }[]) {
    if (!sale || photos.length === 0) return;
    const photo = photos[0];
    if (!photo) return;
    setDocUploading(true);
    try {
      const res = await fetch(`/api/sales/${sale.id}/document`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentType,
          documentUrl: photo.url,
          documentName: photo.fileName,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      toast.success(`${documentType} document uploaded`);
      refreshDetail();
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setDocUploading(false);
    }
  }

  async function issueAtsLink() {
    if (!sale) return;
    setIssuingAtsLink(true);
    try {
      const res = await fetch(`/api/sales/${sale.id}/issue-ats-link`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to issue link");
      const url = `${window.location.origin}${data.acceptPath}`;
      try {
        await navigator.clipboard.writeText(url);
        toast.success("ATS acceptance link copied", { description: url });
      } catch {
        toast.info(url, { duration: 15000 });
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to issue link");
    } finally {
      setIssuingAtsLink(false);
    }
  }

  async function generateIrn() {
    if (!sale) return;
    setActing(true);
    try {
      const res = await fetch(`/api/e-invoice/asset-sale/${sale.id}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "IRN generation failed");
      toast.success(`IRN generated: ${data.irn.slice(0, 16)}…`);
      refreshDetail();
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "IRN generation failed");
    } finally {
      setActing(false);
    }
  }

  useEffect(() => {
    if (open && sale) {
      // Track in recently viewed
      trackRecent({ type: "sale", id: sale.id, label: sale.saleNumber, href: `/sales?sale=${sale.id}` });
    }
  }, [open, sale, trackRecent]);

  async function sendDemand(itemId: string) {
    setDemanding(itemId);
    try {
      const res = await fetch(`/api/payment-schedules/items/${itemId}/demand`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send demand");
      toast.success(`Demand sent — ${formatCurrency(Number(data.totalPayable))} incl. ${formatCurrency(Number(data.interest))} interest`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to send demand");
    } finally {
      setDemanding(null);
    }
  }

  async function cancelSale() {
    if (!sale) return;
    setActing(true);
    const prevStatus = detail?.status;
    try {
      await mutateAction({
        endpoint: `/api/sales/${sale.id}`,
        method: "PATCH",
        body: { action: "cancel" },
        optimisticUpdate: () => {
          setDetail((d) => d ? { ...d, status: "CANCELLED" as AssetSaleDetail["status"] } : d);
        },
        revert: () => {
          setDetail((d) => d && prevStatus ? { ...d, status: prevStatus } : d);
        },
        successMessage: "Sale cancelled",
        successDescription: sale.depositAmount ? "Deposit refunded. Asset released." : "Asset released back to available.",
        refreshOnSuccess: false,
      });
      onOpenChange(false);
      router.refresh();
    } catch {
      // Error already handled by useApiAction (toast + revert)
    } finally {
      setActing(false);
    }
  }

  async function refundSale() {
    if (!sale) return;
    setActing(true);
    const prevStatus = detail?.status;
    try {
      await mutateAction({
        endpoint: `/api/sales/${sale.id}`,
        method: "PATCH",
        body: { action: "refund" },
        optimisticUpdate: () => {
          setDetail((d) => d ? { ...d, status: "CANCELLED" as AssetSaleDetail["status"] } : d);
        },
        revert: () => {
          setDetail((d) => d && prevStatus ? { ...d, status: prevStatus } : d);
        },
        successMessage: "Sale refunded",
        successDescription: "All payments refunded and books reversed. Asset released back to available.",
        refreshOnSuccess: false,
      });
      onOpenChange(false);
      router.refresh();
    } catch {
      // Error already handled by useApiAction (toast + revert)
    } finally {
      setActing(false);
    }
  }

  async function sendWhatsAppConfirmation(paymentId: string) {
    if (!sale) return;
    try {
      const res = await fetch(`/api/sales/${sale.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resendConfirmation", paymentId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send confirmation");
      toast.success("WhatsApp confirmation sent", {
        description: "The payment receipt has been sent to the customer's WhatsApp.",
      });
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to send confirmation");
    }
  }

  async function handleChequeAction(paymentId: string, action: "clear" | "bounce") {
    setChequeActionLoading(true);
    try {
      await mutateAction({
        endpoint: `/api/sales/payments/${paymentId}/cheque`,
        method: "POST",
        body: { action },
        successMessage: action === "clear" ? "Cheque cleared" : "Cheque bounced",
        refreshOnSuccess: false,
      });
      router.refresh();
      // Refresh the detail
      if (sale) refreshDetail();
    } catch {
      // Error already handled by useApiAction
    } finally {
      setChequeActionLoading(false);
    }
  }

  if (!sale) return null;

  // Merge: prefer fresh detail fields (from the GET API) over the stale row
  // prop so the dialog stays live after deposit/payment/complete actions.
  const d: AssetSaleDetail | null = detail;
  const payments = d?.payments ?? [];
  const cur = {
    ...sale,
    status: d?.status ?? sale.status,
    saleStage: d?.saleStage ?? sale.saleStage,
    depositAmount: d?.depositAmount ?? sale.depositAmount,
    depositDate: d?.depositDate ?? sale.depositDate,
    finalSaleDate: d?.finalSaleDate ?? sale.finalSaleDate,
    paymentStatus: d?.paymentStatus ?? sale.paymentStatus,
    totalPaid: d?.totalPaid ?? sale.totalPaid,
    totalRecorded: d?.totalRecorded ?? sale.totalRecorded,
    balanceDue: d?.balanceDue ?? sale.balanceDue,
    salePrice: d?.salePrice ?? sale.salePrice,
    gstAmount: d?.gstAmount ?? sale.gstAmount,
    tdsAmount: d?.tdsAmount ?? sale.tdsAmount,
    paymentCount: d?.paymentCount ?? sale.paymentCount,
    saleDeedNo: d?.saleDeedNo ?? sale.saleDeedNo,
    atsNo: d?.atsNo ?? sale.atsNo,
    atsDate: d?.atsDate ?? sale.atsDate,
    bbaNo: d?.bbaNo ?? sale.bbaNo,
    bbaDate: d?.bbaDate ?? sale.bbaDate,
    bbaDocumentUrl: d?.bbaDocumentUrl ?? sale.bbaDocumentUrl,
    atsDocumentUrl: d?.atsDocumentUrl ?? sale.atsDocumentUrl,
    allowRegistryBeforeFullPayment: d?.allowRegistryBeforeFullPayment ?? sale.allowRegistryBeforeFullPayment,
  };
  const assetLabel = cur.assetType === "LAND"
    ? `Plot ${cur.landParcelNumber ?? "—"}`
    : `Unit ${cur.builtUnitNumber ?? "—"}${cur.builtUnitType ? ` (${cur.builtUnitType.replace("_", " ")})` : ""}`;

  const saleStage = cur.saleStage ?? (cur.status === "CANCELLED" ? "CANCELLED" : "COMPLETED");
  const isCancelled = cur.status === "CANCELLED";
  const isCompleted = saleStage === "COMPLETED";
  const isPending = saleStage === "PENDING";
  const hasDeposit = saleStage === "DEPOSIT_RECEIVED";
  const canManage = permissions?.canManage ?? false;

  // Cancel is allowed for PENDING and DEPOSIT_RECEIVED stages (not COMPLETED)
  const canCancel = !isCancelled && !isCompleted && canManage;
  // Completed sales can't just be cancelled — the deed is registered, so the
  // exit is a refund that unwinds revenue/COGS/payments and frees the asset.
  const canRefund = isCompleted && !isCancelled && canManage;
  // Record Deposit: for PENDING and DEPOSIT_RECEIVED sales (service allows any non-COMPLETED stage)
  const canRecordDeposit = !isCancelled && !isCompleted && canManage;
  // Complete Sale: only for sales with a deposit (DEPOSIT_RECEIVED)
  const canCompleteSale = hasDeposit && !isCancelled && canManage;
  // Record Payment: only for COMPLETED sales with balance due (service rejects non-COMPLETED)
  const canRecordPayment = !isCancelled && cur.balanceDue > 0 && isCompleted && canManage;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={sale.saleNumber}
        description={`${assetLabel} · ${sale.customerName}`}
        className="max-w-2xl"
      >
        {loading ? (
          <p className="py-10 text-center text-body text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-3">
            {/* Status badges */}
            <div className="flex flex-wrap items-center gap-3">
              <StatusPill status={cur.status} />
              <StatusPill status={saleStage} />
              <StatusPill status={cur.paymentStatus} />
              {/* Show BBA/ATS signed badge when BBA or ATS document is uploaded but sale not yet completed */}
              {!isCompleted && !isCancelled && (cur.bbaDate || cur.bbaDocumentUrl || cur.atsDocumentUrl) && (
                <span className="inline-flex items-center gap-1 rounded-sm border border-info/40 bg-info/10 px-1.5 py-0.5 text-caption font-medium text-info">
                  BBA/ATS Signed
                </span>
              )}
              <span className="text-meta text-muted-foreground">{formatDate(sale.saleDate)}</span>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-2">
              {canRecordDeposit && (
                <Button size="sm" onClick={() => setDepositOpen(true)} disabled={acting}>
                  <HandCoins className="h-4 w-4" /> Record Deposit
                </Button>
              )}
              {canCompleteSale && (
                <Button size="sm" onClick={() => setCompleteOpen(true)} disabled={acting}>
                  <CheckCircle2 className="h-4 w-4" /> Complete Sale
                </Button>
              )}
              {canRecordPayment && (
                <Button size="sm" variant="outline" onClick={() => setPayOpen(true)} disabled={acting}>
                  <Banknote className="h-4 w-4" /> Record Payment
                </Button>
              )}
              {canCancel && (
                <Button size="sm" variant="outline" onClick={() => setCancelOpen(true)} disabled={acting} className="text-muted-foreground hover:text-danger">
                  <X className="h-4 w-4" /> {acting ? "Cancelling…" : "Cancel Sale"}
                </Button>
              )}
              {canRefund && (
                <Button size="sm" variant="outline" onClick={() => setRefundOpen(true)} disabled={acting} className="text-muted-foreground hover:text-danger">
                  <Undo2 className="h-4 w-4" /> {acting ? "Refunding…" : "Refund Sale"}
                </Button>
              )}
              {canManage && !isCancelled && (
                <Button size="sm" variant="outline" onClick={() => setSaleEditOpen(true)} disabled={acting}>
                  Edit
                </Button>
              )}
              <Button asChild size="sm" variant="outline">
                <a href={`/sales/${sale.id}/print`} target="_blank" rel="noopener noreferrer" title="Print sale booking form">
                  <Printer className="h-4 w-4" /> Print Form
                </a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/print/sale-invoice/${sale.id}`} target="_blank" rel="noopener noreferrer" title="Print sale invoice">
                  <Printer className="h-4 w-4" /> Print Invoice
                </a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/print/sale-draft/${sale.id}`} target="_blank" rel="noopener noreferrer" title="Print draft / LOI (Letter of Intent)">
                  <Printer className="h-4 w-4" /> Print Draft / LOI
                </a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/print/allotment-letter/${sale.id}`} target="_blank" rel="noopener noreferrer" title="Print allotment letter">
                  <Printer className="h-4 w-4" /> Allotment Letter
                </a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/print/sale-statement/${sale.id}`} target="_blank" rel="noopener noreferrer" title="Print allottee statement (installments + payments + interest)">
                  <Printer className="h-4 w-4" /> Statement
                </a>
              </Button>
              {sale.irnStatus === "GENERATED" ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-success/30 bg-success/10 px-3 py-1.5 text-xs font-medium text-success" title={`IRN: ${sale.irn}`}>
                  <CheckCircle2 className="h-3 w-3" /> IRN Generated
                </span>
              ) : sale.irnStatus === "FAILED" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={acting}
                  onClick={generateIrn}
                  title={sale.irnError ?? "Retry IRN generation"}
                >
                  <Zap className="h-4 w-4 text-warning" /> Retry IRN
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={acting}
                  onClick={generateIrn}
                  title="Generate e-Invoice IRN (B2B only — requires GSTIN on both parties)"
                >
                  <Zap className="h-4 w-4" /> Generate IRN
                </Button>
              )}
            </div>

            {/* Sale summary */}
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/60 p-4 text-body sm:grid-cols-5">
              <div>
                <p className="text-caption text-muted-foreground">Sale Price</p>
                <p className="tnum font-medium">{formatCurrency(sale.salePrice)}</p>
              </div>
              <div>
                <p className="text-caption text-muted-foreground">GST {sale.gstRate ? `@ ${sale.gstRate}%` : ""}</p>
                <p className="tnum font-medium">{formatCurrency(sale.gstAmount ?? 0)}</p>
              </div>
              <div>
                <p className="text-caption text-muted-foreground">Cost Basis</p>
                <p className="tnum font-medium">{formatCurrency(sale.costBasis)}</p>
              </div>
              <div>
                <p className="text-caption text-muted-foreground">Profit</p>
                <p className={`tnum font-medium ${sale.profit >= 0 ? "text-success" : "text-danger"}`}>
                  {formatCurrency(sale.profit)}
                </p>
              </div>
              <div>
                <p className="text-caption text-muted-foreground">Balance Due</p>
                <p className="tnum font-medium text-warning">{formatCurrency(cur.balanceDue)}</p>
              </div>
            </div>

            {/* Deposit info (if deposit received) */}
            {cur.depositAmount != null && cur.depositAmount > 0 && (
              <div className="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning-soft/30 p-3">
                <HandCoins className="h-4 w-4 shrink-0 text-warning" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-foreground">
                    Deposit: {formatCurrency(cur.depositAmount)}
                    {cur.depositDate && <span className="ml-2 text-caption text-muted-foreground">on {formatDate(cur.depositDate)}</span>}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {isCompleted
                      ? "Deposit settled against receivable on completion."
                      : "Recorded as liability. Revenue not yet recognised."}
                  </p>
                </div>
              </div>
            )}

            {/* Completion info */}
            {isCompleted && cur.finalSaleDate && (
              <div className="flex items-center gap-3 rounded-lg border border-success/30 bg-success-soft/20 p-3">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-foreground">
                    Sale completed on {formatDate(cur.finalSaleDate)}
                  </p>
                  {cur.saleDeedNo ? (
                    <p className="text-caption text-muted-foreground">Sale Deed No: <strong className="text-foreground">{cur.saleDeedNo}</strong>{cur.atsNo ? ` · ATS No: ${cur.atsNo}` : ""} · Revenue + COGS recognised. Title transferred.</p>
                  ) : cur.atsNo ? (
                    <p className="text-caption text-muted-foreground">ATS No: <strong className="text-foreground">{cur.atsNo}</strong> · Revenue + COGS recognised. Title transferred.</p>
                  ) : (
                    <p className="text-caption text-muted-foreground">Revenue + COGS recognised. Title transferred.</p>
                  )}
                </div>
              </div>
            )}

            {/* ATS / expected registry info */}
            {!isCompleted && !isCancelled && (sale.expectedRegistryDate || sale.atsNo) && (
              <div className="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning-soft/30 p-3">
                <FileText className="h-4 w-4 shrink-0 text-warning" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-foreground">
                    ATS{sale.atsNo ? ` · ${sale.atsNo}` : ""}{sale.atsDate ? ` · ${formatDate(sale.atsDate)}` : ""}
                    {sale.expectedRegistryDate ? ` — registry expected by ${formatDate(sale.expectedRegistryDate)}` : ""}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {sale.allowRegistryBeforeFullPayment ? "Registry allowed before full payment. " : ""}
                    Booking recorded. Complete the sale when the sale deed is registered.
                  </p>
                  {sale.atsBuyerAcceptedAt && (
                    <p className="mt-1 text-caption font-medium text-success">
                      Buyer accepted on {formatDate(sale.atsBuyerAcceptedAt)}
                      {sale.atsSignerName ? ` by ${sale.atsSignerName}` : ""}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={issueAtsLink}
                  disabled={issuingAtsLink}
                  className="shrink-0 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                  title="Copy a link the buyer can open to review and accept the ATS"
                >
                  {issuingAtsLink ? "…" : sale.atsBuyerAcceptedAt ? "Re-issue link" : "Copy ATS link"}
                </button>
              </div>
            )}

            {/* Compliance documents */}
            {(sale.allotmentLetterNo || sale.bbaNo || sale.tdsAmount != null || sale.homeLoanBank) && (
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-label text-muted-foreground">Compliance Documents</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-caption">
                  {sale.allotmentLetterNo && (
                    <div><span className="text-muted-foreground">Allotment Letter:</span> <strong className="text-foreground">{sale.allotmentLetterNo}</strong>{sale.allotmentDate ? ` · ${formatDate(sale.allotmentDate)}` : ""}</div>
                  )}
                  {sale.bbaNo && (
                    <div><span className="text-muted-foreground">BBA:</span> <strong className="text-foreground">{sale.bbaNo}</strong>{sale.bbaDate ? ` · ${formatDate(sale.bbaDate)}` : ""}</div>
                  )}
                  {sale.tdsAmount != null && (
                    <div><span className="text-muted-foreground">TDS:</span> <strong className="text-foreground tnum">{formatCurrency(sale.tdsAmount)}</strong>{sale.tdsCertificateNo ? ` · ${sale.tdsCertificateNo}` : ""}</div>
                  )}
                  {sale.homeLoanBank && (
                    <div><span className="text-muted-foreground">Home Loan:</span> <strong className="text-foreground">{sale.homeLoanBank}</strong>{sale.homeLoanAmount ? ` · ${formatCurrency(sale.homeLoanAmount)}` : ""}</div>
                  )}
                  {sale.irn && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">e-Invoice IRN:</span>{" "}
                      <strong className="text-foreground font-mono text-[10px]">{sale.irn.slice(0, 32)}…</strong>
                      {sale.irnAckNo && <span className="text-muted-foreground"> · Ack {sale.irnAckNo}</span>}
                      {sale.irnGeneratedAt && <span className="text-muted-foreground"> · {formatDate(sale.irnGeneratedAt)}</span>}
                      {sale.irnStatus === "CANCELLED" && <span className="text-danger font-medium"> · CANCELLED</span>}
                    </div>
                  )}
                  {sale.irnStatus === "FAILED" && sale.irnError && (
                    <div className="col-span-2 text-danger"><span className="text-muted-foreground">IRN Error:</span> {sale.irnError}</div>
                  )}
                </div>
              </div>
            )}

            {/* Document uploads — ATS, BBA, Registry */}
            <div className="rounded-lg border p-3 space-y-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-muted-foreground" />
                <p className="text-label text-muted-foreground">Sale Documents</p>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {/* ATS */}
                <div className="space-y-1.5">
                  <p className="text-caption font-medium">Agreement to Sell (ATS)</p>
                  {sale.atsDocumentUrl ? (
                    <a href={sale.atsDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-caption text-primary hover:underline">
                      <ExternalLink className="h-3 w-3" /> {sale.atsDocumentName ?? "View ATS"}
                    </a>
                  ) : (
                    <p className="text-micro text-muted-foreground">Not uploaded</p>
                  )}
                  {canManage && (
                    <PhotoUploader
                      photos={[]}
                      onChange={(photos) => uploadDocument("ATS", photos)}
                      maxPhotos={1}
                      label="Upload ATS"
                      accept=".pdf,image/*"
                      className="mt-1"
                    />
                  )}
                </div>
                {/* BBA */}
                <div className="space-y-1.5">
                  <p className="text-caption font-medium">Builder-Buyer Agreement (BBA)</p>
                  {sale.bbaDocumentUrl ? (
                    <a href={sale.bbaDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-caption text-primary hover:underline">
                      <ExternalLink className="h-3 w-3" /> {sale.bbaDocumentName ?? "View BBA"}
                    </a>
                  ) : (
                    <p className="text-micro text-muted-foreground">Not uploaded</p>
                  )}
                  {canManage && (
                    <PhotoUploader
                      photos={[]}
                      onChange={(photos) => uploadDocument("BBA", photos)}
                      maxPhotos={1}
                      label="Upload BBA"
                      accept=".pdf,image/*"
                      className="mt-1"
                    />
                  )}
                </div>
                {/* Registry */}
                <div className="space-y-1.5">
                  <p className="text-caption font-medium">Registry Document</p>
                  {sale.registryDocumentUrl ? (
                    <a href={sale.registryDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-caption text-primary hover:underline">
                      <ExternalLink className="h-3 w-3" /> {sale.registryDocumentName ?? "View Registry"}
                    </a>
                  ) : (
                    <p className="text-micro text-warning">Required for completion</p>
                  )}
                  {canManage && (
                    <PhotoUploader
                      photos={[]}
                      onChange={(photos) => uploadDocument("REGISTRY", photos)}
                      maxPhotos={1}
                      label="Upload Registry"
                      accept=".pdf,image/*"
                      className="mt-1"
                    />
                  )}
                </div>
              </div>
              {docUploading && <p className="text-micro text-muted-foreground">Uploading…</p>}
            </div>

            {/* Additional attachments — generic polymorphic document store */}
            <div className="rounded-lg border p-3">
              <AttachmentList
                entityType="AssetSale"
                entityId={sale.id}
                maxAttachments={20}
                extraDocuments={[
                  { url: sale.atsDocumentUrl, label: sale.atsDocumentName ?? "ATS Document", category: "ATS" },
                  { url: sale.bbaDocumentUrl, label: sale.bbaDocumentName ?? "BBA Document", category: "BBA" },
                  { url: sale.registryDocumentUrl, label: sale.registryDocumentName ?? "Registry Document", category: "Registry" },
                  { url: sale.allotmentDocumentUrl, label: sale.allotmentDocumentName ?? "Allotment Letter", category: "Allotment" },
                  { url: sale.draftDocumentUrl, label: sale.draftDocumentName ?? "Draft / LOI", category: "Draft" },
                ]}
              />
            </div>

            {/* Deal terms */}
            {(sale.dealMaturityMonths || sale.paymentCycle) && (
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-label text-muted-foreground">Deal Terms</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-caption">
                  {sale.dealMaturityMonths && (
                    <div><span className="text-muted-foreground">Maturity:</span> <strong className="text-foreground">{sale.dealMaturityMonths} months</strong>{sale.dealMaturityDate ? ` · by ${formatDate(sale.dealMaturityDate)}` : ""}</div>
                  )}
                  {sale.paymentCycle && (
                    <div><span className="text-muted-foreground">Cycle:</span> <strong className="text-foreground">{sale.paymentCycle}</strong></div>
                  )}
                </div>
              </div>
            )}

            {/* Broker / deal source */}
            {sale.dealSource === "BROKER" && (sale.brokerName || sale.brokerAgency) && (
              <div className="rounded-lg border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-label text-muted-foreground">Broker Details</p>
                  {sale.commissionAmount != null && !sale.commissionPaid && canManage && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        try {
                          const res = await fetch(`/api/sales/${sale.id}/pay-commission`, { method: "POST" });
                          const data = await res.json();
                          if (!res.ok) throw new Error(data.error ?? "Failed to pay commission");
                          toast.success("Broker commission paid");
                          router.refresh();
                          onOpenChange(false);
                        } catch (err: unknown) {
                          toast.error(err instanceof Error ? err.message : "Failed to pay commission");
                        }
                      }}
                    >
                      <Banknote className="h-4 w-4" /> Pay Commission
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-caption">
                  <div><span className="text-muted-foreground">Name:</span> <strong className="text-foreground">{sale.brokerName ?? "—"}</strong></div>
                  {sale.brokerPhone && <div><span className="text-muted-foreground">Phone:</span> <strong className="text-foreground">{sale.brokerPhone}</strong></div>}
                  {sale.brokerAgency && <div><span className="text-muted-foreground">Agency:</span> <strong className="text-foreground">{sale.brokerAgency}</strong></div>}
                  {sale.commissionAmount != null && (
                    <div>
                      <span className="text-muted-foreground">Commission:</span> <strong className="text-foreground tnum">{formatCurrency(sale.commissionAmount)}</strong>
                      {sale.commissionIsPartOfDeal && <span className="ml-1 text-muted-foreground">(in deal)</span>}
                      <span className={`ml-2 ${sale.commissionPaid ? "text-success" : "text-warning"}`}>
                        {sale.commissionPaid ? "✓ Paid" : "⏳ Pending"}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Sale expenses */}
            {sale.expenses && sale.expenses.length > 0 && (
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-label text-muted-foreground">Expense Heads</p>
                <div className="rounded-lg border border-border/40">
                  <Table>
                    <THead>
                      <TR className="hover:bg-transparent">
                        <TH>Head</TH>
                        <TH>Borne By</TH>
                        <TH className="text-right">Amount</TH>
                        <TH>Included?</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {sale.expenses.map((e) => (
                        <TR key={e.id}>
                          <TD>{e.label ?? formatEnumLabel(e.head)}</TD>
                          <TD>{e.borneBy === "CLIENT" ? "Client" : e.borneBy === "SELLER" ? "Seller" : "N/A"}</TD>
                          <TD className="tnum text-right">{formatCurrency(e.amount)}</TD>
                          <TD className="text-caption">{e.isIncluded ? "Yes" : "Extra"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              </div>
            )}

            {/* Terms & conditions */}
            {sale.terms && sale.terms.length > 0 && (
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-label text-muted-foreground">Terms &amp; Conditions</p>
                <ol className="list-decimal space-y-1 pl-5 text-caption">
                  {sale.terms.map((t) => (
                    <li key={t.id}>
                      {t.description}
                      {t.extraAmount != null && !t.isIncluded && (
                        <span className="ml-2 text-muted-foreground">(Extra: {formatCurrency(t.extraAmount)})</span>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {/* Payment schedule */}
            {sale.paymentSchedule && sale.paymentSchedule.items.length > 0 && (
              <div className="rounded-lg border p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-label text-muted-foreground">Payment Schedule ({sale.paymentSchedule.type})</p>
                  {canManage && !isCancelled && (
                    <button
                      type="button"
                      onClick={() => setScheduleEditOpen(true)}
                      className="text-caption text-muted-foreground hover:text-brand transition-colors"
                    >
                      Edit
                    </button>
                  )}
                </div>

                {/* CLP Timeline — horizontal progress visualization showing
                    each installment as a segment with its status. This is the
                    "4QT-style" view: at a glance, see which slabs are paid,
                    which are due, and which are pending. */}
                <div className="flex items-stretch gap-0.5 rounded-lg bg-muted/30 p-1">
                  {sale.paymentSchedule.items.map((item, idx) => {
                    const segmentColor =
                      item.status === "PAID" ? "bg-success" :
                      item.status === "DUE" ? "bg-warning" :
                      item.status === "PARTIAL" ? "bg-brand" :
                      item.status === "WAIVED" ? "bg-muted-foreground/30" :
                      "bg-muted-foreground/15";
                    const statusLabel =
                      item.status === "PAID" ? "Paid" :
                      item.status === "DUE" ? "Due" :
                      item.status === "PARTIAL" ? "Partial" :
                      item.status === "WAIVED" ? "Waived" :
                      "Pending";
                    return (
                      <div
                        key={item.installmentNo}
                        className="group relative flex-1"
                        title={`${item.installmentNo}. ${item.description} — ${item.percentage}% · ${statusLabel}`}
                      >
                        <div className={`h-7 rounded-sm ${segmentColor} transition-all group-hover:h-8`} />
                        {idx < sale.paymentSchedule!.items.length - 1 && (
                          <div className="absolute right-0 top-0 h-full w-px bg-background/50" />
                        )}
                        {/* Tooltip on hover */}
                        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-foreground px-2 py-1 text-micro text-background group-hover:block">
                          {item.description} · {item.percentage}% · {statusLabel}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {/* Timeline legend */}
                <div className="flex items-center gap-3 text-micro text-muted-foreground">
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-success" /> Paid</span>
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-warning" /> Due</span>
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-brand" /> Partial</span>
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-muted-foreground/15" /> Pending</span>
                </div>
                {/* Next-due installment banner — surfaces the most actionable
                    schedule item so the sales manager doesn't have to scan the
                    full table to find what's due next. */}
                {(() => {
                  const nextDue = sale.paymentSchedule!.items
                    .filter((item) => item.status !== "PAID" && item.dueDate)
                    .sort((a, b) => new Date(a.dueDate!).getTime() - new Date(b.dueDate!).getTime())[0];
                  if (!nextDue) return null;
                  const dueDate = new Date(nextDue.dueDate!);
                  const isOverdue = now !== null && dueDate < now;
                  return (
                    <div className={`flex items-center gap-3 rounded-lg border p-2.5 ${isOverdue ? "border-danger/30 bg-danger-soft/20" : "border-info/30 bg-info-soft/20"}`}>
                      {isOverdue ? <AlertCircle className="h-4 w-4 shrink-0 text-danger" /> : <CalendarClock className="h-4 w-4 shrink-0 text-info" />}
                      <div className="min-w-0 flex-1">
                        <p className="text-body font-medium text-foreground">
                          {isOverdue ? "Overdue: " : "Next due: "}{nextDue.description}
                        </p>
                        <p className="text-caption text-muted-foreground">
                          {formatCurrency(nextDue.amount)} · due {formatDate(nextDue.dueDate!)}
                          {isOverdue && now && ` · ${Math.ceil((now.getTime() - dueDate.getTime()) / 86400000)} day(s) late`}
                          {isOverdue && (nextDue.accruedInterest ?? 0) > 0.01 && (
                            <span className="font-medium text-danger"> · +{formatCurrency(nextDue.accruedInterest!)} interest</span>
                          )}
                        </p>
                      </div>
                      {canManage && !isCancelled && (
                        <Button size="sm" variant="outline" onClick={() => setPayOpen(true)} disabled={acting}>
                          <Banknote className="h-4 w-4" /> Collect
                        </Button>
                      )}
                    </div>
                  );
                })()}
                <div className="rounded-lg border border-border/40">
                  <Table>
                    <THead>
                      <TR className="hover:bg-transparent">
                        <TH>#</TH>
                        <TH>Description</TH>
                        <TH className="text-right">%</TH>
                        <TH className="text-right">Amount</TH>
                        <TH>Due Date</TH>
                        <TH>Status</TH>
                        {canManage && <TH className="text-right">Action</TH>}
                      </TR>
                    </THead>
                    <TBody>
                      {sale.paymentSchedule.items.map((item) => (
                        <TR key={item.installmentNo}>
                          <TD className="tnum">{item.installmentNo}</TD>
                          <TD>{item.description}</TD>
                          <TD className="tnum text-right">{item.percentage}%</TD>
                          <TD className="tnum text-right">{formatCurrency(item.amount)}</TD>
                          <TD className="text-caption">{item.dueDate ? formatDate(item.dueDate) : "—"}</TD>
                          <TD><StatusPill status={item.status} /></TD>
                          {canManage && (
                            <TD className="text-right">
                              <div className="flex items-center justify-end gap-1">
                                {item.status !== "PAID" && !isCancelled ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 text-[11px]"
                                    disabled={acting}
                                    onClick={() => setCollectItem(item)}
                                  >
                                    <Banknote className="h-3 w-3" /> Collect
                                  </Button>
                                ) : (
                                  <span className="text-caption text-muted-foreground">—</span>
                                )}
                                {(item.status === "DUE" || item.status === "PARTIAL") && item.dueDate && now && new Date(item.dueDate) < now && !isCancelled && (
                                  <button
                                    type="button"
                                    title="Send demand notice (WhatsApp, with late interest)"
                                    className="inline-flex items-center gap-1 text-micro text-danger hover:text-foreground disabled:opacity-40"
                                    disabled={demanding === item.id}
                                    onClick={() => sendDemand(item.id)}
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                  </button>
                                )}
                                {(item.status === "DUE" || item.status === "PARTIAL") && !isCancelled && (
                                <a
                                  href={`/print/demand-notice/${item.id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-micro text-muted-foreground hover:text-foreground"
                                  title="Print demand notice"
                                >
                                  <Printer className="h-3 w-3" />
                                </a>
                                )}
                                {(item.status === "DUE" || item.status === "PARTIAL" || item.status === "PENDING") && !isCancelled && (
                                  <button
                                    type="button"
                                    title="Waive this installment (write-off — needs a reason)"
                                    className="inline-flex items-center gap-1 text-micro text-muted-foreground hover:text-danger disabled:opacity-40"
                                    disabled={waiving === item.id}
                                    onClick={async () => {
                                      const reason = window.prompt(`Waive ${item.description}? This writes off ${formatCurrency(item.amount)}${item.status === "PARTIAL" ? " (paid part stays — server rejects partials)" : ""} and can never be un-waived. Reason:`);
                                      if (reason === null) return;
                                      setWaiving(item.id);
                                      try {
                                        const res = await fetch(`/api/payment-schedules/items/${item.id}/waive`, {
                                          method: "POST",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ reason: reason || undefined }),
                                        });
                                        const data = await res.json().catch(() => ({}));
                                        if (!res.ok) toast.error(data.error ?? "Waive failed");
                                        else {
                                          toast.success(`Installment waived — ${formatCurrency(Number(data.waivedAmount))} written off`);
                                          router.refresh();
                                        }
                                      } catch { toast.error("Waive failed"); }
                                      finally { setWaiving(null); }
                                    }}
                                  >
                                    <Slash className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </TD>
                          )}
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              </div>
            )}

            {/* Payment progress + next step */}
            {!isCancelled && cur.balanceDue > 0 && !isPending && (
              <div className="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning-soft/30 p-3">
                <Banknote className="h-4 w-4 shrink-0 text-warning" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-foreground">
                    {formatCurrency(cur.totalPaid)} paid · {formatCurrency(cur.balanceDue)} remaining
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {cur.paymentCount} payment{cur.paymentCount !== 1 ? "s" : ""} recorded so far
                  </p>
                </div>
                {canManage && hasDeposit && (
                  <Button size="sm" onClick={() => setCompleteOpen(true)} disabled={acting}>
                    <CheckCircle2 className="h-4 w-4" /> Complete Sale
                  </Button>
                )}
                {canManage && isCompleted && (
                  <Button size="sm" onClick={() => setPayOpen(true)} disabled={acting}>
                    <Banknote className="h-4 w-4" /> Record Next Payment
                  </Button>
                )}
              </div>
            )}

            {/* Pending sale prompt */}
            {isPending && !isCancelled && (
              <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-muted/30 p-3">
                <HandCoins className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-foreground">Sale pending — no deposit yet</p>
                  <p className="text-caption text-muted-foreground">Record a deposit to reserve the asset, or cancel to release it.</p>
                </div>
                {canManage && (
                  <Button size="sm" onClick={() => setDepositOpen(true)} disabled={acting}>
                    <HandCoins className="h-4 w-4" /> Record Deposit
                  </Button>
                )}
              </div>
            )}

            {/* Asset + customer info */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border/60 p-3 text-body">
                <p className="mb-1 text-caption font-medium text-muted-foreground">Asset</p>
                <p className="font-medium">
                  {sale.builtUnitId ? (
                    <Link href={`/units?unit=${sale.builtUnitId}`} onClick={() => onOpenChange(false)} className="text-foreground hover:text-brand hover:underline inline-flex items-center gap-1">
                      {assetLabel}
                      <ExternalLink className="size-3 text-muted-foreground" />
                    </Link>
                  ) : sale.landParcelId ? (
                    <Link href={`/land`} onClick={() => onOpenChange(false)} className="text-foreground hover:text-brand hover:underline inline-flex items-center gap-1">
                      {assetLabel}
                      <ExternalLink className="size-3 text-muted-foreground" />
                    </Link>
                  ) : (
                    assetLabel
                  )}
                </p>
                {sale.assetArea != null && (
                  <p className="tnum text-muted-foreground">{formatNumber(sale.assetArea)} {sale.assetAreaUnit ?? ""}</p>
                )}
                <p className="text-muted-foreground">{sale.projectName}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3 text-body">
                <p className="mb-1 text-caption font-medium text-muted-foreground">Customer</p>
                <p className="font-medium">
                  <Link href={`/sales?tab=customers`} onClick={() => onOpenChange(false)} className="text-foreground hover:text-brand hover:underline inline-flex items-center gap-1">
                    {sale.customerName}
                    <ExternalLink className="size-3 text-muted-foreground" />
                  </Link>
                </p>
                {sale.customerPhone && <p className="text-muted-foreground">{sale.customerPhone}</p>}
                {sale.paymentMode && <p className="text-muted-foreground">Mode: {sale.paymentMode.replace("_", " ")}</p>}
                {sale.customerPhone && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2 h-7 px-2 text-caption"
                    onClick={() => {
                      const url = `${window.location.origin}/portal/login`;
                      navigator.clipboard?.writeText(url);
                      toast.success(`Portal link copied — share with ${sale.customerName}`);
                    }}
                    title="Copy customer portal login link"
                  >
                    <ExternalLink className="h-3 w-3" /> Copy Portal Link
                  </Button>
                )}
              </div>
            </div>

            {/* Payment history */}
            <div className="space-y-2">
              <p className="text-body font-medium">Payment History</p>
              {payments.length > 0 ? (
                <div className="rounded-lg border border-border/60">
                  <Table>
                    <THead>
                      <TR className="hover:bg-transparent">
                        <TH>Date</TH>
                        <TH className="text-right">Amount</TH>
                        <TH>Mode</TH>
                        <TH>Reference</TH>
                        <TH>Status</TH>
                        <TH><span className="sr-only">Actions</span></TH>
                      </TR>
                    </THead>
                    <TBody>
                      {payments.map((p) => (
                        <TR key={p.id}>
                          <TD>{formatDate(p.paymentDate)}</TD>
                          <TD className="tnum text-right font-medium">{formatCurrency(p.amount)}</TD>
                          <TD>{p.mode.replace("_", " ")}</TD>
                          <TD className="text-muted-foreground">
                            {p.mode === "CHEQUE" && p.chequeNo ? (
                              <div className="space-y-0.5">
                                <div className="font-mono text-xs">{p.chequeNo}</div>
                                {p.chequeBank && <div className="text-micro">{p.chequeBank}</div>}
                                {p.chequePhotoUrl && (
                                  <a href={p.chequePhotoUrl} target="_blank" rel="noopener noreferrer" className="text-micro text-blue-600 hover:underline">View Photo</a>
                                )}
                              </div>
                            ) : (
                              p.reference ?? "—"
                            )}
                          </TD>
                          <TD>
                            <StatusPill status={p.status} />
                            {p.chequeStatus === "PENDING" && (
                              <span className="ml-1 inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-micro font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                                Cheque Pending
                              </span>
                            )}
                            {p.chequeStatus === "CLEARED" && (
                              <span className="ml-1 inline-flex items-center rounded bg-green-100 px-1.5 py-0.5 text-micro font-medium text-green-700 dark:bg-green-950 dark:text-green-300">
                                Cheque Cleared
                              </span>
                            )}
                            {p.chequeStatus === "BOUNCED" && (
                              <span className="ml-1 inline-flex items-center rounded bg-red-100 px-1.5 py-0.5 text-micro font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                                Cheque Bounced
                              </span>
                            )}
                          </TD>
                          <TD>
                            <div className="flex items-center gap-2">
                              <a
                                href={`/print/payment-receipt/${p.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-micro text-muted-foreground hover:text-foreground"
                                title="Print receipt"
                              >
                                <Printer className="h-3 w-3" />
                              </a>
                              <button
                                onClick={() => sendWhatsAppConfirmation(p.id)}
                                className="inline-flex items-center gap-1 text-micro text-muted-foreground hover:text-success"
                                title="Send WhatsApp confirmation"
                              >
                                <MessageCircle className="h-3 w-3" />
                              </button>
                              {p.chequeStatus === "PENDING" && (
                                <>
                                  <button
                                    onClick={() => { if (window.confirm(`Mark this cheque as cleared? Confirm the funds have settled — this cannot be undone.`)) handleChequeAction(p.id, "clear"); }}
                                    disabled={chequeActionLoading}
                                    className="inline-flex items-center gap-1 text-micro font-medium text-green-600 hover:text-green-700 disabled:opacity-50"
                                    title="Mark cheque as cleared"
                                  >
                                    <CheckCircle2 className="h-3 w-3" /> Clear
                                  </button>
                                  <button
                                    onClick={() => { if (window.confirm(`Mark this cheque as bounced? The payment is reversed in the ledger and the balance reopens.`)) handleChequeAction(p.id, "bounce"); }}
                                    disabled={chequeActionLoading}
                                    className="inline-flex items-center gap-1 text-micro font-medium text-red-600 hover:text-red-700 disabled:opacity-50"
                                    title="Mark cheque as bounced"
                                  >
                                    <XCircle className="h-3 w-3" /> Bounce
                                  </button>
                                </>
                              )}
                            </div>
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed p-3 text-body text-muted-foreground">
                  No payments recorded yet.
                </p>
              )}
            </div>

            {/* Notes */}
            {sale.notes && (
              <div className="rounded-lg bg-muted/50 p-3 text-body">
                <span className="font-medium">Notes: </span>{sale.notes}
              </div>
            )}

            {/* Draft / LOI info */}
            {(sale.draftNotes || sale.draftDate || sale.draftDocumentUrl) && (
              <div className="rounded-lg border border-border/60 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-label text-muted-foreground">Draft / LOI {sale.draftDate ? `· ${formatDate(sale.draftDate)}` : ""}</p>
                  <a
                    href={`/print/sale-draft/${sale.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                  >
                    <Printer className="h-3 w-3" /> Print
                  </a>
                </div>
                {sale.draftNotes && (
                  <p className="text-body whitespace-pre-wrap text-foreground">{sale.draftNotes}</p>
                )}
                {sale.draftDocumentUrl && (
                  <a href={sale.draftDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-caption text-primary hover:underline">
                    <ExternalLink className="h-3 w-3" /> {sale.draftDocumentName ?? "View draft document"}
                  </a>
                )}
              </div>
            )}
          </div>
        )}
      </Dialog>

      <PaymentDialog open={payOpen} onOpenChange={setPayOpen} sale={sale} onSuccess={refreshDetail} />
      <DepositDialog open={depositOpen} onOpenChange={setDepositOpen} sale={cur} onSuccess={refreshDetail} />
      <CompleteSaleDialog open={completeOpen} onOpenChange={setCompleteOpen} sale={sale} onSuccess={refreshDetail} />
      <EditScheduleDialog open={scheduleEditOpen} onOpenChange={setScheduleEditOpen} sale={sale} onSuccess={refreshDetail} />
      <EditSaleDialog open={saleEditOpen} onOpenChange={setSaleEditOpen} sale={sale} onSuccess={refreshDetail} />

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel this sale?"
        description={
          sale.depositAmount
            ? "Cancelling will refund the customer deposit and release the asset back to available. This cannot be undone."
            : "Cancelling will release the asset back to available. This cannot be undone."
        }
        confirmLabel="Cancel Sale"
        onConfirm={cancelSale}
      />

      <ConfirmDialog
        open={refundOpen}
        onOpenChange={setRefundOpen}
        title="Refund this completed sale?"
        description="Refunds every payment received, reverses the revenue/GST/COGS journal entries, and releases the asset back to available — as if the sale never happened. Use when a registered deed is cancelled. This cannot be undone."
        confirmLabel="Refund Sale"
        onConfirm={refundSale}
      />

      {collectItem && (
        <CollectInstallmentDialog
          item={collectItem}
          onClose={() => setCollectItem(null)}
          onSuccess={refreshDetail}
        />
      )}
    </>
  );
}

/* ════════════════════════════════════════════════════════════
 * Collect Installment — records a payment against a specific
 * PaymentScheduleItem via POST /api/payment-schedules/items/[id]/pay
 * ════════════════════════════════════════════════════════════ */
function CollectInstallmentDialog({
  item,
  onClose,
  onSuccess,
}: {
  item: { id: string; installmentNo: number; description: string; amount: number; paidAmount: number; accruedInterest?: number };
  onClose: () => void;
  onSuccess: () => void;
}) {
  const balanceDue = item.amount - item.paidAmount;
  const accrued = item.accruedInterest ?? 0;
  const [amount, setAmount] = useState(String(balanceDue));
  const [interest, setInterest] = useState(String(accrued > 0 ? accrued : "0"));
  const [paymentMode, setPaymentMode] = useState("BANK_TRANSFER");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(`/api/payment-schedules/items/${item.id}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(amount),
          interestAmount: Number(interest) || 0,
          paymentMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to record payment");
      toast.success("Installment payment recorded");
      onSuccess();
      onClose();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={`Collect Installment #${item.installmentNo}`}
      description={`${item.description} — ${formatCurrency(item.amount)}${item.paidAmount > 0 ? ` (${formatCurrency(item.paidAmount)} already paid)` : ""}`}
      className="max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-label text-muted-foreground">Amount (₹)</label>
          <Input aria-label="Amount"
            type="number"
            min={0}
            max={balanceDue}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
          <p className="text-caption text-muted-foreground">Balance due: {formatCurrency(balanceDue)}</p>
        </div>
        {accrued > 0 && (
          <div className="space-y-1.5">
            <label className="text-label text-muted-foreground">Late interest (₹) — SBI MCLR + 2% accrued</label>
            <Input aria-label="Interest"
              type="number"
              min={0}
              max={accrued}
              step="0.01"
              value={interest}
              onChange={(e) => setInterest(e.target.value)}
            />
            <p className="text-caption text-muted-foreground">
              Accrued {formatCurrency(accrued)} — collecting {formatCurrency(Number(amount) + (Number(interest) || 0))} total
            </p>
          </div>
        )}
        <div className="space-y-1.5">
          <label className="text-label text-muted-foreground">Payment Mode</label>
          <Select aria-label="Payment Mode" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
            <option value="CASH">Cash</option>
            <option value="BANK_TRANSFER">Bank Transfer</option>
            <option value="CHEQUE">Cheque</option>
            <option value="UPI">UPI</option>
            <option value="OTHER">Other</option>
          </Select>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? "Recording…" : "Record Payment"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}