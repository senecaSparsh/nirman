"use client";

import { useState, useMemo, useEffect, Children, isValidElement, cloneElement } from "react";
import { useRouter } from "next/navigation";
import { mutate } from "swr";
import { Plus, X, CheckCircle2, AlertCircle, Repeat, Zap, Loader2, Send, MapPin, ScanLine, FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { haptic } from "@/lib/haptic";
import { SearchableMaterialPicker } from "@/components/mobile/searchable-material-picker";
import { PhotoUploader, type Photo } from "@/components/ui/photo-uploader";
import { useDrafts } from "@/lib/offline/use-drafts";
import { enqueue } from "@/lib/offline/queue";
import { DraftBanner } from "@/components/mobile/draft-banner";
import { formatRelativeTime, localDateISO } from "@/lib/utils";
import { useSmartDefaults } from "@/lib/use-smart-defaults";
import { useNearestProject } from "@/lib/use-nearest-project";
import { useConfirm } from "@/lib/use-confirm";
import { MobileSelectWithCreate } from "@/components/mobile/MobileSelectWithCreate";
import { MobileProjectSelect, MobileEmployeeSelect } from "@/components/mobile/selectors";
import { EnumSelect } from "@/components/mobile/v2/form-primitives";

type MaterialLine = { materialId: string; qty: string; unitCost: string };
type LaborLine = { employeeId: string; crewId: string; hoursWorked: string; taskDescription: string };

type ExistingDpr = {
  id: string;
  projectId: string;
  date: string;
  approvalStatus: string;
  weather: string | null;
  workSummary: string;
  workType: string | null;
  workQty: number | null;
  workUnit: string | null;
  progressPct: number;
  blockers: string | null;
  tomorrowPlan: string | null;
  notes: string | null;
  materialLines: { materialId: string; qty: number; unitCost: number }[];
  laborLines: { employeeId: string | null; crewId: string | null; hoursWorked: number; taskDescription: string }[];
};

type YesterdayDpr = {
  workSummary: string;
  weather: string | null;
  materialLines: { materialId: string; qty: number; unitCost: number }[];
  laborLines: { employeeId: string | null; crewId: string | null; hoursWorked: number; taskDescription: string }[];
};

const inputClass = "w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors";
const inputStyle = {
  borderColor: "var(--color-line)",
  backgroundColor: "transparent",
  color: "var(--color-ink-950)",
} as React.CSSProperties;

function FormField({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  // The visual <label> isn't programmatically associated with the control
  // (children are opaque React nodes), so give the control an aria-label of
  // the same text — a screen-reader user hears "Date" not bare "edit text".
  const labeled = Children.map(children, (child) =>
    isValidElement(child) &&
    (child.type === "input" || child.type === "select" || child.type === "textarea") &&
    (child.props as Record<string, unknown>)["aria-label"] == null
      ? cloneElement(child as React.ReactElement<Record<string, unknown>>, { "aria-label": label })
      : child,
  );
  return (
    <div>
      <label
        className="block text-m-caption font-bold mb-0"
        style={{ color: "var(--color-ink-700)" }}
      >
        {label}
        {required ? <span style={{ color: "var(--color-stop)" }}> *</span> : null}
      </label>
      {labeled}
    </div>
  );
}

function SectionCard({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className="rounded-[0.625rem] border p-3 flex flex-col gap-3"
      style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
    >
      <div className="flex items-center justify-between">
        <h2
          className="text-m-section font-extrabold tracking-tight"
          style={{ color: "var(--color-ink-950)" }}
        >
          {title}
        </h2>
        {action}
      </div>
      {children}
    </div>
  );
}

export function MobileDprForm({
  projects,
  employees,
  crews,
  materials,
  existingDprsByProject,
  yesterdayDprsByProject,
  initialProjectId,
  lockedPeriods,
  canOverrideLock,
  onClose,
  onCreated,
}: {
  projects: { id: string; name: string }[];
  employees: { id: string; name: string; trade: string | null }[];
  crews: { id: string; name: string }[];
  materials: { id: string; name: string; unit: string | null; standardCost: number }[];
  existingDprsByProject: Record<string, ExistingDpr>;
  yesterdayDprsByProject: Record<string, YesterdayDpr>;
  /** Deep-link prefill (?project=) — wins over the last-used default. */
  initialProjectId?: string | null;
  /** Payroll periods already processed/paid — a DPR can't post labour cost
   *  into them (server returns 409). Surfaced up-front so the user doesn't
   *  fill the whole form before learning it's locked. */
  lockedPeriods?: { start: string; end: string; label: string }[];
  /** Admin approver (owner-tier) — may file a back-dated DPR into a locked period. */
  canOverrideLock?: boolean;
  /** Called when the form is dismissed (modal close). */
  onClose?: () => void;
  /** Called after a DPR is successfully submitted/updated. */
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const { getDefault, recordDefaults } = useSmartDefaults("dpr");
  const { nearestProjectId, nearestProjectName, distanceMeters, loading: gpsLoading, request: requestGps } = useNearestProject();

  const today = localDateISO();
  const [fProject, setFProject] = useState("");
  const [fDate, setFDate] = useState(today);
  const [fWorkType, setFWorkType] = useState(getDefault("workType") ?? "Foundation");
  const [fWorkQty, setFWorkQty] = useState("");
  const [fWorkUnit, setFWorkUnit] = useState("sqft");
  const [fWeather, setFWeather] = useState(getDefault("weather") ?? "");
  const [fWorkSummary, setFWorkSummary] = useState("");
  const [fProgress, setFProgress] = useState("");
  const [fBlockers, setFBlockers] = useState("");
  const [fTomorrow, setFTomorrow] = useState("");
  const [fNotes, setFNotes] = useState("");
  const [fPhotos, setFPhotos] = useState<Photo[]>([]);
  const [editingDprId, setEditingDprId] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [lockOverrideReason, setLockOverrideReason] = useState("");

  // The server rejects edits on approved DPRs (409) — surface it upfront so
  // the user doesn't type changes that can never save.
  const editingDpr = fProject ? existingDprsByProject[fProject] : undefined;
  const editingLocked = !!editingDprId && !!editingDpr
    && (editingDpr.approvalStatus === "APPROVED" || editingDpr.approvalStatus === "SUB_ADMIN_APPROVED");

  // Payroll-lock: the selected date sits inside a processed/paid period —
  // the server will reject the submit, so say so before they type.
  const payrollLock = (lockedPeriods ?? []).find(
    (p) => fDate >= p.start && fDate <= p.end,
  );

  const [materialLines, setMaterialLines] = useState<MaterialLine[]>([]);
  const [laborLines, setLaborLines] = useState<LaborLine[]>([]);

  // ── Draft auto-save ──────────────────────────────────────────
  type DprDraft = {
    fProject: string;
    fDate: string;
    fWorkType: string;
    fWorkQty: string;
    fWorkUnit: string;
    fWeather: string;
    fWorkSummary: string;
    fProgress: string;
    fBlockers: string;
    fTomorrow: string;
    fNotes: string;
    fPhotos: Photo[];
    materialLines: MaterialLine[];
    laborLines: LaborLine[];
  };

  const draftKey = `dpr:${fDate}`;
  const { draft, hasDraft, draftUpdatedAt, saveStatus, saveDraft, clearDraft } = useDrafts<DprDraft>("dpr", draftKey);

  // ── Smart defaults: pre-select last-used project if no draft. A ?project=
  //    deep-link (e.g. "New DPR" on a project page) wins over last-used. ──
  useEffect(() => {
    if (!fProject && !hasDraft) {
      const pick =
        initialProjectId && projects.some((p) => p.id === initialProjectId)
          ? initialProjectId
          : getDefault("project");
      if (pick && projects.some((p) => p.id === pick)) {
        setFProject(pick);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getDefault, hasDraft, projects, initialProjectId]);

  // ── GPS auto-select: when nearest project is found, auto-select it ──
  useEffect(() => {
    if (nearestProjectId && projects.some((p) => p.id === nearestProjectId)) {
      onProjectChange(nearestProjectId);
      haptic(10);
      toast.success(`Auto-selected ${nearestProjectName} (${Math.round(distanceMeters ?? 0)}m away)`);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearestProjectId, nearestProjectName, distanceMeters, projects]);

  // Auto-save form state (debounced via the hook's internal timer)
  useEffect(() => {
    const hasChanges =
      fProject !== "" ||
      fWorkSummary !== "" ||
      fWeather !== "" ||
      fBlockers !== "" ||
      fTomorrow !== "" ||
      fNotes !== "" ||
      materialLines.some((l) => l.materialId && l.qty) ||
      laborLines.some((l) => (l.employeeId || l.crewId) && l.hoursWorked && l.taskDescription) ||
      fPhotos.length > 0;
    if (hasChanges && !editingDprId) {
      saveDraft({
        fProject, fDate, fWorkType, fWorkQty, fWorkUnit, fWeather, fWorkSummary, fProgress,
        fBlockers, fTomorrow, fNotes, fPhotos, materialLines, laborLines,
      });
    }
  }, [fProject, fDate, fWorkType, fWorkQty, fWorkUnit, fWeather, fWorkSummary, fProgress, fBlockers, fTomorrow, fNotes, fPhotos, materialLines, laborLines, editingDprId, saveDraft]);

  function restoreDraft() {
    if (!draft) return;
    if (draft.fProject) setFProject(draft.fProject);
    if (draft.fDate) setFDate(draft.fDate);
    if (draft.fWorkType) setFWorkType(draft.fWorkType);
    if (draft.fWorkQty !== undefined) setFWorkQty(draft.fWorkQty);
    if (draft.fWorkUnit !== undefined) setFWorkUnit(draft.fWorkUnit);
    if (draft.fWeather !== undefined) setFWeather(draft.fWeather);
    if (draft.fWorkSummary) setFWorkSummary(draft.fWorkSummary);
    if (draft.fProgress !== undefined) setFProgress(draft.fProgress);
    if (draft.fBlockers !== undefined) setFBlockers(draft.fBlockers);
    if (draft.fTomorrow !== undefined) setFTomorrow(draft.fTomorrow);
    if (draft.fNotes !== undefined) setFNotes(draft.fNotes);
    if (draft.fPhotos) setFPhotos(draft.fPhotos);
    if (draft.materialLines) setMaterialLines(draft.materialLines);
    if (draft.laborLines) setLaborLines(draft.laborLines);
    toast.success("Draft restored");
  }

  // When the user picks a project, load that project's DPR for today if
  // one already exists (edit mode); otherwise blank the form (create mode).
  function onProjectChange(projectId: string) {
    setFProject(projectId);
    haptic(10);
    const existing = projectId ? existingDprsByProject[projectId] : undefined;
    if (existing) {
      setEditingDprId(existing.id);
      setFDate(existing.date);
      setFWeather(existing.weather ?? "");
      setFWorkSummary(existing.workSummary);
      setFWorkType(existing.workType ?? "Foundation");
      setFWorkQty(existing.workQty != null ? String(existing.workQty) : "");
      setFWorkUnit(existing.workUnit ?? "sqft");
      setFProgress(String(existing.progressPct));
      setFBlockers(existing.blockers ?? "");
      setFTomorrow(existing.tomorrowPlan ?? "");
      setFNotes(existing.notes ?? "");
      setMaterialLines(
        existing.materialLines.map((l) => ({
          materialId: l.materialId,
          qty: String(l.qty),
          unitCost: String(l.unitCost),
        })),
      );
      setLaborLines(
        existing.laborLines.map((l) => ({
          employeeId: l.employeeId ?? "",
          crewId: l.crewId ?? "",
          hoursWorked: String(l.hoursWorked),
          taskDescription: l.taskDescription,
        })),
      );
    } else {
      setEditingDprId(null);
      // Preserve user-entered fields — only reset to defaults if the form
      // is still empty (initial project selection). If the user already
      // typed a summary, don't wipe it just because they switched projects.
      if (!fWorkSummary.trim()) {
        setFWeather("");
        setFProgress("");
        setFBlockers("");
        setFTomorrow("");
        setFNotes("");
        setFPhotos([]);
        setMaterialLines([]);
        setLaborLines([]);
      }
      setFDate(today);
      // Auto-pull today's attendance for new DPRs — supervisors often forget
      // to tap the manual "Attendance" button, leaving labor lines empty.
      if (projectId) {
        autoPullAttendance(projectId);
      }
    }
  }

  // Auto-pull attendance silently (no error toast if it fails — best-effort)
  async function autoPullAttendance(projectId: string) {
    try {
      const res = await fetch(`/api/attendance?date=${today}&projectId=${projectId}`);
      const data = await res.json();
      if (!res.ok) return;
      const records = Array.isArray(data) ? data : data.items ?? [];
      const pulled: LaborLine[] = records
        .filter((r: { status?: string; checkInAt?: string | null }) => r.status === "PRESENT" || r.status === "HALF_DAY" || r.checkInAt)
        .map((r: { employeeId: string | null; employeeName?: string; trade?: string | null; status?: string; hoursWorked?: number | null }) => ({
          employeeId: r.employeeId ?? "",
          crewId: "",
          hoursWorked: r.hoursWorked ? String(r.hoursWorked) : r.status === "HALF_DAY" ? "4" : "8",
          taskDescription: r.trade?.trim() || "Site work",
        }));
      if (pulled.length > 0) {
        setLaborLines(pulled);
        haptic(20);
        toast.success(`Auto-filled ${pulled.length} worker${pulled.length > 1 ? "s" : ""} from today's attendance`);
      }
    } catch {
      // Silent — best-effort, don't block DPR creation
    }
  }

  // ── Repeat yesterday's DPR lines ──────────────────────────────
  const hasYesterdayData = fProject && yesterdayDprsByProject[fProject];
  const yesterdayDpr = hasYesterdayData ? yesterdayDprsByProject[fProject] : null;

  function repeatYesterday() {
    if (!yesterdayDpr) return;
    haptic(20);
    // Copy material lines
    setMaterialLines(
      yesterdayDpr.materialLines.map((l) => ({
        materialId: l.materialId,
        qty: String(l.qty),
        unitCost: String(l.unitCost),
      })),
    );
    // Copy labor lines
    setLaborLines(
      yesterdayDpr.laborLines.map((l) => ({
        employeeId: l.employeeId ?? "",
        crewId: l.crewId ?? "",
        hoursWorked: String(l.hoursWorked),
        taskDescription: l.taskDescription,
      })),
    );
    // Copy work summary + weather as starting point
    if (!fWorkSummary) setFWorkSummary(yesterdayDpr.workSummary);
    if (!fWeather && yesterdayDpr.weather) setFWeather(yesterdayDpr.weather);
    toast.success(`Copied ${yesterdayDpr.materialLines.length} material + ${yesterdayDpr.laborLines.length} labour lines from yesterday`);
  }

  // ── Quick-select material chips ───────────────────────────────
  const quickSelectMaterials = useMemo(() => {
    if (!yesterdayDpr) return [];
    return yesterdayDpr.materialLines.map((l) => {
      const mat = materials.find((m) => m.id === l.materialId);
      return {
        materialId: l.materialId,
        name: mat?.name ?? "Unknown",
        unit: mat?.unit ?? "",
        qty: String(l.qty),
        unitCost: String(l.unitCost),
      };
    });
  }, [yesterdayDpr, materials]);

  function quickAddMaterial(materialId: string, qty: string, unitCost: string) {
    haptic(10);
    setMaterialLines((prev) => [...prev, { materialId, qty, unitCost }]);
  }

  // ── OCR: extract DPR data from a site photo ──────────────────
  const [ocrLoading, setOcrLoading] = useState(false);

  async function runOcr() {
    if (fPhotos.length === 0) {
      toast.error("Add a site photo first, then tap Scan");
      return;
    }
    setOcrLoading(true);
    haptic(15);
    try {
      // Convert the first photo URL to base64
      const photoUrl = fPhotos[0]!.url;
      let base64: string | undefined;
      if (photoUrl.startsWith("data:")) {
        base64 = photoUrl.split(",")[1];
      } else {
        const res = await fetch(photoUrl);
        const blob = await res.blob();
        const reader = new FileReader();
        base64 = await new Promise<string>((resolve) => {
          reader.onloadend = () => resolve(reader.result as string);
          reader.readAsDataURL(blob);
        });
        base64 = base64.split(",")[1];
      }

      const res = await fetch("/api/ocr/dpr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base64 }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "OCR failed");
      }
      const data = await res.json();
      const result = data.result;

      // Populate form fields from OCR result
      if (result.workType) setFWorkType(result.workType);
      if (result.workQty != null) setFWorkQty(String(result.workQty));
      if (result.workUnit) setFWorkUnit(result.workUnit);
      if (result.notes) setFNotes(result.notes);
      if (result.progressPercent != null) setFProgress(String(result.progressPercent));

      // Match material lines to known materials by name
      if (result.materials?.length > 0) {
        const matched: MaterialLine[] = [];
        for (const ml of result.materials) {
          const mat = materials.find(
            (m) => m.name.toLowerCase().includes(ml.materialName.toLowerCase()) ||
                   ml.materialName.toLowerCase().includes(m.name.toLowerCase()),
          );
          if (mat) {
            matched.push({
              materialId: mat.id,
              qty: String(ml.quantity),
              unitCost: String(mat.standardCost),
            });
          }
        }
        if (matched.length > 0) {
          setMaterialLines(matched);
          toast.success(`OCR: filled ${matched.length} material lines from photo`);
        }
      }

      // Match labor lines by trade
      if (result.labor?.length > 0) {
        const matched: LaborLine[] = [];
        for (const ll of result.labor) {
          const emp = employees.find((e) => e.trade?.toLowerCase() === ll.trade.toLowerCase());
          matched.push({
            employeeId: emp?.id ?? "",
            crewId: "",
            hoursWorked: "8",
            taskDescription: ll.trade,
          });
        }
        if (matched.length > 0) {
          setLaborLines(matched);
        }
      }

      if (result.materials?.length === 0 && result.labor?.length === 0) {
        toast.info("OCR completed but no lines detected. The photo may need to be clearer.");
      } else {
        haptic(20);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "OCR failed — fill manually");
    } finally {
      setOcrLoading(false);
    }
  }

  function addMaterialLine() {
    haptic(10);
    setMaterialLines([...materialLines, { materialId: "", qty: "", unitCost: "0" }]);
  }
  function removeMaterialLine(idx: number) {
    haptic(10);
    setMaterialLines(materialLines.filter((_, i) => i !== idx));
  }
  function addLaborLine() {
    haptic(10);
    setLaborLines([...laborLines, { employeeId: "", crewId: "", hoursWorked: "", taskDescription: "" }]);
  }
  function removeLaborLine(idx: number) {
    haptic(10);
    setLaborLines(laborLines.filter((_, i) => i !== idx));
  }

  // ── Pull today's crew attendance for the selected project ──
  const [pullingAttendance, setPullingAttendance] = useState(false);
  async function pullTodaysAttendance() {
    if (!fProject) {
      toast.error("Select a project first");
      return;
    }
    setPullingAttendance(true);
    try {
      const res = await fetch(`/api/attendance?date=${fDate}&projectId=${fProject}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load attendance");
      const records = Array.isArray(data) ? data : data.items ?? [];
      if (records.length === 0) {
        toast.info("No attendance records for today at this project");
        return;
      }
      // Map attendance records to labor lines — each present worker gets a line.
      // Auto-fill taskDescription with the worker's trade (from the attendance
      // API) so the line isn't silently dropped by the submit filter / backend
      // schema, both of which require a non-empty taskDescription.
      const pulled: LaborLine[] = records
        .filter((r: { status?: string; checkInAt?: string | null }) => r.status === "PRESENT" || r.status === "HALF_DAY" || r.checkInAt)
        .map((r: { employeeId: string | null; employeeName?: string; trade?: string | null; status?: string; hoursWorked?: number | null }) => ({
          employeeId: r.employeeId ?? "",
          crewId: "",
          hoursWorked: r.hoursWorked ? String(r.hoursWorked) : r.status === "HALF_DAY" ? "4" : "8",
          taskDescription: r.trade?.trim() || "Site work",
        }));
      if (pulled.length === 0) {
        toast.info("No checked-in workers found for today");
        return;
      }
      // Merge with existing labor lines (avoid duplicates by employeeId)
      const existingIds = new Set(laborLines.map((l) => l.employeeId).filter(Boolean));
      const newLines = pulled.filter((l) => l.employeeId && !existingIds.has(l.employeeId));
      if (newLines.length === 0) {
        toast.info("All checked-in workers are already in the labour list");
        return;
      }
      setLaborLines([...laborLines, ...newLines]);
      haptic(20);
      toast.success(`Pulled ${newLines.length} worker${newLines.length > 1 ? "s" : ""} from today's attendance`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to pull attendance");
    } finally {
      setPullingAttendance(false);
    }
  }

  async function submit() {
    if (!fProject) {
      haptic([50, 20, 50]);
      return toast.error("Select a project");
    }
    if (!fWorkSummary.trim()) {
      haptic([50, 20, 50]);
      return toast.error("Work summary is required");
    }

    // A DPR with no labour or material data is meaningless on the server
    // (submitDPR 400s) — but a genuine no-work day is valid. Surface the
    // distinction instead of a bare error: confirm it's a no-work day, then
    // send skipAttendanceCheck so the server accepts it.
    const hasMaterials = materialLines.some((l) => l.materialId && Number(l.qty) > 0);
    const hasLabor = laborLines.some((l) => (l.employeeId || l.crewId) && Number(l.hoursWorked) > 0 && l.taskDescription);
    let skipAttendanceCheck = false;
    if (!hasMaterials && !hasLabor) {
      const ok = await confirm({
        title: "No labour or materials recorded",
        description: "This DPR has no labour lines and no materials used. Submit it anyway as a no-work day?",
        confirmLabel: "Submit no-work day",
        cancelLabel: "Add lines",
      });
      if (!ok) return;
      skipAttendanceCheck = true;
    }

    setSubmitting(true);
    haptic(10);
    try {
      const res = await fetch("/api/dprs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: fProject,
          date: fDate,
          weather: fWeather || null,
          workSummary: fWorkSummary,
          workType: fWorkType || null,
          workQty: fWorkQty ? Number(fWorkQty) : null,
          workUnit: fWorkUnit || null,
          progressPct: fProgress ? Number(fProgress) : null,
          blockers: fBlockers || null,
          tomorrowPlan: fTomorrow || null,
          notes: fNotes || null,
          photoUrls: fPhotos.filter((p) => !p.url.startsWith("blob:")).map((p) => p.url),
          materialLines: materialLines
            .filter((l) => l.materialId && Number(l.qty) > 0)
            .map((l) => ({
              materialId: l.materialId,
              qty: Number(l.qty),
              unitCost: Number(l.unitCost) || 0,
            })),
          laborLines: laborLines
            .filter((l) => (l.employeeId || l.crewId) && Number(l.hoursWorked) > 0 && l.taskDescription)
            .map((l) => ({
              employeeId: l.employeeId || null,
              crewId: l.crewId || null,
              hoursWorked: Number(l.hoursWorked),
              taskDescription: l.taskDescription,
            })),
          skipAttendanceCheck,
          lockOverrideReason: payrollLock && canOverrideLock ? lockOverrideReason.trim() || undefined : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to submit DPR");
      haptic([10, 40, 80]);
      if (data.autoApproveError) toast.warning(`DPR saved, but final approval didn't go through: ${data.autoApproveError}`);
      else toast.success(editingDprId ? "DPR updated" : "DPR submitted");
      // Bust the briefing cache — home still showed "Submit DPR" otherwise.
      void mutate("/api/briefing");
      // Record smart defaults for next time
      recordDefaults({ project: fProject, workType: fWorkType, weather: fWeather });
      clearDraft();
      onCreated?.();
      // If we're in a modal (onClose provided), close it and stay on the list.
      // Otherwise (standalone page), navigate to the site dashboard.
      if (onClose) {
        onClose();
      } else {
        router.push("/m/site");
      }
    } catch (err) {
      // Offline: the DPR body is upsert-safe ([projectId,date] unique), so
      // queue it for background sync instead of losing the submission.
      const isOffline = !navigator.onLine || err instanceof TypeError;
      if (isOffline) {
        try {
          await enqueue("dpr", {
            projectId: fProject,
            date: fDate,
            weather: fWeather || null,
            workSummary: fWorkSummary,
            workType: fWorkType || null,
            workQty: fWorkQty ? Number(fWorkQty) : null,
            workUnit: fWorkUnit || null,
            progressPct: fProgress ? Number(fProgress) : null,
            blockers: fBlockers || null,
            tomorrowPlan: fTomorrow || null,
            notes: fNotes || null,
            // Photos retained offline carry blob: previews (useless server-
            // side) — send their blob refs in pendingPhotoIds so sync uploads
            // them first and substitutes the real URLs before replay.
            photoUrls: fPhotos.filter((p) => !p.pendingId).map((p) => p.url),
            pendingPhotoIds: fPhotos.filter((p) => p.pendingId).map((p) => p.pendingId!),
            materialLines: materialLines
              .filter((l) => l.materialId && Number(l.qty) > 0)
              .map((l) => ({ materialId: l.materialId, qty: Number(l.qty), unitCost: Number(l.unitCost) || 0 })),
            laborLines: laborLines
              .filter((l) => (l.employeeId || l.crewId) && Number(l.hoursWorked) > 0 && l.taskDescription)
              .map((l) => ({ employeeId: l.employeeId || null, crewId: l.crewId || null, hoursWorked: Number(l.hoursWorked), taskDescription: l.taskDescription })),
          });
          haptic([10, 40, 80]);
          toast.success("Saved offline — will sync when you're back online", {
            action: { label: "View queue", onClick: () => router.push("/m/queue") },
          });
          clearDraft();
          onCreated?.();
          if (onClose) onClose(); else router.push("/m/site");
          return;
        } catch {
          // Queue write failed — fall through to the generic error.
        }
      }
      haptic([50, 20, 50]);
      toast.error(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 pb-32">
      {editingDprId && !editingLocked && (
        <div
          className="flex items-center gap-2 rounded-[0.5rem] border p-2.5 text-m-caption font-semibold"
          style={{
            borderColor: "color-mix(in srgb, var(--color-go) 30%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--color-go) 8%, transparent)",
            color: "var(--color-go)",
          }}
        >
          <CheckCircle2 className="size-3.5" />
          DPR for {fDate} already exists — editing
        </div>
      )}
      {editingLocked && (
        <div
          className="flex items-center gap-2 rounded-[0.5rem] border p-2.5 text-m-caption font-semibold"
          style={{
            borderColor: "color-mix(in srgb, var(--color-stop) 30%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--color-stop) 8%, transparent)",
            color: "var(--color-stop)",
          }}
        >
          <AlertCircle className="size-3.5" />
          DPR for {fDate} is already approved — ask your approver to reject it, then re-file
        </div>
      )}
      {payrollLock && !editingDprId && (
        <div
          className="flex items-center gap-2 rounded-[0.5rem] border p-2.5 text-m-caption font-semibold"
          style={{
            borderColor: "color-mix(in srgb, var(--color-signal) 35%, transparent)",
            backgroundColor: "color-mix(in srgb, var(--color-signal) 10%, transparent)",
            color: "var(--color-signal-dark)",
          }}
        >
          <AlertCircle className="size-3.5 shrink-0" />
          <span>
            {fDate} falls in a locked period — {payrollLock.label}. The DPR will be
            rejected on submit; ask HR to record the correction as an adjustment in the next period.
          </span>
        </div>
      )}

      {/* Owner/manager override — authorized approvers may file a back-dated DPR
          into a locked period with a reason (audited; labour → next-period adjustment). */}
      {payrollLock && canOverrideLock ? (
        <div
          className="flex flex-col gap-2 rounded-[0.75rem] border p-3 -mx-1"
          style={{ borderColor: "var(--color-stop)", backgroundColor: "color-mix(in srgb, var(--color-stop) 6%, transparent)" }}
        >
          <label className="text-m-label font-bold" style={{ color: "var(--color-ink-700)" }}>
            Override reason (required to submit into a closed period)
          </label>
          <input aria-label="Lock Override Reason"
            type="text"
            value={lockOverrideReason}
            onChange={(e) => setLockOverrideReason(e.target.value)}
            placeholder="e.g. Site was closed, work done but not filed on time"
            className="h-10 rounded-[0.5rem] border px-3 text-m-body"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-950)" }}
          />
          <p className="text-[11px]" style={{ color: "var(--color-ink-500)" }}>
            Labour here posts as an adjustment in the next open period — {payrollLock.label} stays settled.
          </p>
        </div>
      ) : null}

      {/* ── Draft restoration banner ─────────────────────────── */}
      {hasDraft && !editingDprId && !draftRestored && (
        <DraftBanner
          formName="DPR"
          updatedAt={draftUpdatedAt}
          onRestore={() => { restoreDraft(); setDraftRestored(true); }}
          onDiscard={() => { clearDraft(); setDraftRestored(true); }}
        />
      )}

      {/* ── Auto-save status indicator ─────────────────────────── */}
      {!editingDprId && saveStatus !== "idle" && (
        <div className="flex items-center gap-1.5 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
          {saveStatus === "saving" && (
            <>
              <Loader2 className="size-3 animate-spin" />
              <span>Saving draft…</span>
            </>
          )}
          {saveStatus === "saved" && (
            <>
              <CheckCircle2 className="size-3" style={{ color: "var(--color-go)" }} />
              <span>Draft saved {draftUpdatedAt ? formatRelativeTime(new Date(draftUpdatedAt)) : ""}</span>
            </>
          )}
          {saveStatus === "unsaved" && (
            <>
              <div className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-signal)" }} />
              <span>Unsaved changes</span>
            </>
          )}
        </div>
      )}

      {/* ══════ SECTION: Details ══════ */}
      <SectionCard title="Details">
      {/* ── SECTION: Basic info ─────────────────────────── */}
      <FormField label="Project" required>
        <div className="flex gap-1.5 items-center">
          <div className="flex-1">
            <MobileProjectSelect
              label=""
              required
              value={fProject}
              onChange={onProjectChange}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              placeholder="Select project…"
              icon={FolderOpen}
            />
          </div>
          <button
            type="button"
            onClick={requestGps}
            disabled={gpsLoading}
            className="shrink-0 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
            style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-700)" }}
            title="Use my location to auto-select project"
          >
            {gpsLoading ? <Loader2 className="size-3 animate-spin" /> : <MapPin className="size-3" />}
          </button>
        </div>
      </FormField>

      <EnumSelect
        label="Work type"
        required
        value={fWorkType}
        onChange={(v) => setFWorkType(v)}
        options={[
          { value: "Foundation", label: "Foundation & Substructure" },
          { value: "Structure", label: "RCC Structural Concrete" },
          { value: "Masonry", label: "Brickwork & Masonry" },
          { value: "Finishing", label: "Plaster, Tile & Finishing" },
          { value: "Plumbing", label: "Plumbing & MEP" },
          { value: "Electrical", label: "Electrical Works" },
        ]}
      />

      <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
        <FormField label="Work Qty">
          <input aria-label="F Work Quantity"
            type="number"
            step="any"
            min="0"
            inputMode="numeric"
            value={fWorkQty}
            onChange={(e) => setFWorkQty(e.target.value)}
            placeholder="e.g. 500"
            className={inputClass}
            style={inputStyle}
          />
        </FormField>
        <EnumSelect
          label="Unit"
          value={fWorkUnit}
          onChange={(v) => setFWorkUnit(v)}
          options={[
            { value: "sqft", label: "sqft" },
            { value: "sqm", label: "sqm" },
            { value: "cubic meter", label: "cubic meter" },
            { value: "cubic ft", label: "cubic ft" },
            { value: "rmt", label: "rmt (running metre)" },
            { value: "nos", label: "nos" },
            { value: "kg", label: "kg" },
            { value: "ton", label: "ton" },
            { value: "bag", label: "bag" },
            { value: "set", label: "set" },
          ]}
        />
      </div>

      <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
        <FormField label="Date" required>
          <input aria-label="F Date" type="date" value={fDate} max={today} onChange={(e) => setFDate(e.target.value)} className={inputClass} style={inputStyle} />
        </FormField>
        <FormField label="Progress %">
          <input aria-label="F Progress" type="text" inputMode="decimal" enterKeyHint="done" min="0" max="100" value={fProgress} onChange={(e) => setFProgress(e.target.value)} placeholder="0-100" className={`${inputClass} tabular-nums`} style={inputStyle} />
        </FormField>
      </div>

      <FormField label="Weather">
        <input aria-label="F Weather" value={fWeather} onChange={(e) => setFWeather(e.target.value)} placeholder="Sunny, 28°C" enterKeyHint="next" className={inputClass} style={inputStyle} />
      </FormField>

      <FormField label="Work summary" required>
        <textarea aria-label="What work was done today?" value={fWorkSummary} onChange={(e) => setFWorkSummary(e.target.value)} rows={2} placeholder="What work was done today?" className="w-full px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors resize-none" style={inputStyle} />
      </FormField>

      <FormField label="Blockers">
        <textarea aria-label="Any delays or issues?" value={fBlockers} onChange={(e) => setFBlockers(e.target.value)} rows={1} placeholder="Any delays or issues?" className="w-full px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors resize-none" style={inputStyle} />
      </FormField>

      <FormField label="Tomorrow's plan">
        <textarea aria-label="What's planned for tomorrow?" value={fTomorrow} onChange={(e) => setFTomorrow(e.target.value)} rows={1} placeholder="What's planned for tomorrow?" className="w-full px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors resize-none" style={inputStyle} />
      </FormField>
      </SectionCard>

      {/* ══════ SECTION: Materials ══════ */}
      <div
        className="rounded-[0.625rem] border p-3 flex flex-col gap-3"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        <div className="flex items-center justify-between">
          <h2
            className="text-m-section font-extrabold tracking-tight"
            style={{ color: "var(--color-ink-950)" }}
          >
            Materials used
          </h2>
          <div className="flex items-center gap-1.5">
            {yesterdayDpr && !editingDprId && (
              <button
                type="button"
                onClick={repeatYesterday}
                className="flex items-center gap-1 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold text-m-body press"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-concrete)", color: "var(--color-ink-700)" }}
              >
                <Repeat className="size-2.5" /> Repeat
              </button>
            )}
            <button
              type="button"
              onClick={addMaterialLine}
              className="flex items-center gap-1 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold text-m-body press"
              style={{ borderColor: "var(--color-ink-950)", backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
            >
              <Plus className="size-2.5" /> Add
            </button>
          </div>
        </div>

        {/* Quick-select chips from yesterday's materials */}
        {quickSelectMaterials.length > 0 && !editingDprId && materialLines.length === 0 && (
          <div
            className="rounded-[0.375rem] border p-2 mb-2"
            style={{ borderColor: "color-mix(in srgb, var(--color-signal) 25%, transparent)", backgroundColor: "color-mix(in srgb, var(--color-signal) 5%, transparent)" }}
          >
            <div className="flex items-center gap-1.5 text-m-caption font-semibold mb-1.5" style={{ color: "var(--color-signal-dark)" }}>
              <Zap className="size-2.5" />
              Quick add from yesterday
            </div>
            <div className="flex flex-wrap gap-1.5">
              {quickSelectMaterials.map((m) => (
                <button
                  key={m.materialId}
                  onClick={() => quickAddMaterial(m.materialId, m.qty, m.unitCost)}
                  className="rounded-full border px-2.5 py-1 text-m-caption font-semibold text-m-body press"
                  style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-700)" }}
                >
                  + {m.name} ({m.qty} {m.unit})
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {materialLines.map((l, idx) => (
            <div
              key={idx}
              className="rounded-[0.375rem] border p-2"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-concrete)" }}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span
                  className="text-m-caption font-bold uppercase tracking-wide px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: "var(--color-paper)", color: "var(--color-ink-500)" }}
                >
                  #{idx + 1}
                </span>
                <button
                  type="button"
                  onClick={() => removeMaterialLine(idx)}
                  aria-label="Remove"
                  className="text-m-body press"
                >
                  <X className="size-3" style={{ color: "var(--color-stop)" }} />
                </button>
              </div>
              <SearchableMaterialPicker
                materials={materials}
                value={l.materialId}
                onChange={(id) => {
                  const mat = materials.find((m) => m.id === id);
                  const shouldAutoFill = !l.unitCost || l.unitCost === "0";
                  setMaterialLines(materialLines.map((m, i) => i === idx ? {
                    ...m,
                    materialId: id,
                    unitCost: shouldAutoFill && mat && mat.standardCost > 0 ? String(mat.standardCost) : m.unitCost,
                  } : m));
                }}
              />
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <input aria-label="Qty" type="text" inputMode="decimal" enterKeyHint="next" placeholder="Qty" value={l.qty} onChange={(e) => setMaterialLines(materialLines.map((m, i) => i === idx ? { ...m, qty: e.target.value } : m))} className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors" style={inputStyle} />
                <input aria-label="Unit cost" type="text" inputMode="decimal" enterKeyHint="next" placeholder="Unit cost" value={l.unitCost} onChange={(e) => setMaterialLines(materialLines.map((m, i) => i === idx ? { ...m, unitCost: e.target.value } : m))} className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors" style={inputStyle} />
              </div>
              {l.qty && l.unitCost && Number(l.qty) > 0 && Number(l.unitCost) > 0 ? (
                <p className="text-right text-m-caption font-semibold tabular-nums mt-1" style={{ color: "var(--color-ink-500)" }}>
                  = {(Number(l.qty) * Number(l.unitCost)).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        {materialLines.some((l) => l.qty && l.unitCost && Number(l.qty) > 0 && Number(l.unitCost) > 0) ? (
          <div className="flex items-center justify-between mt-2 pt-2 border-t" style={{ borderColor: "var(--color-line)" }}>
            <span className="text-m-caption font-bold uppercase" style={{ color: "var(--color-ink-500)" }}>
              Material total
            </span>
            <span className="text-m-body font-bold tabular-nums" style={{ color: "var(--color-ink-950)" }}>
              {materialLines
                .filter((l) => l.qty && l.unitCost)
                .reduce((s, l) => s + (Number(l.qty) * Number(l.unitCost) || 0), 0)
                .toLocaleString("en-IN", { maximumFractionDigits: 2 })}
            </span>
          </div>
        ) : null}
      </div>

      {/* ══════ SECTION: Labour ══════ */}
      <div
        className="rounded-[0.625rem] border p-3 flex flex-col gap-3"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        <div className="flex items-center justify-between">
          <h2
            className="text-m-section font-extrabold tracking-tight"
            style={{ color: "var(--color-ink-950)" }}
          >
            Labour utilised
          </h2>
          <div className="flex items-center gap-1.5">
            {fProject && (
              <button
                type="button"
                onClick={pullTodaysAttendance}
                disabled={pullingAttendance}
                className="flex items-center gap-1 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-concrete)", color: "var(--color-ink-700)" }}
              >
                {pullingAttendance ? <Loader2 className="size-2.5 animate-spin" /> : <CheckCircle2 className="size-2.5" />} Attendance
              </button>
            )}
            <button
              type="button"
              onClick={addLaborLine}
              className="flex items-center gap-1 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold text-m-body press"
              style={{ borderColor: "var(--color-ink-950)", backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
            >
              <Plus className="size-2.5" /> Add
            </button>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          {laborLines.map((l, idx) => (
            <div
              key={idx}
              className="rounded-[0.375rem] border p-2"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-concrete)" }}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span
                  className="text-m-caption font-bold uppercase tracking-wide px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: "var(--color-paper)", color: "var(--color-ink-500)" }}
                >
                  #{idx + 1}
                </span>
                <button
                  type="button"
                  onClick={() => removeLaborLine(idx)}
                  aria-label="Remove"
                  className="text-m-body press"
                >
                  <X className="size-3" style={{ color: "var(--color-stop)" }} />
                </button>
              </div>
              <MobileEmployeeSelect
                label="Worker"
                value={l.employeeId}
                onChange={(v) => setLaborLines(laborLines.map((m, i) => i === idx ? { ...m, employeeId: v, crewId: v ? "" : m.crewId } : m))}
                options={employees.map((emp) => ({ value: emp.id, label: emp.name, sub: emp.trade ?? undefined }))}
                placeholder="Individual worker…"
                compact
                projects={projects.map((p) => ({ id: p.id, name: p.name }))}
                stockLocations={[]}
              />
              <MobileSelectWithCreate
                label="Crew"
                value={l.crewId}
                onChange={(v) => setLaborLines(laborLines.map((m, i) => i === idx ? { ...m, crewId: v, employeeId: v ? "" : m.employeeId } : m))}
                options={crews.map((c) => ({ value: c.id, label: c.name }))}
                placeholder="Or crew…"
                compact
              />
              <div className="grid grid-cols-2 gap-2 divide-x" style={{ borderColor: "var(--color-line)" }}>
                <input aria-label="Hours" type="text" inputMode="decimal" enterKeyHint="next" placeholder="Hours" value={l.hoursWorked} onChange={(e) => setLaborLines(laborLines.map((m, i) => i === idx ? { ...m, hoursWorked: e.target.value } : m))} className="w-full h-7 px-1 text-m-caption tabular-nums outline-none border-b focus:border-b-2 transition-colors" style={inputStyle} />
                <input aria-label="Task description" placeholder="Task description" value={l.taskDescription} onChange={(e) => setLaborLines(laborLines.map((m, i) => i === idx ? { ...m, taskDescription: e.target.value } : m))} className="w-full h-7 px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors" style={inputStyle} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <SectionCard title="Notes">
        <textarea aria-label="Additional notes" value={fNotes} onChange={(e) => setFNotes(e.target.value)} rows={1} placeholder="Additional notes…" className="w-full px-1 text-m-caption outline-none border-b focus:border-b-2 transition-colors resize-none" style={inputStyle} />
      </SectionCard>

      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="block text-m-caption font-bold" style={{ color: "var(--color-ink-700)" }}>
            Site photos
          </label>
          {fPhotos.length > 0 && (
            <button
              type="button"
              onClick={runOcr}
              disabled={ocrLoading}
              className="flex items-center gap-1 rounded-[0.375rem] border px-2 py-1 text-m-caption font-bold press disabled:opacity-50"
              style={{ borderColor: "var(--color-signal)", backgroundColor: "color-mix(in srgb, var(--color-signal) 10%, transparent)", color: "var(--color-signal-dark)" }}
            >
              {ocrLoading ? <Loader2 className="size-2.5 animate-spin" /> : <ScanLine className="size-2.5" />}
              {ocrLoading ? "Scanning…" : "Scan Photo"}
            </button>
          )}
        </div>
        <PhotoUploader photos={fPhotos} onChange={setFPhotos} maxPhotos={8} label="Add Site Photo" />
      </div>

      {/* ── Sticky save bar ─────────────────────────────────── */}
      <div
        className="sticky bottom-0 left-0 right-0 z-20 border-t"
        style={{
          backgroundColor: "var(--color-paper)",
          borderColor: "var(--color-line)",
        }}
      >
        <div className="flex items-center justify-between gap-3 px-1 py-2">
          <button
            type="button"
            onClick={submit}
            disabled={submitting || editingLocked || (!!payrollLock && !(canOverrideLock && lockOverrideReason.trim()))}
            className="flex w-full items-center justify-center gap-1.5 rounded-[0.5rem] py-2.5 text-m-section font-bold text-m-body press disabled:opacity-50"
            style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
          >
            {submitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
            {submitting ? "Submitting…" : payrollLock ? (canOverrideLock ? "Submit with override" : "Locked — payroll processed") : editingDprId ? "Update DPR" : "Submit DPR"}
          </button>
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}