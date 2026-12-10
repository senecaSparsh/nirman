"use client";
import { compressPhoto } from "@/lib/compress-photo";

import { useState, useEffect } from "react";
import { useFetch } from "@/lib/use-fetch";
import { useRouter } from "next/navigation";
import {
  X,
  Loader2,
  MapPin,
  SplitSquareHorizontal,
  CircleDollarSign,
  Building2,
  Plus,
  Trash2,
  ChevronRight,
  ChevronLeft,
  Check,
  FileText,
  Upload,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { haptic } from "@/lib/haptic";
import { MobileSelectWithCreate } from "@/components/mobile/MobileSelectWithCreate";
import { EnumSelect } from "@/components/mobile/v2/form-primitives";
import { MobileFabModal } from "@/components/mobile/v2/fab-modal";
import { MobileDialog } from "@/components/mobile/v2/dialog";
import { MobileNewProjectDialog } from "@/app/m/projects/MobileNewProjectDialog";
import { MobileSellerDialog } from "./MobileSellerDialog";
import { MobileLegalDocsSection } from "@/components/legal/mobile-legal-docs-section";
import type { LegalDocRow } from "@/components/legal/legal-docs-section";
import { localDateISO, formatCurrency, formatNumber } from "@/lib/utils";

type AreaUnit =
  | "SQFT"
  | "SQM"
  | "SQYD"
  | "ACRE"
  | "BIGHA"
  | "KATHA"
  | "HECTARE";
type Mode = "WHOLE" | "SUBDIVIDED";
type Purpose = "SELL" | "PROJECT" | "HOLD";
type LandType = "FREEHOLD" | "LEASEHOLD";
type LeaseType = "ONE_TIME" | "YEARLY";

const AREA_UNIT_LABELS: Record<AreaUnit, string> = {
  SQFT: "sq.ft",
  SQM: "sq.m",
  SQYD: "sq.yd",
  ACRE: "acre",
  BIGHA: "bigha",
  KATHA: "katha",
  HECTARE: "hectare",
};

interface ProjectOption {
  id: string;
  name: string;
}
interface SellerOption {
  id: string;
  name: string;
  phone?: string | null;
}

interface SectionForm {
  id: string;
  number: string;
  area: string;
  purpose: Purpose;
  askingPrice: string;
  projectId: string;
  // Inline project creation (atomic — sent in the same payload as the land purchase)
  projectCreateName: string;
  projectCreateType:
    | "RESIDENTIAL"
    | "COMMERCIAL"
    | "WAREHOUSE"
    | "MALL"
    | "LAND"
    | "OTHER";
  projectCreateAddress: string;
  projectCreateBudget: string;
  projectCreateSellableArea: string;
}

function newSection(prefix: string, index: number): SectionForm {
  return {
    id: crypto.randomUUID(),
    number: `${prefix}-${String(index).padStart(2, "0")}`,
    area: "",
    purpose: "HOLD",
    askingPrice: "",
    projectId: "",
    projectCreateName: "",
    projectCreateType: "LAND",
    projectCreateAddress: "",
    projectCreateBudget: "",
    projectCreateSellableArea: "",
  };
}

/**
 * MobileLandWizard — bottom-sheet stepper for guided land purchase on mobile.
 *
 * Step 1: Land details + mode (WHOLE / SUBDIVIDED)
 * Step 2: Sections — each with purpose (SELL / PROJECT / HOLD)
 * Step 3: Review + submit
 *
 * Posts to /api/land-purchases with a `mode` field → recordLandPurchaseWithPlan()
 */
export function MobileLandWizard({
  open,
  onClose,
  projects,
  sellers,
  company,
}: {
  open: boolean;
  onClose: () => void;
  projects: ProjectOption[];
  sellers: SellerOption[];
  company?: { id: string; name: string } | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [documentName, setDocumentName] = useState<string>("");
  const [localProjects, setLocalProjects] = useState(projects);
  // Step 4: post-creation legal/permissions setup
  const [createdLandPurchaseId, setCreatedLandPurchaseId] = useState<
    string | null
  >(null);

  const [localSellers, setLocalSellers] = useState(sellers);
  useEffect(() => {
    setLocalProjects(projects);
  }, [projects]);
  useEffect(() => {
    setLocalSellers(sellers);
  }, [sellers]);

  const [land, setLand] = useState({
    sellerId: "",
    sellerName: "",
    sellerContact: "",
    purchaseDate: "",
    totalArea: "",
    areaUnit: "SQFT" as AreaUnit,
    totalCost: "",
    registryNo: "",
    location: "",
    parentParcelNumber: "",
    // Land type & lease
    landType: "FREEHOLD" as LandType,
    leaseType: "ONE_TIME" as LeaseType,
    leasePeriodYears: "",
    leaseStartDate: "",
    leaseEndDate: "",
    // Cost breakup
    baseCost: "",
    leaseRentPercent: "",
    gstPercent: "",
    registrationPercent: "",
    stampDutyPercent: "",
    transferDutyPercent: "",
    // Additional acquisition costs
    brokerageAmount: "",
    legalFees: "",
    otherCharges: "",
  });
  const [mode, setMode] = useState<Mode>("WHOLE");
  // Additional cost components (recurring / future costs)
  const [extraCosts, setExtraCosts] = useState<{ label: string; amount: string; frequency: "ONE_TIME" | "RECURRING"; interval: "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY"; startDate: string; occurrences: string }[]>([]);
  const [sections, setSections] = useState<SectionForm[]>([
    newSection("PLOT", 1),
  ]);

  function setLandField<K extends keyof typeof land>(
    key: K,
    value: (typeof land)[K],
  ) {
    setLand((f) => ({ ...f, [key]: value }));
  }
  function updateSection(id: string, patch: Partial<SectionForm>) {
    setSections((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    );
  }
  function addSection() {
    const prefix = land.parentParcelNumber || "PLOT";
    setSections((prev) => [...prev, newSection(prefix, prev.length + 1)]);
    haptic(10);
  }
  function removeSection(id: string) {
    setSections((prev) => prev.filter((s) => s.id !== id));
    haptic(10);
  }

  // Reset on open
  useEffect(() => {
    if (open) {
      setStep(1);
      setLand({
        sellerId: "",
        sellerName: "",
        sellerContact: "",
        purchaseDate: "",
        totalArea: "",
        areaUnit: "SQFT",
        totalCost: "",
        registryNo: "",
        location: "",
        parentParcelNumber: "",
        landType: "FREEHOLD",
        leaseType: "ONE_TIME",
        leasePeriodYears: "",
        leaseStartDate: "",
        leaseEndDate: "",
        baseCost: "",
        leaseRentPercent: "",
        gstPercent: "",
        registrationPercent: "",
        stampDutyPercent: "",
        transferDutyPercent: "",
        brokerageAmount: "",
        legalFees: "",
        otherCharges: "",
      });
      setMode("WHOLE");
      setSections([newSection("PLOT", 1)]);
      setExtraCosts([]);
      setDocumentUrl(null);
      setDocumentName("");
      setCreatedLandPurchaseId(null);
    }
  }, [open]);

  // Legal docs for the newly created land purchase — fetched once it exists.
  const { data: legalDocsData } = useFetch<LegalDocRow[]>(
    createdLandPurchaseId ? `/api/legal-documents?landPurchaseId=${createdLandPurchaseId}` : null,
  );
  const createdLegalDocs = Array.isArray(legalDocsData) ? legalDocsData : [];

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", await compressPhoto(file), file.name);
      const res = await fetch("/api/uploads", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      setDocumentUrl(data.url);
      setDocumentName(data.fileName);
      toast.success("Document uploaded");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  function removeDocument() {
    setDocumentUrl(null);
    setDocumentName("");
  }

  // When mode changes, reset sections
  function selectMode(m: Mode) {
    setMode(m);
    const prefix = land.parentParcelNumber || "PLOT";
    if (m === "WHOLE") {
      // WHOLE mode: single section whose area = total area (auto-synced)
      const s = newSection(prefix, 1);
      s.area = land.totalArea;
      setSections([s]);
    } else {
      setSections([newSection(prefix, 1), newSection(prefix, 2)]);
    }
    haptic(10);
  }

  // WHOLE mode: keep section area in sync with total area
  useEffect(() => {
    if (mode === "WHOLE" && sections.length === 1) {
      setSections((prev) =>
        prev.map((s, i) => (i === 0 ? { ...s, area: land.totalArea } : s)),
      );
    }
  }, [land.totalArea, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const totalAreaNum = Number(land.totalArea) || 0;
  // ── Cost breakup auto-calculation ──
  const baseCostNum = Number(land.baseCost) || 0;
  const isLeasehold = land.landType === "LEASEHOLD";
  const isYearlyLease = isLeasehold && land.leaseType === "YEARLY";
  const leaseRentAmount =
    isLeasehold && baseCostNum > 0 && Number(land.leaseRentPercent) > 0
      ? (baseCostNum * Number(land.leaseRentPercent)) / 100
      : 0;
  const gstAmount =
    isLeasehold && leaseRentAmount > 0 && Number(land.gstPercent) > 0
      ? (leaseRentAmount * Number(land.gstPercent)) / 100
      : 0;
  const registrationAmount =
    baseCostNum > 0 && Number(land.registrationPercent) > 0
      ? (baseCostNum * Number(land.registrationPercent)) / 100
      : 0;
  const stampDutyAmount =
    baseCostNum > 0 && Number(land.stampDutyPercent) > 0
      ? (baseCostNum * Number(land.stampDutyPercent)) / 100
      : 0;
  const transferDutyAmount =
    baseCostNum > 0 && Number(land.transferDutyPercent) > 0
      ? (baseCostNum * Number(land.transferDutyPercent)) / 100
      : 0;
  const brokerageNum = Number(land.brokerageAmount) || 0;
  const legalFeesNum = Number(land.legalFees) || 0;
  const otherChargesNum = Number(land.otherCharges) || 0;
  const calculatedTotal =
    baseCostNum +
    leaseRentAmount +
    gstAmount +
    registrationAmount +
    stampDutyAmount +
    transferDutyAmount +
    brokerageNum +
    legalFeesNum +
    otherChargesNum;
  const totalCostNum = calculatedTotal;

  // Total lease rent over the full term (informational only)
  const leasePeriodNum = Number(land.leasePeriodYears) || 0;
  const totalLeaseRentOverTerm =
    isYearlyLease && leaseRentAmount > 0 && leasePeriodNum > 0
      ? leaseRentAmount * leasePeriodNum
      : 0;

  // Auto-calculate lease end date from start date + period
  useEffect(() => {
    if (isLeasehold && land.leaseStartDate && leasePeriodNum > 0) {
      const start = new Date(land.leaseStartDate);
      start.setFullYear(start.getFullYear() + leasePeriodNum);
      const computed = start.toISOString().split("T")[0]!;
      if (land.leaseEndDate !== computed) {
        setLandField("leaseEndDate", computed);
      }
    }
  }, [land.leaseStartDate, land.leasePeriodYears, isLeasehold]); // eslint-disable-line react-hooks/exhaustive-deps

  const sectionsAreaSum = sections.reduce(
    (s, sec) => s + (Number(sec.area) || 0),
    0,
  );
  const areaDiff = totalAreaNum - sectionsAreaSum;
  const areaValid = mode === "WHOLE" ? true : Math.abs(areaDiff) < 0.001;

  function sectionCost(sec: SectionForm): number {
    const a = Number(sec.area) || 0;
    if (sectionsAreaSum <= 0) return 0;
    return (totalCostNum * a) / sectionsAreaSum;
  }

  function validateStep1(): boolean {
    if (!land.sellerId) {
      toast.error("Please select a seller");
      return false;
    }
    if (totalAreaNum <= 0) {
      toast.error("Total area must be > 0");
      return false;
    }
    if (baseCostNum <= 0) {
      toast.error("Base cost must be > 0");
      return false;
    }
    if (calculatedTotal <= 0) {
      toast.error("Total cost must be > 0");
      return false;
    }
    if (isLeasehold) {
      if (!land.leasePeriodYears && !land.leaseEndDate) {
        toast.error("Leasehold requires lease period or end date");
        return false;
      }
      if (isYearlyLease && !land.leasePeriodYears) {
        toast.error("Yearly lease requires period in years");
        return false;
      }
      if (land.leaseStartDate && land.leaseEndDate) {
        if (new Date(land.leaseEndDate) <= new Date(land.leaseStartDate)) {
          toast.error("Lease end date must be after start date");
          return false;
        }
      }
    }
    return true;
  }
  function validateStep2(): boolean {
    if (mode === "SUBDIVIDED" && sections.length < 2) {
      toast.error("Subdivided needs ≥2 sections");
      return false;
    }
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i]!;
      if (!s.number.trim()) {
        toast.error(`Section ${i + 1}: number required`);
        return false;
      }
      if (Number(s.area) <= 0) {
        toast.error(`Section ${i + 1}: area must be > 0`);
        return false;
      }
      if (
        s.purpose === "PROJECT" &&
        !s.projectId &&
        !s.projectCreateName.trim()
      ) {
        toast.error(`Section "${s.number}": select or create a project`);
        return false;
      }
    }
    const numbers = sections.map((s) => s.number);
    if (new Set(numbers).size !== numbers.length) {
      toast.error("Section numbers must be unique");
      return false;
    }
    if (mode === "SUBDIVIDED" && !areaValid) {
      toast.error(
        `Areas (${formatNumber(sectionsAreaSum, 2)}) must sum to total (${formatNumber(totalAreaNum, 2)})`,
      );
      return false;
    }
    return true;
  }

  function next() {
    if (step === 1 && validateStep1()) {
      setStep(2);
      haptic(10);
    } else if (step === 2 && validateStep2()) {
      setStep(3);
      haptic(10);
    }
  }
  function back() {
    if (step > 1) {
      setStep(step - 1);
      haptic(10);
    }
  }

  async function onSubmit() {
    if (!validateStep2()) return;
    setSaving(true);
    haptic(10);
    try {
      const payload = {
        sellerId: land.sellerId || null,
        sellerName: land.sellerName.trim(),
        sellerContact: land.sellerContact.trim() || null,
        purchaseDate: land.purchaseDate || null,
        totalArea: totalAreaNum,
        areaUnit: land.areaUnit,
        totalCost: calculatedTotal,
        registryNo: land.registryNo.trim() || null,
        location: land.location.trim() || null,
        documentUrl,
        mode,
        parentParcelNumber: land.parentParcelNumber.trim() || undefined,
        // Land type & lease
        landType: land.landType,
        leaseType: isLeasehold ? land.leaseType : null,
        leasePeriodYears: isLeasehold
          ? land.leasePeriodYears
            ? Number(land.leasePeriodYears)
            : null
          : null,
        leaseStartDate: isLeasehold ? land.leaseStartDate || null : null,
        leaseEndDate: isLeasehold ? land.leaseEndDate || null : null,
        // Cost breakup
        baseCost: baseCostNum,
        leaseRentPercent:
          isLeasehold && land.leaseRentPercent
            ? Number(land.leaseRentPercent)
            : null,
        leaseRentAmount:
          isLeasehold && leaseRentAmount ? leaseRentAmount : null,
        gstPercent:
          isLeasehold && land.gstPercent ? Number(land.gstPercent) : null,
        gstAmount: isLeasehold && gstAmount ? gstAmount : null,
        registrationPercent: land.registrationPercent
          ? Number(land.registrationPercent)
          : null,
        registrationAmount: registrationAmount || null,
        stampDutyPercent: land.stampDutyPercent
          ? Number(land.stampDutyPercent)
          : null,
        stampDutyAmount: stampDutyAmount || null,
        // Transfer duty (authority land — DDA, HUDCO, etc.)
        transferDutyPercent: land.transferDutyPercent
          ? Number(land.transferDutyPercent)
          : null,
        transferDutyAmount: transferDutyAmount || null,
        // Additional acquisition costs
        brokerageAmount: brokerageNum || null,
        legalFees: legalFeesNum || null,
        otherCharges: otherChargesNum || null,
        sections: sections.map((s) => ({
          number: s.number.trim(),
          area: Number(s.area),
          purpose: s.purpose,
          askingPrice: s.askingPrice ? Number(s.askingPrice) : undefined,
          projectId: s.projectId || null,
          // Inline project creation — atomic with the land purchase (same transaction)
          projectCreate:
            s.purpose === "PROJECT" &&
            !s.projectId &&
            s.projectCreateName.trim()
              ? {
                  name: s.projectCreateName.trim(),
                  type: s.projectCreateType,
                  status: "PLANNED" as const,
                  address:
                    s.projectCreateAddress.trim() ||
                    land.location.trim() ||
                    null,
                  totalBudget: s.projectCreateBudget
                    ? Number(s.projectCreateBudget)
                    : undefined,
                  totalSellableArea: Number(s.area) || undefined,
                }
              : undefined,
        })),
      };
      // Attach the scheduled cost components to the same POST — the API
      // creates them atomically with the purchase so an interrupted wizard
      // can't leave a purchase missing its cost breakdown.
      const costComponents = extraCosts
        .filter((c) => c.label.trim() && c.amount && Number(c.amount) > 0)
        .map((c) => ({
          label: c.label.trim(),
          amount: Number(c.amount),
          frequency: c.frequency,
          interval: c.frequency === "RECURRING" ? c.interval : null,
          startDate: c.startDate || null,
          occurrences: c.occurrences ? Number(c.occurrences) : null,
        }));
      const res = await fetch("/api/land-purchases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, costComponents: costComponents.length ? costComponents : undefined }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.error ?? "Failed to record land purchase");
      haptic([10, 40, 80]);
      toast.success("Land purchase recorded", {
        description:
          mode === "WHOLE"
            ? "1 parcel created."
            : `${data.parcelCount || sections.length} parcels created.`,
      });
      // Transition to step 4: post-creation legal/permissions setup
      setCreatedLandPurchaseId(data.id);
      setStep(4);
      router.refresh();
    } catch (err: unknown) {
      haptic([50, 20, 50]);
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const inputClass =
    "w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors";
  const inputStyle = {
    borderColor: "var(--color-line)",
    backgroundColor: "transparent",
    color: "var(--color-ink-950)",
  };
  const labelClass = "block text-m-caption font-bold mb-0";
  const labelStyle = { color: "var(--color-ink-700)" };
  const cardStyle = {
    borderRadius: "0.5rem",
    border: "1px solid var(--color-line)",
    padding: "0.75rem",
    backgroundColor: "var(--color-paper)",
  };

  return (
    <MobileDialog open={true} onClose={onClose} title="Record Land Purchase">

        {/* Stepper */}
        <div className="flex items-center gap-1 px-4 py-2">
          {["Details", "Sections", "Review", "Legal"].map((label, i) => (
            <div key={label} className="flex items-center gap-1 flex-1">
              <div className="flex items-center gap-1.5 flex-1">
                <div
                  className="grid place-items-center size-4 rounded-full text-m-caption font-bold"
                  style={{
                    backgroundColor:
                      step === i + 1
                        ? "var(--color-ink-950)"
                        : step > i + 1
                          ? "var(--color-go)"
                          : "var(--color-line)",
                    color:
                      step === i + 1
                        ? "var(--color-paper)"
                        : step > i + 1
                          ? "var(--color-paper)"
                          : "var(--color-ink-500)",
                  }}
                >
                  {step > i + 1 ? <Check className="size-2.5" /> : i + 1}
                </div>
                <span
                  className="text-m-caption font-medium"
                  style={{
                    color:
                      step === i + 1
                        ? "var(--color-ink-950)"
                        : "var(--color-ink-500)",
                  }}
                >
                  {label}
                </span>
              </div>
              {i < 3 && (
                <ChevronRight
                  className="size-3"
                  style={{ color: "var(--color-ink-300)" }}
                />
              )}
            </div>
          ))}
        </div>

        {/* Content */}
        <div className="p-4 pt-2 flex flex-col gap-3">
          {/* Step 1: Land Details */}
          {step === 1 && (
            <>
              {company && (
                <div
                  className="rounded-[0.5rem] px-3 py-2 text-m-caption"
                  style={{
                    backgroundColor: "var(--color-concrete)",
                    color: "var(--color-ink-700)",
                  }}
                >
                  Land will be recorded under{" "}
                  <strong style={{ color: "var(--color-ink-500)" }}>
                    {company.name}
                  </strong>
                </div>
              )}
              {/* Seller & Location */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Seller & Location
                </p>
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Seller <span style={{ color: "var(--color-stop)" }}>*</span>
                  </label>
                  <MobileSelectWithCreate
                    label=""
                    value={land.sellerId}
                    onChange={(v) => {
                      const s = localSellers.find((x) => x.id === v);
                      // A seller just created via the inline dialog is auto-selected
                      // before setLocalSellers has flushed — keep the name it set.
                      setLand((f) => ({
                        ...f,
                        sellerId: v,
                        sellerName: s?.name ?? f.sellerName,
                        sellerContact: s?.phone ?? f.sellerContact,
                      }));
                    }}
                    options={localSellers.map((s) => ({
                      value: s.id,
                      label: s.phone ? `${s.name} (${s.phone})` : s.name,
                    }))}
                    placeholder="Select a seller…"
                    inputClass={inputClass}
                    inputStyle={inputStyle}
                    renderDialog={({ open: o, onClose, onCreated }) => (
                      <MobileSellerDialog
                        open={o}
                        onClose={onClose}
                        onCreated={(seller) => {
                          setLocalSellers((prev) => [...prev, seller]);
                          setLand((f) => ({
                            ...f,
                            sellerId: seller.id,
                            sellerName: seller.name,
                            sellerContact: seller.phone ?? "",
                          }));
                          onCreated(seller.id, seller.name);
                        }}
                      />
                    )}
                  />
                  {land.sellerContact && (
                    <div
                      className="text-m-caption mt-1"
                      style={{ color: "var(--color-ink-700)" }}
                    >
                      Contact:{" "}
                      <strong style={{ color: "var(--color-ink-500)" }}>
                        {land.sellerContact}
                      </strong>
                    </div>
                  )}
                </div>
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Location
                  </label>
                  <input aria-label="Village, tehsil, district"
                    type="text"
                    value={land.location}
                    onChange={(e) => setLandField("location", e.target.value)}
                    placeholder="Village, tehsil, district"
                    enterKeyHint="next"
                    className={inputClass}
                    style={inputStyle}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Total Area{" "}
                      <span style={{ color: "var(--color-stop)" }}>*</span>
                    </label>
                    <input aria-label="Total Area"
                      type="number"
                      min={0}
                      step="any"
                      value={land.totalArea}
                      onChange={(e) => setLandField("totalArea", e.target.value)}
                      placeholder="0"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div className="pl-2">
                    <EnumSelect
                      label="Unit"
                      value={land.areaUnit}
                      onChange={(v) => setLandField("areaUnit", v as AreaUnit)}
                      options={(Object.keys(AREA_UNIT_LABELS) as AreaUnit[]).map((u) => ({ value: u, label: AREA_UNIT_LABELS[u] }))}
                    />
                  </div>
                </div>
              </div>

              {/* Land Type */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Land Type
                </p>
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Land Type
                  </label>
                  <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setLandField("landType", "FREEHOLD");
                        haptic(10);
                      }}
                      className="rounded-[0.5rem] border p-2.5 text-left transition-colors press"
                      style={{
                        borderColor:
                          land.landType === "FREEHOLD"
                            ? "var(--color-ink-950)"
                            : "var(--color-line)",
                        backgroundColor:
                          land.landType === "FREEHOLD"
                            ? "var(--color-concrete)"
                            : "transparent",
                      }}
                    >
                      <div
                        className="text-m-body font-bold"
                        style={{ color: "var(--color-ink-500)" }}
                      >
                        Freehold
                      </div>
                      <div
                        className="text-m-caption"
                        style={{ color: "var(--color-ink-700)" }}
                      >
                        Outright purchase
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLandField("landType", "LEASEHOLD");
                        haptic(10);
                      }}
                      className="rounded-[0.5rem] border p-2.5 text-left transition-colors press"
                      style={{
                        borderColor:
                          land.landType === "LEASEHOLD"
                            ? "var(--color-ink-950)"
                            : "var(--color-line)",
                        backgroundColor:
                          land.landType === "LEASEHOLD"
                            ? "var(--color-concrete)"
                            : "transparent",
                      }}
                    >
                      <div
                        className="text-m-body font-bold"
                        style={{ color: "var(--color-ink-500)" }}
                      >
                        Leasehold
                      </div>
                      <div
                        className="text-m-caption"
                        style={{ color: "var(--color-ink-700)" }}
                      >
                        Leased from authority
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              {/* ── Lease details ── */}
              {isLeasehold && (
                <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                  <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                    Lease Details
                  </p>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Lease Rent Type
                    </label>
                    <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                      <button
                        type="button"
                        onClick={() => {
                          setLandField("leaseType", "ONE_TIME");
                          haptic(10);
                        }}
                        className="rounded-[0.375rem] border py-2 text-center transition-colors press"
                        style={{
                          borderColor:
                            land.leaseType === "ONE_TIME"
                              ? "var(--color-ink-950)"
                              : "var(--color-line)",
                          backgroundColor:
                            land.leaseType === "ONE_TIME"
                              ? "var(--color-concrete)"
                              : "transparent",
                        }}
                      >
                        <div
                          className="text-m-caption font-bold"
                          style={{ color: "var(--color-ink-500)" }}
                        >
                          One-Time
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLandField("leaseType", "YEARLY");
                          haptic(10);
                        }}
                        className="rounded-[0.375rem] border py-2 text-center transition-colors press"
                        style={{
                          borderColor:
                            land.leaseType === "YEARLY"
                              ? "var(--color-ink-950)"
                              : "var(--color-line)",
                          backgroundColor:
                            land.leaseType === "YEARLY"
                              ? "var(--color-concrete)"
                              : "transparent",
                        }}
                      >
                        <div
                          className="text-m-caption font-bold"
                          style={{ color: "var(--color-ink-500)" }}
                        >
                          Yearly
                        </div>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 divide-x" style={{ borderColor: "var(--color-line)" }}>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        Period (yrs)
                      </label>
                      <input aria-label="Lease Period Years"
                        type="number"
                        min={0}
                        step="any"
                        value={land.leasePeriodYears}
                        onChange={(e) =>
                          setLandField("leasePeriodYears", e.target.value)
                        }
                        placeholder="99"
                        inputMode="numeric"
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        Start
                      </label>
                      <input aria-label="Lease Start Date"
                        type="date"
                        value={land.leaseStartDate}
                        onChange={(e) =>
                          setLandField("leaseStartDate", e.target.value)
                        }
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        End
                      </label>
                      <input aria-label="Lease End Date"
                        type="date"
                        value={land.leaseEndDate}
                        onChange={(e) =>
                          setLandField("leaseEndDate", e.target.value)
                        }
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* ── Cost Breakup ── */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Cost Breakup
                </p>
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Base Cost (₹){" "}
                    <span style={{ color: "var(--color-stop)" }}>*</span>
                  </label>
                  <input aria-label="Base Cost"
                    type="number"
                    min={0}
                    step="any"
                    value={land.baseCost}
                    onChange={(e) => setLandField("baseCost", e.target.value)}
                    placeholder="0"
                    inputMode="numeric"
                    className={inputClass}
                    style={inputStyle}
                  />
                </div>

                {isLeasehold && (
                  <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        Lease Rent (%)
                      </label>
                      <input aria-label="Lease Rent Percent"
                        type="number"
                        min={0}
                        step="any"
                        value={land.leaseRentPercent}
                        onChange={(e) =>
                          setLandField("leaseRentPercent", e.target.value)
                        }
                        placeholder="10"
                        inputMode="decimal"
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        Rent Amount (₹){isYearlyLease ? " /yr" : ""}
                      </label>
                      <div
                        className="h-7 flex items-center px-1 text-m-caption border-b focus:border-b-2 transition-colors"
                        style={{
                          borderColor: "var(--color-line)",
                          backgroundColor: "var(--color-concrete)",
                          color: "var(--color-ink-700)",
                        }}
                      >
                        {leaseRentAmount > 0
                          ? formatCurrency(leaseRentAmount)
                          : "—"}
                      </div>
                      {isYearlyLease && totalLeaseRentOverTerm > 0 && (
                        <div
                          className="text-m-caption mt-0.5"
                          style={{ color: "var(--color-ink-700)" }}
                        >
                          Total over {leasePeriodNum}y:{" "}
                          <strong style={{ color: "var(--color-ink-500)" }}>
                            {formatCurrency(totalLeaseRentOverTerm)}
                          </strong>{" "}
                          (recurring)
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {isLeasehold && (
                  <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        GST on Rent (%)
                      </label>
                      <input aria-label="GST Percent"
                        type="number"
                        min={0}
                        step="any"
                        value={land.gstPercent}
                        onChange={(e) =>
                          setLandField("gstPercent", e.target.value)
                        }
                        placeholder="18"
                        inputMode="decimal"
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className={labelClass} style={labelStyle}>
                        GST Amount (₹)
                      </label>
                      <div
                        className="h-7 flex items-center px-1 text-m-caption border-b focus:border-b-2 transition-colors"
                        style={{
                          borderColor: "var(--color-line)",
                          backgroundColor: "var(--color-concrete)",
                          color: "var(--color-ink-700)",
                        }}
                      >
                        {gstAmount > 0 ? formatCurrency(gstAmount) : "—"}
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Registration (%)
                    </label>
                    <input aria-label="Registration Percent"
                      type="number"
                      min={0}
                      step="any"
                      value={land.registrationPercent}
                      onChange={(e) =>
                        setLandField("registrationPercent", e.target.value)
                      }
                      placeholder="1"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Reg. Amount (₹)
                    </label>
                    <div
                      className="h-7 flex items-center px-1 text-m-caption border-b focus:border-b-2 transition-colors"
                      style={{
                        borderColor: "var(--color-line)",
                        backgroundColor: "var(--color-concrete)",
                        color: "var(--color-ink-700)",
                      }}
                    >
                      {registrationAmount > 0
                        ? formatCurrency(registrationAmount)
                        : "—"}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Stamp Duty (%)
                    </label>
                    <input aria-label="Stamp Duty Percent"
                      type="number"
                      min={0}
                      step="any"
                      value={land.stampDutyPercent}
                      onChange={(e) =>
                        setLandField("stampDutyPercent", e.target.value)
                      }
                      placeholder="5"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Stamp Amount (₹)
                    </label>
                    <div
                      className="h-7 flex items-center px-1 text-m-caption border-b focus:border-b-2 transition-colors"
                      style={{
                        borderColor: "var(--color-line)",
                        backgroundColor: "var(--color-concrete)",
                        color: "var(--color-ink-700)",
                      }}
                    >
                      {stampDutyAmount > 0
                        ? formatCurrency(stampDutyAmount)
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* Transfer duty (authority land — DDA, HUDCO, etc.) */}
                <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Transfer Duty (%)
                    </label>
                    <input aria-label="Transfer Duty Percent"
                      type="number"
                      min={0}
                      step="any"
                      value={land.transferDutyPercent}
                      onChange={(e) =>
                        setLandField("transferDutyPercent", e.target.value)
                      }
                      placeholder="0"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Transfer Duty Amt (₹)
                    </label>
                    <div
                      className="h-7 flex items-center px-1 text-m-caption border-b focus:border-b-2 transition-colors"
                      style={{
                        borderColor: "var(--color-line)",
                        backgroundColor: "var(--color-concrete)",
                        color: "var(--color-ink-700)",
                      }}
                    >
                      {transferDutyAmount > 0
                        ? formatCurrency(transferDutyAmount)
                        : "—"}
                    </div>
                  </div>
                </div>

                {/* Additional acquisition costs */}
                <div className="grid grid-cols-3 gap-1.5 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Brokerage (₹)
                    </label>
                    <input aria-label="Brokerage Amount"
                      type="number"
                      min={0}
                      step="0.01"
                      value={land.brokerageAmount}
                      onChange={(e) =>
                        setLandField("brokerageAmount", e.target.value)
                      }
                      placeholder="0"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Legal Fees (₹)
                    </label>
                    <input aria-label="Legal Fees"
                      type="number"
                      min={0}
                      step="0.01"
                      value={land.legalFees}
                      onChange={(e) =>
                        setLandField("legalFees", e.target.value)
                      }
                      placeholder="0"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Other (₹)
                    </label>
                    <input aria-label="EDC/IDC"
                      type="number"
                      min={0}
                      step="0.01"
                      value={land.otherCharges}
                      onChange={(e) =>
                        setLandField("otherCharges", e.target.value)
                      }
                      placeholder="EDC/IDC"
                      inputMode="decimal"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                </div>

                <div
                  className="flex items-center justify-between "
                  style={{ borderTop: "1px solid var(--color-line)" }}
                >
                  <span
                    className="text-m-body font-bold"
                    style={{ color: "var(--color-ink-500)" }}
                  >
                    Total
                  </span>
                  <span
                    className="text-m-section font-bold tabular-nums"
                    style={{ color: "var(--color-ink-500)" }}
                  >
                    {formatCurrency(calculatedTotal)}
                  </span>
                </div>
              </div>

              {/* Additional Costs — recurring / future costs */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <div className="flex items-center justify-between">
                  <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                    Additional Costs
                  </p>
                  <button
                    type="button"
                    className="flex items-center gap-1 text-m-caption font-medium"
                    style={{ color: "var(--color-brand)" }}
                    onClick={() => setExtraCosts((c) => [...c, { label: "", amount: "", frequency: "ONE_TIME", interval: "YEARLY", startDate: localDateISO(), occurrences: "" }])}
                  >
                    <Plus className="size-3" /> Add
                  </button>
                </div>
                {extraCosts.length === 0 && (
                  <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>
                    No additional costs. Add yearly lease rent, EDC/IDC, maintenance, or any future-dated charge.
                  </p>
                )}
                {extraCosts.map((c, i) => (
                  <div key={i} className="rounded-[0.375rem] border p-2 space-y-3" style={{ borderColor: "var(--color-line)" }}>
                    <div className="flex items-start gap-1">
                      <input aria-label="Label (e.g. Yearly Lease Rent)"
                        className={inputClass}
                        style={inputStyle}
                        value={c.label}
                        onChange={(e) => setExtraCosts((arr) => arr.map((x, j) => j === i ? { ...x, label: e.target.value } : x))}
                        placeholder="Label (e.g. Yearly Lease Rent)"
                      />
                      <button type="button" onClick={() => setExtraCosts((arr) => arr.filter((_, j) => j !== i))} aria-label="Remove extra cost" className="mt-1.5 shrink-0" style={{ color: "var(--color-ink-400)" }}>
                        <X className="size-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                      <input aria-label="Extra Costs"
                        type="number"
                        min="0"
                        step="any"
                        className={inputClass}
                        style={inputStyle}
                        value={c.amount}
                        onChange={(e) => setExtraCosts((arr) => arr.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))}
                        placeholder="Amount ₹"
                      />
                      <EnumSelect
                        label=""
                        value={c.frequency}
                        onChange={(v) => setExtraCosts((arr) => arr.map((x, j) => j === i ? { ...x, frequency: v as "ONE_TIME" | "RECURRING" } : x))}
                        options={[
                          { value: "ONE_TIME", label: "One-time" },
                          { value: "RECURRING", label: "Recurring" },
                        ]}
                      />
                    </div>
                    {c.frequency === "RECURRING" && (
                      <EnumSelect
                        label=""
                        value={c.interval}
                        onChange={(v) => setExtraCosts((arr) => arr.map((x, j) => j === i ? { ...x, interval: v as typeof c.interval } : x))}
                        options={[
                          { value: "MONTHLY", label: "Monthly" },
                          { value: "QUARTERLY", label: "Quarterly" },
                          { value: "HALF_YEARLY", label: "Half-Yearly" },
                          { value: "YEARLY", label: "Yearly" },
                        ]}
                      />
                    )}
                  </div>
                ))}
              </div>

              {/* Registry & Documents */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Registry & Documents
                </p>
                <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                  <div>
                    <label className={labelClass} style={labelStyle}>
                      Registry No.
                    </label>
                    <input aria-label="Registry No"
                      type="text"
                      value={land.registryNo}
                      onChange={(e) => setLandField("registryNo", e.target.value)}
                      placeholder="REG-2024-0123"
                      enterKeyHint="next"
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                  <div className="pl-2">
                    <label className={labelClass} style={labelStyle}>
                      Purchase Date
                    </label>
                    <input aria-label="Purchase Date"
                      type="date"
                      value={land.purchaseDate}
                      onChange={(e) =>
                        setLandField("purchaseDate", e.target.value)
                      }
                      className={inputClass}
                      style={inputStyle}
                    />
                  </div>
                </div>

                {/* Document upload */}
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Document
                  </label>
                  {documentUrl ? (
                    <div
                      className="flex items-center justify-between gap-1 rounded-[0.5rem] border px-3 py-2"
                      style={{
                        borderColor: "var(--color-line)",
                        backgroundColor: "var(--color-concrete)",
                      }}
                    >
                      <a
                        href={documentUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-w-0 items-center gap-1.5 text-m-body underline underline-offset-2"
                        style={{ color: "var(--color-ink-500)" }}
                      >
                        <FileText
                          className="size-3.5 shrink-0"
                          style={{ color: "var(--color-ink-700)" }}
                        />
                        <span className="truncate">
                          {documentName || "View document"}
                        </span>
                      </a>
                      <button
                        type="button"
                        onClick={removeDocument}
                        className="shrink-0 grid place-items-center size-6 rounded press"
                        style={{ color: "var(--color-ink-700)" }}
                        aria-label="Remove"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ) : (
                    <label
                      className="flex cursor-pointer items-center justify-center gap-1.5 rounded-[0.5rem] border border-dashed px-3 py-2.5 text-m-caption transition-colors press"
                      style={{
                        borderColor: "var(--color-line)",
                        color: "var(--color-ink-700)",
                      }}
                    >
                      <Upload className="size-3.5" />
                      {uploading
                        ? "Uploading…"
                        : "Upload sale deed / registry document"}
                      <input
                        type="file"
                        className="hidden"
                        onChange={handleFileUpload}
                        disabled={uploading}
                        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.zip"
                      />
                    </label>
                  )}
                </div>

                {/* Parent parcel number */}
                <div>
                  <label className={labelClass} style={labelStyle}>
                    Parent Parcel Number
                  </label>
                  <input aria-label="Parent Parcel Number"
                    type="text"
                    value={land.parentParcelNumber}
                    onChange={(e) =>
                      setLandField("parentParcelNumber", e.target.value)
                    }
                    placeholder="PLOT-1 (default)"
                    enterKeyHint="next"
                    className={inputClass}
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* Purchase Mode */}
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Purchase Mode
                </p>
                <div>
                  <label className={labelClass} style={labelStyle}>
                    How is this land being purchased?
                  </label>
                  <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                    <button
                      type="button"
                      onClick={() => selectMode("WHOLE")}
                      className="rounded-[0.5rem] border p-3 text-left transition-colors press"
                      style={{
                        borderColor:
                          mode === "WHOLE"
                            ? "var(--color-ink-950)"
                            : "var(--color-line)",
                        backgroundColor:
                          mode === "WHOLE"
                            ? "var(--color-concrete)"
                            : "transparent",
                      }}
                    >
                      <CircleDollarSign
                        className="size-4 mb-1"
                        style={{
                          color:
                            mode === "WHOLE"
                              ? "var(--color-ink-950)"
                              : "var(--color-ink-500)",
                        }}
                      />
                      <div
                        className="text-m-body font-bold"
                        style={{ color: "var(--color-ink-500)" }}
                      >
                        Whole Plot
                      </div>
                      <div
                        className="text-m-caption"
                        style={{ color: "var(--color-ink-700)" }}
                      >
                        Single parcel
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => selectMode("SUBDIVIDED")}
                      className="rounded-[0.5rem] border p-3 text-left transition-colors press"
                      style={{
                        borderColor:
                          mode === "SUBDIVIDED"
                            ? "var(--color-ink-950)"
                            : "var(--color-line)",
                        backgroundColor:
                          mode === "SUBDIVIDED"
                            ? "var(--color-concrete)"
                            : "transparent",
                      }}
                    >
                      <SplitSquareHorizontal
                        className="size-4 mb-1"
                        style={{
                          color:
                            mode === "SUBDIVIDED"
                              ? "var(--color-ink-950)"
                              : "var(--color-ink-500)",
                        }}
                      />
                      <div
                        className="text-m-body font-bold"
                        style={{ color: "var(--color-ink-500)" }}
                      >
                        Sub-divided
                      </div>
                      <div
                        className="text-m-caption"
                        style={{ color: "var(--color-ink-700)" }}
                      >
                        Multiple sections
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Step 2: Sections */}
          {step === 2 && (
            <>
              {mode === "WHOLE" ? (
                <MobileSectionEditor
                  section={sections[0]!}
                  index={0}
                  areaUnit={land.areaUnit}
                  totalCost={totalCostNum}
                  sectionsAreaSum={sectionsAreaSum}
                  projects={localProjects}
                  landLocation={land.location}
                  canRemove={false}
                  isWhole
                  onUpdate={(patch) => updateSection(sections[0]!.id, patch)}
                  onRemove={() => {}}
                  onProjectCreated={(p) =>
                    setLocalProjects((prev) => [...prev, p])
                  }
                  inputClass={inputClass}
                  inputStyle={inputStyle}
                  labelClass={labelClass}
                  labelStyle={labelStyle}
                  cardStyle={cardStyle}
                />
              ) : (
                <>
                  {sections.map((sec, i) => (
                    <MobileSectionEditor
                      key={sec.id}
                      section={sec}
                      index={i}
                      areaUnit={land.areaUnit}
                      totalCost={totalCostNum}
                      sectionsAreaSum={sectionsAreaSum}
                      projects={localProjects}
                      landLocation={land.location}
                      canRemove={sections.length > 2}
                      onUpdate={(patch) => updateSection(sec.id, patch)}
                      onRemove={() => removeSection(sec.id)}
                      onProjectCreated={(p) =>
                        setLocalProjects((prev) => [...prev, p])
                      }
                      inputClass={inputClass}
                      inputStyle={inputStyle}
                      labelClass={labelClass}
                      labelStyle={labelStyle}
                      cardStyle={cardStyle}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={addSection}
                    className="w-full h-10 rounded-[0.5rem] border text-m-body font-bold text-m-body press flex items-center justify-center gap-1.5"
                    style={{
                      borderColor: "var(--color-line)",
                      color: "var(--color-ink-600)",
                    }}
                  >
                    <Plus className="size-3.5" /> Add Section
                  </button>
                  {/* Area conservation */}
                  <div
                    className="rounded-[0.5rem] px-3 py-2 text-m-caption"
                    style={{
                      border: `1px solid ${areaValid ? "var(--color-line)" : "var(--color-stop)"}`,
                      backgroundColor: areaValid
                        ? "var(--color-concrete)"
                        : "rgba(239,68,68,0.05)",
                      color: areaValid
                        ? "var(--color-ink-500)"
                        : "var(--color-stop)",
                    }}
                  >
                    Sections:{" "}
                    <strong>
                      {formatNumber(sectionsAreaSum, 2)} {land.areaUnit}
                    </strong>
                    {" / "}Total:{" "}
                    <strong>
                      {formatNumber(totalAreaNum, 2)} {land.areaUnit}
                    </strong>
                    {!areaValid && (
                      <span> — Diff: {formatNumber(areaDiff, 2)}</span>
                    )}
                    {areaValid && <Check className="inline ml-1 size-2.5" />}
                  </div>
                </>
              )}
            </>
          )}

          {/* Step 3: Review */}
          {step === 3 && (
            <>
              <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3.5" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                  Review Land Purchase
                </p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-m-caption">
                  <div style={{ color: "var(--color-ink-700)" }}>
                    Seller:{" "}
                    <span style={{ color: "var(--color-ink-500)" }}>
                      {land.sellerName}
                    </span>
                  </div>
                  <div style={{ color: "var(--color-ink-700)" }}>
                    Type:{" "}
                    <span style={{ color: "var(--color-ink-500)" }}>
                      {land.landType === "FREEHOLD"
                        ? "Freehold"
                        : `Leasehold (${land.leaseType === "ONE_TIME" ? "One-time" : "Yearly"})`}
                    </span>
                  </div>
                  <div style={{ color: "var(--color-ink-700)" }}>
                    Mode:{" "}
                    <span style={{ color: "var(--color-ink-500)" }}>
                      {mode === "WHOLE" ? "Whole" : "Sub-divided"}
                    </span>
                  </div>
                  <div style={{ color: "var(--color-ink-700)" }}>
                    Area:{" "}
                    <span style={{ color: "var(--color-ink-500)" }}>
                      {formatNumber(totalAreaNum, 2)} {land.areaUnit}
                    </span>
                  </div>
                  {land.location && (
                    <div style={{ color: "var(--color-ink-700)" }}>
                      Location:{" "}
                      <span style={{ color: "var(--color-ink-500)" }}>
                        {land.location}
                      </span>
                    </div>
                  )}
                </div>
                {/* Cost breakup summary */}
                <div
                  className=".5 space-y-3.5 text-m-caption"
                  style={{ borderTop: "1px solid var(--color-line)" }}
                >
                  <div className="flex justify-between">
                    <span style={{ color: "var(--color-ink-700)" }}>Base:</span>{" "}
                    <strong
                      style={{ color: "var(--color-ink-500)" }}
                      className="tabular-nums"
                    >
                      {formatCurrency(baseCostNum)}
                    </strong>
                  </div>
                  {isLeasehold && leaseRentAmount > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Rent ({land.leaseRentPercent}%):
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(leaseRentAmount)}
                      </strong>
                    </div>
                  )}
                  {isLeasehold && gstAmount > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        GST ({land.gstPercent}%):
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(gstAmount)}
                      </strong>
                    </div>
                  )}
                  {registrationAmount > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Reg. ({land.registrationPercent}%):
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(registrationAmount)}
                      </strong>
                    </div>
                  )}
                  {stampDutyAmount > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Stamp ({land.stampDutyPercent}%):
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(stampDutyAmount)}
                      </strong>
                    </div>
                  )}
                  {transferDutyAmount > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Transfer ({land.transferDutyPercent}%):
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(transferDutyAmount)}
                      </strong>
                    </div>
                  )}
                  {brokerageNum > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Brokerage:
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(brokerageNum)}
                      </strong>
                    </div>
                  )}
                  {legalFeesNum > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Legal Fees:
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(legalFeesNum)}
                      </strong>
                    </div>
                  )}
                  {otherChargesNum > 0 && (
                    <div className="flex justify-between">
                      <span style={{ color: "var(--color-ink-700)" }}>
                        Other:
                      </span>{" "}
                      <strong
                        style={{ color: "var(--color-ink-500)" }}
                        className="tabular-nums"
                      >
                        {formatCurrency(otherChargesNum)}
                      </strong>
                    </div>
                  )}
                  <div
                    className="flex justify-between font-bold pt-0.5"
                    style={{ borderTop: "1px solid var(--color-line)" }}
                  >
                    <span style={{ color: "var(--color-ink-500)" }}>
                      Total:
                    </span>
                    <strong
                      style={{ color: "var(--color-ink-500)" }}
                      className="tabular-nums"
                    >
                      {formatCurrency(calculatedTotal)}
                    </strong>
                  </div>
                </div>
              </div>
              <div
                className="text-m-body font-bold "
                style={{ color: "var(--color-ink-500)" }}
              >
                Parcels ({sections.length})
              </div>
              <div className="flex flex-col gap-3">
                {sections.map((s, _i) => (
                  <div key={s.id} className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
                    <div className="flex items-center justify-between">
                      <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
                        {s.number}
                      </p>
                      <MobilePurposeBadge purpose={s.purpose} />
                    </div>
                    <div
                      className="grid grid-cols-3 gap-1.5 text-m-caption"
                      style={{ color: "var(--color-ink-700)" }}
                    >
                      <div>
                        Area:{" "}
                        <strong style={{ color: "var(--color-ink-500)" }}>
                          {formatNumber(Number(s.area) || 0, 2)} {land.areaUnit}
                        </strong>
                      </div>
                      <div>
                        Cost:{" "}
                        <strong style={{ color: "var(--color-ink-500)" }}>
                          {formatCurrency(sectionCost(s))}
                        </strong>
                      </div>
                      <div>
                        {s.purpose === "SELL" && s.askingPrice && (
                          <>
                            Ask:{" "}
                            <strong style={{ color: "var(--color-ink-500)" }}>
                              {formatCurrency(Number(s.askingPrice))}
                            </strong>
                          </>
                        )}
                        {s.purpose === "PROJECT" && (
                          <>
                            Project:{" "}
                            <strong style={{ color: "var(--color-ink-500)" }}>
                              {s.projectId
                                ? localProjects.find(
                                    (p) => p.id === s.projectId,
                                  )?.name
                                : s.projectCreateName}
                            </strong>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Step 4: Permissions & Legal (post-creation) */}
          {step === 4 && createdLandPurchaseId && (
            <>
              <div
                className="rounded-[0.5rem] px-3 py-2.5 flex items-start gap-1"
                style={{ backgroundColor: "var(--color-concrete)" }}
              >
                <ShieldCheck
                  className="size-4 shrink-0 mt-0.5"
                  style={{ color: "var(--color-brand)" }}
                />
                <div>
                  <div
                    className="text-m-section font-bold"
                    style={{ color: "var(--color-ink-500)" }}
                  >
                    Land recorded — add permissions
                  </div>
                  <div
                    className="text-m-caption"
                    style={{ color: "var(--color-ink-700)" }}
                  >
                    Start recording ownership certificate, non-encumbrance, land
                    sanction (CLU), mutation, ATS, and transfer duty. You can
                    also add these later from the Legal tab.
                  </div>
                </div>
              </div>
              <MobileLegalDocsSection
                docs={createdLegalDocs}
                landPurchaseId={createdLandPurchaseId}
                canManage={true}
                context="LAND"
              />
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="sticky bottom-0 flex gap-1 p-4 pt-2"
          style={{
            backgroundColor: "var(--color-paper)",
            borderTop: "1px solid var(--color-line)",
          }}
        >
          {step > 1 && step < 4 && (
            <button
              type="button"
              onClick={back}
              disabled={saving}
              className="h-11 rounded-[0.5rem] border text-m-section font-bold text-m-body press disabled:opacity-50 flex items-center justify-center gap-1"
              style={{
                borderColor: "var(--color-line)",
                color: "var(--color-ink-700)",
                backgroundColor: "var(--color-paper)",
                minWidth: "5rem",
              }}
            >
              <ChevronLeft className="size-4" /> Back
            </button>
          )}
          {step < 3 ? (
            <button
              type="button"
              onClick={next}
              disabled={saving}
              className="w-full h-11 rounded-[0.5rem] text-m-section font-bold text-m-body press disabled:opacity-50 flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: "var(--color-ink-950)",
                color: "var(--color-paper)",
              }}
            >
              Next <ChevronRight className="size-4" />
            </button>
          ) : step === 3 ? (
            <button
              type="button"
              onClick={onSubmit}
              disabled={saving}
              className="w-full h-11 rounded-[0.5rem] text-m-section font-bold text-m-body press disabled:opacity-50 flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: "var(--color-ink-950)",
                color: "var(--color-paper)",
              }}
            >
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" />
              )}
              {saving ? "Saving…" : "Record Purchase"}
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="w-full h-11 rounded-[0.5rem] text-m-section font-bold text-m-body press flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: "var(--color-ink-950)",
                color: "var(--color-paper)",
              }}
            >
              <Check className="size-4" /> Done
            </button>
          )}
        </div>
    </MobileDialog>
  );
}

// ─── Mobile Section Editor ───
function MobileSectionEditor({
  section,
  index,
  areaUnit,
  totalCost,
  sectionsAreaSum,
  projects,
  landLocation,
  canRemove,
  isWhole,
  onUpdate,
  onRemove,
  onProjectCreated,
  inputClass,
  inputStyle,
  labelClass,
  labelStyle,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  cardStyle,
}: {
  section: SectionForm;
  index: number;
  areaUnit: string;
  totalCost: number;
  sectionsAreaSum: number;
  projects: ProjectOption[];
  landLocation: string;
  canRemove: boolean;
  isWhole?: boolean;
  onUpdate: (patch: Partial<SectionForm>) => void;
  onRemove: () => void;
  onProjectCreated: (p: ProjectOption) => void;
  inputClass: string;
  inputStyle: React.CSSProperties;
  labelClass: string;
  labelStyle: React.CSSProperties;
  cardStyle: React.CSSProperties;
}) {
  const cost =
    sectionsAreaSum > 0
      ? (totalCost * (Number(section.area) || 0)) / sectionsAreaSum
      : 0;

  return (
    <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
      <div className="flex items-center justify-between">
        <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
          {isWhole ? "Parcel" : `Section ${index + 1}`}
        </p>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="grid place-items-center size-6 rounded press"
            style={{ color: "var(--color-stop)" }}
            aria-label="Remove"
          >
            <Trash2 className="size-3.5" />
          </button>
        )}
      </div>

      <div className={isWhole ? "space-y-3" : "grid grid-cols-2 gap-2 divide-x"} style={{ borderColor: "var(--color-line)" }}>
        <div>
          <label className={labelClass} style={labelStyle}>
            Parcel No. *
          </label>
          <input aria-label="Parcel No. *"
            type="text"
            value={section.number}
            onChange={(e) => onUpdate({ number: e.target.value })}
            placeholder="PLOT-01"
            className={inputClass}
            style={inputStyle}
          />
        </div>
        {!isWhole && (
          <div>
            <label className={labelClass} style={labelStyle}>
              Area ({areaUnit}) *
            </label>
            <input aria-label={`Area (${areaUnit})`}
              type="number"
              min={0}
              step="any"
              value={section.area}
              onChange={(e) => onUpdate({ area: e.target.value })}
              placeholder="0"
              inputMode="decimal"
              className={inputClass}
              style={inputStyle}
            />
          </div>
        )}
        {isWhole && (
          <div
            className="text-m-caption"
            style={{ color: "var(--color-ink-700)" }}
          >
            Area:{" "}
            <strong style={{ color: "var(--color-ink-500)" }}>
              {formatNumber(Number(section.area) || 0, 2)} {areaUnit}
            </strong>{" "}
            (from total)
          </div>
        )}
      </div>

      {Number(section.area) > 0 && (
        <div
          className="text-m-caption"
          style={{ color: "var(--color-ink-700)" }}
        >
          Cost:{" "}
          <strong style={{ color: "var(--color-ink-500)" }}>
            {formatCurrency(cost)}
          </strong>{" "}
          (PRO_RATA)
        </div>
      )}

      {/* Purpose */}
      <div>
        <label className={labelClass} style={labelStyle}>
          Purpose
        </label>
        <div className="grid grid-cols-3 gap-1.5 divide-x" style={{ borderColor: "var(--color-line)" }}>
          {[
            { value: "SELL" as const, label: "Sell", icon: CircleDollarSign },
            { value: "PROJECT" as const, label: "Project", icon: Building2 },
            { value: "HOLD" as const, label: "Hold", icon: MapPin },
          ].map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                onUpdate({ purpose: opt.value });
                haptic(10);
              }}
              className="rounded-[0.375rem] border py-2 text-center transition-colors press"
              style={{
                borderColor:
                  section.purpose === opt.value
                    ? "var(--color-ink-950)"
                    : "var(--color-line)",
                backgroundColor:
                  section.purpose === opt.value
                    ? "var(--color-concrete)"
                    : "transparent",
              }}
            >
              <opt.icon
                className="mx-auto size-3.5 mb-0.5"
                style={{
                  color:
                    section.purpose === opt.value
                      ? "var(--color-ink-950)"
                      : "var(--color-ink-500)",
                }}
              />
              <div
                className="text-m-caption font-bold"
                style={{
                  color:
                    section.purpose === opt.value
                      ? "var(--color-ink-950)"
                      : "var(--color-ink-500)",
                }}
              >
                {opt.label}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* SELL: asking price */}
      {section.purpose === "SELL" && (
        <div>
          <label className={labelClass} style={labelStyle}>
            Asking Price (₹) — optional
          </label>
          <input aria-label="Asking Price (₹) — optional"
            type="number"
            min={0}
            step="any"
            value={section.askingPrice}
            onChange={(e) => onUpdate({ askingPrice: e.target.value })}
            placeholder="0"
            inputMode="numeric"
            className={inputClass}
            style={inputStyle}
          />
        </div>
      )}

      {/* PROJECT: select or create */}
      {section.purpose === "PROJECT" && (
        <MobileSelectWithCreate
          label="Project"
          required
          value={section.projectId}
          onChange={(v) => onUpdate({ projectId: v, projectCreateName: "" })}
          placeholder="Select a project…"
          options={projects.map((p) => ({ value: p.id, label: p.name }))}
          inputClass={inputClass}
          inputStyle={inputStyle}
          renderDialog={({ open, onClose, onCreated, originRect }) => (
            <MobileFabModal open={open} onClose={onClose} originRect={originRect} title="New Project" nested>
              <MobileNewProjectDialog
                open={open}
                onClose={onClose}
                initial={{
                  type: "LAND",
                  status: "PLANNED",
                  address: landLocation || undefined,
                  totalSellableArea: Number(section.area) || undefined,
                }}
                onCreated={(p) => {
                  onProjectCreated(p);
                  onCreated(p.id, p.name);
                }}
              />
            </MobileFabModal>
          )}
        />
      )}
    </div>
  );
}

function MobilePurposeBadge({ purpose }: { purpose: Purpose }) {
  const config = {
    SELL: {
      label: "For Sale",
      bg: "rgba(34,197,94,0.1)",
      color: "rgb(22,163,74)",
    },
    PROJECT: {
      label: "Project",
      bg: "var(--color-concrete)",
      color: "var(--color-ink-500)",
    },
    HOLD: {
      label: "Hold",
      bg: "var(--color-line)",
      color: "var(--color-ink-700)",
    },
  };
  const c = config[purpose];
  return (
    <span
      className="rounded-full px-2 py-0.5 text-m-caption font-bold"
      style={{ backgroundColor: c.bg, color: c.color }}
    >
      {c.label}
    </span>
  );
}