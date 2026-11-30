"use client";

import { useState, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Users, CheckCircle2, Search, ChevronDown, ChevronRight, CheckCheck, Loader2, MapPin, X, FolderOpen, Lock } from "lucide-react";
import { toast } from "sonner";
import { formatCurrencyCompact, localDateISO, toNum} from "@/lib/utils";
import { haptic } from "@/lib/haptic";
import { useDrafts } from "@/lib/offline/use-drafts";
import { enqueue } from "@/lib/offline/queue";
import { DraftBanner } from "@/components/mobile/draft-banner";
import { useSmartDefaults } from "@/lib/use-smart-defaults";
import { useNearestProject } from "@/lib/use-nearest-project";
import { MobileEmptyState } from "@/components/mobile/v2/primitives";
import { MobileNoResults } from "@/components/mobile/v2/scaffold";
import { MobileSelectWithCreate } from "@/components/mobile/MobileSelectWithCreate";

type AttendanceStatus = "PRESENT" | "ABSENT" | "HALF_DAY" | "OVERTIME" | "LEAVE" | "LATE" | "PAID_LEAVE" | "NON_PAID_LEAVE";

type EmployeeRow = {
  id: string;
  name: string;
  trade: string | null;
  /** Wage amount — null when the viewer lacks payroll.manage|hr.manage. */
  dailyRate: number | null;
  wageType: string;
};

type ExistingAttendance = Record<string, {
  status: string;
  checkIn: string | null;
  checkOut: string | null;
  hoursWorked: number | null;
  notes: string | null;
}>;

const STATUS_CONFIG: Record<AttendanceStatus, { label: string; color: string; bg: string; border: string }> = {
  PRESENT: { label: "Present", color: "var(--color-go)", bg: "color-mix(in srgb, var(--color-go) 10%, transparent)", border: "color-mix(in srgb, var(--color-go) 30%, transparent)" },
  ABSENT: { label: "Absent", color: "var(--color-stop)", bg: "color-mix(in srgb, var(--color-stop) 10%, transparent)", border: "color-mix(in srgb, var(--color-stop) 30%, transparent)" },
  HALF_DAY: { label: "Half", color: "var(--color-signal-dark)", bg: "color-mix(in srgb, var(--color-signal) 12%, transparent)", border: "color-mix(in srgb, var(--color-signal) 30%, transparent)" },
  OVERTIME: { label: "Overtime", color: "var(--color-signal-dark)", bg: "color-mix(in srgb, var(--color-signal) 12%, transparent)", border: "color-mix(in srgb, var(--color-signal) 30%, transparent)" },
  LEAVE: { label: "Leave", color: "var(--color-ink-500)", bg: "var(--color-concrete)", border: "var(--color-line)" },
  LATE: { label: "Late", color: "var(--color-signal-dark)", bg: "color-mix(in srgb, var(--color-signal) 8%, transparent)", border: "color-mix(in srgb, var(--color-signal) 25%, transparent)" },
  PAID_LEAVE: { label: "Paid Leave", color: "var(--color-steel)", bg: "color-mix(in srgb, var(--color-steel) 10%, transparent)", border: "color-mix(in srgb, var(--color-steel) 30%, transparent)" },
  NON_PAID_LEAVE: { label: "Unpaid Leave", color: "var(--color-stop)", bg: "color-mix(in srgb, var(--color-stop) 8%, transparent)", border: "color-mix(in srgb, var(--color-stop) 25%, transparent)" },
};

// PAID_LEAVE excluded — paid-leave days come from an approved leave request
// (balance + approval + audit), never from a direct attendance mark. The
// STATUS map keeps it so existing rows still render.
const ALL_STATUSES: AttendanceStatus[] = ["PRESENT", "LATE", "ABSENT", "HALF_DAY", "OVERTIME", "LEAVE", "NON_PAID_LEAVE"];

const inputClass = "w-full h-7 px-1 text-m-caption font-medium outline-none border-b focus:border-b-2 transition-colors";
const inputStyle = {
  backgroundColor: "transparent",
} as React.CSSProperties;

export function MobileAttendanceForm({
  projects,
  employees,
  existingAttendance,
  periodLocked = null,
}: {
  projects: { id: string; name: string }[];
  employees: EmployeeRow[];
  existingAttendance: ExistingAttendance;
  /** Set when today's date falls inside a PROCESSED/PAID payroll period —
   *  the API rejects writes, so warn up front instead of at save. */
  periodLocked?: { month: number; year: number; status: string } | null;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const today = localDateISO();
  const { getDefault, recordDefaults } = useSmartDefaults("attendance");
  const { nearestProjectId, nearestProjectName, distanceMeters, loading: gpsLoading, request: requestGps } = useNearestProject();
  const [fProject, setFProject] = useState("");
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [gps, setGps] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [gpsFetching, setGpsFetching] = useState(false);
  // Quick-added workers this session — a churn day-labourer (theke-wala) can be
  // registered + marked present in one step, without leaving the sheet to fill
  // the full employee form. CASUAL+DAILY by default (no phone/bank needed).
  const [addedWorkers, setAddedWorkers] = useState<EmployeeRow[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [nwName, setNwName] = useState("");
  const [nwTrade, setNwTrade] = useState("");
  const [nwRate, setNwRate] = useState("");
  const [nwBusy, setNwBusy] = useState(false);

  const [records, setRecords] = useState<Record<string, { status: AttendanceStatus; checkIn: string; checkOut: string; hoursWorked: string }>>(() => {
    const init: Record<string, { status: AttendanceStatus; checkIn: string; checkOut: string; hoursWorked: string }> = {};
    for (const emp of employees) {
      const existing = existingAttendance[emp.id];
      init[emp.id] = {
        status: (existing?.status as AttendanceStatus) ?? "PRESENT",
        checkIn: existing?.checkIn ?? "",
        checkOut: existing?.checkOut ?? "",
        hoursWorked: existing?.hoursWorked ? String(existing.hoursWorked) : "",
      };
    }
    return init;
  });

  // ── Draft auto-save ──────────────────────────────────────────
  type AttendanceDraft = {
    fProject: string;
    records: Record<string, { status: AttendanceStatus; checkIn: string; checkOut: string; hoursWorked: string }>;
    gps: { lat: number; lng: number; label: string } | null;
  };

  const draftKey = `attendance:${today}`;
  const { draft, hasDraft, draftUpdatedAt, saveDraft, clearDraft } = useDrafts<AttendanceDraft>("attendance", draftKey);
  const [draftRestored, setDraftRestored] = useState(false);

  // ── Smart defaults: pre-select last-used project if no draft ──
  useEffect(() => {
    if (!fProject && !hasDraft) {
      const lastProject = getDefault("project");
      if (lastProject && projects.some((p) => p.id === lastProject)) {
        setFProject(lastProject);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getDefault, hasDraft, projects]);

  // ── GPS auto-select: when nearest project is found, auto-select it ──
  useEffect(() => {
    if (nearestProjectId && projects.some((p) => p.id === nearestProjectId)) {
      setFProject(nearestProjectId);
      haptic(10);
      toast.success(`Auto-selected ${nearestProjectName} (${Math.round(distanceMeters ?? 0)}m away)`);
    }
  }, [nearestProjectId, nearestProjectName, distanceMeters, projects]);

  // Auto-save form state (debounced via the hook's internal timer)
  useEffect(() => {
    // Only save if the user has made changes (project selected or non-default records)
    const hasChanges = fProject !== "" || Object.values(records).some((r) => r.status !== "PRESENT" || r.checkIn || r.checkOut || r.hoursWorked);
    if (hasChanges) {
      saveDraft({ fProject, records, gps });
    }
  }, [fProject, records, gps, saveDraft]);

  function restoreDraft() {
    if (!draft) return;
    if (draft.fProject) setFProject(draft.fProject);
    if (draft.records) setRecords(draft.records);
    if (draft.gps) setGps(draft.gps);
    toast.success("Draft restored");
  }

  // Server-loaded employees + workers quick-added this session.
  const allEmployees = useMemo(() => [...employees, ...addedWorkers], [employees, addedWorkers]);

  const filteredEmployees = useMemo(() => {
    if (!search) return allEmployees;
    const q = search.toLowerCase();
    return allEmployees.filter((e) => e.name.toLowerCase().includes(q) || (e.trade?.toLowerCase().includes(q) ?? false));
  }, [allEmployees, search]);

  async function quickAddWorker() {
    const name = nwName.trim();
    if (!name) { toast.error("Worker name is required"); return; }
    setNwBusy(true);
    try {
      // The attendance-log permission covers churn-labour registration —
      // a mukadam needn't hold hr.manage to add a day-worker who just arrived.
      const res = await fetch("/api/attendance/quick-worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          trade: nwTrade.trim() || undefined,
          dailyRate: nwRate ? Number(nwRate) : undefined,
          activeProjectId: fProject || undefined,
        }),
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(data?.error || "Could not add worker"); return; }
      const worker: EmployeeRow = {
        id: data.id,
        name: data.name ?? name,
        trade: nwTrade.trim() || null,
        dailyRate: nwRate ? Number(nwRate) : null,
        wageType: "DAILY",
      };
      setAddedWorkers((p) => [...p, worker]);
      setRecords((prev) => ({ ...prev, [worker.id]: { status: "PRESENT", checkIn: "", checkOut: "", hoursWorked: "" } }));
      setNwName(""); setNwTrade(""); setNwRate(""); setAddOpen(false);
      haptic(30);
      toast.success(`${name} added & marked present`);
    } catch { toast.error("Could not add worker"); }
    finally { setNwBusy(false); }
  }

  const stats = useMemo(() => {
    let present = 0, absent = 0, halfDay = 0, overtime = 0, leave = 0, late = 0, paidLeave = 0, nonPaidLeave = 0;
    for (const emp of allEmployees) {
      const r = records[emp.id];
      if (!r) continue;
      if (r.status === "PRESENT") present++;
      else if (r.status === "ABSENT") absent++;
      else if (r.status === "HALF_DAY") halfDay++;
      else if (r.status === "OVERTIME") overtime++;
      else if (r.status === "LEAVE") leave++;
      else if (r.status === "LATE") late++;
      else if (r.status === "PAID_LEAVE") paidLeave++;
      else if (r.status === "NON_PAID_LEAVE") nonPaidLeave++;
    }
    return { present, absent, halfDay, overtime, leave, late, paidLeave, nonPaidLeave, total: allEmployees.length };
  }, [records, allEmployees]);

  function setStatus(employeeId: string, status: AttendanceStatus) {
    haptic(10);
    setRecords((prev) => {
      const existing = prev[employeeId];
      if (!existing) return prev;
      return { ...prev, [employeeId]: { ...existing, status } };
    });
  }

  function markAllPresent() {
    haptic(20);
    setRecords((prev) => {
      const next: Record<string, { status: AttendanceStatus; checkIn: string; checkOut: string; hoursWorked: string }> = {};
      for (const emp of allEmployees) {
        const existing = prev[emp.id];
        if (existing && existing.status !== "PRESENT") {
          next[emp.id] = { ...existing, status: "PRESENT" as AttendanceStatus };
        } else if (existing) {
          next[emp.id] = existing;
        }
      }
      return next;
    });
    toast.success(`Marked ${stats.absent + stats.halfDay + stats.overtime + stats.leave + stats.late + stats.paidLeave + stats.nonPaidLeave} workers as present`);
  }

  function updateRecord(employeeId: string, field: string, value: string) {
    setRecords((prev) => {
      const existing = prev[employeeId];
      if (!existing) return prev;
      return { ...prev, [employeeId]: { ...existing, [field]: value } };
    });
  }

  async function captureGps() {
    if (!navigator.geolocation) {
      toast.error("GPS not available on this device");
      return;
    }
    setGpsFetching(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: `Site check-in (${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)})`,
        });
        setGpsFetching(false);
        haptic(20);
        toast.success("GPS location captured");
      },
      (err) => {
        setGpsFetching(false);
        haptic([50, 20, 50]);
        toast.error(`GPS error: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  async function submit() {
    const recordList = allEmployees.map((emp) => {
      const r = records[emp.id] ?? { status: "PRESENT" as AttendanceStatus, checkIn: "", checkOut: "", hoursWorked: "" };
      const hrs = r.hoursWorked ? Number(r.hoursWorked) : null;
      return {
        employeeId: emp.id,
        status: r.status,
        checkIn: r.checkIn || null,
        checkOut: r.checkOut || null,
        hoursWorked: hrs != null && !isNaN(hrs) ? Math.min(Math.max(hrs, 0), 24) : null,
        // Attach GPS coordinates to all records from this submission
        checkInLat: gps?.lat ?? null,
        checkInLng: gps?.lng ?? null,
        checkInLocation: gps?.label ?? null,
      };
    });

    setSubmitting(true);
    haptic(10);
    try {
      const res = await fetch("/api/attendance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: today, projectId: fProject || null, records: recordList }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to save attendance");
      haptic([10, 40, 80]);
      const skips = (data.skippedOutOfScope ?? 0) + (data.skippedUnknown ?? 0);
      if (skips > 0) {
        toast.warning(
          `Saved, but ${skips} worker${skips === 1 ? "" : "s"} couldn't be marked` +
            (data.skippedOutOfScope ? ` (${data.skippedOutOfScope} outside your scope)` : "") +
            (data.skippedUnknown ? ` (${data.skippedUnknown} not found/inactive)` : ""),
        );
      } else {
        toast.success(`Attendance saved for ${allEmployees.length} workers`);
      }
      // Record smart defaults for next time
      if (fProject) recordDefaults({ project: fProject });
      clearDraft();
      router.push("/m/site");
    } catch (err) {
      // Offline: attendance is upsert-safe ([employeeId,date] unique), so
      // queue it for background sync instead of losing the submission.
      const isOffline = !navigator.onLine || err instanceof TypeError;
      if (isOffline) {
        try {
          await enqueue("attendance", { date: today, projectId: fProject || null, records: recordList });
          haptic([10, 40, 80]);
          toast.success(`Saved offline — ${employees.length} workers will sync when you're back online`, {
            action: { label: "View queue", onClick: () => router.push("/m/queue") },
          });
          clearDraft();
          router.push("/m/site");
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
    <div className="pb-32">
      {/* ── Period-lock banner — payroll for this date is done ── */}
      {periodLocked && (
        <div
          className="rounded-[0.625rem] border p-3 mb-3 flex items-start gap-2"
          style={{ borderColor: "var(--color-line)", backgroundColor: "color-mix(in srgb, var(--color-signal) 8%, var(--color-paper))" }}
        >
          <Lock className="size-4 shrink-0 mt-0.5" style={{ color: "var(--color-signal-dark)" }} />
          <div>
            <p className="text-m-label font-bold" style={{ color: "var(--color-ink-950)" }}>
              Attendance locked — {periodLocked.month}/{periodLocked.year} payroll is {periodLocked.status.toLowerCase()}
            </p>
            <p className="text-m-caption mt-0.5" style={{ color: "var(--color-ink-500)" }}>
              Payroll can post a correction as an adjustment in the next period.
            </p>
          </div>
        </div>
      )}

      {/* ── Draft restoration banner ─────────────────────────── */}
      {hasDraft && !draftRestored && (
        <div className="pt-3">
          <DraftBanner
            formName="Attendance"
            updatedAt={draftUpdatedAt}
            onRestore={() => { restoreDraft(); setDraftRestored(true); }}
            onDiscard={() => { clearDraft(); setDraftRestored(true); }}
          />
        </div>
      )}

      {/* ── Summary band ────────────────────────────────────── */}
      <div
        className="flex items-center justify-between rounded-[0.625rem] border p-2.5 mb-3"
        style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
      >
        <div className="flex items-center gap-2 text-m-caption font-semibold overflow-x-auto scrollbar-hide" role="group" aria-label="Status legend" tabIndex={0}>
          {/* Full-word labels matching the per-row status chips below —
              single letters were ambiguous (L meant both Late and Leave)
              and `title` tooltips don't exist on touch. */}
          <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-go)" }}>
            <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-go)" }} />
            {stats.present} {STATUS_CONFIG.PRESENT.label}
          </span>
          {stats.late > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-signal-dark)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-signal)" }} />
              {stats.late} {STATUS_CONFIG.LATE.label}
            </span>
          )}
          <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-stop)" }}>
            <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-stop)" }} />
            {stats.absent} {STATUS_CONFIG.ABSENT.label}
          </span>
          {stats.halfDay > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-signal-dark)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-signal)" }} />
              {stats.halfDay} {STATUS_CONFIG.HALF_DAY.label}
            </span>
          )}
          {stats.overtime > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-signal-dark)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-signal)" }} />
              {stats.overtime} {STATUS_CONFIG.OVERTIME.label}
            </span>
          )}
          {stats.leave > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-ink-500)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-ink-400)" }} />
              {stats.leave} {STATUS_CONFIG.LEAVE.label}
            </span>
          )}
          {stats.paidLeave > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-steel)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-steel)" }} />
              {stats.paidLeave} {STATUS_CONFIG.PAID_LEAVE.label}
            </span>
          )}
          {stats.nonPaidLeave > 0 && (
            <span className="flex items-center gap-0.5 shrink-0" style={{ color: "var(--color-stop)" }}>
              <span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--color-stop)" }} />
              {stats.nonPaidLeave} {STATUS_CONFIG.NON_PAID_LEAVE.label}
            </span>
          )}
        </div>
        <span className="text-m-caption font-bold tabular-nums shrink-0 ml-2" style={{ color: "var(--color-ink-500)" }}>
          {stats.total} total
        </span>
      </div>

      {/* ── Project + Search ────────────────────────────────── */}
      <div className="flex flex-col gap-3 mb-3">
        <div className="rounded-[0.625rem] border p-3 flex flex-col gap-3" style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}>
          <p className="text-m-section font-extrabold tracking-tight" style={{ color: "var(--color-ink-950)" }}>
            Filters
          </p>
          <div>
            <div className="flex gap-1.5 items-center">
              <div className="flex-1">
                <MobileSelectWithCreate
            createEntity="project"
                  label="Project"
                  value={fProject}
                  onChange={setFProject}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                  placeholder="All workers"
                  icon={FolderOpen}
                />
              </div>
              <button
                type="button"
                onClick={requestGps}
                disabled={gpsLoading}
                aria-label="Use my location"
                className="shrink-0 grid place-items-center w-10 h-10 rounded-[0.5rem] border text-m-body press disabled:opacity-50"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-700)" }}
                title="Use my location to auto-select project"
              >
                {gpsLoading ? <Loader2 className="size-4 animate-spin" /> : <MapPin className="size-4" />}
              </button>
            </div>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5" style={{ color: "var(--color-ink-500)" }} />
            <input aria-label="Search workers"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search workers…"
              className="w-full h-7 pl-8 pr-8 text-m-caption outline-none border-b focus:border-b-2 transition-colors"
              style={{
                backgroundColor: "transparent",
              }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-m-body press"
                aria-label="Clear"
              >
                <X className="size-3.5" style={{ color: "var(--color-ink-500)" }} />
              </button>
            )}
          </div>
        </div>
        {/* GPS capture for site check-in */}
        <div className="flex gap-2">
        <button
          type="button"
          onClick={captureGps}
          disabled={gpsFetching}
          className="flex flex-1 items-center justify-center gap-2 rounded-[0.5rem] border-2 py-2.5 text-m-body font-bold text-m-body press disabled:opacity-50"
          style={
            gps
              ? { borderColor: "color-mix(in srgb, var(--color-go) 40%, transparent)", backgroundColor: "color-mix(in srgb, var(--color-go) 8%, transparent)", color: "var(--color-go)" }
              : { borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)", color: "var(--color-ink-700)" }
          }
        >
          {gpsFetching ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <MapPin className="size-3.5" style={{ color: gps ? "var(--color-go)" : "var(--color-ink-500)" }} />
          )}
          {gps ? (
            <span className="tabular-nums">GPS: {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)}</span>
          ) : (
            <span>Capture GPS location</span>
          )}
        </button>
        {/* Quick action: mark all present */}
        {toNum(stats.present) < toNum(stats.total) && (
          <button
            disabled={!!periodLocked}
            onClick={markAllPresent}
            className="flex flex-1 items-center justify-center gap-2 rounded-[0.5rem] border-2 py-2.5 text-m-body font-bold text-m-body press disabled:opacity-50"
            style={{
              borderColor: "color-mix(in srgb, var(--color-go) 30%, transparent)",
              backgroundColor: "color-mix(in srgb, var(--color-go) 5%, transparent)",
              color: "var(--color-go)",
            }}
          >
            <CheckCheck className="size-3.5" />
            Mark all present
          </button>
        )}
        </div>
        {/* Quick-add a churn day-worker (theke-wala) without leaving the
            sheet — CASUAL/DAILY, no phone or bank required. */}
        <button
          disabled={!!periodLocked}
          onClick={() => { setAddOpen((o) => !o); haptic(10); }}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-[0.5rem] border-2 border-dashed py-2 text-m-caption font-bold press disabled:opacity-50"
          style={{ borderColor: "color-mix(in srgb, var(--color-accent) 40%, transparent)", color: "var(--color-accent)" }}
        >
          <Users className="size-3.5" />
          {addOpen ? "Close" : "+ New day-worker (theke-wala)"}
        </button>
        {addOpen && (
          <div className="mt-2 rounded-[0.625rem] border p-2.5 flex flex-col gap-2" style={{ borderColor: "var(--color-line)", backgroundColor: "color-mix(in srgb, var(--color-accent) 4%, transparent)" }}>
            <input aria-label="Worker name"
              value={nwName}
              onChange={(e) => setNwName(e.target.value)}
              placeholder="Worker name *"
              className="h-9 rounded-md border px-2.5 text-m-body font-medium outline-none"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            />
            <div className="flex gap-2">
              <input aria-label="Nw Trade"
                value={nwTrade}
                onChange={(e) => setNwTrade(e.target.value)}
                placeholder="Trade (beldar, mason…)"
                className="h-9 flex-1 rounded-md border px-2.5 text-m-body font-medium outline-none"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
              />
              <input aria-label="Nw Rate"
                value={nwRate}
                onChange={(e) => setNwRate(e.target.value)}
                placeholder="₹/day"
                inputMode="decimal"
                className="h-9 w-24 rounded-md border px-2.5 text-m-body font-medium outline-none"
                style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
              />
            </div>
            <button
              disabled={nwBusy || !nwName.trim()}
              onClick={quickAddWorker}
              className="flex items-center justify-center gap-2 rounded-md py-2 text-m-body font-bold text-white press disabled:opacity-50"
              style={{ backgroundColor: "var(--color-accent)" }}
            >
              {nwBusy ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
              Add & mark present
            </button>
          </div>
        )}
      </div>

      {/* ── Worker list ─────────────────────────────────────── */}
      <div className="flex flex-col gap-2">
        {filteredEmployees.map((emp) => {
          const r = records[emp.id] ?? { status: "PRESENT" as AttendanceStatus, checkIn: "", checkOut: "", hoursWorked: "" };
          const cfg = STATUS_CONFIG[r.status];
          const isOpen = expandedId === emp.id;
          return (
            <div
              key={emp.id}
              className="rounded-[0.625rem] border p-2.5"
              style={{ borderColor: "var(--color-line)", backgroundColor: "var(--color-paper)" }}
            >
              {/* Worker row — name + status badge */}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => { setExpandedId(isOpen ? null : emp.id); haptic(10); }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-m-body press"
                  >
                    {isOpen ? <ChevronDown className="size-3.5 shrink-0" style={{ color: "var(--color-ink-300)" }} /> : <ChevronRight className="size-3.5 shrink-0" style={{ color: "var(--color-ink-300)" }} />}
                    <div className="min-w-0">
                      <div className="truncate text-m-section font-semibold" style={{ color: "var(--color-ink-950)" }}>{emp.name}</div>
                      <div className="truncate text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                        {emp.trade ?? "General"} · {emp.wageType === "DAILY" ? (emp.dailyRate != null ? `${formatCurrencyCompact(emp.dailyRate)}/day` : "Daily") : emp.wageType === "MONTHLY" ? "Monthly" : "Fixed"}
                      </div>
                    </div>
                  </button>
                  <span
                    className="shrink-0 rounded-full border px-2 py-0.5 text-m-caption font-bold"
                    style={{ color: cfg.color, backgroundColor: cfg.bg, borderColor: cfg.border }}
                  >
                    {cfg.label}
                  </span>
                </div>

                {/* Status chips — always visible, one tap to change */}
                <div className="mt-2 flex gap-1.5 overflow-x-auto scrollbar-hide" role="group" aria-label={`Set attendance status for ${emp.name}`} tabIndex={0}>
                  <div className="flex gap-1.5 w-max items-center">
                    {ALL_STATUSES.map((s) => {
                      const sCfg = STATUS_CONFIG[s];
                      const active = r.status === s;
                      return (
                        <button
                          key={s}
                          disabled={!!periodLocked}
                          onClick={() => setStatus(emp.id, s)}
                          className="shrink-0 rounded-full border px-2.5 py-1 text-m-caption font-bold text-m-body press disabled:opacity-50 disabled:cursor-not-allowed"
                          style={
                            active
                              ? { color: sCfg.color, backgroundColor: sCfg.bg, borderColor: sCfg.border }
                              : { color: "var(--color-ink-500)", backgroundColor: "var(--color-paper)", borderColor: "var(--color-line)" }
                          }
                        >
                          {sCfg.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Expanded detail — check in/out, hours */}
                {isOpen && (
                  <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                    <div>
                      <label className="block text-m-caption font-semibold mb-0.5" style={{ color: "var(--color-ink-500)" }}>In</label>
                      <input aria-label="Check In"
                        type="time"
                        disabled={!!periodLocked}
                        value={r.checkIn}
                        onChange={(e) => updateRecord(emp.id, "checkIn", e.target.value)}
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className="block text-m-caption font-semibold mb-0.5" style={{ color: "var(--color-ink-500)" }}>Out</label>
                      <input aria-label="Check Out"
                        type="time"
                        disabled={!!periodLocked}
                        value={r.checkOut}
                        onChange={(e) => updateRecord(emp.id, "checkOut", e.target.value)}
                        className={inputClass}
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label className="block text-m-caption font-semibold mb-0.5" style={{ color: "var(--color-ink-500)" }}>Hrs</label>
                      <input aria-label="Hrs"
                        type="number"
                        inputMode="decimal"
                        enterKeyHint="done"
                        disabled={!!periodLocked}
                        placeholder="8"
                        min={0}
                        max={24}
                        step="0.5"
                        value={r.hoursWorked}
                        onChange={(e) => updateRecord(emp.id, "hoursWorked", e.target.value)}
                        className={`${inputClass} tabular-nums`}
                        style={inputStyle}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {filteredEmployees.length === 0 && (
          search ? (
            <MobileNoResults query={search} />
          ) : (
            <MobileEmptyState
              icon={Users}
              title="No workers yet"
              description="Add workers in the HR module to start marking attendance."
              size="compact"
            />
          )
        )}
      </div>

      {/* ── Sticky save bar ─────────────────────────────────── */}
      <div
        className="fixed left-0 right-0 bottom-0 z-40 border-t backdrop-blur-sm"
        style={{
          backgroundColor: "color-mix(in srgb, var(--color-paper) 97%, transparent)",
          borderColor: "var(--color-line)",
          paddingBottom: "max(env(safe-area-inset-bottom), 0px)",
        }}
      >
        <div className="max-w-md mx-auto px-3.5 py-2">
          <button
            onClick={submit}
            disabled={submitting || !!periodLocked}
            className="flex w-full items-center justify-center gap-1.5 rounded-[0.5rem] py-2.5 text-m-section font-bold text-m-body press disabled:opacity-50"
            style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
          >
            {submitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : periodLocked ? (
              <Lock className="size-3.5" />
            ) : (
              <CheckCircle2 className="size-3.5" />
            )}
            {submitting ? "Saving…" : periodLocked ? `Locked — payroll ${periodLocked.status.toLowerCase()}` : `Save Attendance (${allEmployees.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}