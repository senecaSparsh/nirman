"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Phone, Printer, XCircle, Banknote,
  Loader2, IndianRupee,
  CheckCircle2, ExternalLink, MessageCircle, Pencil, Check,
  HandCoins, CalendarClock,
} from "lucide-react";
import { formatCurrency, formatCurrencyCompact, formatDate, formatNumber, formatPaymentMode } from "@/lib/utils";
import { toast } from "sonner";
import { haptic } from "@/lib/haptic";
import { MobileChequeFields, EMPTY_MOBILE_CHEQUE, type MobileChequeState } from "../MobileChequeFields";
import { MobileDocUploader } from "../../MobileDocUploader";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { ActionBar, MobileEmptyState } from "@/components/mobile/v2/primitives";
import { MobileDialog } from "@/components/mobile/v2/dialog";
import { EnumSelect } from "@/components/mobile/v2/form-primitives";
import { DetailKeyValueCard } from "@/components/mobile/v2/detail-primitives";
import { DocumentViewer, useDocumentViewer } from "@/components/document-viewer/document-viewer";
import { requiresSaleAgreement } from "@nirman/services/sale-policy";

type AssetType = "LAND" | "BUILT_UNIT" | "PROJECT";
type SaleStatus = "PENDING" | "ACTIVE" | "PARTIALLY_RETURNED" | "RETURNED" | "CANCELLED";
type PaymentStatus = "PENDING" | "PARTIAL" | "PAID";

type AssetInfo =
  | { type: "LAND"; id: string; label: string; area: number; areaUnit: string }
  | { type: "BUILT_UNIT"; id: string; label: string; unitType: string; area: number; areaUnit: string };

type PaymentItem = {
  id: string;
  amount: number;
  paymentDate: string;
  mode: string;
  reference: string | null;
  status: string;
  chequeStatus: string | null;
  chequeNo: string | null;
  chequeBank: string | null;
  chequeDate: string | null;
  chequePhotoUrl: string | null;
};

const PAYMENT_MODES = ["CASH", "BANK_TRANSFER", "CHEQUE", "UPI", "OTHER"] as const;

const STAGE_META: Record<string, { color: string; label: string }> = {
  PENDING: { color: "var(--color-signal-dark)", label: "Pending" },
  DEPOSIT_RECEIVED: { color: "var(--color-signal-dark)", label: "Deposit" },
  COMPLETED: { color: "var(--color-go)", label: "Completed" },
  CANCELLED: { color: "var(--color-stop)", label: "Cancelled" },
};

/**
 * Asset sale (real estate) detail — sale header + asset info + financial
 * summary + payment history + cancel/print actions. Mirrors the
 * material-sale detail layout but for built-unit / land sales.
 */
export function MobileSaleDetailClient({
  saleId,
  saleNumber,
  assetType: _assetType,
  status,
  saleStage,
  paymentStatus,
  saleDate,
  salePrice,
  gstRate,
  gstAmount,
  costBasis,
  profit,
  depositAmount,
  depositDate,
  finalSaleDate,
  paymentMode,
  notes,
  totalPaid,
  // Sale deed / ATS
  saleDeedNo,
  atsNo,
  atsDate,
  atsBuyerAcceptedAt,
  atsSignerName,
  expectedRegistryDate,
  // Compliance documents
  allotmentLetterNo,
  allotmentDate,
  bbaNo,
  bbaDate,
  tdsAmount,
  tdsCertificateNo,
  irnStatus,
  irn,
  irnError,
  // Home loan
  homeLoanBank,
  homeLoanAmount,
  customer,
  project,
  asset,
  payments,
  canManage,
  notFound,
  dealSource,
  brokerName,
  brokerPhone,
  brokerAgency,
  commissionAmount,
  commissionStatus,
  dealMaturityMonths,
  paymentCycle,
  expenses,
  terms,
  paymentSchedule,
  // Document URLs
  atsDocumentUrl,
  atsDocumentName,
  bbaDocumentUrl,
  bbaDocumentName,
  registryDocumentUrl,
  registryDocumentName,
  allotmentDocumentUrl,
  allotmentDocumentName,
  // Draft / LOI
  draftDocumentUrl,
  draftDocumentName,
  draftNotes,
  draftDate,
}: {
  saleId: string;
  saleNumber: string;
  assetType: AssetType;
  status: SaleStatus;
  saleStage: string;
  paymentStatus: PaymentStatus;
  saleDate: string;
  salePrice: number;
  gstRate: number;
  gstAmount: number;
  costBasis: number;
  profit: number;
  depositAmount: number | null;
  depositDate: string | null;
  finalSaleDate: string | null;
  paymentMode: string | null;
  notes: string | null;
  totalPaid: number;
  saleDeedNo: string | null;
  atsNo?: string | null;
  atsDate?: string | null;
  atsBuyerAcceptedAt?: string | null;
  atsSignerName?: string | null;
  expectedRegistryDate: string | null;
  allotmentLetterNo: string | null;
  allotmentDate: string | null;
  bbaNo: string | null;
  bbaDate: string | null;
  tdsAmount: number | null;
  tdsCertificateNo: string | null;
  irnStatus: string | null;
  irn: string | null;
  irnError: string | null;
  homeLoanBank: string | null;
  homeLoanAmount: number | null;
  customer: { id: string; name: string; phone: string | null } | null;
  project: { id: string; name: string } | null;
  asset: AssetInfo | null;
  payments: PaymentItem[];
  canManage: boolean;
  notFound?: boolean;
  // New sales-module fields
  dealSource: string | null;
  brokerName: string | null;
  brokerPhone: string | null;
  brokerAgency: string | null;
  commissionAmount: number | null;
  commissionStatus: string | null;
  dealMaturityMonths: number | null;
  paymentCycle: string | null;
  expenses: { id: string; head: string; amount: number; borneBy: string; isIncluded: boolean }[];
  terms: { id: string; description: string; extraAmount: number | null; isIncluded: boolean }[];
  paymentSchedule: {
    type: string;
    items: {
      id: string;
      installmentNo: number;
      description: string;
      percentage: number;
      amount: number;
      totalAmount?: number;
      dueDate: string | null;
      paidAmount: number;
      accruedInterest?: number;
      status: string;
    }[];
  } | null;
  // Document URLs
  atsDocumentUrl?: string | null;
  atsDocumentName?: string | null;
  bbaDocumentUrl?: string | null;
  bbaDocumentName?: string | null;
  registryDocumentUrl?: string | null;
  registryDocumentName?: string | null;
  allotmentDocumentUrl?: string | null;
  allotmentDocumentName?: string | null;
  // Draft / LOI
  draftDocumentUrl?: string | null;
  draftDocumentName?: string | null;
  draftNotes?: string | null;
  draftDate?: string | null;
}) {
  const router = useRouter();
  const docViewer = useDocumentViewer();
  const agreementRequired = requiresSaleAgreement(_assetType, project?.id);
  const [showPayment, setShowPayment] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [voidPaymentId, setVoidPaymentId] = useState<string | null>(null);
  const [demandingItemId, setDemandingItemId] = useState<string | null>(null);
  const [payItem, setPayItem] = useState<{ id: string; installmentNo: number; description: string; totalAmount: number; paidAmount: number; accruedInterest: number } | null>(null);
  const [payInterest, setPayInterest] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const [showComplete, setShowComplete] = useState(false);
  const [showDeposit, setShowDeposit] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showCommission, setShowCommission] = useState(false);
  const [payingCommission, setPayingCommission] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [irnBusy, setIrnBusy] = useState(false);

  async function generateIrn() {
    setIrnBusy(true);
    try {
      const res = await fetch(`/api/e-invoice/asset-sale/${saleId}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "IRN generation failed");
      toast.success(`IRN generated: ${String(data.irn ?? "").slice(0, 16)}…`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "IRN generation failed");
    } finally {
      setIrnBusy(false);
    }
  }

  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState<(typeof PAYMENT_MODES)[number]>("CASH");
  const [payRef, setPayRef] = useState("");
  const [payCheque, setPayCheque] = useState<MobileChequeState>(EMPTY_MOBILE_CHEQUE);

  // Deposit form state
  const [depAmount, setDepAmount] = useState("");
  const [depMode, setDepMode] = useState<(typeof PAYMENT_MODES)[number]>("BANK_TRANSFER");
  const [depRef, setDepRef] = useState("");
  const [depCheque, setDepCheque] = useState<MobileChequeState>(EMPTY_MOBILE_CHEQUE);

  // Document upload state (for complete sale modal)
  const [compRegistryDocUrl, setCompRegistryDocUrl] = useState("");
  const [compRegistryDocName, setCompRegistryDocName] = useState("");
  const [compAtsDocUrl, setCompAtsDocUrl] = useState("");
  const [compAtsDocName, setCompAtsDocName] = useState("");
  const [compBbaDocUrl, setCompBbaDocUrl] = useState("");
  const [compBbaDocName, setCompBbaDocName] = useState("");

  // Document upload state (standalone upload from detail page)
  const [docUploading, setDocUploading] = useState(false);

  // Complete sale form state
  const [compSaleDeedNo, setCompSaleDeedNo] = useState("");
  const [compPayMode, setCompPayMode] = useState<(typeof PAYMENT_MODES)[number]>("BANK_TRANSFER");
  const [compRef, setCompRef] = useState("");
  const [compAllotmentNo, setCompAllotmentNo] = useState("");
  const [compAllotmentDate, setCompAllotmentDate] = useState("");
  const [compBbaNo, setCompBbaNo] = useState("");
  const [compBbaDate, setCompBbaDate] = useState("");
  const [compTdsAmount, setCompTdsAmount] = useState("");
  const [compTdsCertNo, setCompTdsCertNo] = useState("");
  // Home loan fields
  const [compLoanBank, setCompLoanBank] = useState("");
  const [compLoanAmount, setCompLoanAmount] = useState("");
  const [compLoanSanctionNo, setCompLoanSanctionNo] = useState("");
  const [compLoanSanctionDate, setCompLoanSanctionDate] = useState("");
  // Cheque fields for final payment (when paymentMode is CHEQUE)
  const [compChequeNo, setCompChequeNo] = useState("");
  const [compChequeDate, setCompChequeDate] = useState("");
  const [compChequeBank, setCompChequeBank] = useState("");
  const [compFinalAmount, setCompFinalAmount] = useState("");

  if (notFound) {
    return (
      <MobileEmptyState
        icon={IndianRupee}
        title="Sale not found"
      />
    );
  }

  const isCancelled = status === "CANCELLED" || saleStage === "CANCELLED";
  const isCompleted = saleStage === "COMPLETED" && !isCancelled;
  const isPaid = paymentStatus === "PAID" && !isCancelled;
  const _isPending = paymentStatus === "PENDING" && !isCancelled;
  const _isPartial = paymentStatus === "PARTIAL" && !isCancelled;

  const accentColor = isCancelled
    ? "var(--color-stop)"
    : isPaid || isCompleted
      ? "var(--color-go)"
      : "var(--color-signal)";

  const stageMeta = STAGE_META[saleStage] ?? { color: "var(--color-signal-dark)", label: "Pending" };
  const totalAmount = salePrice + gstAmount;
  const balanceDue = Math.max(0, totalAmount - totalPaid);

  async function handleCancel() {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to cancel sale");
      }
      toast.success(`Sale ${saleNumber} cancelled`);
      setShowCancel(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel sale");
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePayment(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(payAmount);
    if (!amount || amount <= 0) {
      toast.error("Enter a valid amount");
      return;
    }
    if (payMode === "CHEQUE" && !payCheque.chequeNo.trim()) {
      toast.error("Cheque number is required");
      return;
    }
    setSubmitting(true);
    try {
      // Per-installment collect goes through the schedule-item endpoint so the
      // late-interest leg posts (4450) and the item flips PAID atomically.
      // A plain sale payment still works — it syncs items FIFO but books no
      // interest income.
      const res = payItem
        ? await fetch(`/api/payment-schedules/items/${payItem.id}/pay`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              amount,
              interestAmount: Number(payInterest) || 0,
              paymentMode: payMode,
              ...(payMode === "CHEQUE" ? {
                chequeNo: payCheque.chequeNo.trim() || undefined,
                chequeDate: payCheque.chequeDate || undefined,
                chequeBank: payCheque.chequeBank.trim() || undefined,
              } : {}),
            }),
          })
        : await fetch(`/api/sales/${saleId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          saleStage !== "COMPLETED"
          ? {
            // pre-completion receipt → deposit liability, not revenue
            action: "deposit",
            depositAmount: amount,
            paymentMode: payMode,
            reference: payRef || undefined,
            ...(payMode === "CHEQUE" ? {
              chequeNo: payCheque.chequeNo.trim() || undefined,
              chequeDate: payCheque.chequeDate || undefined,
              chequeBank: payCheque.chequeBank.trim() || undefined,
              chequePhotoUrl: payCheque.chequePhotoUrl || undefined,
            } : {}),
          }
          : {
          action: "payment",
          amount,
          mode: payMode,
          reference: payRef || undefined,
          interestAmount: Number(payInterest) || 0,
          ...(payMode === "CHEQUE" ? {
            chequeNo: payCheque.chequeNo.trim() || undefined,
            chequeDate: payCheque.chequeDate || undefined,
            chequeBank: payCheque.chequeBank.trim() || undefined,
            chequePhotoUrl: payCheque.chequePhotoUrl || undefined,
          } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to record payment");
      }
      const data = await res.json().catch(() => ({}));
      const paymentId = data.paymentId as string | undefined;
      toast.success(payMode === "CHEQUE" ? "Cheque payment recorded (pending clearance)" : "Payment recorded", {
        action: paymentId ? {
          label: "Print Receipt",
          onClick: () => docViewer.openDoc(`/m/print/payment-receipt/${paymentId}`, "Payment Receipt"),
        } : undefined,
      });
      setShowPayment(false);
      setPayItem(null);
      setPayAmount("");
      setPayInterest("");
      setPayRef("");
      setPayCheque(EMPTY_MOBILE_CHEQUE);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to record payment");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleComplete(e: React.FormEvent) {
    e.preventDefault();
    // Registry document is required to complete
    const hasRegistryDoc = !!(registryDocumentUrl || compRegistryDocUrl);
    if (!hasRegistryDoc) {
      toast.error("Registry document upload is required to complete the sale");
      return;
    }
    const hasAgreementDoc = !!(atsDocumentUrl || compAtsDocUrl || bbaDocumentUrl || compBbaDocUrl);
    if (agreementRequired && !hasAgreementDoc) {
      toast.error("Upload at least one of ATS or BBA document to complete the sale");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          paymentMode: compPayMode,
          finalPaymentAmount: compFinalAmount ? Number(compFinalAmount) : undefined,
          reference: compRef || undefined,
          saleDeedNo: compSaleDeedNo || undefined,
          allotmentLetterNo: compAllotmentNo || undefined,
          allotmentDate: compAllotmentDate || undefined,
          bbaNo: compBbaNo || undefined,
          bbaDate: compBbaDate || undefined,
          tdsAmount: compTdsAmount ? Number(compTdsAmount) : undefined,
          tdsCertificateNo: compTdsCertNo || undefined,
          homeLoanBank: compLoanBank || undefined,
          homeLoanAmount: compLoanAmount ? Number(compLoanAmount) : undefined,
          homeLoanSanctionNo: compLoanSanctionNo || undefined,
          homeLoanSanctionDate: compLoanSanctionDate || undefined,
          // Cheque details (when final payment is by cheque)
          chequeNo: compPayMode === "CHEQUE" ? compChequeNo.trim() || undefined : undefined,
          chequeDate: compPayMode === "CHEQUE" ? compChequeDate || undefined : undefined,
          chequeBank: compPayMode === "CHEQUE" ? compChequeBank.trim() || undefined : undefined,
          // Document URLs
          registryDocumentUrl: compRegistryDocUrl || undefined,
          registryDocumentName: compRegistryDocName || undefined,
          atsDocumentUrl: compAtsDocUrl || undefined,
          atsDocumentName: compAtsDocName || undefined,
          bbaDocumentUrl: compBbaDocUrl || undefined,
          bbaDocumentName: compBbaDocName || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to complete sale");
      }
      toast.success(`Sale ${saleNumber} completed`);
      setShowComplete(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to complete sale");
    } finally {
      setSubmitting(false);
    }
  }

  async function uploadSaleDocument(documentType: "ATS" | "BBA" | "REGISTRY" | "ALLOTMENT", url: string, fileName?: string) {
    setDocUploading(true);
    try {
      const res = await fetch(`/api/sales/${saleId}/document`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentType, documentUrl: url, documentName: fileName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      toast.success(`${documentType} document uploaded`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setDocUploading(false);
    }
  }

  async function handleChequeAction(paymentId: string, action: "clear" | "bounce") {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/sales/payments/${paymentId}/cheque`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Failed to ${action} cheque`);
      }
      toast.success(action === "clear" ? "Cheque cleared" : "Cheque bounced");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to ${action} cheque`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVoidPayment() {
    if (!voidPaymentId) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/sales/payments/${voidPaymentId}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: voidReason || undefined }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to void payment");
      }
      toast.success("Payment voided — books reversed");
      setVoidPaymentId(null);
      setVoidReason("");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to void payment");
    } finally {
      setSubmitting(false);
    }
  }

  async function sendWhatsAppConfirmation(paymentId: string) {
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resendConfirmation", paymentId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send confirmation");
      toast.success("WhatsApp confirmation sent", {
        description: "Payment receipt sent to customer's WhatsApp.",
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send confirmation");
    }
  }

  async function handlePayCommission() {
    setPayingCommission(true);
    try {
      const res = await fetch(`/api/sales/${saleId}/pay-commission`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to pay commission");
      haptic(10);
      toast.success("Broker commission paid");
      setShowCommission(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to pay commission");
    } finally {
      setPayingCommission(false);
    }
  }

  async function handleDeposit(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(depAmount);
    if (!amount || amount <= 0) {
      toast.error("Enter a valid deposit amount");
      return;
    }
    if (depMode === "CHEQUE" && !depCheque.chequeNo.trim()) {
      toast.error("Cheque number is required");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "deposit",
          depositAmount: amount,
          paymentMode: depMode,
          reference: depRef || undefined,
          ...(depMode === "CHEQUE" ? {
            chequeNo: depCheque.chequeNo.trim() || undefined,
            chequeDate: depCheque.chequeDate || undefined,
            chequeBank: depCheque.chequeBank.trim() || undefined,
            chequePhotoUrl: depCheque.chequePhotoUrl || undefined,
          } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to record deposit");
      }
      toast.success(depMode === "CHEQUE" ? "Deposit recorded (cheque pending)" : "Deposit recorded");
      setShowDeposit(false);
      setDepAmount("");
      setDepRef("");
      setDepCheque(EMPTY_MOBILE_CHEQUE);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to record deposit");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pb-20">
      {/* ── Header — shell shows the sale number; keep just the stage ── */}
      <div className="flex items-center gap-2 mb-2">
        <div className="flex-1 min-w-0" />
        <span
          className="text-m-caption font-bold uppercase tracking-wide px-2 py-0.5 rounded-full shrink-0"
          style={{
            color: isCancelled ? "var(--color-danger)" : accentColor,
            backgroundColor: `color-mix(in srgb, ${accentColor} 12%, transparent)`,
          }}
        >
          {stageMeta.label}
        </span>
      </div>

      {/* ── Total banner ── */}
      <div
        className="rounded-[0.5rem] border px-3 py-2 mb-2"
        style={{
          borderColor: isCancelled
            ? "color-mix(in srgb, var(--color-stop) 30%, var(--color-line))"
            : "color-mix(in srgb, var(--color-go) 30%, var(--color-line))",
          backgroundColor: isCancelled
            ? "color-mix(in srgb, var(--color-stop) 6%, var(--color-paper))"
            : "color-mix(in srgb, var(--color-go) 6%, var(--color-paper))",
        }}
      >
        <div className="flex items-center justify-between">
          <div>
            <p className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              {isCancelled ? "Cancelled" : isPaid ? "Total Amount" : "Balance Due"}
            </p>
            <p
              className="text-m-section font-bold tabular-nums"
              style={{ color: isCancelled ? "var(--color-stop)" : isPaid ? "var(--color-go)" : "var(--color-signal-dark)" }}
            >
              {formatCurrency(isCancelled ? totalAmount : isPaid ? totalAmount : balanceDue)}
            </p>
          </div>
          {!isCancelled && !isPaid ? (
            <div className="text-right">
              <p className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
                Total
              </p>
              <p className="text-m-section font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
                {formatCurrency(totalAmount)}
              </p>
            </div>
          ) : null}
        </div>
        {!isCancelled && totalPaid > 0 ? (
          <div className="mt-1.5 pt-1.5 flex items-center justify-between text-m-caption" style={{ borderTop: "1px solid var(--color-line)" }}>
            <span style={{ color: "var(--color-ink-500)" }}>Paid so far</span>
            <span className="font-bold tabular-nums" style={{ color: "var(--color-go)" }}>
              {formatCurrency(totalPaid)}
            </span>
          </div>
        ) : null}
      </div>

      {/* ── Sale lifecycle timeline ──
          Visual progression: Sale Order → ATS/BBA → Registry → Complete
          Each step shows done/pending/current state + document upload status. */}
      {!isCancelled && (
        <SaleLifecycleTimeline
          agreementRequired={agreementRequired}
          saleStage={saleStage}
          saleDate={saleDate}
          atsNo={atsNo}
          atsDate={atsDate}
          atsBuyerAcceptedAt={atsBuyerAcceptedAt}
          atsSignerName={atsSignerName}
          atsDocumentUrl={atsDocumentUrl}
          bbaNo={bbaNo}
          bbaDate={bbaDate}
          bbaDocumentUrl={bbaDocumentUrl}
          saleDeedNo={saleDeedNo}
          registryDocumentUrl={registryDocumentUrl}
          allotmentLetterNo={allotmentLetterNo}
          allotmentDate={allotmentDate}
          allotmentDocumentUrl={allotmentDocumentUrl}
        />
      )}

      {/* ── Quick actions ── */}
      <div className="grid grid-cols-4 gap-1.5 mb-2">
        {customer?.phone ? (
          <a
            href={`tel:${customer.phone}`}
            className="flex flex-col items-center rounded-[0.5rem] border py-1.5 text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          >
            <Phone className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-700)" }} />
            <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Call</span>
          </a>
        ) : (
          <div
            className="flex flex-col items-center rounded-[0.5rem] border py-1.5"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)", opacity: 0.5 }}
          >
            <Phone className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-300)" }} />
            <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-300)" }}>No phone</span>
          </div>
        )}
        {canManage && !isCancelled && !isPaid && isCompleted ? (
          <button
            onClick={() => setShowPayment(true)}
            className="flex flex-col items-center rounded-[0.5rem] border py-1.5 text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          >
            <Banknote className="size-3.5 mb-0.5" style={{ color: "var(--color-go)" }} />
            <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Payment</span>
          </button>
        ) : (
          <div
            className="flex flex-col items-center rounded-[0.5rem] border py-1.5"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)", opacity: 0.5 }}
          >
            <Banknote className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-300)" }} />
            <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-300)" }}>—</span>
          </div>
        )}
        <button
          type="button"
          onClick={() => docViewer.openDoc(`/m/print/sale-form/${saleId}`, "Sale Booking Form")}
          className="flex flex-col items-center rounded-[0.5rem] border py-1.5 text-m-body press"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          <Printer className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-700)" }} />
          <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Form</span>
        </button>
        <button
          type="button"
          onClick={() => docViewer.openDoc(`/m/print/sale-invoice/${saleId}`, "Sale Invoice")}
          className="flex flex-col items-center rounded-[0.5rem] border py-1.5 text-m-body press"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          <Printer className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-700)" }} />
          <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Invoice</span>
        </button>
        <button
          type="button"
          onClick={() => docViewer.openDoc(`/m/print/allotment-letter/${saleId}`, "Allotment Letter")}
          className="flex flex-col items-center rounded-[0.5rem] border py-1.5 text-m-body press"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          <Printer className="size-3.5 mb-0.5" style={{ color: "var(--color-ink-700)" }} />
          <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Allotment</span>
        </button>
      </div>

      {/* ── Info + Deal Details grid (2 columns) ── */}
      <div className="grid grid-cols-2 gap-2 mb-2">
        {/* Info column */}
        <div
          className="rounded-[0.5rem] border overflow-hidden"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          {customer ? (
            <Link
              href={`/m/customers/${customer.id}`}
              className="flex items-center gap-1 px-2 py-1.5 text-m-body press"
            >
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Customer
              </span>
              <span className="text-m-caption font-bold ml-auto truncate" style={{ color: "var(--color-ink-950)" }}>
                {customer.name}
              </span>
            </Link>
          ) : null}

          <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
            <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
              Date
            </span>
            <span className="text-m-caption font-bold ml-auto tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {formatDate(saleDate)}
            </span>
          </div>

          {project ? (
            <Link
              href={`/m/projects/${project.id}`}
              className="flex items-center gap-1 px-2 py-1.5 text-m-body press"
              style={{ borderTop: "1px solid var(--color-line)" }}
            >
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Project
              </span>
              <span className="text-m-caption font-bold ml-auto truncate" style={{ color: "var(--color-ink-950)" }}>
                {project.name}
              </span>
            </Link>
          ) : null}

          {asset ? (
            <Link
              href={asset.type === "BUILT_UNIT" ? `/m/units/${asset.id}` : `/m/land/${asset.id}`}
              className="flex items-center gap-1 px-2 py-1.5 text-m-body press"
              style={{ borderTop: "1px solid var(--color-line)" }}
            >
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                {asset.type === "LAND" ? "Parcel" : "Unit"}
              </span>
              <span className="text-m-caption font-bold ml-auto truncate" style={{ color: "var(--color-ink-950)" }}>
                {asset.label}
                {asset.area > 0 ? ` · ${formatNumber(asset.area, 0)} ${asset.areaUnit}` : ""}
              </span>
            </Link>
          ) : null}

          {depositAmount != null && depositAmount > 0 ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Deposit
              </span>
              <span className="text-m-caption font-bold ml-auto tabular-nums" style={{ color: "var(--color-ink-950)" }}>
                {formatCurrency(depositAmount)}
                {depositDate ? ` · ${formatDate(depositDate)}` : ""}
              </span>
            </div>
          ) : null}

          {finalSaleDate ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Completed
              </span>
              <span className="text-m-caption font-bold ml-auto tabular-nums" style={{ color: "var(--color-ink-950)" }}>
                {formatDate(finalSaleDate)}
              </span>
            </div>
          ) : null}

          {paymentMode ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Pay Mode
              </span>
              <span className="text-m-caption font-bold ml-auto" style={{ color: "var(--color-ink-950)" }}>
                {formatPaymentMode(paymentMode)}
              </span>
            </div>
          ) : null}

          {saleDeedNo ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Sale Deed
              </span>
              <span className="text-m-caption font-bold ml-auto" style={{ color: "var(--color-ink-950)" }}>
                {saleDeedNo}
              </span>
            </div>
          ) : null}

          {expectedRegistryDate && !isCompleted ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Exp. Registry
              </span>
              <span className="text-m-caption font-bold ml-auto tabular-nums" style={{ color: "var(--color-ink-950)" }}>
                {formatDate(expectedRegistryDate)}
              </span>
            </div>
          ) : null}

          {homeLoanBank ? (
            <div className="flex items-center gap-1 px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <span className="text-m-caption font-semibold uppercase shrink-0" style={{ color: "var(--color-ink-500)" }}>
                Home Loan
              </span>
              <span className="text-m-caption font-bold ml-auto" style={{ color: "var(--color-ink-950)" }}>
                {homeLoanBank}{homeLoanAmount ? ` · ${formatCurrencyCompact(homeLoanAmount)}` : ""}
              </span>
            </div>
          ) : null}

          {(allotmentLetterNo || bbaNo || tdsAmount != null || irnStatus) ? (
            <div className="px-2 py-1.5 space-y-0.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Compliance</p>
              {allotmentLetterNo && (
                <div className="flex justify-between text-m-caption">
                  <span style={{ color: "var(--color-ink-500)" }}>Allotment:</span>
                  <span className="font-bold" style={{ color: "var(--color-ink-950)" }}>{allotmentLetterNo}{allotmentDate ? ` · ${formatDate(allotmentDate)}` : ""}</span>
                </div>
              )}
              {bbaNo && (
                <div className="flex justify-between text-m-caption">
                  <span style={{ color: "var(--color-ink-500)" }}>BBA:</span>
                  <span className="font-bold" style={{ color: "var(--color-ink-950)" }}>{bbaNo}{bbaDate ? ` · ${formatDate(bbaDate)}` : ""}</span>
                </div>
              )}
              {tdsAmount != null && (
                <div className="flex justify-between text-m-caption">
                  <span style={{ color: "var(--color-ink-500)" }}>TDS:</span>
                  <span className="font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>{formatCurrencyCompact(tdsAmount)}{tdsCertificateNo ? ` · ${tdsCertificateNo}` : ""}</span>
                </div>
              )}
              {/* e-Invoice IRN — mandatory for B2B sales over the threshold.
                  Desktop can generate/cancel it; mobile only showed the GST
                  amount with no IRN status at all. */}
              {irnStatus ? (
                <div className="flex justify-between items-center text-m-caption">
                  <span style={{ color: "var(--color-ink-500)" }}>e-Invoice:</span>
                  {irnStatus === "GENERATED" ? (
                    <span className="font-bold" style={{ color: "var(--color-success)" }} title={irn ?? undefined}>
                      IRN {irn ? `…${irn.slice(-8)}` : "generated"}
                    </span>
                  ) : canManage ? (
                    <button
                      onClick={generateIrn}
                      disabled={irnBusy}
                      className="font-bold"
                      style={{ color: "var(--color-primary)" }}
                      title={irnError ?? "Generate e-Invoice IRN (B2B — needs GSTIN on both parties)"}
                    >
                      {irnBusy ? "Generating…" : irnStatus === "FAILED" ? "Retry IRN →" : "Generate IRN →"}
                    </button>
                  ) : (
                    <span style={{ color: "var(--color-ink-500)" }}>{irnStatus === "FAILED" ? "IRN failed" : "Not generated"}</span>
                  )}
                </div>
              ) : canManage && gstRate > 0 ? (
                <div className="flex justify-between items-center text-m-caption">
                  <span style={{ color: "var(--color-ink-500)" }}>e-Invoice:</span>
                  <button
                    onClick={generateIrn}
                    disabled={irnBusy}
                    className="font-bold"
                    style={{ color: "var(--color-primary)" }}
                  >
                    {irnBusy ? "Generating…" : "Generate IRN →"}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* IRN prompt when no compliance block otherwise renders */}
          {!allotmentLetterNo && !bbaNo && tdsAmount == null && !irnStatus && canManage && gstRate > 0 ? (
            <div className="px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <div className="flex justify-between items-center text-m-caption">
                <span style={{ color: "var(--color-ink-500)" }}>e-Invoice IRN not generated</span>
                <button onClick={generateIrn} disabled={irnBusy} className="font-bold" style={{ color: "var(--color-primary)" }}>
                  {irnBusy ? "Generating…" : "Generate →"}
                </button>
              </div>
            </div>
          ) : null}

          {notes ? (
            <div className="px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <p className="text-m-caption font-semibold uppercase mb-0.5" style={{ color: "var(--color-ink-500)" }}>
                Notes
              </p>
              <p className="text-m-caption" style={{ color: "var(--color-ink-700)" }}>{notes}</p>
            </div>
          ) : null}

          {/* Draft / LOI info */}
          {draftNotes ? (
            <div className="px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
              <p className="text-m-caption font-semibold uppercase mb-0.5" style={{ color: "var(--color-ink-500)" }}>
                Draft / LOI {draftDate ? `· ${formatDate(draftDate)}` : ""}
              </p>
              <p className="text-m-caption whitespace-pre-wrap" style={{ color: "var(--color-ink-700)" }}>
                {draftNotes}
              </p>
              {draftDocumentUrl ? (
                <a
                  href={draftDocumentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-m-caption font-semibold mt-1"
                  style={{ color: "var(--color-brand-strong)" }}
                >
                  <ExternalLink className="size-2.5" /> {draftDocumentName ?? "View draft document"}
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Print Draft / LOI */}
          <div className="px-2 py-1.5" style={{ borderTop: "1px solid var(--color-line)" }}>
            <button
              type="button"
              onClick={() => docViewer.openDoc(`/m/print/sale-draft/${saleId}`, "Sale Draft / LOI")}
              className="inline-flex items-center gap-1 text-m-caption font-semibold"
              style={{ color: "var(--color-brand-strong)" }}
            >
              <Printer className="size-3" /> Print Draft / LOI
            </button>
          </div>
        </div>

        {/* Deal Details column */}
        <div className="flex flex-col gap-2">
          {/* Financial summary */}
          <DetailKeyValueCard
            entries={[
              { label: "Sale Price", value: formatCurrencyCompact(salePrice) },
              ...(gstRate > 0 ? [{ label: `GST (${gstRate}%)`, value: formatCurrencyCompact(gstAmount) }] : []),
              { label: "Cost", value: formatCurrencyCompact(costBasis) },
              { label: "Profit", value: `${profit >= 0 ? "+" : ""}${formatCurrencyCompact(profit)}`, tone: profit >= 0 ? "go" : "stop" },
            ]}
          />

          {/* Deal source + broker + terms */}
          {(dealSource || brokerName || dealMaturityMonths || paymentCycle) && (
            <div
              className="rounded-[0.5rem] border overflow-hidden flex-1"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            >
              {dealSource && (
                <div className="flex items-center justify-between px-2 py-1.5" style={{ borderBottom: (brokerName || commissionAmount || dealMaturityMonths || paymentCycle) ? `1px solid var(--color-line)` : undefined }}>
                  <span className="text-m-caption font-medium" style={{ color: "var(--color-ink-500)" }}>Source</span>
                  <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                    {dealSource === "BROKER" ? "Broker" : dealSource === "DIRECT" ? "Direct" : dealSource === "REFERRAL" ? "Referral" : dealSource}
                  </span>
                </div>
              )}
              {brokerName && (
                <div className="flex items-center justify-between px-2 py-1.5" style={{ borderBottom: (commissionAmount || dealMaturityMonths || paymentCycle) ? `1px solid var(--color-line)` : undefined }}>
                  <span className="text-m-caption font-medium" style={{ color: "var(--color-ink-500)" }}>Broker</span>
                  <div className="text-right">
                    <div className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>{brokerName}</div>
                    {brokerPhone && <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>{brokerPhone}</div>}
                  </div>
                </div>
              )}
              {commissionAmount != null && commissionAmount > 0 && (
                <div className="flex items-center justify-between px-2 py-1.5" style={{ borderBottom: (dealMaturityMonths || paymentCycle) ? `1px solid var(--color-line)` : undefined }}>
                  <span className="text-m-caption font-medium" style={{ color: "var(--color-ink-500)" }}>Commission</span>
                  <div className="text-right">
                    <div className="text-m-caption font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>{formatCurrency(commissionAmount)}</div>
                    <div className="text-m-caption" style={{ color: commissionStatus === "PAID" ? "var(--color-go)" : "var(--color-ink-500)" }}>
                      {commissionStatus === "PAID" ? "Paid" : commissionStatus === "ACCRUED" ? "Accrued" : "Pending"}
                    </div>
                  </div>
                </div>
              )}
              {canManage && commissionAmount != null && commissionAmount > 0 && commissionStatus !== "PAID" && !isCancelled ? (
                <button
                  onClick={() => { haptic(10); setShowCommission(true); }}
                  className="flex items-center justify-center gap-1.5 w-full px-2 py-1.5 text-m-caption font-bold press"
                  style={{ borderTop: `1px solid var(--color-line)`, color: "var(--color-go)" }}
                >
                  <HandCoins className="size-3" />
                  <span>Pay Broker Commission</span>
                </button>
              ) : null}
              {dealMaturityMonths && (
                <div className="flex items-center justify-between px-2 py-1.5" style={{ borderBottom: paymentCycle ? `1px solid var(--color-line)` : undefined }}>
                  <span className="text-m-caption font-medium" style={{ color: "var(--color-ink-500)" }}>Maturity</span>
                  <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>{dealMaturityMonths} months</span>
                </div>
              )}
              {paymentCycle && (
                <div className="flex items-center justify-between px-2 py-1.5">
                  <span className="text-m-caption font-medium" style={{ color: "var(--color-ink-500)" }}>Payment Cycle</span>
                  <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>{paymentCycle}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Expenses + Terms (consolidated) ── */}
      {(expenses.length > 0 || terms.length > 0) && (
        <div className="mb-2">
          <p className="text-m-caption font-bold uppercase tracking-wide mb-1 px-0.5" style={{ color: "var(--color-steel)" }}>
            Expenses & Terms
          </p>
          <div className="rounded-[0.5rem] border overflow-hidden" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
            {expenses.map((e, i) => (
              <div key={e.id} className="flex items-center justify-between px-2.5 py-1.5" style={i > 0 || (i === 0 && terms.length > 0) ? { borderTop: "1px solid var(--color-line)" } : undefined}>
                <div>
                  <div className="text-m-body font-bold" style={{ color: "var(--color-ink-950)" }}>
                    {e.head === "REGISTRY" ? "Registry" : e.head === "STAMP_DUTY" ? "Stamp Duty" : e.head === "TRANSFER" ? "Transfer" : e.head === "LEASE_RENT" ? "Lease Rent" : e.head === "GST" ? "GST" : e.head}
                  </div>
                  <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                    Borne by {e.borneBy === "CLIENT" ? "Client" : e.borneBy === "SELLER" ? "Seller" : "N/A"}
                    {e.isIncluded ? " · In deal" : " · Extra"}
                  </div>
                </div>
                <span className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>{formatCurrency(e.amount)}</span>
              </div>
            ))}
            {terms.map((t, i) => (
              <div key={t.id} className="px-2.5 py-1.5" style={i > 0 || (i === 0 && expenses.length > 0) ? { borderTop: "1px solid var(--color-line)" } : undefined}>
                <div className="text-m-body font-medium" style={{ color: "var(--color-ink-950)" }}>{t.description}</div>
                <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                  {t.isIncluded ? "Included in deal" : "Extra charge"}
                  {t.extraAmount != null && t.extraAmount > 0 ? ` · ${formatCurrency(t.extraAmount)}` : ""}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Payment schedule — `id="schedule"` is the NextActionCard target ── */}
      {paymentSchedule && paymentSchedule.items.length > 0 && (
        <div id="schedule" className="mb-2">
          <div className="flex items-center justify-between mb-1 px-0.5">
            <p className="text-m-caption font-bold uppercase tracking-wide" style={{ color: "var(--color-steel)" }}>
              Payment Schedule ({paymentSchedule.items.length})
            </p>
            {canManage && !isCancelled ? (
              <button
                type="button"
                onClick={() => setShowSchedule(true)}
                className="flex items-center gap-1 text-m-caption font-bold press"
                style={{ color: "var(--color-brand-strong)" }}
              >
                <CalendarClock className="size-3" />
                <span>Edit</span>
              </button>
            ) : null}
          </div>
          <div className="rounded-[0.5rem] border overflow-hidden" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
            {paymentSchedule.items.map((it, i) => (
              <div key={it.id} className="flex items-center justify-between px-2.5 py-1.5" style={i > 0 ? { borderTop: "1px solid var(--color-line)" } : undefined}>
                <div className="min-w-0 flex-1">
                  <div className="text-m-body font-bold" style={{ color: "var(--color-ink-950)" }}>
                    #{it.installmentNo} · {it.description}
                  </div>
                  <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                    {it.percentage > 0 ? `${it.percentage}% · ` : ""}{formatCurrency(it.amount)}
                    {it.dueDate ? ` · Due ${new Date(it.dueDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}
                  </div>
                  {it.paidAmount > 0 && (
                    <div className="text-m-caption font-bold" style={{ color: it.status === "PAID" ? "var(--color-go)" : "var(--color-signal-dark)" }}>
                      Paid {formatCurrency(it.paidAmount)} · {it.status === "PAID" ? "Settled" : it.status === "PARTIAL" ? "Partial" : "Pending"}
                    </div>
                  )}
                </div>
                {it.status !== "PAID" && it.status !== "WAIVED" && (
                  <div className="ml-2 flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const bal = Math.max(0, (it.totalAmount ?? it.amount) - it.paidAmount);
                        const interest = Math.max(0, it.accruedInterest ?? 0);
                        setPayItem({ id: it.id, installmentNo: it.installmentNo, description: it.description, totalAmount: it.totalAmount ?? it.amount, paidAmount: it.paidAmount, accruedInterest: interest });
                        setPayAmount(bal.toFixed(2));
                        setPayInterest(interest.toFixed(2));
                        setShowPayment(true);
                      }}
                      className="rounded px-2 py-1 text-m-caption font-bold"
                      style={{ backgroundColor: "var(--color-go)", color: "#fff" }}
                      title="Collect this installment (principal + accrued interest)"
                    >
                      Collect
                    </button>
                    {(it.status === "DUE" || it.status === "PARTIAL") && (
                    <button
                      type="button"
                      onClick={async () => {
                        haptic(50);
                        setDemandingItemId(it.id);
                        try {
                          const res = await fetch(`/api/payment-schedules/items/${it.id}/demand`, { method: "POST" });
                          const data = await res.json().catch(() => ({}));
                          if (res.status === 409) {
                            toast.info("Demand already sent within 24h — open the notice to print/resend later");
                          } else if (!res.ok) {
                            toast.error(data.error ?? "Demand failed");
                          } else {
                            toast.success(`Demand sent to ${data.sentTo ?? "customer"} — ${formatCurrency(Number(data.totalPayable))} incl. ${formatCurrency(Number(data.interest))} interest`);
                          }
                        } catch {
                          toast.error("Demand failed — check connection");
                        } finally {
                          setDemandingItemId(null);
                        }
                      }}
                      disabled={demandingItemId === it.id}
                      className="rounded px-2 py-1 text-m-caption font-bold"
                      style={{ backgroundColor: "var(--color-warning)", color: "#fff" }}
                      title="Send demand notice (WhatsApp/email)"
                    >
                      {demandingItemId === it.id ? "…" : "Demand"}
                    </button>
                    )}
                    {(it.status === "DUE" || it.status === "PARTIAL") && (
                    <button
                      type="button"
                      onClick={() => docViewer.openDoc(`/m/print/demand-notice/${it.id}`, "Demand Notice")}
                      title="Print demand notice"
                    >
                      <Printer className="size-3" style={{ color: "var(--color-ink-500)" }} />
                    </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Payment history ── */}
      {payments.length > 0 ? (
        <>
          <p className="text-m-caption font-bold uppercase tracking-wide mb-1 px-0.5" style={{ color: "var(--color-steel)" }}>
            Payments ({payments.length})
          </p>
          <div
            className="rounded-[0.5rem] border overflow-hidden mb-2"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          >
            {payments.map((p, i) => (
              <div
                key={p.id}
                className="flex items-center gap-2 px-2.5 py-1.5"
                style={i > 0 ? { borderTop: "1px solid var(--color-line)" } : undefined}
              >
                <button
                  type="button"
                  onClick={() => docViewer.openDoc(`/m/print/payment-receipt/${p.id}`, "Payment Receipt")}
                  className="flex items-center gap-2 flex-1 min-w-0 text-m-body press text-left"
                >
                  <span
                    className="grid place-items-center size-6 rounded-full shrink-0"
                    style={{ backgroundColor: p.chequeStatus === "BOUNCED" ? "color-mix(in srgb, var(--color-stop) 12%, transparent)" : p.chequeStatus === "PENDING" ? "color-mix(in srgb, var(--color-signal) 12%, transparent)" : "color-mix(in srgb, var(--color-go) 12%, transparent)" }}
                  >
                    <Banknote className="size-3" style={{ color: p.chequeStatus === "BOUNCED" ? "var(--color-stop)" : p.chequeStatus === "PENDING" ? "var(--color-signal-dark)" : "var(--color-go)" }} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-m-label font-bold" style={{ color: "var(--color-ink-950)" }}>
                      {formatPaymentMode(p.mode)}
                      {p.reference ? ` · ${p.reference}` : ""}
                    </p>
                    <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                      {formatDate(p.paymentDate)}
                      {p.status === "VOID" && <span className="font-bold" style={{ color: "var(--color-stop)" }}> · Voided</span>}
                      {p.chequeStatus === "PENDING" && <span style={{ color: "var(--color-signal-dark)" }}> · Cheque Pending</span>}
                      {p.chequeStatus === "CLEARED" && <span style={{ color: "var(--color-go)" }}> · Cheque Cleared</span>}
                      {p.chequeStatus === "BOUNCED" && <span style={{ color: "var(--color-stop)" }}> · Cheque Bounced</span>}
                    </p>
                    {p.mode === "CHEQUE" && (p.chequeNo || p.chequeBank) && (
                      <p className="text-m-caption font-mono" style={{ color: "var(--color-ink-500)" }}>
                        {p.chequeNo && `Chq: ${p.chequeNo}`}
                        {p.chequeBank && `${p.chequeNo ? " · " : ""}${p.chequeBank}`}
                        {p.chequePhotoUrl && <span style={{ color: "var(--color-steel)" }}> · 📷 Photo</span>}
                      </p>
                    )}
                  </div>
                  <p className={`text-m-label font-bold tabular-nums shrink-0 ${p.status === "VOID" ? "line-through" : ""}`} style={{ color: p.status === "VOID" ? "var(--color-ink-300)" : p.chequeStatus === "BOUNCED" ? "var(--color-stop)" : "var(--color-go)" }}>
                    {formatCurrencyCompact(p.amount)}
                  </p>
                  <Printer className="size-3 shrink-0" style={{ color: "var(--color-ink-500)" }} />
                </button>
                {canManage && (
                  <button
                    onClick={(e) => { e.preventDefault(); sendWhatsAppConfirmation(p.id); }}
                    aria-label="Send WhatsApp confirmation"
                    className="shrink-0 text-m-body press"
                    title="Send WhatsApp confirmation"
                  >
                    <MessageCircle className="size-3" style={{ color: "var(--color-go)" }} />
                  </button>
                )}
                {canManage && p.status !== "VOID" && p.chequeStatus === "PENDING" ? (
                  <div className="flex gap-1 shrink-0">
                    <button
                      onClick={(e) => { e.preventDefault(); if (window.confirm("Mark this cheque as cleared? Confirm the funds have settled — this cannot be undone.")) handleChequeAction(p.id, "clear"); }}
                      disabled={submitting}
                      className="rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                      style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
                    >
                      Clear
                    </button>
                    <button
                      onClick={(e) => { e.preventDefault(); if (window.confirm("Mark this cheque as bounced? The payment is reversed and the balance reopens.")) handleChequeAction(p.id, "bounce"); }}
                      disabled={submitting}
                      className="rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                      style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}
                    >
                      Bounce
                    </button>
                  </div>
                ) : null}
                {canManage && p.status !== "VOID" ? (
                  <button
                    onClick={(e) => { e.preventDefault(); setVoidPaymentId(p.id); setVoidReason(""); }}
                    disabled={submitting}
                    className="shrink-0 rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                    style={{ color: "var(--color-stop)", border: "1px solid var(--color-stop)" }}
                  >
                    Void
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {/* ── Documents section (ATS / BBA / Registry) — `id="documents"` is the NextActionCard target ── */}
      <div id="documents" className="mb-3">
        <p className="text-m-caption font-bold uppercase tracking-wide mb-1.5 px-0.5" style={{ color: "var(--color-steel)" }}>
          Documents
        </p>
        <div
          className="rounded-[0.5rem] border overflow-hidden"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          {/* ATS */}
          <div className="px-2.5 py-2" style={{ borderBottom: "1px solid var(--color-line)" }}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                Agreement to Sell (ATS)
              </span>
              {atsDocumentUrl ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
              ) : bbaDocumentUrl || !agreementRequired ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-400)" }}>Optional</span>
              ) : (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-signal-dark)" }}>One required</span>
              )}
            </div>
            {atsDocumentUrl ? (
              <a href={atsDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                <ExternalLink className="size-2.5" />
                <span className="truncate">{atsDocumentName || "View ATS"}</span>
              </a>
            ) : canManage && !isCancelled ? (
              <MobileDocUploader
                url=""
                label="Upload ATS"
                onUpload={(url, name) => uploadSaleDocument("ATS", url, name)}
              />
            ) : (
              <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
            )}
          </div>

          {/* BBA */}
          <div className="px-2.5 py-2" style={{ borderBottom: "1px solid var(--color-line)" }}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                Builder-Buyer Agreement (BBA)
              </span>
              {bbaDocumentUrl ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
              ) : atsDocumentUrl || !agreementRequired ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-400)" }}>Optional</span>
              ) : (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-signal-dark)" }}>One required</span>
              )}
            </div>
            {bbaDocumentUrl ? (
              <a href={bbaDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                <ExternalLink className="size-2.5" />
                <span className="truncate">{bbaDocumentName || "View BBA"}</span>
              </a>
            ) : canManage && !isCancelled ? (
              <MobileDocUploader
                url=""
                label="Upload BBA"
                onUpload={(url, name) => uploadSaleDocument("BBA", url, name)}
              />
            ) : (
              <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
            )}
          </div>

          {/* Registry — required for completion */}
          <div className="px-2.5 py-2" style={{ borderBottom: "1px solid var(--color-line)" }}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                Registry Document
              </span>
              {registryDocumentUrl ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
              ) : (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-signal-dark)" }}>Required</span>
              )}
            </div>
            {registryDocumentUrl ? (
              <a href={registryDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                <ExternalLink className="size-2.5" />
                <span className="truncate">{registryDocumentName || "View Registry"}</span>
              </a>
            ) : canManage && !isCancelled ? (
              <MobileDocUploader
                url=""
                label="Upload Registry Document"
                required
                onUpload={(url, name) => uploadSaleDocument("REGISTRY", url, name)}
              />
            ) : (
              <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
            )}
            {!registryDocumentUrl && !isCompleted && (
              <p className="text-m-caption mt-1" style={{ color: "var(--color-signal-dark)" }}>
                Registry document is required to complete the sale.
              </p>
            )}
          </div>

          {/* Allotment */}
          <div className="px-2.5 py-2">
            <div className="flex items-center justify-between mb-1">
              <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                Allotment Letter
              </span>
              {allotmentDocumentUrl ? (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
              ) : (
                <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-400)" }}>Optional</span>
              )}
            </div>
            {allotmentDocumentUrl ? (
              <a href={allotmentDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                <ExternalLink className="size-2.5" />
                <span className="truncate">{allotmentDocumentName || "View Allotment"}</span>
              </a>
            ) : canManage && !isCancelled ? (
              <MobileDocUploader
                url=""
                label="Upload Allotment"
                onUpload={(url, name) => uploadSaleDocument("ALLOTMENT", url, name)}
              />
            ) : (
              <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
            )}
          </div>
        </div>
        {docUploading && <p className="text-m-caption mt-1" style={{ color: "var(--color-ink-500)" }}>Uploading…</p>}
      </div>

      {/* `id="actions"` is the NextActionCard target — wraps the pinned ActionBar */}
      <div id="actions">
      <ActionBar>
        {/* ── Record Deposit action ── */}
        {canManage && !isCancelled && !isCompleted ? (
          <button
            onClick={() => setShowDeposit(true)}
            className="flex items-center justify-center gap-1.5 w-full rounded-[0.5rem] py-2 mb-2 text-m-body press"
            style={{ backgroundColor: "var(--color-concrete)", color: "var(--color-ink-950)" }}
          >
            <Banknote className="size-3.5" />
            <span className="text-m-body font-bold">Record Deposit</span>
          </button>
        ) : null}

        {/* ── Complete sale action ── */}
        {canManage && !isCancelled && !isCompleted ? (
          <button
            onClick={() => setShowComplete(true)}
            className="flex items-center justify-center gap-1.5 w-full rounded-[0.5rem] py-2.5 mb-2 text-m-body press"
            style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
          >
            <CheckCircle2 className="size-3.5" />
            <span className="text-m-body font-bold">Complete Sale</span>
          </button>
        ) : null}

        {/* ── Edit sale action ── */}
        {canManage && !isCancelled ? (
          <button
            onClick={() => setShowEdit(true)}
            className="flex items-center justify-center gap-1.5 w-full rounded-[0.5rem] border py-2 mb-2 text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          >
            <Pencil className="size-3.5" />
            <span className="text-m-body font-bold">Edit Sale</span>
          </button>
        ) : null}

        {/* ── Cancel action ── */}
        {canManage && !isCancelled ? (
          <button
            onClick={() => setShowCancel(true)}
            className="flex items-center justify-center gap-1.5 w-full rounded-[0.5rem] border py-2 text-m-body press"
            style={{ borderColor: "color-mix(in srgb, var(--color-stop) 30%, var(--color-line))", color: "var(--color-stop)" }}
          >
            <XCircle className="size-3.5" />
            <span className="text-m-body font-bold">Cancel Sale</span>
          </button>
        ) : null}
      </ActionBar>
      </div>

      {/* ── Cancel confirmation modal ── */}
      {showCancel ? (
        <Modal onClose={() => setShowCancel(false)} title="Cancel Sale?">
          <p className="text-m-body mb-3" style={{ color: "var(--color-ink-700)" }}>
            Cancel sale <span className="font-mono font-bold">{saleNumber}</span>? This will reverse the sale and release the asset. This cannot be undone.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setShowCancel(false)}
              className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
            >
              Keep Sale
            </button>
            <button
              onClick={handleCancel}
              disabled={submitting}
              className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Cancel Sale"}
            </button>
          </div>
        </Modal>
      ) : null}

      {/* ── Void payment confirmation modal ── */}
      {voidPaymentId ? (
        <Modal onClose={() => setVoidPaymentId(null)} title="Void this payment?">
          <p className="text-m-body mb-2" style={{ color: "var(--color-ink-700)" }}>
            The payment will be marked void and its accounting entry reversed — the amount comes back as still due. The record stays for audit.
          </p>
          <input aria-label="Void Reason"
            type="text"
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Reason (e.g. entered twice by mistake)"
            className="w-full rounded-[0.5rem] border px-2.5 py-2 text-m-body mb-3 outline-none"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          />
          <div className="flex gap-2">
            <button
              onClick={() => setVoidPaymentId(null)}
              className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
            >
              Keep Payment
            </button>
            <button
              onClick={handleVoidPayment}
              disabled={submitting}
              className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Void Payment"}
            </button>
          </div>
        </Modal>
      ) : null}

      {/* ── Edit sale modal ── */}
      {showEdit ? (
        <EditSaleModal
          saleId={saleId}
          saleNumber={saleNumber}
          initialNotes={notes}
          initialBrokerName={brokerName}
          initialBrokerPhone={brokerPhone}
          initialBrokerAgency={brokerAgency}
          initialCommissionAmount={commissionAmount}
          initialExpectedRegistryDate={expectedRegistryDate}
          onClose={() => setShowEdit(false)}
          onSuccess={() => {
            setShowEdit(false);
            router.refresh();
          }}
        />
      ) : null}

      {/* ── Schedule editor modal ── */}
      {showSchedule ? (
        <ScheduleEditorModal
          saleId={saleId}
          salePrice={salePrice}
          gstAmount={gstAmount}
          dealMaturityMonths={dealMaturityMonths}
          paymentCycle={paymentCycle}
          existingSchedule={paymentSchedule}
          onClose={() => setShowSchedule(false)}
          onSuccess={() => {
            setShowSchedule(false);
            router.refresh();
          }}
        />
      ) : null}

      {/* ── Payment modal ── */}
      {showPayment ? (
        <Modal onClose={() => { setShowPayment(false); setPayItem(null); }} title={payItem ? `Collect #${payItem.installmentNo}` : "Record Payment"}>
          <form onSubmit={handlePayment} className="flex flex-col gap-3">
            {payItem && (
              <div className="rounded-[0.5rem] border px-3 py-2" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-caption font-bold" style={{ color: "var(--color-ink-700)" }}>{payItem.description}</p>
                <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                  Balance {formatCurrency(Math.max(0, payItem.totalAmount - payItem.paidAmount))}
                  {payItem.accruedInterest > 0 && ` · +${formatCurrency(payItem.accruedInterest)} interest`}
                </p>
              </div>
            )}
            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Payment Details
              </p>
              <div>
                <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
                  Amount *
                </label>
                <input aria-label="Pay Amount"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder={balanceDue.toFixed(2)}
                  required
                  autoFocus
                  className="w-full h-7 px-1 text-m-caption font-bold tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                />
                {balanceDue > 0 ? (
                  <button
                    type="button"
                    onClick={() => setPayAmount(balanceDue.toFixed(2))}
                    className="text-m-caption font-bold mt-1 press"
                    style={{ color: "var(--color-go)" }}
                  >
                    Full balance: {formatCurrency(balanceDue)}
                  </button>
                ) : null}
              </div>
              <div>
                <EnumSelect
                  label="Mode"
                  value={payMode}
                  onChange={(v) => setPayMode(v as (typeof PAYMENT_MODES)[number])}
                  options={PAYMENT_MODES.map((m) => ({ value: m, label: formatPaymentMode(m) }))}
                />
              </div>
              <div>
                <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                  Reference
                </label>
                <input aria-label="Cheque / UTR no"
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="Cheque / UTR no."
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                />
              </div>
              {(payItem || (paymentSchedule?.items ?? []).some((it) => (it.accruedInterest ?? 0) > 0.01)) && (
                <div>
                  <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
                    Late Interest (MCLR+2%)
                  </label>
                  <input aria-label="Pay Interest"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={payInterest}
                    onChange={(e) => setPayInterest(e.target.value)}
                    className="w-full h-7 px-1 text-m-caption font-bold tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }}
                  />
                  {(Number(payAmount) + Number(payInterest)) > 0 && (
                    <p className="text-m-caption font-bold mt-1" style={{ color: "var(--color-signal-dark)" }}>
                      Collecting {formatCurrency(Number(payAmount) + Number(payInterest))} total
                    </p>
                  )}
                </div>
              )}
              {payMode === "CHEQUE" && <MobileChequeFields value={payCheque} onChange={setPayCheque} />}
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => { setShowPayment(false); setPayItem(null); }}
                className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
                style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
              >
                {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Record"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* ── Deposit modal ── */}
      {showDeposit ? (
        <Modal onClose={() => setShowDeposit(false)} title="Record Deposit">
          <form onSubmit={handleDeposit} className="flex flex-col gap-3">
            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Deposit Details
              </p>
              <div>
                <label className="text-m-caption font-bold uppercase mb-1 block" style={{ color: "var(--color-ink-600)" }}>
                  Deposit Amount
                </label>
                <input aria-label="Dep Amount"
                  type="number"
                  value={depAmount}
                  onChange={(e) => setDepAmount(e.target.value)}
                  placeholder="0"
                  step="0.01"
                  className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                  required
                />
              </div>
              <div>
                <EnumSelect
                  label="Payment Mode"
                  value={depMode}
                  onChange={(v) => setDepMode(v as (typeof PAYMENT_MODES)[number])}
                  options={PAYMENT_MODES.map((m) => ({ value: m, label: formatPaymentMode(m) }))}
                />
              </div>
              <div>
                <label className="text-m-caption font-bold uppercase mb-1 block" style={{ color: "var(--color-ink-600)" }}>
                  Reference (optional)
                </label>
                <input aria-label="Cheque / UTR no"
                  type="text"
                  value={depRef}
                  onChange={(e) => setDepRef(e.target.value)}
                  placeholder="Cheque / UTR no."
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                />
              </div>
              {depMode === "CHEQUE" && <MobileChequeFields value={depCheque} onChange={setDepCheque} />}
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-[0.375rem] py-2.5 text-m-body font-bold text-m-body press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
            >
              {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Record Deposit"}
            </button>
          </form>
        </Modal>
      ) : null}

      {/* ── Complete sale modal ── */}
      {showComplete ? (
        <Modal onClose={() => setShowComplete(false)} title="Complete Sale">
          <form onSubmit={handleComplete} className="flex flex-col gap-3">
            <p className="text-m-caption rounded-[0.375rem] px-2.5 py-1.5" style={{ backgroundColor: "color-mix(in srgb, var(--color-go) 8%, var(--color-paper))", color: "var(--color-ink-700)" }}>
              Completing the sale registers the sale deed, recognises revenue, and transfers title. Balance due: <strong style={{ color: "var(--color-go)" }}>{formatCurrency(balanceDue)}</strong>
            </p>

            <div>
              <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                Final payment received now (₹) — leave blank to record full balance
              </label>
              <input aria-label="Comp Final Amount"
                type="number"
                inputMode="decimal"
                min="0"
                max={balanceDue}
                value={compFinalAmount}
                onChange={(e) => setCompFinalAmount(e.target.value)}
                placeholder={balanceDue.toFixed(2)}
                className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
              />
              {compFinalAmount && Number(compFinalAmount) < balanceDue ? (
                <p className="text-m-caption mt-0.5" style={{ color: "var(--color-signal-dark)" }}>
                  {formatCurrency(balanceDue - Number(compFinalAmount))} will remain as receivable.
                </p>
              ) : null}
            </div>

            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Registry Details
              </p>
              <div>
                <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                  Sale Deed / Registry No.
                </label>
                <input aria-label="Omp Sale Deed No"
                  type="text"
                  value={compSaleDeedNo}
                  onChange={(e) => setCompSaleDeedNo(e.target.value)}
                  placeholder="e.g. SR-1234/2025"
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                />
              </div>

              <div>
                <EnumSelect
                  label="Payment Mode"
                  value={compPayMode}
                  onChange={(v) => setCompPayMode(v as (typeof PAYMENT_MODES)[number])}
                  options={PAYMENT_MODES.map((m) => ({ value: m, label: formatPaymentMode(m) }))}
                />
              </div>

              <div>
                <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                  Reference
                </label>
                <input aria-label="Cheque / UTR no"
                  type="text"
                  value={compRef}
                  onChange={(e) => setCompRef(e.target.value)}
                  placeholder="Cheque / UTR no."
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                />
              </div>

              {compPayMode === "CHEQUE" && (
                <>
                  <div>
                    <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                      Cheque No.
                    </label>
                    <input aria-label="Cheque number"
                      type="text"
                      value={compChequeNo}
                      onChange={(e) => setCompChequeNo(e.target.value)}
                      placeholder="Cheque number"
                      className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                      style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                    />
                  </div>
                  <div>
                    <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                      Cheque Date
                    </label>
                    <input aria-label="Comp Cheque Date"
                      type="date"
                      value={compChequeDate}
                      onChange={(e) => setCompChequeDate(e.target.value)}
                      className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                      style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                    />
                  </div>
                  <div>
                    <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>
                      Cheque Bank
                    </label>
                    <input aria-label="Bank name"
                      type="text"
                      value={compChequeBank}
                      onChange={(e) => setCompChequeBank(e.target.value)}
                      placeholder="Bank name"
                      className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                      style={{ borderColor: "var(--color-line)", backgroundColor: "transparent" }}
                    />
                  </div>
                </>
              )}
            </div>

            {/* Additional attachments — generic polymorphic document store */}
            <div className="rounded-[0.625rem] border p-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <AttachmentList
                entityType="AssetSale"
                entityId={saleId}
                maxAttachments={20}
                extraDocuments={[
                  { url: atsDocumentUrl, label: "ATS Document", category: "ATS" },
                  { url: bbaDocumentUrl, label: "BBA Document", category: "BBA" },
                  { url: registryDocumentUrl, label: "Registry Document", category: "Registry" },
                  { url: allotmentDocumentUrl, label: "Allotment Letter", category: "Allotment" },
                  { url: draftDocumentUrl, label: "Draft / LOI", category: "Draft" },
                ]}
              />
            </div>

            {/* Compliance documents */}
            {/* Document uploads — ATS / BBA / Registry */}
            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "color-mix(in srgb, var(--color-signal) 30%, var(--color-line))", backgroundColor: "color-mix(in srgb, var(--color-signal) 4%, var(--color-paper))" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Sale Documents
              </p>
              <div>
                <label className="text-m-caption font-semibold uppercase block mb-0.5" style={{ color: "var(--color-ink-500)" }}>
                  Agreement to Sell (ATS) — {agreementRequired ? "one of ATS/BBA required *" : "optional for standalone land"}
                </label>
                <MobileDocUploader
                  url={atsDocumentUrl || compAtsDocUrl}
                  fileName={atsDocumentName || compAtsDocName}
                  label="Upload ATS"
                  onUpload={(url, name) => { setCompAtsDocUrl(url); setCompAtsDocName(name); }}
                  onRemove={() => { setCompAtsDocUrl(""); setCompAtsDocName(""); }}
                />
              </div>
              <div>
                <label className="text-m-caption font-semibold uppercase block mb-0.5" style={{ color: "var(--color-ink-500)" }}>
                  Builder-Buyer Agreement (BBA) — {agreementRequired ? "one of ATS/BBA required *" : "optional for standalone land"}
                </label>
                <MobileDocUploader
                  url={bbaDocumentUrl || compBbaDocUrl}
                  fileName={bbaDocumentName || compBbaDocName}
                  label="Upload BBA"
                  onUpload={(url, name) => { setCompBbaDocUrl(url); setCompBbaDocName(name); }}
                  onRemove={() => { setCompBbaDocUrl(""); setCompBbaDocName(""); }}
                />
              </div>
              <div>
                <label className="text-m-caption font-semibold uppercase block mb-0.5" style={{ color: "var(--color-signal-dark)" }}>
                  Registry Document — required *
                </label>
                <MobileDocUploader
                  url={registryDocumentUrl || compRegistryDocUrl}
                  fileName={registryDocumentName || compRegistryDocName}
                  label="Upload Registry Document"
                  required
                  onUpload={(url, name) => { setCompRegistryDocUrl(url); setCompRegistryDocName(name); }}
                  onRemove={() => { setCompRegistryDocUrl(""); setCompRegistryDocName(""); }}
                />
                {!registryDocumentUrl && !compRegistryDocUrl && (
                  <p className="text-m-caption mt-1" style={{ color: "var(--color-signal-dark)" }}>
                    Sale cannot be completed without the registry document.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Compliance Documents
              </p>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Allotment Letter No.</label>
                  <input aria-label="Omp Allotment No" type="text" value={compAllotmentNo}
                    onChange={(e) => setCompAllotmentNo(e.target.value)}
                    placeholder="AL-001"
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
                <div className="pl-2">
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Allotment Date</label>
                  <input aria-label="Comp Allotment Date" type="date" value={compAllotmentDate}
                    onChange={(e) => setCompAllotmentDate(e.target.value)}
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>BBA No.</label>
                  <input aria-label="Omp Bba No" type="text" value={compBbaNo}
                    onChange={(e) => setCompBbaNo(e.target.value)}
                    placeholder="BBA-001"
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
                <div className="pl-2">
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>BBA Date</label>
                  <input aria-label="Comp Bba Date" type="date" value={compBbaDate}
                    onChange={(e) => setCompBbaDate(e.target.value)}
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>TDS Amount (₹)</label>
                  <input aria-label="Comp TDS Amount" type="number" min="0" step="0.01" value={compTdsAmount}
                    onChange={(e) => setCompTdsAmount(e.target.value)}
                    placeholder="1% if > ₹50L"
                    className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
                <div className="pl-2">
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>TDS Certificate No.</label>
                  <input aria-label="Omp TDS Cert No" type="text" value={compTdsCertNo}
                    onChange={(e) => setCompTdsCertNo(e.target.value)}
                    placeholder="Form 16B no."
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
              </div>
              {/* Home loan details */}
              <p className="text-m-caption font-bold uppercase pt-1" style={{ color: "var(--color-ink-500)" }}>Home Loan (if applicable)</p>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Bank / Lender</label>
                  <input aria-label="HDFC, SBI" type="text" value={compLoanBank}
                    onChange={(e) => setCompLoanBank(e.target.value)}
                    placeholder="HDFC, SBI…"
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
                <div className="pl-2">
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Loan Amount (₹)</label>
                  <input aria-label="Omp Loan Amount" type="number" min="0" step="0.01" value={compLoanAmount}
                    onChange={(e) => setCompLoanAmount(e.target.value)}
                    placeholder="0"
                    className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Sanction No.</label>
                  <input aria-label="Sanction letter no" type="text" value={compLoanSanctionNo}
                    onChange={(e) => setCompLoanSanctionNo(e.target.value)}
                    placeholder="Sanction letter no."
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
                <div className="pl-2">
                  <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Sanction Date</label>
                  <input aria-label="Comp Loan Sanction Date" type="date" value={compLoanSanctionDate}
                    onChange={(e) => setCompLoanSanctionDate(e.target.value)}
                    className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }} />
                </div>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowComplete(false)}
                className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
                style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
              >
                {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Complete"}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {/* ── Pay commission confirmation modal ── */}
      {showCommission ? (
        <Modal onClose={() => setShowCommission(false)} title="Pay Broker Commission?">
          <p className="text-m-body mb-3" style={{ color: "var(--color-ink-700)" }}>
            Pay broker commission of <span className="font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>{commissionAmount != null ? formatCurrency(commissionAmount) : "—"}</span>
            {brokerName ? <> to <span className="font-bold">{brokerName}</span></> : null}? This will settle the commission payable and record the payment. This cannot be undone.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setShowCommission(false)}
              disabled={payingCommission}
              className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
            >
              Cancel
            </button>
            <button
              onClick={handlePayCommission}
              disabled={payingCommission}
              className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
            >
              {payingCommission ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Pay Commission"}
            </button>
          </div>
        </Modal>
      ) : null}

      <DocumentViewer url={docViewer.docUrl} title={docViewer.docTitle} onClose={docViewer.closeDoc} />
    </div>
  );
}

/* ─── Modal ─── */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <MobileDialog open={true} onClose={onClose} title={title}>
      {children}
    </MobileDialog>
  );
}

/* ─── Sale Lifecycle Timeline ───
   Visual progression: Sale Order → ATS/BBA → Registry → Complete
   Each step shows done/pending/current state + document upload status.
   Enforces the sequence: you can't complete without registry doc. */
function SaleLifecycleTimeline({
  agreementRequired,
  saleStage,
  saleDate,
  atsNo,
  atsDate,
  atsBuyerAcceptedAt,
  atsSignerName,
  atsDocumentUrl,
  bbaNo,
  bbaDate,
  bbaDocumentUrl,
  saleDeedNo,
  registryDocumentUrl,
  allotmentLetterNo,
  allotmentDate,
  allotmentDocumentUrl,
}: {
  agreementRequired: boolean;
  saleStage: string;
  saleDate: string;
  atsNo?: string | null;
  atsDate?: string | null;
  atsBuyerAcceptedAt?: string | null;
  atsSignerName?: string | null;
  atsDocumentUrl?: string | null;
  bbaNo?: string | null;
  bbaDate?: string | null;
  bbaDocumentUrl?: string | null;
  saleDeedNo: string | null;
  registryDocumentUrl?: string | null;
  allotmentLetterNo?: string | null;
  allotmentDate?: string | null;
  allotmentDocumentUrl?: string | null;
}) {
  const isCompleted = saleStage === "COMPLETED";
  const hasDeposit = saleStage === "DEPOSIT_RECEIVED" || saleStage === "REGISTRY_PENDING" || isCompleted;

  // Step states: "done" | "current" | "pending"
  const steps = [
    {
      label: "Sale Order",
      sub: formatDate(saleDate),
      state: "done" as const,
      docLabel: allotmentLetterNo ? `Allotment #${allotmentLetterNo}` : null,
      docUrl: allotmentDocumentUrl,
      docDate: allotmentDate,
    },
    {
      label: "Deposit",
      sub: hasDeposit ? "Received" : "Pending",
      state: hasDeposit ? ("done" as const) : saleStage === "PENDING" ? ("current" as const) : ("pending" as const),
      docLabel: null,
      docUrl: null,
      docDate: null,
    },
    {
      label: "ATS / BBA",
      sub: atsNo || bbaNo
        ? `${atsNo ? `ATS ${atsNo}` : `BBA ${bbaNo}`}${atsBuyerAcceptedAt ? ` · signed${atsSignerName ? ` by ${atsSignerName}` : ""}` : ""}`
        : "Pending",
      state: atsNo || bbaNo ? ("done" as const) : hasDeposit && !isCompleted ? ("current" as const) : ("pending" as const),
      docLabel: atsDocumentUrl ? "ATS doc" : bbaDocumentUrl ? "BBA doc" : null,
      docUrl: atsDocumentUrl || bbaDocumentUrl,
      docDate: atsDate || bbaDate,
    },
    {
      label: "Registry",
      sub: saleDeedNo ? `Deed ${saleDeedNo}` : "Pending",
      state: saleDeedNo ? ("done" as const) : isCompleted ? ("done" as const) : ("pending" as const),
      docLabel: registryDocumentUrl ? "Registry doc" : null,
      docUrl: registryDocumentUrl,
      docDate: null,
    },
  ].filter(step => step.label !== "ATS / BBA" || agreementRequired || atsNo || bbaNo || atsDocumentUrl || bbaDocumentUrl);

  const stepColor = (state: "done" | "current" | "pending") =>
    state === "done"
      ? "var(--color-go)"
      : state === "current"
        ? "var(--color-signal)"
        : "var(--color-ink-300)";

  return (
    <div
      className="rounded-[0.625rem] border p-3 mb-2"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      <p className="text-m-caption font-bold uppercase tracking-wider mb-2.5" style={{ color: "var(--color-steel)" }}>
        Sale Lifecycle
      </p>
      <div className="flex items-center">
        {steps.map((step, i) => (
          <div key={step.label} className="flex items-center flex-1 last:flex-none">
            {/* Step circle + label */}
            <div className="flex flex-col items-center gap-1 shrink-0">
              <div
                className="size-5 rounded-full flex items-center justify-center"
                style={{
                  backgroundColor: stepColor(step.state),
                  border: step.state === "current" ? "2px solid var(--color-paper)" : "none",
                  boxShadow: step.state === "current" ? `0 0 0 2px ${stepColor(step.state)}` : "none",
                }}
              >
                {step.state === "done" ? (
                  <CheckCircle2 className="size-3" style={{ color: "var(--color-paper)" }} />
                ) : step.state === "current" ? (
                  <div className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-paper)" }} />
                ) : (
                  <div className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-paper)" }} />
                )}
              </div>
              <span
                className="text-m-caption font-bold text-center leading-tight"
                style={{ color: step.state === "pending" ? "var(--color-ink-400)" : "var(--color-ink-950)" }}
              >
                {step.label}
              </span>
              {step.sub && step.state !== "pending" ? (
                <span className="text-m-caption text-center leading-tight" style={{ color: "var(--color-ink-500)" }}>
                  {step.sub}
                </span>
              ) : null}
              {step.docLabel && step.docUrl ? (
                <a
                  href={step.docUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-m-caption font-semibold flex items-center gap-0.5 text-m-body press"
                  style={{ color: "var(--color-steel)" }}
                >
                  <ExternalLink className="size-2" />
                  {step.docLabel}
                </a>
              ) : null}
            </div>
            {/* Connector line */}
            {i < steps.length - 1 ? (
              <div
                className="flex-1 h-0.5 mx-1 rounded-full"
                style={{
                  backgroundColor:
                    step.state === "done" && steps[i + 1]!.state !== "pending"
                      ? "var(--color-go)"
                      : "var(--color-line)",
                }}
              />
            ) : null}
          </div>
        ))}
      </div>
      {/* Registry gate warning */}
      {!saleDeedNo && !registryDocumentUrl && !isCompleted && (
        <p className="text-m-caption mt-2 pt-2" style={{ borderTop: "1px solid var(--color-line)", color: "var(--color-signal-dark)" }}>
          Registry document required to complete the sale.
        </p>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════
 * Edit sale modal — edits always-editable metadata
 * (notes, broker info, expected registry date, commission)
 * ═══════════════════════════════════════════════════════════ */
function EditSaleModal({
  saleId,
  saleNumber,
  initialNotes,
  initialBrokerName,
  initialBrokerPhone,
  initialBrokerAgency,
  initialCommissionAmount,
  initialExpectedRegistryDate,
  onClose,
  onSuccess,
}: {
  saleId: string;
  saleNumber: string;
  initialNotes: string | null;
  initialBrokerName: string | null;
  initialBrokerPhone: string | null;
  initialBrokerAgency: string | null;
  initialCommissionAmount: number | null;
  initialExpectedRegistryDate: string | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [brokerName, setBrokerName] = useState(initialBrokerName ?? "");
  const [brokerPhone, setBrokerPhone] = useState(initialBrokerPhone ?? "");
  const [brokerAgency, setBrokerAgency] = useState(initialBrokerAgency ?? "");
  const [commissionAmount, setCommissionAmount] = useState(
    initialCommissionAmount != null ? String(initialCommissionAmount) : "",
  );
  const [expectedRegistryDate, setExpectedRegistryDate] = useState(
    initialExpectedRegistryDate ? initialExpectedRegistryDate.split("T")[0]! : "",
  );
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          notes: notes || null,
          brokerName: brokerName || null,
          brokerPhone: brokerPhone || null,
          brokerAgency: brokerAgency || null,
          commissionAmount: commissionAmount ? Number(commissionAmount) : null,
          expectedRegistryDate: expectedRegistryDate || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update");
      haptic(10);
      toast.success("Sale updated");
      onSuccess();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} title={`Edit ${saleNumber}`}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Sale Details
          </p>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Notes
            </label>
            <textarea aria-label="Notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Expected Registry Date
            </label>
            <input aria-label="Expected Registry Date"
              type="date"
              value={expectedRegistryDate}
              onChange={(e) => setExpectedRegistryDate(e.target.value)}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
        </div>
        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Broker Details
          </p>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Broker Name
            </label>
            <input aria-label="Broker Name"
              value={brokerName}
              onChange={(e) => setBrokerName(e.target.value)}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Broker Phone
            </label>
            <input aria-label="Broker Phone"
              value={brokerPhone}
              onChange={(e) => setBrokerPhone(e.target.value)}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Broker Agency
            </label>
            <input aria-label="Broker Agency"
              value={brokerAgency}
              onChange={(e) => setBrokerAgency(e.target.value)}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
          <div>
            <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Commission Amount
            </label>
            <input aria-label="Commission Amount"
              type="number"
              step="0.01"
              value={commissionAmount}
              onChange={(e) => setCommissionAmount(e.target.value)}
              className="w-full rounded-[0.375rem] border px-2.5 py-1.5 text-m-section"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            />
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 flex items-center justify-center gap-1.5 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
            style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : <><Check className="size-3.5" /><span>Save</span></>}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   ScheduleEditorModal — auto-generate or manually edit the payment schedule.
   Calls POST /api/sales/{id}/schedule with either autoGenerate or manual items.
   ═══════════════════════════════════════════════════════════════════════════ */
function ScheduleEditorModal({
  saleId,
  salePrice,
  gstAmount,
  dealMaturityMonths,
  paymentCycle,
  existingSchedule,
  onClose,
  onSuccess,
}: {
  saleId: string;
  salePrice: number;
  gstAmount: number;
  dealMaturityMonths: number | null;
  paymentCycle: string | null;
  existingSchedule: {
    type: string;
    items: { id: string; installmentNo: number; description: string; percentage: number; amount: number; dueDate: string | null; paidAmount: number; status: string }[];
  } | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [autoMode, setAutoMode] = useState(true);
  const [maturityMonths, setMaturityMonths] = useState(String(dealMaturityMonths ?? 12));
  const [advancePct, setAdvancePct] = useState("10");
  const [scheduleType, setScheduleType] = useState(paymentCycle ?? "TLP");

  const hasPaidItems = existingSchedule?.items.some((it) => it.paidAmount > 0) ?? false;

  async function handleAutoGenerate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const advanceAmount = (salePrice * Number(advancePct)) / 100;
      const res = await fetch(`/api/sales/${saleId}/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoGenerate: true,
          salePrice,
          gstAmount,
          advanceAmount,
          dealMaturityMonths: Number(maturityMonths),
          scheduleType,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to generate schedule");
      toast.success("Payment schedule generated");
      haptic(10);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setSaving(false);
    }
  }

  return (
    <MobileDialog open={true} onClose={onClose} title="Edit Payment Schedule">
      {hasPaidItems && (
        <div
          className="rounded-[0.5rem] border px-3 py-2 mb-3 text-m-caption"
          style={{ borderColor: "var(--color-signal)", backgroundColor: "var(--color-signal-wash)", color: "var(--color-ink-700)" }}
        >
          Some installments already have payments. Regenerating will replace the entire schedule — paid items will be preserved by the service.
        </div>
      )}

      {/* ── Mode toggle ── */}
      <div className="flex gap-1 mb-3 rounded-[0.5rem] p-0.5" style={{ backgroundColor: "var(--color-concrete)" }}>
        <button
          type="button"
          onClick={() => setAutoMode(true)}
          className="flex-1 rounded-[0.375rem] py-1.5 text-m-label font-bold press"
          style={{
            backgroundColor: autoMode ? "var(--color-paper)" : "transparent",
            color: autoMode ? "var(--color-ink-950)" : "var(--color-ink-500)",
          }}
        >
          Auto-generate
        </button>
        <button
          type="button"
          onClick={() => setAutoMode(false)}
          className="flex-1 rounded-[0.375rem] py-1.5 text-m-label font-bold press"
          style={{
            backgroundColor: !autoMode ? "var(--color-paper)" : "transparent",
            color: !autoMode ? "var(--color-ink-950)" : "var(--color-ink-500)",
          }}
        >
          Current items
        </button>
      </div>

      {autoMode ? (
        <form onSubmit={handleAutoGenerate} className="flex flex-col gap-3">
          <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
            <div>
              <label className="text-m-caption font-bold uppercase tracking-wide block mb-1" style={{ color: "var(--color-steel)" }}>
                Schedule type
              </label>
              <EnumSelect
                label="Schedule type"
                value={scheduleType}
                onChange={setScheduleType}
                options={[
                  { value: "TLP", label: "Time-linked (TLP)" },
                  { value: "CLP", label: "Construction-linked (CLP)" },
                  { value: "DPP", label: "Demand-based (DPP)" },
                ]}
              />
            </div>
            <div>
              <label className="text-m-caption font-bold uppercase tracking-wide block mb-1" style={{ color: "var(--color-steel)" }}>
                Advance %
              </label>
              <input aria-label="Advance Pct"
                type="number"
                value={advancePct}
                onChange={(e) => setAdvancePct(e.target.value)}
                min={0}
                max={100}
                className="w-full rounded-[0.375rem] border px-2 py-1.5 text-m-body"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
              />
            </div>
            <div>
              <label className="text-m-caption font-bold uppercase tracking-wide block mb-1" style={{ color: "var(--color-steel)" }}>
                Deal maturity (months)
              </label>
              <input aria-label="Maturity Months"
                type="number"
                value={maturityMonths}
                onChange={(e) => setMaturityMonths(e.target.value)}
                min={1}
                className="w-full rounded-[0.375rem] border px-2 py-1.5 text-m-body"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
              />
            </div>
            <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
              Total: {formatCurrency(salePrice + gstAmount)} · Advance: {formatCurrency((salePrice * Number(advancePct)) / 100)}
            </div>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-[0.5rem] py-2 text-m-body font-bold press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : <><Check className="size-3.5" /><span>Generate</span></>}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          {existingSchedule?.items.map((it) => (
            <div
              key={it.id}
              className="rounded-[0.5rem] border px-3 py-2"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            >
              <div className="flex items-center justify-between">
                <span className="text-m-body font-bold" style={{ color: "var(--color-ink-950)" }}>
                  #{it.installmentNo} · {it.description}
                </span>
                <span className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
                  {formatCurrency(it.amount)}
                </span>
              </div>
              <div className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                {it.percentage > 0 ? `${it.percentage}% · ` : ""}
                {it.dueDate ? `Due ${new Date(it.dueDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}` : "No due date"}
                {it.paidAmount > 0 && ` · Paid ${formatCurrency(it.paidAmount)}`}
              </div>
            </div>
          )) ?? (
            <p className="text-m-body" style={{ color: "var(--color-ink-500)" }}>
              No schedule items yet. Use auto-generate to create one.
            </p>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-[0.5rem] border py-2 text-m-body font-bold press mt-2"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          >
            Close
          </button>
        </div>
      )}
    </MobileDialog>
  );
}