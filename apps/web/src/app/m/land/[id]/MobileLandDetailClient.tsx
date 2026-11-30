"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  MapPin, Calendar, ScrollText, Layers,
  TrendingUp, TrendingDown, CheckCircle2, PauseCircle, Split,
  IndianRupee, Maximize, Trash2, Pencil, X, Search, ChevronRight,
  Plus, Loader2, AlertCircle, Home, DollarSign, Tag,
  Phone, FileText, ExternalLink, Building2, Hammer, Ban, ZoomIn,
  Banknote, KeyRound, CalendarClock,
} from "lucide-react";
import { MobileLandEditForm } from "./MobileLandEditForm";
import { MobileLandCostComponentDialog } from "./MobileLandCostComponentDialog";
import { MobileLegalDocsSection } from "@/components/legal/mobile-legal-docs-section";
import { MobileChequeFields, EMPTY_MOBILE_CHEQUE, type MobileChequeState } from "../../sales/MobileChequeFields";
import { MobileDocUploader } from "../../MobileDocUploader";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { formatCurrency, formatCurrencyCompact, formatNumber, formatDate, toNum} from "@/lib/utils";
import { mobileStatusColor, ActionBar, MobileEmptyState } from "@/components/mobile/v2/primitives";
import { DetailKeyValue, DetailAlertBanner } from "@/components/mobile/v2/detail-primitives";
import { MobileDialog } from "@/components/mobile/v2/dialog";
import { MobileModalSheet } from "@/components/mobile/v2/bottom-sheet";
import { EnumSelect } from "@/components/mobile/v2/form-primitives";
import { useConfirm } from "@/lib/use-confirm";
import { usePrompt } from "@/lib/use-prompt";
import { toast } from "sonner";

/* ─── Types ─── */

const MOBILE_INTERVAL_LABELS: Record<string, string> = {
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  HALF_YEARLY: "Half-Yearly",
  YEARLY: "Yearly",
};

interface Parcel {
  id: string;
  number: string;
  status: string;
  purpose?: "SELL" | "PROJECT" | "HOLD" | null;
  area: number;
  areaUnit: string;
  acquisitionCost: number;
  askingPrice: number | null;
  currentValuation: number;
  parentParcelId: string | null;
  parentParcelNumber: string | null;
  isInfrastructure: boolean;
  childCount: number;
  projectId: string | null;
  salePrice: number | null;
  saleProfit: number | null;
  saleNumber: string | null;
  saleDate: string | null;
  saleStage: string | null;
  customerName: string | null;
}

interface Sale {
  id: string;
  saleNumber: string;
  salePrice: number;
  profit: number;
  saleDate: string;
  paymentStatus: string;
  saleStage: string;
  parcelNumber: string;
  customerName: string;
}

interface BuiltUnit {
  id: string;
  unitNumber: string;
  unitType: string;
  status: string;
  area: number;
  areaUnit: string;
  floor: number | null;
  wing: string | null;
  originType: string;
  acquisitionCost: number;
  productionCost: number;
  askingPrice: number | null;
  currentValuation: number;
  landParcelId: string;
  landParcelNumber: string | null;
  projectName: string;
}

interface CostComponent {
  id: string;
  landPurchaseId: string;
  label: string;
  amount: number;
  frequency: "ONE_TIME" | "RECURRING";
  interval: "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY" | null;
  startDate: string;
  endDate: string | null;
  occurrences: number | null;
  postedAmount: number;
  scheduledTotal: number;
  notes: string | null;
}

interface LandData {
  id: string;
  sellerName: string;
  sellerContact: string | null;
  purchaseDate: string;
  totalArea: number;
  areaUnit: string;
  totalCost: number;
  registryNo: string | null;
  location: string | null;
  documentUrl: string | null;
  projectId: string | null;
  projectName: string | null;
  mode?: "WHOLE" | "SUBDIVIDED" | "BOOKED" | null;
  // Land type & lease
  landType?: "FREEHOLD" | "LEASEHOLD" | null;
  leaseType?: "ONE_TIME" | "YEARLY" | null;
  leasePeriodYears?: number | null;
  leaseStartDate?: string | null;
  leaseEndDate?: string | null;
  // Cost breakup
  baseCost?: number;
  leaseRentPercent?: number | null;
  leaseRentAmount?: number | null;
  gstPercent?: number | null;
  gstAmount?: number | null;
  registrationPercent?: number | null;
  registrationAmount?: number | null;
  stampDutyPercent?: number | null;
  stampDutyAmount?: number | null;
  brokerageAmount?: number | null;
  legalFees?: number | null;
  otherCharges?: number | null;
  // Cost components (arbitrary / recurring / future costs)
  costComponents?: CostComponent[];
  costPerUnit: number;
  parcels: Parcel[];
  sales: Sale[];
  builtUnits: BuiltUnit[];
  legalDocs?: import("@/components/legal/legal-docs-section").LegalDocRow[];
  // Staged purchase
  purchaseStage?: string | null;
  tokenAmount?: number | null;
  tokenPaymentDate?: string | null;
  tokenPaymentMode?: string | null;
  // Documents
  atsDocumentUrl?: string | null;
  atsDocumentName?: string | null;
  bbaDocumentUrl?: string | null;
  bbaDocumentName?: string | null;
  bbaDate?: string | null;
  registryDocumentUrl?: string | null;
  registryDocumentName?: string | null;
  // Possession
  isPossessed?: boolean;
  possessionDate?: string | null;
  possessionNotes?: string | null;
  // Partial registry
  partialRegistryAllowed?: boolean;
  // Payments
  totalPaid?: number;
  paymentSchedule?: LandPaymentSchedule | null;
  payments?: LandPayment[];
  stats: {
    parcelCount: number;
    availableCount: number;
    holdCount: number;
    soldCount: number;
    partitionedCount: number;
    availableArea: number;
    unsoldValue: number;
    costBasis: number;
    valuationGain: number;
    soldRevenue: number;
    soldProfit: number;
  };
}

interface Customer { id: string; name: string; }

interface LandPayment {
  id: string;
  amount: number;
  paymentDate: string;
  paymentMode: string;
  referenceNo: string | null;
  notes: string | null;
  status?: string;
  chequeNo: string | null;
  chequeDate: string | null;
  chequeBank: string | null;
  chequePhotoUrl: string | null;
  chequeStatus: string | null;
  chequeClearDate: string | null;
  chequeBounceReason: string | null;
}

interface LandPaymentScheduleItem {
  id: string;
  installmentNo: number;
  description: string;
  percentage: number;
  amount: number;
  dueDate: string | null;
  status: string;
  paidAmount: number;
  paidAt: string | null;
}

interface LandPaymentSchedule {
  id: string;
  totalAmount: number;
  items: LandPaymentScheduleItem[];
}

const AREA_UNIT_SHORT: Record<string, string> = {
  SQFT: "sqft", SQM: "sqm", SQYD: "sqyd", ACRE: "acre",
  BIGHA: "bigha", KATHA: "katha", HECTARE: "ha",
};

const STATUS_META: Record<string, { color: string; label: string; icon: typeof CheckCircle2 }> = {
  AVAILABLE: { color: "var(--color-go)", label: "Available", icon: CheckCircle2 },
  HOLD: { color: "var(--color-signal-dark)", label: "Hold", icon: PauseCircle },
  PARTITIONED: { color: "var(--color-ink-500)", label: "Partitioned", icon: Split },
  RESERVED: { color: "var(--color-signal-dark)", label: "Reserved", icon: Tag },
  SOLD: { color: "var(--color-go)", label: "Sold", icon: DollarSign },
  RENTED: { color: "var(--color-steel)", label: "Rented", icon: KeyRound },
};

const PURPOSE_META: Record<string, { color: string; label: string; icon: typeof Tag }> = {
  SELL: { color: "var(--color-go)", label: "Sell", icon: DollarSign },
  PROJECT: { color: "var(--color-steel)", label: "Project", icon: Hammer },
  HOLD: { color: "var(--color-signal-dark)", label: "Hold", icon: Ban },
};

const MODE_META: Record<string, { label: string }> = {
  WHOLE: { label: "Whole Plot" },
  SUBDIVIDED: { label: "Sub-divided" },
};

/** Cadastre plan status → mobile color token mapping */
const CADASTRE_FILL: Record<string, string> = {
  AVAILABLE: "var(--color-go)",
  HOLD: "var(--color-signal)",
  PARTITIONED: "var(--color-steel)",
  SOLD: "var(--color-stop)",
  RESERVED: "var(--color-steel)",
  RENTED: "var(--color-steel)",
};

/* ─── Main component ─── */

export function MobileLandDetailClient({
  data,
  canManage,
  canPartition,
  canSell,
  canManageLegal,
  customers,
  notFound,
}: {
  data?: LandData;
  canManage: boolean;
  canPartition: boolean;
  canSell: boolean;
  canManageLegal: boolean;
  customers: Customer[];
  notFound?: boolean;
}) {
  const router = useRouter();
  const [showEdit, setShowEdit] = useState(false);
  const [costCompOpen, setCostCompOpen] = useState(false);
  const [editingCostComp, setEditingCostComp] = useState<CostComponent | null>(null);
  const [view, setView] = useState<"parcels" | "units">("parcels");
  const [cadastreZoom, setCadastreZoom] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const [prompt, promptDialog] = usePrompt();

  // Staged purchase state
  const [showPayment, setShowPayment] = useState(false);
  const [showComplete, setShowComplete] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [docUploading, setDocUploading] = useState(false);
  const [createProjectLoading, setCreateProjectLoading] = useState(false);

  // Payment form state
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState("BANK_TRANSFER");
  const [payRef, setPayRef] = useState("");
  const [payCheque, setPayCheque] = useState<MobileChequeState>(EMPTY_MOBILE_CHEQUE);

  // Complete form state
  const [compRegistryNo, setCompRegistryNo] = useState("");
  const [compRegistryDocUrl, setCompRegistryDocUrl] = useState("");
  const [compPartialRegistry, setCompPartialRegistry] = useState(false);

  const isBooked = data?.purchaseStage === "BOOKED";
  const isBbaSigned = data?.purchaseStage === "BBA_SIGNED";
  const isRegistered = data?.purchaseStage === "REGISTERED";
  const isCompleted = data?.purchaseStage === "COMPLETED";
  const isStaged = isBooked || isBbaSigned || isRegistered;
  const totalPaid = data?.totalPaid ?? 0;
  const totalCost = data?.totalCost ?? 0;
  const balanceDue = Math.max(0, totalCost - totalPaid);
  const payments = data?.payments ?? [];

  async function handlePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    const amount = Number(payAmount);
    if (!amount || amount <= 0) { toast.error("Enter a valid amount"); return; }
    if (amount > balanceDue) { toast.error(`Amount cannot exceed balance (${formatCurrency(balanceDue)})`); return; }
    if (payMode === "CHEQUE" && !payCheque.chequeNo.trim()) { toast.error("Cheque number is required"); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/land-purchases/${data.id}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          paymentMode: payMode,
          referenceNo: payRef || undefined,
          ...(payMode === "CHEQUE" ? {
            chequeNo: payCheque.chequeNo.trim() || undefined,
            chequeDate: payCheque.chequeDate || undefined,
            chequeBank: payCheque.chequeBank.trim() || undefined,
            chequePhotoUrl: payCheque.chequePhotoUrl || undefined,
          } : {}),
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Failed to record payment");
      toast.success(payMode === "CHEQUE" ? "Cheque payment recorded (pending)" : "Payment recorded");
      setShowPayment(false);
      setPayAmount(""); setPayRef(""); setPayCheque(EMPTY_MOBILE_CHEQUE);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleComplete(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    const hasRegistryDoc = !!(data.registryDocumentUrl || compRegistryDocUrl);
    if (!hasRegistryDoc) { toast.error("Registry document is required to complete"); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/land-purchases/${data.id}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          registryDocumentUrl: compRegistryDocUrl || undefined,
          registryNo: compRegistryNo || undefined,
          partialRegistryAllowed: compPartialRegistry || undefined,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Failed to complete");
      toast.success("Land purchase completed");
      setShowComplete(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateProject() {
    if (!data) return;
    const name = await prompt({
      title: "Create project",
      description: "A new project will be created and linked to this land parcel.",
      label: "Project name",
      defaultValue: `${data.sellerName ?? "Land"} Development`,
      confirmLabel: "Create",
    });
    if (name === null || !name.trim()) return;
    setCreateProjectLoading(true);
    try {
      const res = await fetch(`/api/land-purchases/${data.id}/create-project`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "Failed to create project");
      }
      const d = await res.json();
      toast.success("Project created", { description: `${name} has been linked to this land` });
      router.push(`/m/projects/${d.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setCreateProjectLoading(false);
    }
  }

  async function uploadLandDocument(documentType: "ATS" | "BBA" | "REGISTRY", url: string, fileName?: string) {
    if (!data) return;
    setDocUploading(true);
    try {
      const res = await fetch(`/api/land-purchases/${data.id}/document`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentType, documentUrl: url, documentName: fileName }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Upload failed");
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
      const res = await fetch(`/api/land-purchases/payments/${paymentId}/cheque`, {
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

  const [voidPaymentId, setVoidPaymentId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");

  async function handleVoidPayment() {
    if (!voidPaymentId) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/land-purchases/payments/${voidPaymentId}/void`, {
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

  async function handleTogglePossession() {
    if (!data) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/land-purchases/${data.id}/possession`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPossessed: !data.isPossessed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update possession");
      }
      toast.success(data.isPossessed ? "Possession revoked" : "Possession marked");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update possession");
    } finally {
      setSubmitting(false);
    }
  }

  // Sort parcels: PARTITIONED parents last, then by number
  const sortedParcels = useMemo(() => {
    if (!data) return [];
    return [...data.parcels].sort((a, b) => {
      if (a.status === "PARTITIONED" && b.status !== "PARTITIONED") return 1;
      if (a.status !== "PARTITIONED" && b.status === "PARTITIONED") return -1;
      return a.number.localeCompare(b.number);
    });
  }, [data]);

  const sortedUnits = useMemo(() => {
    if (!data) return [];
    return [...data.builtUnits].sort((a, b) => a.unitNumber.localeCompare(b.unitNumber));
  }, [data]);

  if (notFound || !data) {
    return (
      <MobileEmptyState
        icon={MapPin}
        title="Land purchase not found"
        description="This land purchase may have been deleted or doesn't exist."
      />
    );
  }

  const unitShort = AREA_UNIT_SHORT[data.areaUnit] ?? data.areaUnit.toLowerCase();
  const gainPositive = data.stats.valuationGain >= 0;
  const profitPositive = data.stats.soldProfit >= 0;

  const hasBuiltUnits = data.builtUnits.length > 0;

  return (
    <div className="pb-20">
      {/* ── Header ── */}
      <div className="flex items-center gap-2 mb-3">
        <div className="flex-1 min-w-0">
          <p className="text-m-section font-bold truncate" style={{ color: "var(--color-ink-950)" }}>
            {data.location ?? data.sellerName}
          </p>
          <div className="flex items-center gap-1.5 mt-0.5">
            <p className="text-m-label truncate" style={{ color: "var(--color-ink-500)" }}>
              from {data.sellerName}
            </p>
            {data.mode ? (
              <span
                className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
                style={{ color: "var(--color-steel)", backgroundColor: "var(--color-steel-wash)" }}
              >
                {data.mode === "BOOKED" ? "Booked" : MODE_META[data.mode]?.label ?? data.mode}
              </span>
            ) : null}
            {isBooked && (
              <span
                className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
                style={{ color: "var(--color-signal-dark)", backgroundColor: "color-mix(in srgb, var(--color-signal) 12%, transparent)" }}
              >
                Booked — awaiting BBA/ATS
              </span>
            )}
            {isBbaSigned && (
              <span
                className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
                style={{ color: "var(--color-steel)", backgroundColor: "color-mix(in srgb, var(--color-steel) 12%, transparent)" }}
              >
                BBA/ATS signed
              </span>
            )}
            {isRegistered && (
              <span
                className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
                style={{ color: "var(--color-ink-700)", backgroundColor: "var(--color-concrete)" }}
              >
                Registered
              </span>
            )}
            {isCompleted && (
              <span
                className="text-m-caption font-bold uppercase px-1.5 py-0.5 rounded-full"
                style={{ color: "var(--color-go)", backgroundColor: "color-mix(in srgb, var(--color-go) 12%, transparent)" }}
              >
                Completed
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ── Staged purchase banner — payment progress + document status ── */}
      {(isStaged || payments.length > 0) && (
        <div
          className="rounded-[0.5rem] border px-3 py-2.5 mb-3"
          style={{
            borderColor: isBooked ? "color-mix(in srgb, var(--color-signal) 30%, var(--color-line))" : "var(--color-line)",
            backgroundColor: isBooked ? "color-mix(in srgb, var(--color-signal) 5%, var(--color-paper))" : "var(--color-paper)",
          }}
        >
          <div className="flex items-center justify-between mb-1.5">
            <p className="text-m-caption font-bold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>
              Payment Progress
            </p>
            {isStaged && canManage && balanceDue > 0 && (
              <button
                onClick={() => setShowPayment(true)}
                className="text-m-caption font-bold rounded-[0.25rem] px-2 py-0.5 text-m-body press"
                style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
              >
                + Payment
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <div>
              <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Total</p>
              <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>{formatCurrencyCompact(totalCost)}</p>
            </div>
            <div>
              <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Paid</p>
              <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-go)" }}>{formatCurrencyCompact(totalPaid)}</p>
            </div>
            <div>
              <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Balance</p>
              <p className="text-m-body font-bold tabular-nums" style={{ color: balanceDue > 0 ? "var(--color-signal-dark)" : "var(--color-go)" }}>{formatCurrencyCompact(balanceDue)}</p>
            </div>
          </div>
          {/* Progress bar */}
          {totalCost > 0 && (
            <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ backgroundColor: "var(--color-line)" }}>
              <div
                className="h-full rounded-full transition-[width]"
                style={{ width: `${Math.min(100, (totalPaid / totalCost) * 100)}%`, backgroundColor: "var(--color-go)" }}
              />
            </div>
          )}
          {/* Registry doc status */}
          <div className="mt-2 pt-1.5 flex items-center justify-between" style={{ borderTop: "1px solid var(--color-line)" }}>
            <span className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Registry Document</span>
            {data.registryDocumentUrl ? (
              <a href={data.registryDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption font-bold text-m-body press" style={{ color: "var(--color-go)" }}>
                <ExternalLink className="size-2.5" /> Uploaded
              </a>
            ) : (
              <span className="text-m-caption font-bold" style={{ color: "var(--color-signal-dark)" }}>Required to complete</span>
            )}
          </div>
        </div>
      )}

      {/* ── Possession tracking banner ── */}
      <div
        className="rounded-[0.5rem] border px-3 py-2.5 mb-3"
        style={{
          borderColor: data.isPossessed ? "color-mix(in srgb, var(--color-go) 30%, var(--color-line))" : "var(--color-line)",
          backgroundColor: data.isPossessed ? "color-mix(in srgb, var(--color-go) 5%, var(--color-paper))" : "var(--color-paper)",
        }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="size-3.5" style={{ color: data.isPossessed ? "var(--color-go)" : "var(--color-ink-400)" }} />
            <div>
              <p className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                {data.isPossessed ? "Possession Taken" : "Possession Pending"}
              </p>
              {data.possessionDate && (
                <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                  {formatDate(data.possessionDate)}
                  {data.possessionNotes ? ` · ${data.possessionNotes}` : ""}
                </p>
              )}
            </div>
          </div>
          {canManage && (
            <button
              onClick={() => handleTogglePossession()}
              disabled={submitting}
              className="text-m-caption font-bold rounded-[0.25rem] px-2 py-1 text-m-body press disabled:opacity-50"
              style={{
                backgroundColor: data.isPossessed ? "var(--color-line)" : "var(--color-ink-950)",
                color: data.isPossessed ? "var(--color-ink-600)" : "var(--color-paper)",
              }}
            >
              {data.isPossessed ? "Revoke" : "Mark Possessed"}
            </button>
          )}
        </div>
      </div>

      {/* ── Payment Schedule (if exists) ── */}
      {data.paymentSchedule && data.paymentSchedule.items.length > 0 && (
        <div className="mb-3">
          <div className="flex items-center justify-between mb-1.5 px-0.5">
            <p className="text-m-caption font-bold uppercase tracking-wide" style={{ color: "var(--color-steel)" }}>
              Payment Plan
            </p>
            {canManage && isStaged && (
              <button
                onClick={() => setShowSchedule(true)}
                className="text-m-caption font-bold rounded-[0.25rem] px-2 py-0.5 text-m-body press"
                style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
              >
                Edit Plan
              </button>
            )}
          </div>
          <div
            className="rounded-[0.5rem] border overflow-hidden"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          >
            {data.paymentSchedule.items.map((item, i) => {
              const statusColor = mobileStatusColor(item.status);
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-2 px-2.5 py-2"
                  style={i > 0 ? { borderTop: "1px solid var(--color-line)" } : undefined}
                >
                  <span
                    className="grid place-items-center size-6 rounded-full shrink-0 text-m-caption font-bold"
                    style={{ backgroundColor: `color-mix(in srgb, ${statusColor} 12%, transparent)`, color: statusColor }}
                  >
                    {item.installmentNo}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-m-label font-bold" style={{ color: "var(--color-ink-950)" }}>
                      {item.description}
                    </p>
                    <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                      {item.percentage}% of total
                      {item.dueDate ? ` · Due ${formatDate(item.dueDate)}` : ""}
                      {item.status === "PAID" && <span style={{ color: "var(--color-go)" }}> · Paid</span>}
                      {item.status === "PARTIAL" && <span style={{ color: "var(--color-signal-dark)" }}> · Partial ({formatCurrencyCompact(item.paidAmount)})</span>}
                      {item.status === "DUE" && <span style={{ color: "var(--color-stop)" }}> · Due</span>}
                    </p>
                  </div>
                  <p className="text-m-label font-bold tabular-nums shrink-0" style={{ color: statusColor }}>
                    {formatCurrencyCompact(item.amount)}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Payment actions (staged + no schedule + canManage) ── */}
      {isStaged && canManage && !data.paymentSchedule && balanceDue > 0 && (
        <div className="flex gap-2 mb-3">
          <button
            onClick={() => setShowSchedule(true)}
            className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] border text-m-body press"
            style={{ border: "1px dashed var(--color-line)", color: "var(--color-ink-600)" }}
          >
            <CalendarClock className="size-3.5" />
            <span className="text-m-label font-bold">Create Plan</span>
          </button>
          <button
            onClick={() => setShowPayment(true)}
            className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] text-m-body press"
            style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
          >
            <span className="text-m-label font-bold">+ Payment</span>
          </button>
        </div>
      )}

      {/* ── Registry record card — cadastre thumb on left, info on right, full-width bottom ── */}
      <div
        className="relative overflow-hidden rounded-[0.625rem] border mb-3"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        {/* Accent strip — land is a sell-stage asset */}
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{ backgroundColor: "var(--color-stage-sell, var(--color-go))" }}
        />

        {/* Top row: cadastre thumb (left) + registry info (right) */}
        <div className="flex items-start">
          {/* Cadastre plan — square thumbnail on the left, like a profile pic */}
          {sortedParcels.length > 0 ? (
            <button
              onClick={() => setCadastreZoom(true)}
              aria-label="Expand cadastre plan"
              className="shrink-0 border-r flex items-center justify-center text-m-body press relative"
              style={{
                borderColor: "var(--color-line)",
                backgroundColor: "var(--color-paper-2)",
                width: "7.5rem",
                height: "7.5rem",
              }}
            >
              <div className="w-full h-full p-1.5">
                <MobileCadastrePlan parcels={sortedParcels} />
              </div>
              <ZoomIn className="absolute top-1 right-1 size-3 opacity-50" style={{ color: "var(--color-ink-500)" }} />
            </button>
          ) : null}

          {/* Right side — registry info */}
          <div className="flex-1 min-w-0 px-3 py-2">
            {/* Registry no + mode badge */}
            <div className="flex items-center justify-between mb-1">
              <span className="flex items-center gap-0.5 text-m-caption font-mono" style={{ color: "var(--color-ink-500)" }}>
                <ScrollText className="size-2.5" />
                {data.registryNo ? `№ ${data.registryNo}` : "—"}
              </span>
              {data.projectName ? (
                <Link
                  href={`/m/projects/${data.projectId}`}
                  className="flex items-center gap-0.5 text-m-caption font-semibold px-1.5 py-0.5 rounded text-m-body press"
                  style={{ color: "var(--color-steel)", backgroundColor: "var(--color-steel-wash)" }}
                >
                  <Building2 className="size-2.5" />
                  {data.projectName}
                  <ChevronRight className="size-2" />
                </Link>
              ) : (
                <span className="text-m-caption font-semibold px-1.5 py-0.5 rounded" style={{ color: "var(--color-ink-500)", backgroundColor: "var(--color-paper-2)" }}>
                  Standalone
                </span>
              )}
            </div>

            {/* Seller name */}
            <p className="text-m-body font-bold leading-tight truncate" style={{ color: "var(--color-ink-950)" }}>
              {data.sellerName}
            </p>
            {/* Location (left) + phone (right) — same row */}
            <div className="flex items-center justify-between gap-1.5 mt-0.5">
              {data.location ? (
                <p className="text-m-caption flex items-center gap-0.5 truncate" style={{ color: "var(--color-ink-500)" }}>
                  <MapPin className="size-2.5" />
                  {data.location}
                </p>
              ) : <span />}
              {data.sellerContact ? (
                <a
                  href={`tel:${data.sellerContact}`}
                  className="text-m-caption flex items-center gap-0.5 text-m-body press shrink-0"
                  style={{ color: "var(--color-steel)" }}
                >
                  <Phone className="size-2.5" />
                  {data.sellerContact}
                </a>
              ) : null}
            </div>

            {/* Field grid — Date / Area / Cost / Type all in one row, centered */}
            <div className="grid grid-cols-4 gap-1.5 mt-1.5 pt-1.5 border-t text-center" style={{ borderColor: "var(--color-line)" }}>
              <div className="min-w-0">
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  <Calendar className="size-2 inline mr-0.5" />Date
                </p>
                <p className="text-m-caption font-bold tabular-nums truncate" style={{ color: "var(--color-ink-950)" }}>
                  {formatDate(data.purchaseDate)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  <Maximize className="size-2 inline mr-0.5" />Area
                </p>
                <p className="text-m-caption font-bold tabular-nums truncate" style={{ color: "var(--color-ink-950)" }}>
                  {formatNumber(data.totalArea, 0)} {unitShort}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  <IndianRupee className="size-2 inline mr-0.5" />Cost
                </p>
                <p className="text-m-caption font-bold tabular-nums truncate" style={{ color: "var(--color-ink-950)" }}>
                  {formatCurrencyCompact(data.totalCost)}
                </p>
                <p className="text-m-caption tabular-nums truncate" style={{ color: "var(--color-ink-500)" }}>
                  @ {formatCurrency(data.costPerUnit)}/{unitShort}
                </p>
              </div>
              <div className="min-w-0 flex flex-col gap-0.5 items-center">
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  Type
                </p>
                <span className="rounded px-1 py-0.5 text-m-caption font-bold leading-tight whitespace-nowrap"
                  style={{ backgroundColor: "var(--color-concrete)", color: "var(--color-ink-950)" }}>
                  {data.landType === "LEASEHOLD" ? "Leasehold" : "Freehold"}
                </span>
                {data.landType === "LEASEHOLD" && data.leaseType && (
                  <span className="rounded px-1 py-0.5 text-m-caption font-bold leading-tight whitespace-nowrap"
                    style={{ backgroundColor: "var(--color-paper-2)", color: "var(--color-ink-500)" }}>
                    {data.leaseType === "ONE_TIME" ? "One-time" : "Yearly"}
                    {data.leasePeriodYears ? ` · ${data.leasePeriodYears} yr${data.leasePeriodYears !== 1 ? "s" : ""}` : ""}
                  </span>
                )}
                {data.mode === "SUBDIVIDED" && (
                  <span className="rounded px-1 py-0.5 text-m-caption font-bold leading-tight whitespace-nowrap"
                    style={{ backgroundColor: "rgba(100,116,139,0.1)", color: "var(--color-steel)" }}>
                    Sub-divided
                  </span>
                )}
              </div>
            </div>

            {/* Document link — standalone row if present */}
            {data.documentUrl ? (
              <div className="flex items-center justify-end mt-1">
                <a
                  href={data.documentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-0.5 text-m-caption font-semibold text-m-body press"
                  style={{ color: "var(--color-steel)" }}
                >
                  <FileText className="size-2.5" />
                  View deed
                  <ExternalLink className="size-2" />
                </a>
              </div>
            ) : null}
          </div>
        </div>

        {/* Full-width bottom section — cost breakup + messages fill the space below cadastre */}
        <div className="px-3 py-2.5 border-t" style={{ borderColor: "var(--color-line)" }}>
          {/* Cost breakup — full width, right-aligned numbers */}
          {data.baseCost != null && data.baseCost > 0 && (
            <div className="rounded-[0.375rem] border p-2 space-y-0.5"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}>
              <p className="text-m-caption font-bold uppercase mb-0.5" style={{ color: "var(--color-ink-500)" }}>Cost Breakup</p>
<dl className="divide-y" style={{ borderColor: "var(--color-line)" }}>
              <DetailKeyValue label="Base" value={formatCurrency(data.baseCost)} />
              {data.leaseRentAmount != null && data.leaseRentAmount > 0 && (
                <DetailKeyValue label={`Rent (${data.leaseRentPercent}%)`} value={formatCurrency(data.leaseRentAmount)} />
              )}
              {data.gstAmount != null && data.gstAmount > 0 && (
                <DetailKeyValue label={`GST (${data.gstPercent}%)`} value={formatCurrency(data.gstAmount)} />
              )}
              {data.registrationAmount != null && data.registrationAmount > 0 && (
                <DetailKeyValue label={`Registration (${data.registrationPercent}%)`} value={formatCurrency(data.registrationAmount)} />
              )}
              {data.stampDutyAmount != null && data.stampDutyAmount > 0 && (
                <DetailKeyValue label={`Stamp Duty (${data.stampDutyPercent}%)`} value={formatCurrency(data.stampDutyAmount)} />
              )}
              {data.brokerageAmount != null && data.brokerageAmount > 0 && (
                <DetailKeyValue label="Brokerage" value={formatCurrency(data.brokerageAmount)} />
              )}
              {data.legalFees != null && data.legalFees > 0 && (
                <DetailKeyValue label="Legal Fees" value={formatCurrency(data.legalFees)} />
              )}
              {data.otherCharges != null && data.otherCharges > 0 && (
                <DetailKeyValue label="Other Charges" value={formatCurrency(data.otherCharges)} />
              )}
</dl>
              {/* Cost components — arbitrary / recurring / future costs */}
              {data.costComponents?.map((c) => (
                <div
                  key={c.id}
                  role={canManage ? "button" : undefined}
                  tabIndex={canManage ? 0 : undefined}
                  className="flex justify-between text-m-caption cursor-pointer"
                  onKeyDown={canManage ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setEditingCostComp(c); setCostCompOpen(true); } } : undefined}
                  onClick={() => { if (canManage) { setEditingCostComp(c); setCostCompOpen(true); } }}
                >
                  <span style={{ color: "var(--color-ink-500)" }}>
                    {c.label}
                    {c.frequency === "RECURRING" && c.interval && (
                      <span style={{ color: "var(--color-ink-400)" }}> ({MOBILE_INTERVAL_LABELS[c.interval]})</span>
                    )}
                  </span>
                  <strong style={{ color: "var(--color-ink-950)" }} className="tabular-nums text-right">
                    {formatCurrency(c.postedAmount)}
                    {c.frequency === "RECURRING" && c.scheduledTotal > 0 && c.postedAmount !== c.scheduledTotal && (
                      <span style={{ color: "var(--color-ink-400)" }} className="font-normal"> / {formatCurrency(c.scheduledTotal)}</span>
                    )}
                  </strong>
                </div>
              ))}
              <div className="flex justify-between text-m-caption font-bold pt-1 mt-0.5"
                style={{ borderTop: "1px solid var(--color-line)" }}>
                <span style={{ color: "var(--color-ink-950)" }}>Total Land Cost</span>
                <strong style={{ color: "var(--color-ink-950)" }} className="tabular-nums text-right">{formatCurrency(data.totalCost)}</strong>
              </div>
              {canManage && (
                <button
                  type="button"
                  className="mt-1 flex items-center gap-1 text-m-caption font-medium"
                  style={{ color: "var(--color-brand)" }}
                  onClick={() => { setEditingCostComp(null); setCostCompOpen(true); }}
                >
                  <Plus className="size-3" /> Add Cost
                </button>
              )}
            </div>
          )}

          {/* Sub-divided notice — full width */}
          {(() => {
            const childParcels = data.parcels.filter((p) => p.parentParcelId);
            const hasPartitionedParent = data.parcels.some((p) => p.status === "PARTITIONED" || p.childCount > 0);
            if (data.mode === "SUBDIVIDED" || (childParcels.length > 0 && hasPartitionedParent)) {
              const plotNumbers = childParcels.map((p) => p.number).join(", ");
              return (
                <div className="mt-1.5 rounded-[0.375rem] border px-3 py-2 text-m-label leading-snug"
                  style={{
                    borderColor: "var(--color-line)",
                    backgroundColor: "rgba(100,116,139,0.1)",
                    color: "var(--color-steel)",
                  }}>
                  <Layers className="inline mr-0.5 size-3" />
                  <strong>This land has been sub-divided.</strong> The original whole land no longer exists — it has been converted into {childParcels.length} separate plots:{" "}
                  <strong>{plotNumbers}</strong>. Each plot is now an independent parcel with its own identity, status, and valuation.
                </div>
              );
            }
            return null;
          })()}
        </div>
      </div>

      {/* ── Cadastre zoom popup — click to enlarge, click anywhere to close ── */}
      {cadastreZoom && sortedParcels.length > 0 ? (
        <MobileModalSheet
          open
          onClose={() => setCadastreZoom(false)}
          label="Cadastre plan"
          align="center"
          className="rounded-[0.75rem] border p-4 !max-w-[20rem]"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          contentStyle={{ backgroundColor: "color-mix(in srgb, var(--color-ink-950) 60%, transparent)" }}
        >
            <div className="flex items-center justify-between mb-2">
              <p className="text-m-body font-bold uppercase tracking-wide" style={{ color: "var(--color-ink-600)" }}>
                Cadastre Plan
              </p>
              <button onClick={() => setCadastreZoom(false)} aria-label="Close cadastre plan" className="text-m-body press">
                <X className="size-4" style={{ color: "var(--color-ink-500)" }} />
              </button>
            </div>
            <div
              className="rounded-[0.625rem] border p-3 mb-2"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
            >
              <MobileCadastrePlan parcels={sortedParcels} />
            </div>
            {/* Legend */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {[
                { label: "Available", color: "var(--color-go)", show: data.stats.availableCount > 0 },
                { label: "Hold", color: "var(--color-signal-dark)", show: data.stats.holdCount > 0 },
                { label: "Sold", color: "var(--color-stop)", show: data.stats.soldCount > 0 },
                { label: "Partitioned", color: "var(--color-steel)", show: sortedParcels.some((p) => p.status === "PARTITIONED") },
              ].filter((it) => it.show).map((it) => (
                <span key={it.label} className="flex items-center gap-1 text-m-caption font-semibold" style={{ color: "var(--color-ink-500)" }}>
                  <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: it.color, opacity: 0.6 }} />
                  {it.label}
                </span>
              ))}
            </div>
        </MobileModalSheet>
      ) : null}

      {/* ── Cadastre legend — compact row below the card ── */}
      {sortedParcels.length > 0 ? (
        <div className="flex items-center gap-2.5 mb-3 px-1">
          {[
            { label: "Available", color: "var(--color-go)", show: data.stats.availableCount > 0 },
            { label: "Hold", color: "var(--color-signal-dark)", show: data.stats.holdCount > 0 },
            { label: "Sold", color: "var(--color-stop)", show: data.stats.soldCount > 0 },
            { label: "Partitioned", color: "var(--color-steel)", show: sortedParcels.some((p) => p.status === "PARTITIONED") },
          ].filter((it) => it.show).map((it) => (
            <span key={it.label} className="flex items-center gap-0.5 text-m-caption font-semibold" style={{ color: "var(--color-ink-500)" }}>
              <span
                className="h-1.5 w-1.5 rounded-sm"
                style={{ backgroundColor: it.color, opacity: 0.6 }}
              />
              {it.label}
            </span>
          ))}
        </div>
      ) : null}

      {/* ── KPI banner — 4 values ── */}
      <div
        className="grid grid-cols-4 gap-1.5 rounded-[0.5rem] border mb-3 overflow-hidden"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        <KpiCell
          label="Unsold"
          value={formatCurrencyCompact(data.stats.unsoldValue)}
        />
        <KpiCell
          label="Gain"
          value={`${gainPositive ? "+" : ""}${formatCurrencyCompact(data.stats.valuationGain)}`}
          tone={gainPositive ? "positive" : "negative"}
        />
        <KpiCell
          label="Avail"
          value={`${data.stats.availableCount}`}
          sub={`${formatNumber(data.stats.availableArea, 0)} ${unitShort}`}
        />
        <KpiCell
          label="Profit"
          value={`${profitPositive ? "+" : ""}${formatCurrencyCompact(data.stats.soldProfit)}`}
          tone={profitPositive ? "positive" : "negative"}
          sub={data.stats.soldCount > 0 ? `${data.stats.soldCount} sold` : undefined}
        />
      </div>

      {/* ── View toggle: Parcels vs Built Units ── */}
      {hasBuiltUnits ? (
        <div
          className="flex gap-1 rounded-[0.625rem] border p-1 mb-3"
          style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
        >
          <button
            onClick={() => setView("parcels")}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[0.5rem] text-m-body font-bold transition-colors press"
            style={{
              backgroundColor: view === "parcels" ? "var(--color-ink-950)" : "transparent",
              color: view === "parcels" ? "var(--color-paper)" : "var(--color-ink-500)",
            }}
          >
            <Layers className="size-3.5" />
            Parcels ({sortedParcels.length})
          </button>
          <button
            onClick={() => setView("units")}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-[0.5rem] text-m-body font-bold transition-colors press"
            style={{
              backgroundColor: view === "units" ? "var(--color-ink-950)" : "transparent",
              color: view === "units" ? "var(--color-paper)" : "var(--color-ink-500)",
            }}
          >
            <Home className="size-3.5" />
            Built Units ({sortedUnits.length})
          </button>
        </div>
      ) : null}

      {/* ── Parcels view ── `id="parcels"` is the NextActionCard target */}
      {view === "parcels" ? (
        <div id="parcels" className="mb-4">
          {!hasBuiltUnits ? (
            <p className="text-m-label font-bold uppercase tracking-wide mb-2" style={{ color: "var(--color-ink-600)" }}>
              Parcels ({sortedParcels.length})
            </p>
          ) : null}

          {sortedParcels.length === 0 ? (
            <MobileEmptyState
              icon={Layers}
              title="No parcels"
              size="compact"
            />
          ) : (
            <div className="flex flex-col gap-2">
              {sortedParcels.map((p) => (
                <ParcelCard
                  key={p.id}
                  parcel={p}
                  unitShort={unitShort}
                  canManage={canManage}
                  canPartition={canPartition}
                  canSell={canSell}
                  customers={customers}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ── Built Units view ── */}
      {view === "units" && hasBuiltUnits ? (
        <div className="mb-4">
          {sortedUnits.length === 0 ? (
            <MobileEmptyState
              icon={Home}
              title="No built units"
              size="compact"
            />
          ) : (
            <div className="flex flex-col gap-2">
              {sortedUnits.map((u) => (
                <BuiltUnitCard key={u.id} unit={u} unitShort={unitShort} />
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* ── Sales section ── */}
      {data.sales.length > 0 ? (
        <div className="mb-4">
          <p className="text-m-label font-bold uppercase tracking-wide mb-2" style={{ color: "var(--color-ink-600)" }}>
            Sales ({data.sales.length})
          </p>
          <div className="flex flex-col gap-2">
            {data.sales.map((s) => (
              <SaleCard key={s.id} sale={s} />
            ))}
          </div>
        </div>
      ) : null}

      {/* ── Payments + Documents section (staged purchase) ── */}
      {(isStaged || payments.length > 0) && (
        <div className="mb-4">
          {/* Payments list */}
          <p className="text-m-caption font-bold uppercase tracking-wide mb-1.5 px-0.5" style={{ color: "var(--color-steel)" }}>
            Payments ({payments.length})
          </p>
          {payments.length > 0 && (
            <div
              className="rounded-[0.5rem] border overflow-hidden mb-3"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            >
              {payments.map((p, i) => (
                <div
                  key={p.id}
                  className="flex items-center gap-2 px-2.5 py-2"
                  style={i > 0 ? { borderTop: "1px solid var(--color-line)" } : undefined}
                >
                  <span
                    className="grid place-items-center size-6 rounded-full shrink-0"
                    style={{ backgroundColor: (p.status === "VOID" || p.chequeStatus === "BOUNCED") ? "color-mix(in srgb, var(--color-stop) 12%, transparent)" : p.chequeStatus === "PENDING" ? "color-mix(in srgb, var(--color-signal) 12%, transparent)" : "color-mix(in srgb, var(--color-go) 12%, transparent)" }}
                  >
                    <Banknote className="size-3" style={{ color: (p.status === "VOID" || p.chequeStatus === "BOUNCED") ? "var(--color-stop)" : p.chequeStatus === "PENDING" ? "var(--color-signal-dark)" : "var(--color-go)" }} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-m-label font-bold" style={{ color: "var(--color-ink-950)" }}>
                      {p.paymentMode.replace("_", " ")}
                      {p.referenceNo ? ` · ${p.referenceNo}` : ""}
                      {p.status === "VOID" ? " · Void" : ""}
                    </p>
                    <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                      {formatDate(p.paymentDate)}
                      {p.chequeStatus === "PENDING" && p.status !== "VOID" && <span style={{ color: "var(--color-signal-dark)" }}> · Cheque Pending</span>}
                      {p.chequeStatus === "CLEARED" && p.status !== "VOID" && <span style={{ color: "var(--color-go)" }}> · Cleared</span>}
                      {p.chequeStatus === "BOUNCED" && p.status !== "VOID" && <span style={{ color: "var(--color-stop)" }}> · Bounced</span>}
                    </p>
                  </div>
                  <p className="text-m-label font-bold tabular-nums shrink-0" style={{ color: (p.status === "VOID" || p.chequeStatus === "BOUNCED") ? "var(--color-stop)" : "var(--color-go)", textDecoration: p.status === "VOID" ? "line-through" : "none" }}>
                    {formatCurrencyCompact(p.amount)}
                  </p>
                  {canManage && p.chequeStatus === "PENDING" && p.status !== "VOID" && (
                    <div className="flex gap-1 shrink-0">
                      <button
                        onClick={() => { if (window.confirm("Mark this cheque as cleared? Confirm the funds have settled — this cannot be undone.")) handleChequeAction(p.id, "clear"); }}
                        disabled={submitting}
                        className="rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                        style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
                      >
                        Clear
                      </button>
                      <button
                        onClick={() => { if (window.confirm("Mark this cheque as bounced? The payment is reversed and the balance reopens.")) handleChequeAction(p.id, "bounce"); }}
                        disabled={submitting}
                        className="rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                        style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}
                      >
                        Bounce
                      </button>
                    </div>
                  )}
                  {canManage && p.status !== "VOID" && p.chequeStatus !== "PENDING" && (
                    <button
                      onClick={() => { setVoidPaymentId(p.id); setVoidReason(""); }}
                      disabled={submitting}
                      className="shrink-0 rounded-[0.25rem] px-1.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                      style={{ color: "var(--color-stop)", backgroundColor: "color-mix(in srgb, var(--color-stop) 10%, transparent)" }}
                    >
                      Void
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Document uploads — ATS + BBA + Registry — `id="documents"` is the NextActionCard target */}
          <p className="text-m-caption font-bold uppercase tracking-wide mb-1.5 px-0.5" style={{ color: "var(--color-steel)" }}>
            Purchase Documents
          </p>
          <div
            id="documents"
            className="rounded-[0.5rem] border overflow-hidden mb-3"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
          >
            {/* ATS */}
            <div className="px-2.5 py-2" style={{ borderBottom: "1px solid var(--color-line)" }}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                  Agreement to Sell (ATS)
                </span>
                {data.atsDocumentUrl ? (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
                ) : (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-400)" }}>Optional</span>
                )}
              </div>
              {data.atsDocumentUrl ? (
                <a href={data.atsDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                  <ExternalLink className="size-2.5" />
                  <span className="truncate">{data.atsDocumentName || "View ATS"}</span>
                </a>
              ) : canManage ? (
                <MobileDocUploader
                  url=""
                  label="Upload ATS"
                  onUpload={(url, name) => uploadLandDocument("ATS", url, name)}
                />
              ) : (
                <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
              )}
            </div>
            {/* BBA */}
            <div className="px-2.5 py-2" style={{ borderBottom: "1px solid var(--color-line)" }}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                  Builder Buyer Agreement (BBA)
                </span>
                {data.bbaDocumentUrl ? (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
                ) : (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-400)" }}>Optional</span>
                )}
              </div>
              {data.bbaDocumentUrl ? (
                <a href={data.bbaDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                  <ExternalLink className="size-2.5" />
                  <span className="truncate">{data.bbaDocumentName || "View BBA"}</span>
                </a>
              ) : canManage ? (
                <MobileDocUploader
                  url=""
                  label="Upload BBA"
                  onUpload={(url, name) => uploadLandDocument("BBA", url, name)}
                />
              ) : (
                <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
              )}
            </div>
            {/* Registry */}
            <div className="px-2.5 py-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>
                  Registry Document
                </span>
                {data.registryDocumentUrl ? (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-go)" }}>Uploaded</span>
                ) : (
                  <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-signal-dark)" }}>Required</span>
                )}
              </div>
              {data.registryDocumentUrl ? (
                <a href={data.registryDocumentUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-m-caption text-m-body press" style={{ color: "var(--color-ink-600)" }}>
                  <ExternalLink className="size-2.5" />
                  <span className="truncate">{data.registryDocumentName || "View Registry"}</span>
                </a>
              ) : canManage ? (
                <MobileDocUploader
                  url=""
                  label="Upload Registry Document"
                  required
                  onUpload={(url, name) => uploadLandDocument("REGISTRY", url, name)}
                />
              ) : (
                <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Not uploaded</p>
              )}
            </div>
          </div>
          {docUploading && <p className="text-m-caption mb-2" style={{ color: "var(--color-ink-500)" }}>Uploading…</p>}

          {/* Additional attachments — generic polymorphic document store */}
          <div className="rounded-[0.5rem] border p-2.5 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
            <AttachmentList
              entityType="LandPurchase"
              entityId={data.id}
              maxAttachments={20}
              extraDocuments={[
                { url: data.atsDocumentUrl, label: "ATS Document", category: "ATS" },
                { url: data.registryDocumentUrl, label: "Registry Document", category: "Registry" },
                { url: data.documentUrl, label: "Purchase Document", category: "Purchase" },
              ]}
            />
          </div>

          {/* Complete + Payment actions — `id="payment"` is the NextActionCard target */}
          {isStaged && canManage && (
            <div id="payment" className="flex gap-2 mb-2">
              <button
                onClick={() => setShowPayment(true)}
                className="flex-1 flex items-center justify-center gap-1.5 h-10 rounded-[0.5rem] border text-m-body press"
                style={{ borderColor: "var(--color-line)", color: "var(--color-ink-700)", backgroundColor: "var(--color-paper)" }}
              >
                <span className="text-m-label font-bold">+ Payment</span>
              </button>
              <button
                onClick={() => setShowComplete(true)}
                className="flex-1 flex items-center justify-center gap-1.5 h-10 rounded-[0.5rem] text-m-body press"
                style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
              >
                <CheckCircle2 className="size-3.5" />
                <span className="text-m-body font-bold">Complete</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Legal documents section ── */}
      <div className="mb-4">
        <MobileLegalDocsSection
          docs={data.legalDocs ?? []}
          landPurchaseId={data.id}
          canManage={canManageLegal}
          context="LAND"
        />
      </div>

      {/* ── Un-divide action — only for OWNER/ADMIN (canPartition) when land is sub-divided ── */}
      {canPartition && (() => {
        const partitionedParent = data.parcels.find((p) => p.status === "PARTITIONED");
        if (!partitionedParent) return null;
        return (
          <div className="mb-3">
            <button
              onClick={async () => {
                const ok = await confirm({
                  title: "Un-divide this land?",
                  description: `This will remove all ${partitionedParent.childCount} sub-parcels and restore the original whole plot "${partitionedParent.number}" to Available. This cannot be undone if any sub-parcel has been sold.`,
                  confirmLabel: "Un-divide",
                  variant: "destructive",
                });
                if (!ok) return;
                fetch("/api/land-parcels", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "unpartition", parentParcelId: partitionedParent.id }),
                })
                  .then((r) => r.json())
                  .then((r) => {
                    if (r.error) throw new Error(r.error);
                    toast.success("Land un-divided — original plot restored");
                    router.refresh();
                  })
                  .catch((e) => toast.error(e instanceof Error ? e.message : "Failed to un-divide"));
              }}
              className="w-full flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] border text-m-label font-semibold text-m-body press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "rgba(100,116,139,0.1)", color: "var(--color-steel)" }}
            >
              <Split className="size-3 rotate-180" />
              Un-divide Land
            </button>
          </div>
        );
      })()}

      {/* ── Purchase actions ── */}
      {canManage ? (
        <div className="flex gap-2 mt-4">
          <button
            onClick={() => setShowEdit(true)}
            className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] border text-m-label font-semibold text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-700)" }}
          >
            <Pencil className="size-3" />
            Edit
          </button>
          {canManage && !data?.projectId ? (
            <button
              onClick={handleCreateProject}
              disabled={createProjectLoading}
              className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] border text-m-label font-semibold text-m-body press disabled:opacity-50"
              style={{ borderColor: "var(--color-steel)", backgroundColor: "var(--color-steel-wash)", color: "var(--color-steel)" }}
            >
              {createProjectLoading ? <Loader2 className="size-3 animate-spin" /> : <Building2 className="size-3" />}
              Create Project
            </button>
          ) : null}
          <button
            onClick={async () => {
              const ok = await confirm({
                title: "Archive land purchase?",
                description: "All parcels will be archived too.",
                confirmLabel: "Archive",
                variant: "destructive",
              });
              if (!ok) return;
              fetch(`/api/land-purchases/${data.id}`, { method: "DELETE" })
                .then((r) => r.json())
                .then((r) => {
                  if (r.error) throw new Error(r.error);
                  toast.success("Land purchase archived");
                  router.push("/m/real-estate?tab=land");
                })
                .catch((e) => toast.error(e instanceof Error ? e.message : "Failed to archive"));
            }}
            className="flex-1 flex items-center justify-center gap-1.5 h-9 rounded-[0.5rem] border text-m-label font-semibold text-m-body press"
            style={{ borderColor: "var(--color-line)", color: "var(--color-stop)" }}
          >
            <Trash2 className="size-3" />
            Archive
          </button>
        </div>
      ) : null}

      {/* ── Edit form ── */}
      {showEdit ? (
        <MobileLandEditForm
          land={data}
          onClose={() => setShowEdit(false)}
        />
      ) : null}

      {/* ── Cost component dialog ── */}
      {costCompOpen && (
        <MobileLandCostComponentDialog
          landPurchaseId={data.id}
          editing={editingCostComp}
          onClose={() => { setCostCompOpen(false); setEditingCostComp(null); }}
        />
      )}

      {/* ── Payment modal ── */}
      {showPayment ? (
        <LandModal onClose={() => setShowPayment(false)} title="Record Payment">
          <form onSubmit={handlePayment} className="flex flex-col gap-3">
            <div className="grid grid-cols-3 gap-1.5 rounded-[0.375rem] border p-2" style={{ borderColor: "var(--color-line)" }}>
              <div>
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Total</p>
                <p className="text-m-label font-bold tabular-nums">{formatCurrencyCompact(totalCost)}</p>
              </div>
              <div>
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Paid</p>
                <p className="text-m-label font-bold tabular-nums" style={{ color: "var(--color-go)" }}>{formatCurrencyCompact(totalPaid)}</p>
              </div>
              <div>
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Balance</p>
                <p className="text-m-label font-bold tabular-nums" style={{ color: "var(--color-signal-dark)" }}>{formatCurrencyCompact(balanceDue)}</p>
              </div>
            </div>
            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Payment Details
              </p>
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <div>
                  <label className="text-m-caption font-semibold uppercase tracking-wide" style={{ color: "var(--color-ink-500)" }}>Amount *</label>
                  <input aria-label="Pay Amount"
                    type="number" inputMode="decimal" step="0.01" min="0" max={balanceDue}
                    value={payAmount} onChange={(e) => setPayAmount(e.target.value)}
                    placeholder={balanceDue.toFixed(2)} required autoFocus
                    className="w-full h-7 px-1 text-m-caption font-bold tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }}
                  />
                </div>
                <div className="pl-2">
                  <EnumSelect
                    label="Mode"
                    value={payMode}
                    onChange={(v) => setPayMode(v)}
                    options={[
                      { value: "CASH", label: "CASH" },
                      { value: "BANK_TRANSFER", label: "BANK TRANSFER" },
                      { value: "CHEQUE", label: "CHEQUE" },
                      { value: "UPI", label: "UPI" },
                      { value: "OTHER", label: "OTHER" },
                    ]}
                  />
                </div>
              </div>
              <div>
                <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>Reference</label>
                <input aria-label="Cheque / UTR no"
                  type="text" value={payRef} onChange={(e) => setPayRef(e.target.value)}
                  placeholder="Cheque / UTR no."
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                />
              </div>
              {payMode === "CHEQUE" && <MobileChequeFields value={payCheque} onChange={setPayCheque} />}
            </div>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setShowPayment(false)}
                className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}>
                Cancel
              </button>
              <button type="submit" disabled={submitting}
                className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
                style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}>
                {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Record"}
              </button>
            </div>
          </form>
        </LandModal>
      ) : null}

      {/* ── Complete purchase modal ── */}
      {showComplete ? (
        <LandModal onClose={() => setShowComplete(false)} title="Complete Land Purchase">
          <form onSubmit={handleComplete} className="flex flex-col gap-3">
            <p className="text-m-caption rounded-[0.375rem] px-2.5 py-1.5" style={{ backgroundColor: "color-mix(in srgb, var(--color-go) 8%, var(--color-paper))", color: "var(--color-ink-700)" }}>
              Completing the purchase marks all parcels as AVAILABLE and creates an ownership certificate.
            </p>
            <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                Registry Details
              </p>
              <div>
                <label className="block text-m-caption font-bold mb-0" style={{ color: "var(--color-ink-700)" }}>Registry No.</label>
                <input aria-label="Omp Registry No"
                  type="text" value={compRegistryNo} onChange={(e) => setCompRegistryNo(e.target.value)}
                  placeholder="e.g. SR-1234/2025"
                  className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                />
              </div>
              <div>
                <label className="text-m-caption font-semibold uppercase tracking-wide block mb-1" style={{ color: "var(--color-signal-dark)" }}>
                  Registry Document — required *
                </label>
                <MobileDocUploader
                  url={data.registryDocumentUrl || compRegistryDocUrl}
                  fileName={data.registryDocumentName}
                  label="Upload Registry Document"
                  required
                  onUpload={(url) => setCompRegistryDocUrl(url)}
                  onRemove={() => setCompRegistryDocUrl("")}
                />
                {!data.registryDocumentUrl && !compRegistryDocUrl && (
                  <p className="text-m-caption mt-1" style={{ color: "var(--color-signal-dark)" }}>
                    Purchase cannot be completed without the registry document.
                  </p>
                )}
              </div>
              {balanceDue > 0 && (
                <label className="flex items-center gap-2 rounded-[0.375rem] border px-2.5 py-2" style={{ borderColor: "var(--color-line)" }}>
                  <input
                    type="checkbox"
                    checked={compPartialRegistry}
                    onChange={(e) => setCompPartialRegistry(e.target.checked)}
                    className="size-3.5"
                  />
                  <span className="text-m-caption" style={{ color: "var(--color-ink-700)" }}>
                    Allow partial registry — complete with {formatCurrencyCompact(balanceDue)} balance due
                  </span>
                </label>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setShowComplete(false)}
                className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}>
                Cancel
              </button>
              <button type="submit" disabled={submitting}
                className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
                style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}>
                {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Complete"}
              </button>
            </div>
          </form>
        </LandModal>
      ) : null}

      {/* ── Payment Schedule modal ── */}
      {showSchedule && data ? (
        <LandPaymentScheduleModal
          landPurchaseId={data.id}
          balanceDue={balanceDue}
          existingSchedule={data.paymentSchedule}
          onClose={() => setShowSchedule(false)}
          onSaved={() => { setShowSchedule(false); router.refresh(); }}
        />
      ) : null}

      {/* ── Void payment dialog ── */}
      {voidPaymentId ? (
        <LandModal onClose={() => !submitting && setVoidPaymentId(null)} title="Void Payment?">
          <p className="text-m-body mb-3" style={{ color: "var(--color-ink-700)" }}>
            The payment is marked void and its accounting entry reversed — the amount comes back as still due. The record stays for audit.
          </p>
          <input aria-label="Void Reason"
            type="text"
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Reason (optional) — e.g. wrong amount keyed"
            className="mb-3 w-full rounded-[0.5rem] border px-3 py-2 text-m-body outline-none"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          />
          <div className="flex gap-2">
            <button type="button" onClick={() => setVoidPaymentId(null)} disabled={submitting}
              className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold press"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}>
              Keep Payment
            </button>
            <button type="button" onClick={handleVoidPayment} disabled={submitting}
              className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}>
              {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Void Payment"}
            </button>
          </div>
        </LandModal>
      ) : null}

      {confirmDialog}
      {promptDialog}
    </div>
  );
}

/* ─── Land Modal (bottom sheet) ─── */
function LandModal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <MobileDialog open={true} onClose={onClose} title={title}>
      {children}
    </MobileDialog>
  );
}

/* ─── KPI cell ─── */
function KpiCell({
  label, value, sub, tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "positive" | "negative";
}) {
  return (
    <div className="p-2 text-center border-r last:border-r-0" style={{ borderColor: "var(--color-line)" }}>
      <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
        {label}
      </p>
      <p
        className="text-m-body font-bold tabular-nums leading-tight mt-0.5"
        style={{ color: tone === "positive" ? "var(--color-go)" : tone === "negative" ? "var(--color-stop)" : "var(--color-ink-950)" }}
      >
        {value}
      </p>
      {sub ? (
        <p className="text-m-caption tabular-nums" style={{ color: "var(--color-ink-500)" }}>
          {sub}
        </p>
      ) : null}
    </div>
  );
}

/* ─── Parcel card — the core unit of land management ─── */
function ParcelCard({
  parcel: p,
  unitShort,
  canManage,
  canPartition,
  canSell,
  customers,
}: {
  parcel: Parcel;
  unitShort: string;
  canManage: boolean;
  canPartition: boolean;
  canSell: boolean;
  customers: Customer[];
}) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [acting, setActing] = useState<string | null>(null);
  const [showPartition, setShowPartition] = useState(false);
  const [showSell, setShowSell] = useState(false);
  const [showValuate, setShowValuate] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  // When a parcel has been sold (salePrice != null), override the status
  // badge to "Sold" regardless of the raw DB status field — the DB status
  // may still be AVAILABLE/HOLD if markAssetStatus wasn't called.
  const isSold = p.salePrice != null;
  const effectiveStatus = isSold ? "SOLD" : p.status;
  const meta = STATUS_META[effectiveStatus] ?? STATUS_META.AVAILABLE;
  const StatusIcon = meta!.icon;
  const isPartitioned = p.status === "PARTITIONED";
  const isAvailable = p.status === "AVAILABLE" && !isSold;

  const gain = p.currentValuation - p.acquisitionCost;
  const gainPct = p.acquisitionCost > 0 ? Math.round((gain / p.acquisitionCost) * 100) : 0;

  const handleStatusToggle = async () => {
    const newStatus = isAvailable ? "HOLD" : "AVAILABLE";
    const action = newStatus === "HOLD" ? "hold" : "release";
    setActing("status");
    try {
      const res = await fetch(`/api/land-parcels/${p.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to change status");
      }
      toast.success(newStatus === "HOLD" ? "Parcel put on hold" : "Parcel released");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setActing(null);
    }
  };

  const handleDelete = async () => {
    setActing("delete");
    try {
      const res = await fetch(`/api/land-parcels/${p.id}`, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to delete");
      }
      toast.success("Parcel deleted");
      setShowDelete(false);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setActing(null);
    }
  };

  return (
    <div
      className="relative overflow-hidden rounded-[0.5rem] border"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      {/* Status accent strip */}
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 w-[3px]"
        style={{ backgroundColor: meta!.color }}
      />

      <div className="px-3.5 py-2.5">
        {/* ── Top: number + status ── */}
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-1.5">
            <p className="text-m-section font-bold font-mono" style={{ color: "var(--color-ink-950)" }}>
              {p.number}
            </p>
            {p.parentParcelNumber ? (
              <span className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                from {p.parentParcelNumber}
              </span>
            ) : null}
            {p.isInfrastructure ? (
              <span className="text-m-caption font-semibold px-1 py-0.5 rounded" style={{ color: "var(--color-steel)", backgroundColor: "var(--color-paper-2)" }}>
                INFRA
              </span>
            ) : null}
            {p.purpose && PURPOSE_META[p.purpose] && !isSold ? (
              <span
                className="flex items-center gap-0.5 text-m-caption font-semibold px-1 py-0.5 rounded"
                style={{ color: PURPOSE_META[p.purpose]!.color, backgroundColor: `color-mix(in srgb, ${PURPOSE_META[p.purpose]!.color} 10%, transparent)` }}
              >
                {(() => { const Icon = PURPOSE_META[p.purpose]!.icon; return <Icon className="size-2" />; })()}
                {PURPOSE_META[p.purpose]!.label}
              </span>
            ) : null}
          </div>
          <span
            className="flex items-center gap-0.5 text-m-caption font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full"
            style={{ color: meta!.color, backgroundColor: `color-mix(in srgb, ${meta!.color} 12%, transparent)` }}
          >
            <StatusIcon className="size-2.5" />
            {meta!.label}
          </span>
        </div>

        {/* ── Stats row ── */}
        <div className="flex items-center gap-3">
          {/* Area */}
          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Area
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {formatNumber(p.area, 0)} {unitShort}
            </p>
          </div>

          <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />

          {/* Cost */}
          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Cost
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-500)" }}>
              {formatCurrencyCompact(p.acquisitionCost)}
            </p>
          </div>

          <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />

          {/* Value */}
          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Value
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {formatCurrencyCompact(p.currentValuation)}
            </p>
          </div>

          {/* Asking */}
          {p.askingPrice ? (
            <>
              <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />
              <div>
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  Asking
                </p>
                <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-go)" }}>
                  {formatCurrencyCompact(p.askingPrice)}
                </p>
              </div>
            </>
          ) : null}

          {/* Gain */}
          <div className="ml-auto text-right">
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Gain
            </p>
            <p
              className="text-m-body font-bold tabular-nums flex items-center justify-end gap-0.5"
              style={{ color: gain >= 0 ? "var(--color-go)" : "var(--color-stop)" }}
            >
              {gain >= 0 ? <TrendingUp className="size-2.5" /> : <TrendingDown className="size-2.5" />}
              {gainPct > 0 ? "+" : ""}{gainPct}%
            </p>
          </div>
        </div>

        {/* ── Sale info (if sold) ── */}
        {isSold ? (
          <div
            className="mt-2 pt-2 border-t flex items-center gap-2 text-m-caption"
            style={{ borderColor: "var(--color-line)" }}
          >
            <DollarSign className="size-2.5" style={{ color: "var(--color-go)" }} />
            <span style={{ color: "var(--color-ink-700)" }}>
              Sold to {p.customerName} for {formatCurrency(p.salePrice!)}
            </span>
            <span className="ml-auto font-mono" style={{ color: "var(--color-ink-500)" }}>
              {p.saleNumber}
            </span>
          </div>
        ) : null}

        {/* ── Partitioned children count + un-divide button (OWNER/ADMIN only) ── */}
        {isPartitioned ? (
          <div
            className="mt-2 pt-2 border-t flex items-center gap-1.5 text-m-caption"
            style={{ borderColor: "var(--color-line)", color: "var(--color-ink-500)" }}
          >
            <Split className="size-2.5" />
            Split into {p.childCount} sub-parcels
            {canPartition ? (
              <button
                onClick={async () => {
                  const ok = await confirm({
                    title: "Un-divide parcel?",
                    description: `This will remove all ${p.childCount} sub-parcels and restore "${p.number}" to Available.`,
                    confirmLabel: "Un-divide",
                    variant: "destructive",
                  });
                  if (!ok) return;
                  setActing("unpartition");
                  fetch("/api/land-parcels", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "unpartition", parentParcelId: p.id }),
                  })
                    .then((r) => r.json())
                    .then((r) => {
                      if (r.error) throw new Error(r.error);
                      toast.success("Parcel un-divided — original plot restored");
                      router.refresh();
                    })
                    .catch((e) => toast.error(e instanceof Error ? e.message : "Failed to un-divide"))
                    .finally(() => setActing(null));
                }}
                disabled={acting === "unpartition"}
                className="ml-auto flex items-center gap-0.5 text-m-caption font-bold px-1.5 py-0.5 rounded text-m-body press"
                style={{ color: "var(--color-steel)", backgroundColor: "rgba(100,116,139,0.1)" }}
              >
                {acting === "unpartition" ? <Loader2 className="size-2.5 animate-spin" /> : <Split className="size-2.5 rotate-180" />}
                Un-divide
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* ── Action bar ── */}
      {!isPartitioned && !isSold && (canManage || canPartition || canSell) ? (
        <ActionBar>
          <div
            className="flex items-center gap-1 px-2.5 py-1.5 border-t"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}
          >
            {/* Hold / Release */}
            {canManage ? (
              <button
                onClick={handleStatusToggle}
                disabled={acting === "status"}
                className="flex items-center gap-0.5 text-m-label font-semibold px-2 py-1 rounded text-m-body press"
                style={{
                  color: isAvailable ? "var(--color-signal-dark)" : "var(--color-go)",
                  backgroundColor: `color-mix(in srgb, ${isAvailable ? "var(--color-signal)" : "var(--color-go)"} 10%, transparent)`,
                }}
              >
                {acting === "status" ? <Loader2 className="size-2.5 animate-spin" /> : isAvailable ? <PauseCircle className="size-2.5" /> : <CheckCircle2 className="size-2.5" />}
                {isAvailable ? "Hold" : "Release"}
              </button>
            ) : null}

            {/* Valuate */}
            {canManage ? (
              <button
                onClick={() => setShowValuate(true)}
                className="flex items-center gap-0.5 text-m-label font-semibold px-2 py-1 rounded text-m-body press"
                style={{ color: "var(--color-ink-600)", backgroundColor: "var(--color-paper)" }}
              >
                <Tag className="size-2.5" />
                Valuate
              </button>
            ) : null}

            {/* Partition */}
            {canPartition ? (
              <button
                onClick={() => setShowPartition(true)}
                className="flex items-center gap-0.5 text-m-label font-semibold px-2 py-1 rounded text-m-body press"
                style={{ color: "var(--color-steel)", backgroundColor: "var(--color-paper)" }}
              >
                <Split className="size-2.5" />
                Partition
              </button>
            ) : null}

            {/* Sell */}
            {canSell ? (
              <button
                onClick={() => setShowSell(true)}
                className="flex items-center gap-0.5 text-m-label font-semibold px-2 py-1 rounded text-m-body press ml-auto"
                style={{ color: "var(--color-go)", backgroundColor: `color-mix(in srgb, var(--color-go) 10%, transparent)` }}
              >
                <DollarSign className="size-2.5" />
                Sell
              </button>
            ) : null}

            {/* Delete */}
            {canManage ? (
              <button
                onClick={() => setShowDelete(true)}
                aria-label="Delete parcel"
                className="flex items-center gap-0.5 text-m-label font-semibold px-2 py-1 rounded text-m-body press"
                style={{ color: "var(--color-stop)" }}
              >
                <Trash2 className="size-2.5" />
              </button>
            ) : null}
          </div>
        </ActionBar>
      ) : null}

      {/* ── Partition bottom-sheet ── */}
      {showPartition ? (
        <PartitionSheet
          parcel={p}
          unitShort={unitShort}
          onClose={() => setShowPartition(false)}
          onDone={() => { setShowPartition(false); router.refresh(); }}
        />
      ) : null}

      {/* ── Sell bottom-sheet ── */}
      {showSell ? (
        <SellSheet
          parcel={p}
          unitShort={unitShort}
          customers={customers}
          onClose={() => setShowSell(false)}
          onDone={() => { setShowSell(false); router.refresh(); }}
        />
      ) : null}

      {/* ── Valuation bottom-sheet ── */}
      {showValuate ? (
        <ValuationSheet
          parcel={p}
          onClose={() => setShowValuate(false)}
          onDone={() => { setShowValuate(false); router.refresh(); }}
        />
      ) : null}

      {/* ── Delete confirmation ── */}
      {showDelete ? (
        <DeleteSheet
          parcel={p}
          acting={acting === "delete"}
          onConfirm={handleDelete}
          onClose={() => setShowDelete(false)}
        />
      ) : null}
      {confirmDialog}
    </div>
  );
}

/* ─── Built Unit card — a flat/shop constructed on the land ─── */
const UNIT_TYPE_LABEL: Record<string, string> = {
  APARTMENT: "Apartment",
  SHOP: "Shop",
  OFFICE: "Office",
  VILLA: "Villa",
  PLOT: "Plot",
};

const UNIT_STATUS_META: Record<string, { color: string; label: string }> = {
  AVAILABLE: { color: "var(--color-go)", label: "Available" },
  BOOKED: { color: "var(--color-signal-dark)", label: "Booked" },
  SOLD: { color: "var(--color-stop)", label: "Sold" },
  UNDER_CONSTRUCTION: { color: "var(--color-steel)", label: "U/C" },
  READY: { color: "var(--color-go)", label: "Ready" },
};

function BuiltUnitCard({ unit: u, unitShort }: { unit: BuiltUnit; unitShort: string }) {
  const meta = UNIT_STATUS_META[u.status] ?? { color: "var(--color-ink-500)", label: u.status };
  const cost = u.originType === "PURCHASED" ? u.acquisitionCost : u.productionCost;
  const gain = u.currentValuation - cost;
  const gainPct = cost > 0 ? Math.round((gain / cost) * 100) : 0;

  return (
    <div
      className="relative overflow-hidden rounded-[0.5rem] border"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 w-[3px]"
        style={{ backgroundColor: meta.color }}
      />

      <div className="px-3.5 py-2.5">
        {/* ── Top: unit number + type + status ── */}
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-1.5">
            <p className="text-m-section font-bold" style={{ color: "var(--color-ink-950)" }}>
              {u.unitNumber}
            </p>
            <span className="text-m-caption font-semibold px-1 py-0.5 rounded" style={{ color: "var(--color-ink-600)", backgroundColor: "var(--color-paper-2)" }}>
              {UNIT_TYPE_LABEL[u.unitType] ?? u.unitType}
            </span>
            {u.originType === "PURCHASED" ? (
              <span className="text-m-caption font-semibold px-1 py-0.5 rounded" style={{ color: "var(--color-steel)", backgroundColor: "var(--color-paper-2)" }}>
                PURCHASED
              </span>
            ) : null}
          </div>
          <span
            className="flex items-center gap-0.5 text-m-caption font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full"
            style={{ color: meta.color, backgroundColor: `color-mix(in srgb, ${meta.color} 12%, transparent)` }}
          >
            {meta.label}
          </span>
        </div>

        {/* ── Location info ── */}
        <p className="text-m-caption mb-1.5" style={{ color: "var(--color-ink-500)" }}>
          {u.landParcelNumber ? `Parcel ${u.landParcelNumber}` : "—"}
          {u.wing ? ` · Wing ${u.wing}` : ""}
          {u.floor != null ? ` · Floor ${u.floor}` : ""}
          {" · "}{u.projectName}
        </p>

        {/* ── Stats row ── */}
        <div className="flex items-center gap-3">
          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Area
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {formatNumber(u.area, 0)} {unitShort}
            </p>
          </div>

          <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />

          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              {u.originType === "PURCHASED" ? "Acquired" : "Production"}
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-500)" }}>
              {formatCurrencyCompact(cost)}
            </p>
          </div>

          <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />

          <div>
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Value
            </p>
            <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {formatCurrencyCompact(u.currentValuation)}
            </p>
          </div>

          {u.askingPrice ? (
            <>
              <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />
              <div>
                <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
                  Asking
                </p>
                <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-go)" }}>
                  {formatCurrencyCompact(u.askingPrice)}
                </p>
              </div>
            </>
          ) : null}

          <div className="ml-auto text-right">
            <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Gain
            </p>
            <p
              className="text-m-body font-bold tabular-nums flex items-center justify-end gap-0.5"
              style={{ color: gain >= 0 ? "var(--color-go)" : "var(--color-stop)" }}
            >
              {gain >= 0 ? <TrendingUp className="size-2.5" /> : <TrendingDown className="size-2.5" />}
              {gainPct > 0 ? "+" : ""}{gainPct}%
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Sale card ─── */
function SaleCard({ sale: s }: { sale: Sale }) {
  const profitPositive = s.profit >= 0;
  return (
    <Link
      href="/m/sales?tab=collections"
      className="block rounded-[0.5rem] border p-2.5 text-m-body press active:scale-[0.99] transition-transform"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-m-caption font-mono font-bold" style={{ color: "var(--color-ink-950)" }}>
          {s.saleNumber}
        </span>
        <span className="text-m-caption font-semibold px-1.5 py-0.5 rounded-full" style={{ color: "var(--color-go)", backgroundColor: `color-mix(in srgb, var(--color-go) 12%, transparent)` }}>
          {s.saleStage.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, c => c.toUpperCase())}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <div>
          <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
            Parcel
          </p>
          <p className="text-m-label font-bold font-mono" style={{ color: "var(--color-ink-950)" }}>
            {s.parcelNumber}
          </p>
        </div>
        <div className="w-px h-6" style={{ backgroundColor: "var(--color-line)" }} />
        <div>
          <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
            Buyer
          </p>
          <p className="text-m-label font-bold truncate max-w-[80px]" style={{ color: "var(--color-ink-950)" }}>
            {s.customerName}
          </p>
        </div>
        <div className="ml-auto text-right">
          <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
            Price
          </p>
          <p className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
            {formatCurrencyCompact(s.salePrice)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>
            Profit
          </p>
          <p
            className="text-m-body font-bold tabular-nums"
            style={{ color: profitPositive ? "var(--color-go)" : "var(--color-stop)" }}
          >
            {profitPositive ? "+" : ""}{formatCurrencyCompact(s.profit)}
          </p>
        </div>
      </div>
    </Link>
  );
}

/* ─── Partition bottom-sheet ─── */
function PartitionSheet({
  parcel, unitShort, onClose, onDone,
}: {
  parcel: Parcel;
  unitShort: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [children, setChildren] = useState([
    { number: "", area: "", askingPrice: "" },
    { number: "", area: "", askingPrice: "" },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const totalChildArea = children.reduce((s, c) => s + (parseFloat(c.area) || 0), 0);
  const areaMatch = Math.abs(totalChildArea - parcel.area) < 0.01;

  const addChild = () => setChildren([...children, { number: "", area: "", askingPrice: "" }]);
  const removeChild = (i: number) => setChildren(children.filter((_, idx) => idx !== i));
  const updateChild = (i: number, field: "number" | "area" | "askingPrice", value: string) => {
    setChildren(children.map((c, idx) => idx === i ? { ...c, [field]: value } : c));
  };

  const handleSubmit = async () => {
    setError(null);
    if (!areaMatch) {
      setError(`Child areas must sum to ${formatNumber(parcel.area, 0)} ${unitShort}. Currently: ${formatNumber(totalChildArea, 0)}`);
      return;
    }
    const validChildren = children.filter((c) => c.number.trim() && c.area);
    if (validChildren.length < 2) {
      setError("At least 2 sub-parcels required");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/land-parcels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "partition",
          parentParcelId: parcel.id,
          children: validChildren.map((c) => ({
            number: c.number.trim(),
            area: parseFloat(c.area),
            askingPrice: c.askingPrice ? parseFloat(c.askingPrice) : undefined,
          })),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Partition failed");
      }
      toast.success(`Partitioned into ${validChildren.length} sub-parcels`);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet title={`Partition ${parcel.number}`} onClose={onClose}>
      {/* Parent info */}
      <div className="rounded-[0.5rem] border p-2 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}>
        <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
          Parent: <span className="font-bold font-mono" style={{ color: "var(--color-ink-950)" }}>{parcel.number}</span>
          {" — "}{formatNumber(parcel.area, 0)} {unitShort}
        </p>
      </div>

      {/* Children */}
      <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
        <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
          Sub-parcels
        </p>
        <div className="flex flex-col gap-2">
          {children.map((c, i) => (
            <div key={i} className="rounded-[0.5rem] border p-2" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-600)" }}>
                  Sub-parcel {i + 1}
                </span>
                {children.length > 2 ? (
                  <button onClick={() => removeChild(i)} aria-label="Remove sub-parcel" className="text-m-body press">
                    <X className="size-3" style={{ color: "var(--color-stop)" }} />
                  </button>
                ) : null}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input aria-label="Number"
                  type="text"
                  placeholder="Number"
                  value={c.number}
                  onChange={(e) => updateChild(i, "number", e.target.value)}
                  className="h-8 rounded border px-2 text-m-label outline-none"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
                />
                <input aria-label="Area"
                  type="text" inputMode="decimal"
                  placeholder={`Area (${unitShort})`}
                  value={c.area}
                  onChange={(e) => updateChild(i, "area", e.target.value)}
                  className="h-8 rounded border px-2 text-m-label tabular-nums outline-none"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
                />
                <input aria-label="Asking Price"
                  type="text" inputMode="decimal"
                  placeholder="Asking ₹"
                  value={c.askingPrice}
                  onChange={(e) => updateChild(i, "askingPrice", e.target.value)}
                  className="h-8 rounded border px-2 text-m-label tabular-nums outline-none"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
                />
              </div>
            </div>
          ))}
        </div>

        <button
          onClick={addChild}
          className="w-full flex items-center justify-center gap-1 h-8 rounded-[0.5rem] border text-m-label font-semibold text-m-body press"
          style={{ borderColor: "var(--color-line)", color: "var(--color-ink-600)" }}
        >
          <Plus className="size-3" />
          Add sub-parcel
        </button>

        {/* Area check */}
        <div
          className="rounded-[0.5rem] p-2 flex items-center gap-1.5 text-m-caption"
          style={{
            backgroundColor: areaMatch ? `color-mix(in srgb, var(--color-go) 8%, transparent)` : `color-mix(in srgb, var(--color-signal) 8%, transparent)`,
            color: areaMatch ? "var(--color-go)" : "var(--color-signal-dark)",
          }}
        >
          {areaMatch ? <CheckCircle2 className="size-3" /> : <AlertCircle className="size-3" />}
          {formatNumber(totalChildArea, 0)} / {formatNumber(parcel.area, 0)} {unitShort}
          {areaMatch ? " ✓" : ` (${formatNumber(parcel.area - totalChildArea, 0)} remaining)`}
        </div>
      </div>

      {error ? (
        <p className="text-m-caption mb-2" style={{ color: "var(--color-stop)" }}>{error}</p>
      ) : null}

      <button
        onClick={handleSubmit}
        disabled={submitting || !areaMatch}
        className="w-full h-9 rounded-[0.5rem] text-m-label font-bold text-m-body press disabled:opacity-50"
        style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
      >
        {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : `Partition into ${children.filter(c => c.number.trim() && c.area).length} parcels`}
      </button>
    </BottomSheet>
  );
}

/* ─── Sell bottom-sheet ─── */
function SellSheet({
  parcel, unitShort, customers, onClose, onDone,
}: {
  parcel: Parcel;
  unitShort: string;
  customers: Customer[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [salePrice, setSalePrice] = useState(parcel.askingPrice?.toString() ?? "");
  const [initialPayment, setInitialPayment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredCustomers = useMemo(() => {
    if (!customerSearch.trim()) return customers;
    return customers.filter((c) => c.name.toLowerCase().includes(customerSearch.toLowerCase()));
  }, [customers, customerSearch]);

  const price = parseFloat(salePrice) || 0;
  const profit = price - parcel.acquisitionCost;
  const profitPct = parcel.acquisitionCost > 0 ? Math.round((profit / parcel.acquisitionCost) * 100) : 0;

  const handleSubmit = async () => {
    setError(null);
    if (!selectedCustomer) { setError("Select a customer"); return; }
    if (price <= 0) { setError("Enter a valid sale price"); return; }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        assetType: "LAND",
        landParcelId: parcel.id,
        customerId: selectedCustomer.id,
        salePrice: price,
      };
      if (initialPayment) {
        body.initialPayment = parseFloat(initialPayment);
      }
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Sale failed");
      }
      const result = await res.json();
      toast.success(`Sale ${result.saleNumber} created`);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet title={`Sell ${parcel.number}`} onClose={onClose}>
      {/* Parcel summary */}
      <div className="rounded-[0.5rem] border p-2 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}>
        <div className="flex items-center gap-3 text-m-caption">
          <span style={{ color: "var(--color-ink-500)" }}>
            {formatNumber(parcel.area, 0)} {unitShort}
          </span>
          <span style={{ color: "var(--color-ink-500)" }}>
            Cost: <span className="font-bold tabular-nums" style={{ color: "var(--color-ink-700)" }}>{formatCurrency(parcel.acquisitionCost)}</span>
          </span>
          {parcel.askingPrice ? (
            <span style={{ color: "var(--color-go)" }}>
              Asking: <span className="font-bold tabular-nums">{formatCurrency(parcel.askingPrice)}</span>
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {/* Customer picker */}
        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Buyer
          </p>
          {!selectedCustomer ? (
            <div>
              <div className="relative mb-2">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5" style={{ color: "var(--color-ink-500)" }} />
                <input aria-label="Search customers"
                  type="search"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder="Search customers…"
                  className="w-full h-7 pl-8 pr-3 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                  style={{ backgroundColor: "transparent" }}
                />
              </div>
              <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
                {filteredCustomers.length === 0 ? (
                  <p className="text-m-caption text-center py-3" style={{ color: "var(--color-ink-500)" }}>
                    No customers found
                  </p>
                ) : (
                  filteredCustomers.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => setSelectedCustomer(c)}
                      className="flex items-center justify-between rounded-[0.5rem] border px-3 py-2 text-left text-m-body press"
                      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
                    >
                      <span className="text-m-label font-semibold" style={{ color: "var(--color-ink-950)" }}>
                        {c.name}
                      </span>
                      <ChevronRight className="size-3" style={{ color: "var(--color-ink-500)" }} />
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div>
              <div
                className="flex items-center justify-between rounded-[0.5rem] border px-3 py-2"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
              >
                <span className="text-m-label font-bold" style={{ color: "var(--color-ink-950)" }}>
                  {selectedCustomer.name}
                </span>
                <button onClick={() => setSelectedCustomer(null)} aria-label="Clear selected buyer" className="text-m-body press">
                  <X className="size-3" style={{ color: "var(--color-ink-500)" }} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sale price */}
        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Pricing
          </p>
          <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
            <div>
              <p className="text-m-label font-bold uppercase mb-1" style={{ color: "var(--color-ink-600)" }}>
                Sale Price (₹)
              </p>
              <input aria-label="Enter sale price"
                type="text" inputMode="decimal"
                value={salePrice}
                onChange={(e) => setSalePrice(e.target.value)}
                placeholder="Enter sale price"
                className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                style={{ backgroundColor: "transparent" }}
              />
              {price > 0 ? (
                <p className="text-m-caption mt-1 flex items-center gap-1" style={{ color: profit >= 0 ? "var(--color-go)" : "var(--color-stop)" }}>
                  {profit >= 0 ? <TrendingUp className="size-2.5" /> : <TrendingDown className="size-2.5" />}
                  Profit: {formatCurrency(profit)} ({profitPct > 0 ? "+" : ""}{profitPct}%)
                </p>
              ) : null}
            </div>
            <div className="pl-2">
              <p className="text-m-label font-bold uppercase mb-1" style={{ color: "var(--color-ink-600)" }}>
                Initial Payment (₹) <span style={{ color: "var(--color-ink-500)" }}>(optional)</span>
              </p>
              <input aria-label="Token / deposit amount"
                type="text" inputMode="decimal"
                value={initialPayment}
                onChange={(e) => setInitialPayment(e.target.value)}
                placeholder="Token / deposit amount"
                className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                style={{ backgroundColor: "transparent" }}
              />
            </div>
          </div>
        </div>
      </div>

      {error ? (
        <p className="text-m-caption mb-2" style={{ color: "var(--color-stop)" }}>{error}</p>
      ) : null}

      <button
        onClick={handleSubmit}
        disabled={submitting || !selectedCustomer || price <= 0}
        className="w-full h-9 rounded-[0.5rem] text-m-label font-bold text-m-body press disabled:opacity-50"
        style={{ backgroundColor: "var(--color-go)", color: "var(--color-paper)" }}
      >
        {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Create Sale"}
      </button>
    </BottomSheet>
  );
}

/* ─── Valuation bottom-sheet ─── */
function ValuationSheet({
  parcel, onClose, onDone,
}: {
  parcel: Parcel;
  onClose: () => void;
  onDone: () => void;
}) {
  const [valuation, setValuation] = useState(parcel.currentValuation.toString());
  const [askingPrice, setAskingPrice] = useState(parcel.askingPrice?.toString() ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    setError(null);
    const val = parseFloat(valuation);
    if (val <= 0) { setError("Enter a valid valuation"); return; }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/land-parcels/${parcel.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "valuate",
          currentValuation: val,
          askingPrice: askingPrice ? parseFloat(askingPrice) : null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Valuation failed");
      }
      toast.success("Valuation updated");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setSubmitting(false);
    }
  };

  const gain = (parseFloat(valuation) || 0) - parcel.acquisitionCost;
  const gainPct = parcel.acquisitionCost > 0 ? Math.round((gain / parcel.acquisitionCost) * 100) : 0;

  return (
    <BottomSheet title={`Valuate ${parcel.number}`} onClose={onClose}>
      <div className="rounded-[0.5rem] border p-2 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper-2)" }}>
        <p className="text-m-caption" style={{ color: "var(--color-ink-500)" }}>
          Cost basis: <span className="font-bold tabular-nums" style={{ color: "var(--color-ink-700)" }}>{formatCurrency(parcel.acquisitionCost)}</span>
        </p>
      </div>

      <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
        <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
          Valuation
        </p>
        <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
          <div>
            <p className="text-m-label font-bold uppercase mb-1" style={{ color: "var(--color-ink-600)" }}>
              Current Valuation (₹)
            </p>
            <input aria-label="Valuation"
              type="text" inputMode="decimal"
              value={valuation}
              onChange={(e) => setValuation(e.target.value)}
              className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
              style={{ backgroundColor: "transparent" }}
            />
            {gain !== 0 ? (
              <p className="text-m-caption mt-1" style={{ color: gain >= 0 ? "var(--color-go)" : "var(--color-stop)" }}>
                {gain >= 0 ? "+" : ""}{formatCurrency(gain)} ({gainPct > 0 ? "+" : ""}{gainPct}%)
              </p>
            ) : null}
          </div>
          <div className="pl-2">
            <p className="text-m-label font-bold uppercase mb-1" style={{ color: "var(--color-ink-600)" }}>
              Asking Price (₹) <span style={{ color: "var(--color-ink-500)" }}>(optional)</span>
            </p>
            <input aria-label="List price for sale"
              type="text" inputMode="decimal"
              value={askingPrice}
              onChange={(e) => setAskingPrice(e.target.value)}
              placeholder="List price for sale"
              className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
              style={{ backgroundColor: "transparent" }}
            />
          </div>
        </div>
      </div>

      {error ? (
        <p className="text-m-caption mb-2" style={{ color: "var(--color-stop)" }}>{error}</p>
      ) : null}

      <button
        onClick={handleSubmit}
        disabled={submitting}
        className="w-full h-9 rounded-[0.5rem] text-m-label font-bold text-m-body press disabled:opacity-50"
        style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
      >
        {submitting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Update Valuation"}
      </button>
    </BottomSheet>
  );
}

/* ─── Delete confirmation ─── */
function DeleteSheet({
  parcel, acting, onConfirm, onClose,
}: {
  parcel: Parcel;
  acting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={`Delete ${parcel.number}?`} onClose={onClose}>
      <DetailAlertBanner
        tone="danger"
        title={`Parcel ${parcel.number} will be permanently deleted.`}
        description="Only available for AVAILABLE or HOLD parcels with no sales."
      />
      <div className="flex gap-2">
        <button
          onClick={onClose}
          disabled={acting}
          className="flex-1 h-9 rounded-[0.5rem] border text-m-label font-bold text-m-body press"
          style={{ borderColor: "var(--color-line)", color: "var(--color-ink-700)" }}
        >
          Cancel
        </button>
        <button
          onClick={onConfirm}
          disabled={acting}
          className="flex-1 h-9 rounded-[0.5rem] text-m-label font-bold text-m-body press disabled:opacity-50"
          style={{ backgroundColor: "var(--color-stop)", color: "var(--color-paper)" }}
        >
          {acting ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Delete"}
        </button>
      </div>
    </BottomSheet>
  );
}

/* ─── Bottom sheet primitive ─── */
function BottomSheet({
  title, children, onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <MobileDialog open={true} onClose={onClose} title={title}>
      {children}
    </MobileDialog>
  );
}

/* ─── Mobile Cadastre Plan — visual parcel treemap using mobile color tokens ─── */
function MobileCadastrePlan({ parcels }: { parcels: Parcel[] }) {
  const cells = useMemo(() => {
    const leaves = parcels.filter((p) => p.status !== "PARTITIONED");
    const targets = leaves.length > 0 ? leaves : parcels;
    const sorted = [...targets].sort((a, b) => b.area - a.area);
    if (sorted.length === 0) return [];

    const totalArea = sorted.reduce((s, p) => s + toNum(p.area), 0);
    if (totalArea <= 0) return [];

    const targetRows = Math.max(1, Math.round(Math.sqrt(sorted.length)));
    const targetRowArea = totalArea / targetRows;

    const rows: Parcel[][] = [];
    let currentRow: Parcel[] = [];
    let currentRowArea = 0;

    for (const p of sorted) {
      if (currentRowArea + p.area > targetRowArea * 1.4 && currentRow.length > 0) {
        rows.push(currentRow);
        currentRow = [];
        currentRowArea = 0;
      }
      currentRow.push(p);
      currentRowArea += p.area;
    }
    if (currentRow.length > 0) rows.push(currentRow);

    const result: { parcel: Parcel; x: number; y: number; w: number; h: number }[] = [];
    let y = 0;
    const W = 100, H = 100;
    for (const row of rows) {
      const rowArea = row.reduce((s, p) => s + toNum(p.area), 0);
      const rowHeight = (rowArea / totalArea) * H;
      let x = 0;
      for (const p of row) {
        const w = (p.area / rowArea) * W;
        result.push({ parcel: p, x, y, w, h: rowHeight });
        x += w;
      }
      y += rowHeight;
    }
    return result;
  }, [parcels]);

  if (parcels.length === 0) {
    return (
      <div
        style={{
          width: "100%",
          aspectRatio: "100 / 50",
          backgroundColor: "var(--color-paper-2)",
          borderRadius: "0.375rem",
        }}
      />
    );
  }

  return (
    <svg
      viewBox="0 0 100 100"
      style={{ width: "100%", height: "auto", display: "block" }}
      preserveAspectRatio="xMidYMid meet"
    >
      {cells.map((cell) => {
        const { parcel } = cell;
        const fill = CADASTRE_FILL[parcel.status] ?? "var(--color-steel)";
        const cx = cell.x + cell.w / 2;
        const cy = cell.y + cell.h / 2;
        const cellArea = cell.w * cell.h;
        const showText = cellArea > 80;
        const areaStr = formatNumber(parcel.area, 0);
        // Monospace char ≈ 0.6× fontSize wide. Fit text inside cell with 2-unit padding.
        const nameFont = Math.min(8, (cell.w - 2) / (parcel.number.length * 0.6));
        const areaFont = Math.min(8, (cell.w - 2) / (areaStr.length * 0.6));
        // Stack vertically: name on top, area below — only if cell is tall enough
        const canStack = cell.h > 20;
        const nameY = canStack ? cy - 4 : cy;
        const areaY = cy + Math.min(6, cell.h / 4);

        return (
          <g key={parcel.id}>
            <rect
              x={cell.x}
              y={cell.y}
              width={cell.w}
              height={cell.h}
              fill={fill}
              fillOpacity={0.35}
              stroke={fill}
              strokeWidth={1.5}
              rx={1}
            />
            {showText && (
              <text
                x={cx}
                y={nameY}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="var(--color-ink-950)"
                fontSize={nameFont}
                fontWeight={700}
                style={{ fontFamily: "var(--font-mono)", pointerEvents: "none" }}
              >
                {parcel.number}
              </text>
            )}
            {showText && cellArea > 180 && canStack && (
              <text
                x={cx}
                y={areaY}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="var(--color-ink-900)"
                fontSize={areaFont}
                fontWeight={700}
                style={{ fontFamily: "var(--font-mono)", pointerEvents: "none" }}
              >
                {areaStr}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ─── Payment Schedule Modal — create/edit a structured payment plan ─── */
function LandPaymentScheduleModal({
  landPurchaseId,
  balanceDue,
  existingSchedule,
  onClose,
  onSaved,
}: {
  landPurchaseId: string;
  balanceDue: number;
  existingSchedule: LandPaymentSchedule | null | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [items, setItems] = useState<{ description: string; percentage: string; dueDate: string }[]>(
    existingSchedule
      ? existingSchedule.items.map((i) => ({
          description: i.description,
          percentage: String(i.percentage),
          dueDate: i.dueDate ? i.dueDate.split("T")[0]! : "",
        }))
      : [
          { description: "On ATS", percentage: "30", dueDate: "" },
          { description: "On Registry", percentage: "50", dueDate: "" },
          { description: "Balance", percentage: "20", dueDate: "" },
        ],
  );
  const [saving, setSaving] = useState(false);

  const totalPct = items.reduce((s, i) => s + (parseFloat(i.percentage) || 0), 0);
  const pctValid = Math.abs(totalPct - 100) < 0.01;

  function updateItem(idx: number, field: "description" | "percentage" | "dueDate", value: string) {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
  }

  function addItem() {
    setItems((prev) => [...prev, { description: "", percentage: "0", dueDate: "" }]);
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSave() {
    if (!pctValid) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/land-purchases/${landPurchaseId}/payment-schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((it, i) => ({
            installmentNo: i + 1,
            description: it.description || `Installment ${i + 1}`,
            percentage: parseFloat(it.percentage) || 0,
            dueDate: it.dueDate || null,
          })),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to save payment plan");
      }
      toast.success("Payment plan saved");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save payment plan");
    } finally {
      setSaving(false);
    }
  }

  return (
    <MobileDialog open={true} onClose={onClose} title="Payment Plan">
        <p className="text-m-caption mb-3 rounded-[0.375rem] px-2.5 py-1.5" style={{ backgroundColor: "var(--color-paper-2)", color: "var(--color-ink-600)" }}>
          Balance to schedule: <span className="font-bold">{formatCurrency(balanceDue)}</span>. Add installments with their percentage of the balance and optional due dates.
        </p>

        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3 mb-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Installments
          </p>
          <div className="flex flex-col gap-2">
            {items.map((item, idx) => {
              const amount = (balanceDue * (parseFloat(item.percentage) || 0)) / 100;
              return (
                <div key={idx} className="rounded-[0.5rem] border p-2.5" style={{ borderColor: "var(--color-line)" }}>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-m-caption font-bold" style={{ color: "var(--color-steel)" }}>Installment {idx + 1}</span>
                    <button onClick={() => removeItem(idx)} aria-label="Remove installment" className="text-m-body press">
                      <Trash2 className="size-3" style={{ color: "var(--color-stop)" }} />
                    </button>
                  </div>
                  <input aria-label="Description"
                    type="text"
                    value={item.description}
                    onChange={(e) => updateItem(idx, "description", e.target.value)}
                    placeholder="Description (e.g. On ATS, On Registry)"
                    className="w-full h-7 px-1 text-m-caption mb-1.5 outline-none border-b focus:border-b-2 transition-colors"
                    style={{ backgroundColor: "transparent" }}
                  />
                  <div className="flex flex-col gap-2">
                    <div className="flex-1">
                      <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>% of Balance</label>
                      <input aria-label="Percentage"
                        type="number"
                        value={item.percentage}
                        onChange={(e) => updateItem(idx, "percentage", e.target.value)}
                        className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors"
                        style={{ backgroundColor: "transparent" }}
                      />
                    </div>
                    <div className="flex-1">
                      <label className="text-m-caption font-semibold uppercase" style={{ color: "var(--color-ink-500)" }}>Due Date</label>
                      <input aria-label="Due Date"
                        type="date"
                        value={item.dueDate}
                        onChange={(e) => updateItem(idx, "dueDate", e.target.value)}
                        className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
                        style={{ backgroundColor: "transparent" }}
                      />
                    </div>
                  </div>
                  <p className="text-m-caption mt-1 tabular-nums" style={{ color: "var(--color-ink-500)" }}>
                    = {formatCurrency(amount)}
                  </p>
                </div>
              );
            })}
          </div>

          <button
            onClick={addItem}
            className="w-full rounded-[0.5rem] border border-dashed py-2 text-m-label font-bold text-m-body press"
            style={{ borderColor: "var(--color-line)", color: "var(--color-ink-600)" }}
          >
            + Add Installment
          </button>

          <div className="flex items-center justify-between">
            <span className="text-m-caption font-bold" style={{ color: "var(--color-ink-950)" }}>Total</span>
            <span
              className="text-m-label font-bold tabular-nums"
              style={{ color: pctValid ? "var(--color-go)" : "var(--color-stop)" }}
            >
              {totalPct.toFixed(2)}% {pctValid ? "✓" : "(must be 100%)"}
            </span>
          </div>
        </div>

        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-[0.5rem] border py-2 text-m-body font-bold text-m-body press"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !pctValid}
            className="flex-1 rounded-[0.5rem] py-2 text-m-body font-bold text-m-body press disabled:opacity-50"
            style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin mx-auto" /> : "Save Plan"}
          </button>
        </div>
    </MobileDialog>
  );
}