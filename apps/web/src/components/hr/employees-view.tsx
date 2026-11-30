"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil, Trash2, Users, UsersRound, Phone, Briefcase, SearchX, MapPin, Eye, UserCircle, AlertCircle, Landmark, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input, Select, Label } from "@/components/ui/input";
import { COMMON_DESIGNATIONS, SuggestionList } from "@/components/suggestion-list";
import { Badge } from "@/components/ui/badge";
import { DataTable, type Column } from "@/components/ui/data-table";
import { StatusPill } from "@/components/page";
import { Dialog } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { EmptyState } from "@/components/empty-state";
import { DeleteConfirmDialog } from "@/components/delete-confirm-dialog";
import { GenericCsvImportDialog } from "@/components/csv-import-dialog";
import { CrewsView, type CrewRow } from "@/components/hr/crews-view";
import { EmployeeName } from "@/components/employee-name";
import { localDateISO, formatCurrency, cn } from "@/lib/utils";
import { useTabParam } from "@/lib/use-tab-param";

export type EmployeeRow = {
  id: string;
  name: string;
  trade: string | null;
  phone: string | null;
  email: string | null;
  /** Wage amount — null when the viewer lacks payroll.manage|hr.manage. */
  dailyRate: number | null;
  wageType: string;
  monthlySalary: number | null;
  overtimeMultiplier: number | null;
  designation: string | null;
  joinDate: string | null;
  crewId: string | null;
  crewName: string | null;
  activeProjectId: string | null;
  activeProjectName: string | null;
  active: boolean;
  hierarchyLevel: number | null;
  reportingLocationId: string | null;
  reportingLocationName: string | null;
  // Dossier fields (for employment terms at creation/edit)
  employmentType: string | null;
  noticePeriodDays: number | null;
  paidLeaveQuota?: number | null;
  contractStartDate: string | null;
  contractEndDate: string | null;
  // Bank & payroll
  payDay: number | null;
  bankAccountHolder: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  bankName: string | null;
  bankBranch: string | null;
  // Statutory IDs
  panNumber: string | null;
  aadhaarNumber: string | null;
  pfNumber: string | null;
  esiNumber: string | null;
  uan: string | null;
  // Emergency contact
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: string | null;
  // Address
  permanentAddress: string | null;
  currentAddress: string | null;
  // Personal / identity
  dateOfBirth: string | null;
  bloodGroup: string | null;
  // Login account status
  userId: string | null;
  // Reporting line (UserCompany.reportsTo) — only set when userId is linked
  reportsToMembershipId: string | null;
};

const WAGE_TYPES = ["DAILY", "MONTHLY", "FIXED"] as const;

/** Deterministic avatar color from name hash. */
const AVATAR_COLORS = [
  "bg-[var(--color-world-hr)]/15 text-[color-mix(in_oklch,var(--color-world-hr)_60%,black)]",
  "bg-success/15 text-success",
  "bg-info/15 text-info",
  "bg-warning/15 text-warning",
  "bg-brand/15 text-[color-mix(in_oklch,var(--color-brand)_55%,black)]",
  "bg-primary/10 text-primary",
];

function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] ?? AVATAR_COLORS[0]!;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return ((parts[0]?.[0] ?? "") + (parts[parts.length - 1]?.[0] ?? "")).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

/** Column definitions for the employees DataTable. */
const employeeColumns: Column<EmployeeRow>[] = [
  {
    key: "name",
    label: "Name",
    sortable: true,
    width: "200px",
    sortValue: (e) => e.name,
    render: (e) => (
      <div className="flex items-center gap-2.5">
        <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-caption font-semibold", avatarColor(e.name))}>
          {initials(e.name)}
        </span>
        <div className="min-w-0">
          <div className="whitespace-nowrap font-medium text-foreground"><EmployeeName id={e.id} name={e.name} /></div>
          {e.designation && <div className="whitespace-nowrap text-caption text-muted-foreground">{e.designation}</div>}
        </div>
      </div>
    ),
    exportValue: (e) => e.name,
  },
  {
    key: "trade",
    label: "Trade",
    sortable: true,
    filterable: true,
    render: (e) => e.trade ? <Badge variant="outline">{e.trade}</Badge> : <span className="text-muted-foreground">—</span>,
    filterValue: (e) => e.trade ?? "—",
    exportValue: (e) => e.trade ?? "",
  },
  {
    key: "wageType",
    label: "Wage",
    sortable: true,
    filterable: true,
    render: (e) => (
      <span className={cn(
        "rounded px-1.5 py-0.5 text-micro font-medium",
        e.wageType === "DAILY" && "bg-info/10 text-info",
        e.wageType === "MONTHLY" && "bg-brand/10 text-brand-strong",
        e.wageType === "FIXED" && "bg-warning/10 text-warning",
      )}>
        {e.wageType}
      </span>
    ),
    filterValue: (e) => e.wageType,
    exportValue: (e) => e.wageType,
  },
  {
    key: "employmentType",
    label: "Emp Type",
    sortable: true,
    filterable: true,
    render: (e) => e.employmentType ? (
      <span className="rounded px-1.5 py-0.5 text-micro font-medium bg-muted text-muted-foreground">
        {e.employmentType.charAt(0) + e.employmentType.slice(1).toLowerCase()}
      </span>
    ) : <span className="text-muted-foreground">—</span>,
    filterValue: (e) => e.employmentType ?? "—",
    exportValue: (e) => e.employmentType ?? "",
  },
  {
    key: "dailyRate",
    label: "Rate",
    align: "right",
    sortable: true,
    sortValue: (e) => (e.wageType === "DAILY" ? e.dailyRate ?? 0 : e.monthlySalary ?? 0),
    render: (e) => (
      <span className="tnum text-body">
        {e.dailyRate == null && e.monthlySalary == null
          ? "—"
          : e.wageType === "DAILY"
            ? formatCurrency(e.dailyRate ?? 0) + "/day"
            : e.monthlySalary != null
              ? formatCurrency(e.monthlySalary) + "/mo"
              : formatCurrency(e.dailyRate ?? 0) + "/day"}
      </span>
    ),
    exportValue: (e) => e.wageType === "DAILY" ? e.dailyRate ?? "" : e.monthlySalary ?? e.dailyRate ?? "",
  },
  {
    key: "crewName",
    label: "Crew",
    sortable: true,
    filterable: true,
    render: (e) => e.crewName ? <span className="text-body text-foreground">{e.crewName}</span> : <span className="text-muted-foreground">—</span>,
    filterValue: (e) => e.crewName ?? "—",
    exportValue: (e) => e.crewName ?? "",
  },
  {
    key: "activeProjectName",
    label: "Project",
    sortable: true,
    filterable: true,
    render: (e) => e.activeProjectName ? <span className="text-body text-foreground">{e.activeProjectName}</span> : <span className="text-muted-foreground">—</span>,
    filterValue: (e) => e.activeProjectName ?? "—",
    exportValue: (e) => e.activeProjectName ?? "",
  },
  {
    key: "reportingLocationName",
    label: "Reporting Loc.",
    sortable: true,
    filterable: true,
    render: (e) => e.reportingLocationName ? (
      <span className="flex items-center gap-1 text-body text-foreground">
        <MapPin className="h-3 w-3 text-muted-foreground" /> {e.reportingLocationName}
      </span>
    ) : <span className="text-muted-foreground">—</span>,
    filterValue: (e) => e.reportingLocationName ?? "—",
    exportValue: (e) => e.reportingLocationName ?? "",
  },
  {
    key: "active",
    label: "Status",
    sortable: true,
    filterable: true,
    sortValue: (e) => (e.active ? "ACTIVE" : "INACTIVE"),
    render: (e) => <StatusPill status={e.active ? "ACTIVE" : "INACTIVE"} />,
    filterValue: (e) => (e.active ? "ACTIVE" : "INACTIVE"),
    exportValue: (e) => (e.active ? "ACTIVE" : "INACTIVE"),
  },
  {
    key: "userId",
    label: "Login",
    sortable: true,
    filterable: true,
    sortValue: (e) => (e.userId ? "YES" : "NO"),
    render: (e) => e.userId ? (
      <span className="flex items-center gap-1 text-micro font-medium text-success">
        <UserCircle className="h-3.5 w-3.5" /> Has login
      </span>
    ) : (e.hierarchyLevel ?? 10) <= 3 ? (
      // Managers/engineers NEED app access (approvals, DPRs, team views) —
      // flag the gap in amber; a laborer without a login is normal.
      <span className="flex items-center gap-1 text-micro font-medium text-amber-600">
        <UserCircle className="h-3.5 w-3.5" /> Needs login
      </span>
    ) : (
      <span className="flex items-center gap-1 text-micro text-muted-foreground">
        <UserCircle className="h-3.5 w-3.5" /> No login
      </span>
    ),
    filterValue: (e) => (e.userId ? "Has login" : (e.hierarchyLevel ?? 10) <= 3 ? "Needs login" : "No login"),
    exportValue: (e) => (e.userId ? "Has login" : "No login"),
  },
  {
    key: "hierarchyLevel",
    label: "Hierarchy",
    sortable: true,
    filterable: true,
    sortValue: (e) => e.hierarchyLevel ?? 99,
    render: (e) => {
      if (e.hierarchyLevel == null) return <span className="text-muted-foreground">—</span>;
      const labels = ["Management", "Manager", "Engineer", "Supervisor", "Skilled", "Labor"];
      const label = labels[e.hierarchyLevel - 1] ?? `Level ${e.hierarchyLevel}`;
      return (
        <span className={cn(
          "rounded px-1.5 py-0.5 text-micro font-medium",
          e.hierarchyLevel <= 2 && "bg-brand/10 text-brand-strong",
          e.hierarchyLevel >= 3 && e.hierarchyLevel <= 4 && "bg-info/10 text-info",
          e.hierarchyLevel >= 5 && "bg-muted text-muted-foreground",
        )}>
          H{e.hierarchyLevel} · {label}
        </span>
      );
    },
    filterValue: (e) => e.hierarchyLevel != null ? `H${e.hierarchyLevel}` : "—",
    exportValue: (e) => e.hierarchyLevel != null ? `H${e.hierarchyLevel}` : "",
  },
];

/** Summary stats bar for the employees tab. */
function EmployeeStatsBar({ employees }: { employees: EmployeeRow[] }) {
  const total = employees.length;
  const active = employees.filter((e) => e.active).length;
  const trades = new Set(employees.map((e) => e.trade).filter(Boolean)).size;
  const dailyWage = employees.filter((e) => e.wageType === "DAILY").length;
  const monthlyWage = employees.filter((e) => e.wageType === "MONTHLY").length;
  const fixedWage = employees.filter((e) => e.wageType === "FIXED").length;
  const assignedToProject = employees.filter((e) => e.activeProjectId).length;
  const inCrews = employees.filter((e) => e.crewId).length;

  return (
    <div className="grid grid-cols-2 divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-4 sm:divide-x divide-y sm:divide-y-0">
      <div className="flex flex-col gap-0.5 p-3">
        <span className="text-label text-muted-foreground">Total</span>
        <span className="text-figure text-foreground">{total}</span>
        <span className="text-micro text-muted-foreground">{active} active</span>
      </div>
      <div className="flex flex-col gap-0.5 p-3">
        <span className="text-label text-muted-foreground">Trades</span>
        <span className="text-figure text-foreground">{trades}</span>
        <span className="text-micro text-muted-foreground">{total - trades} unspecified</span>
      </div>
      <div className="flex flex-col gap-0.5 p-3">
        <span className="text-label text-muted-foreground">Wage Mix</span>
        <span className="text-body font-semibold text-foreground">{dailyWage}D · {monthlyWage}M · {fixedWage}F</span>
        <span className="text-micro text-muted-foreground">daily / monthly / fixed</span>
      </div>
      <div className="flex flex-col gap-0.5 p-3">
        <span className="text-label text-muted-foreground">Deployed</span>
        <span className="text-figure text-foreground">{assignedToProject}</span>
        <span className="text-micro text-muted-foreground">{inCrews} in crews</span>
      </div>
    </div>
  );
}

export function EmployeesView({
  employees,
  crews,
  crewRows,
  crewEmployees,
  projects,
  locations,
  potentialManagers,
  permissions,
  viewerHierarchyLevel,
  hqLabel,
}: {
  employees: EmployeeRow[];
  crews: { id: string; name: string }[];
  crewRows: CrewRow[];
  crewEmployees: { id: string; name: string; trade: string | null }[];
  projects: { id: string; name: string }[];
  locations?: { id: string; name: string }[];
  /** Label for the empty reporting-site option — the company HQ geofence
   *  applies to unassigned employees when the company profile has coords. */
  hqLabel?: string | null;
  potentialManagers?: { membershipId: string; name: string; role: string }[];
  permissions?: { canCreate?: boolean; canEdit?: boolean; canManage?: boolean };
  viewerHierarchyLevel?: number | null;
}) {
  const router = useRouter();
  const canCreate = permissions?.canCreate ?? false;
  const canEdit = permissions?.canEdit ?? false;
  const canManage = permissions?.canManage ?? false;
  const [tab, setTab] = useTabParam(["employees","crews"] as const, "employees");
  const [formOpen, setFormOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<EmployeeRow | null>(null);
  const [delTarget, setDelTarget] = useState<EmployeeRow | null>(null);

  function rowActions(e: EmployeeRow) {
    // Per-row hierarchy gating: viewer can only manage employees at a
    // strictly higher hierarchyLevel number (lower authority). If either
    // level is null, fall back to the coarse canEdit flag (the server-side
    // assertCanManageEmployee check is the real enforcement).
    const canManageRow =
      canEdit &&
      (viewerHierarchyLevel == null ||
        e.hierarchyLevel == null ||
        e.hierarchyLevel > viewerHierarchyLevel);
    return (
      <>
        <button
          onClick={(ev) => { ev.stopPropagation(); router.push(`/hr/employees/${e.id}`); }}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="View profile"
        >
          <Eye className="h-3.5 w-3.5" />
        </button>
        {canManageRow && (
          <>
            <button
              onClick={(ev) => { ev.stopPropagation(); setEditTarget(e); setFormOpen(true); }}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Edit"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={(ev) => { ev.stopPropagation(); setDelTarget(e); }}
              className="rounded p-1 text-muted-foreground hover:bg-danger/10 hover:text-danger"
              title="Delete"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </>
    );
  }

  const trailingButtons = canCreate ? (
    <div className="flex gap-2">
      <Button variant="outline" onClick={() => setImportOpen(true)}>
        <Upload className="h-4 w-4" /> Import CSV
      </Button>
      <Button onClick={() => { setEditTarget(null); setFormOpen(true); }}>
        <Plus className="h-4 w-4" /> Add employee
      </Button>
    </div>
  ) : null;

  const noMatch = (
    <EmptyState
      size="compact"
      icon={<SearchX />}
      title="No employees match"
      description="Adjust the search or column filters to see all employees."
    />
  );

  return (
    <div className="space-y-4">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="employees">
            <span className="flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" /> Employees
              <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-micro text-muted-foreground">{employees.length}</span>
            </span>
          </TabsTrigger>
          <TabsTrigger value="crews">
            <span className="flex items-center gap-1.5">
              <UsersRound className="h-3.5 w-3.5" /> Crews / Gangs
              <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-micro text-muted-foreground">{crewRows.length}</span>
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="employees" className="space-y-4">
          {/* Summary stats bar */}
          <EmployeeStatsBar employees={employees} />

          {/* Table */}
          {employees.length === 0 ? (
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title="No employees found"
              description="Add your first employee to get started."
              action={canCreate ? (
                <Button size="sm" onClick={() => { setEditTarget(null); setFormOpen(true); }}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> Add Employee
                </Button>
              ) : undefined}
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-border bg-card shadow-raised">
              <DataTable
                data={employees}
                columns={employeeColumns}
                storageKey="employees"
                hideable
                exportFileName="employees"
                initialSort={{ key: "name", direction: "asc" }}
                searchable
                searchPlaceholder="Search name, trade, crew, project…"
                toolbarTrailing={trailingButtons}
                rowActions={rowActions}
                onRowClick={(e) => router.push(`/hr/employees/${e.id}`)}
                pageSize={50}
                emptyState={noMatch}
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="crews">
          <CrewsView
            crews={crewRows}
            employees={crewEmployees}
            projects={projects}
            permissions={{ canManage }}
          />
        </TabsContent>
      </Tabs>

      {/* Form dialog */}
      {formOpen && (
        <EmployeeFormDialog
          employee={editTarget}
          crews={crews}
          projects={projects}
          locations={locations ?? []}
          potentialManagers={potentialManagers ?? []}
          hqLabel={hqLabel ?? null}
          currentReportsToMembershipId={editTarget?.reportsToMembershipId ?? null}
          onClose={() => setFormOpen(false)}
          onSaved={() => { setFormOpen(false); router.refresh(); }}
        />
      )}

      {/* Delete confirm */}
      {delTarget && (
        <DeleteConfirmDialog
          open={!!delTarget}
          onOpenChange={(o) => !o && setDelTarget(null)}
          endpoint={`/api/employees/${delTarget.id}`}
          title="Delete Employee"
          description={`Are you sure you want to delete ${delTarget.name}? This will soft-delete the record. Attendance and payroll history are preserved.`}
          successMessage="Employee deleted"
        />
      )}

      <GenericCsvImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        endpoint="/api/employees"
        entityName="Employee"
        templateHeaders="name,trade,phone,designation,wageType,dailyRate,monthlySalary,paidLeaveQuota"
        templateSample="Ramesh Kumar,Mason,9876543210,Mason,DAILY,850,,4"
        fieldMap={{
          name: "name",
          trade: "trade",
          phone: "phone",
          designation: "designation",
          wageType: "wageType",
          dailyRate: "dailyRate",
          monthlySalary: "monthlySalary",
          paidLeaveQuota: "paidLeaveQuota",
        }}
        numericFields={["dailyRate", "monthlySalary", "paidLeaveQuota"]}
        onSuccess={() => router.refresh()}
      />
    </div>
  );
}

function EmployeeFormDialog({
  employee,
  crews,
  projects,
  locations,
  potentialManagers,
  currentReportsToMembershipId,
  hqLabel,
  onClose,
  onSaved,
}: {
  employee: EmployeeRow | null;
  crews: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  locations: { id: string; name: string }[];
  hqLabel?: string | null;
  potentialManagers: { membershipId: string; name: string; role: string }[];
  currentReportsToMembershipId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = !!employee;
  const [saving, setSaving] = useState(false);
  const [dedupSuggestion, setDedupSuggestion] = useState<{ userId: string; userName: string; userEmail: string } | null>(null);
  const [createdEmployeeId, setCreatedEmployeeId] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [form, setForm] = useState({
    name: employee?.name ?? "",
    trade: employee?.trade ?? "",
    designation: employee?.designation ?? "",
    phone: employee?.phone ?? "",
    email: employee?.email ?? "",
    wageType: employee?.wageType ?? "DAILY",
    dailyRate: employee?.dailyRate?.toString() ?? "",
    monthlySalary: employee?.monthlySalary?.toString() ?? "",
    overtimeMultiplier: employee?.overtimeMultiplier?.toString() ?? "",
    crewId: employee?.crewId ?? "",
    activeProjectId: employee?.activeProjectId ?? "",
    joinDate: employee?.joinDate ? employee.joinDate.split("T")[0] : localDateISO(),
    active: employee?.active ?? true,
    hierarchyLevel: employee?.hierarchyLevel?.toString() ?? "",
    reportingLocationId: employee?.reportingLocationId ?? "",
    reportsToMembershipId: currentReportsToMembershipId ?? "",
    // Employment terms (dossier)
    employmentType: employee?.employmentType ?? "",
    noticePeriodDays: employee?.noticePeriodDays?.toString() ?? "",
    paidLeaveQuota: employee?.paidLeaveQuota?.toString() ?? "",
    contractStartDate: employee?.contractStartDate ? employee.contractStartDate.split("T")[0] : "",
    contractEndDate: employee?.contractEndDate ? employee.contractEndDate.split("T")[0] : "",
    // Personal / identity
    dateOfBirth: employee?.dateOfBirth ? employee.dateOfBirth.split("T")[0] : "",
    bloodGroup: employee?.bloodGroup ?? "",
    // Bank & payroll
    payDay: employee?.payDay?.toString() ?? "",
    bankAccountHolder: employee?.bankAccountHolder ?? "",
    bankAccountNumber: employee?.bankAccountNumber ?? "",
    bankIfsc: employee?.bankIfsc ?? "",
    bankName: employee?.bankName ?? "",
    bankBranch: employee?.bankBranch ?? "",
    // Statutory IDs
    panNumber: employee?.panNumber ?? "",
    aadhaarNumber: employee?.aadhaarNumber ?? "",
    pfNumber: employee?.pfNumber ?? "",
    esiNumber: employee?.esiNumber ?? "",
    uan: employee?.uan ?? "",
    // Emergency contact
    emergencyContactName: employee?.emergencyContactName ?? "",
    emergencyContactPhone: employee?.emergencyContactPhone ?? "",
    emergencyContactRelation: employee?.emergencyContactRelation ?? "",
    // Address
    permanentAddress: employee?.permanentAddress ?? "",
    currentAddress: employee?.currentAddress ?? "",
  });

  const set = (k: keyof typeof form, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    const payload = {
      name: form.name.trim(),
      trade: form.trade || null,
      designation: form.designation || null,
      phone: form.phone || null,
      email: form.email || null,
      wageType: form.wageType,
      dailyRate: form.dailyRate ? parseFloat(form.dailyRate) : 0,
      monthlySalary: form.monthlySalary ? parseFloat(form.monthlySalary) : null,
      overtimeMultiplier: form.overtimeMultiplier ? parseFloat(form.overtimeMultiplier) : null,
      crewId: form.crewId || null,
      activeProjectId: form.activeProjectId || null,
      joinDate: form.joinDate || null,
      active: form.active,
      hierarchyLevel: form.hierarchyLevel ? Number(form.hierarchyLevel) : null,
      reportingLocationId: form.reportingLocationId || null,
      reportsToMembershipId: form.reportsToMembershipId || null,
      // Employment terms (dossier) — sent alongside basic fields
      employmentType: form.employmentType || null,
      noticePeriodDays: form.noticePeriodDays ? Number(form.noticePeriodDays) : null,
      paidLeaveQuota: form.paidLeaveQuota !== "" ? Number(form.paidLeaveQuota) : null,
      contractStartDate: form.contractStartDate || null,
      contractEndDate: form.contractEndDate || null,
      // Personal / identity
      dateOfBirth: form.dateOfBirth || null,
      bloodGroup: form.bloodGroup || null,
      // Bank & payroll
      payDay: form.payDay ? Number(form.payDay) : null,
      bankAccountHolder: form.bankAccountHolder || null,
      bankAccountNumber: form.bankAccountNumber || null,
      bankIfsc: form.bankIfsc || null,
      bankName: form.bankName || null,
      bankBranch: form.bankBranch || null,
      // Statutory IDs
      panNumber: form.panNumber || null,
      aadhaarNumber: form.aadhaarNumber || null,
      pfNumber: form.pfNumber || null,
      esiNumber: form.esiNumber || null,
      uan: form.uan || null,
      // Emergency contact
      emergencyContactName: form.emergencyContactName || null,
      emergencyContactPhone: form.emergencyContactPhone || null,
      emergencyContactRelation: form.emergencyContactRelation || null,
      // Address
      permanentAddress: form.permanentAddress || null,
      currentAddress: form.currentAddress || null,
    };
    try {
      const res = isEdit
        ? await fetch(`/api/employees/${employee!.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await fetch("/api/employees", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (!isEdit && data.dedupSuggestion) {
          // Employee was created, but a matching user exists — show the suggestion
          setDedupSuggestion(data.dedupSuggestion);
          setCreatedEmployeeId(data.id ?? null);
          toast.success("Employee added — but a matching user was found. Link them?");
        } else {
          toast.success(isEdit ? "Employee updated" : "Employee added");
          onSaved();
        }
      } else {
        toast.error(data.error ?? "Failed to save");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleLinkUser = async () => {
    if (!dedupSuggestion || !createdEmployeeId) return;
    setLinking(true);
    try {
      const res = await fetch(`/api/employees/${createdEmployeeId}/link-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: dedupSuggestion.userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(`Linked ${dedupSuggestion.userName} to this employee`);
        setDedupSuggestion(null);
        setCreatedEmployeeId(null);
        onSaved();
      } else {
        toast.error(data.error ?? "Failed to link user");
      }
    } finally {
      setLinking(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={isEdit ? "Edit Employee" : "Add Employee"} className="max-w-lg">
      {dedupSuggestion && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30 p-3 space-y-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium text-amber-900 dark:text-amber-200">Possible duplicate user found</p>
              <p className="text-caption text-amber-700 dark:text-amber-400 mt-0.5">
                An existing user <strong>{dedupSuggestion.userName}</strong> ({dedupSuggestion.userEmail}) has the same phone/email.
                Consider linking them instead of keeping a separate employee record.
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => { setDedupSuggestion(null); onSaved(); }}>
              Keep separate
            </Button>
            <Button size="sm" onClick={handleLinkUser} disabled={linking}>
              {linking ? "Linking…" : "Link existing user"}
            </Button>
          </div>
        </div>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Identity section */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Users className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">IDENTITY</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2">
              <Label>Name *</Label>
              <Input aria-label="Name" value={form.name} onChange={(e) => set("name", e.target.value)} required />
            </div>
            <div>
              <Label>Trade</Label>
              <Input aria-label="Masonry, Electrical" value={form.trade} onChange={(e) => set("trade", e.target.value)} placeholder="Masonry, Electrical…" />
            </div>
            <div>
              <Label>Designation</Label>
              <Input aria-label="Site Engineer" list="suggest-designations" value={form.designation} onChange={(e) => set("designation", e.target.value)} placeholder="Site Engineer…" />
              <SuggestionList id="suggest-designations" options={COMMON_DESIGNATIONS} />
            </div>
            <div className="col-span-2">
              <Label>Hierarchy Level</Label>
              <Select aria-label="Hierarchy Level" value={form.hierarchyLevel} onChange={(e) => set("hierarchyLevel", e.target.value)}>
                <option value="">Unassigned</option>
                <option value="1">H1 — Management</option>
                <option value="2">H2 — Manager</option>
                <option value="3">H3 — Engineer</option>
                <option value="4">H4 — Supervisor</option>
                <option value="5">H5 — Skilled Labor</option>
                <option value="6">H6 — Labor</option>
              </Select>
            </div>
            <div>
              <Label>Date of Birth</Label>
              <Input aria-label="Date Of Birth" type="date" value={form.dateOfBirth} onChange={(e) => set("dateOfBirth", e.target.value)} />
            </div>
            <div>
              <Label>Blood Group</Label>
              <Select aria-label="Blood Group" value={form.bloodGroup} onChange={(e) => set("bloodGroup", e.target.value)}>
                <option value="">— Select —</option>
                <option value="A+">A+</option>
                <option value="A-">A-</option>
                <option value="B+">B+</option>
                <option value="B-">B-</option>
                <option value="AB+">AB+</option>
                <option value="AB-">AB-</option>
                <option value="O+">O+</option>
                <option value="O-">O-</option>
              </Select>
            </div>
          </div>
        </div>

        {/* Contact section */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Phone className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">CONTACT</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Phone</Label>
              <Input aria-label="Mobile number" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="Mobile number" />
            </div>
            <div>
              <Label>Email</Label>
              <Input aria-label="Email address" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="Email address" />
            </div>
          </div>
        </div>

        {/* Compensation section */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Briefcase className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">COMPENSATION</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Wage Type</Label>
              <Select aria-label="Wage Type" value={form.wageType} onChange={(e) => set("wageType", e.target.value)}>
                {WAGE_TYPES.map((w) => <option key={w} value={w}>{w}</option>)}
              </Select>
            </div>
            <div>
              <Label>Join Date</Label>
              <Input aria-label="Join Date" type="date" value={form.joinDate} onChange={(e) => set("joinDate", e.target.value)} />
            </div>
            <div>
              <Label>Daily Rate (₹)</Label>
              <Input aria-label="Daily Rate" type="number" min="0" step="0.01" value={form.dailyRate} onChange={(e) => set("dailyRate", e.target.value)} />
            </div>
            <div>
              <Label>Monthly Salary (₹)</Label>
              <Input aria-label="For MONTHLY/FIXED" type="number" min="0" step="0.01" value={form.monthlySalary} onChange={(e) => set("monthlySalary", e.target.value)} placeholder="For MONTHLY/FIXED" />
            </div>
            <div className="sm:col-span-2">
              <Label>Overtime multiplier (×)</Label>
              <Input aria-label="Overtime multiplier (×)" type="number" min="1" max="10" step="0.5" value={form.overtimeMultiplier} onChange={(e) => set("overtimeMultiplier", e.target.value)} placeholder="Default 1.5" />
              <p className="mt-1 text-[0.6875rem] text-muted-foreground">Leave blank for the 1.5× company default. Site labour covered by the BOCW Act are entitled to 2× ordinary wages — set 2 for them.</p>
            </div>
          </div>
        </div>

        {/* Employment Terms section */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Briefcase className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">EMPLOYMENT TERMS</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Employment Type</Label>
              <Select aria-label="Employment Type" value={form.employmentType} onChange={(e) => set("employmentType", e.target.value)}>
                <option value="">— Select —</option>
                <option value="PERMANENT">Permanent</option>
                <option value="CONTRACT">Contract</option>
                <option value="CASUAL">Casual</option>
                <option value="PROBATION">Probation</option>
                <option value="INTERN">Intern</option>
              </Select>
            </div>
            <div>
              <Label>Notice Period (days)</Label>
              <Input aria-label="Notice Period (days)" type="number" min="0" value={form.noticePeriodDays} onChange={(e) => set("noticePeriodDays", e.target.value)} placeholder="e.g. 30" />
            </div>
            <div>
              <Label>Paid Leave Quota (days/yr)</Label>
              <Input aria-label="Paid Leave Quota (days/yr)" type="number" min="0" max="365" value={form.paidLeaveQuota} onChange={(e) => set("paidLeaveQuota", e.target.value)} placeholder="e.g. 4 or 12 (default)" />
            </div>
            {(form.employmentType === "CONTRACT" || form.employmentType === "PROBATION") && (
              <>
                <div>
                  <Label>Contract Start Date</Label>
                  <Input aria-label="Contract Start Date" type="date" value={form.contractStartDate} onChange={(e) => set("contractStartDate", e.target.value)} />
                </div>
                <div>
                  <Label>Contract End Date</Label>
                  <Input aria-label="Contract End Date" type="date" value={form.contractEndDate} onChange={(e) => set("contractEndDate", e.target.value)} />
                </div>
              </>
            )}
          </div>
        </div>

        {/* Assignment section */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <UsersRound className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">ASSIGNMENT</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Crew</Label>
              <Select aria-label="Crew" value={form.crewId} onChange={(e) => set("crewId", e.target.value)}>
                <option value="">None</option>
                {crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div>
              <Label>Active Project</Label>
              <Select aria-label="Active Project" value={form.activeProjectId} onChange={(e) => set("activeProjectId", e.target.value)}>
                <option value="">None</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </div>
          </div>
          <div>
            <Label hint={hqLabel ? "Unassigned staff check in against the company HQ geo-fence" : undefined}>Attendance Site (GPS)</Label>
            <Select aria-label="Attendance Site (GPS)" value={form.reportingLocationId} onChange={(e) => set("reportingLocationId", e.target.value)}>
              <option value="">{hqLabel ? `${hqLabel} (default)` : "None — manual attendance"}</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </div>
          {employee?.userId && (
            <div>
              <Label>Reports To</Label>
              <Select aria-label="Reports To" value={form.reportsToMembershipId} onChange={(e) => set("reportsToMembershipId", e.target.value)}>
                <option value="">None — top of chain</option>
                {potentialManagers.map((m) => (
                  <option key={m.membershipId} value={m.membershipId}>
                    {m.name} · {m.role.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
                  </option>
                ))}
              </Select>
              <p className="text-caption text-muted-foreground mt-1">
                Reporting line is set on the linked user account.
              </p>
            </div>
          )}
        </div>

        {/* ── Bank & Payroll section ── */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Landmark className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">BANK & PAYROLL</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Account Holder Name</Label>
              <Input aria-label="As per bank record" value={form.bankAccountHolder} onChange={(e) => set("bankAccountHolder", e.target.value)} placeholder="As per bank record" />
            </div>
            <div>
              <Label>Account Number</Label>
              <Input aria-label="Bank Account Number" value={form.bankAccountNumber} onChange={(e) => set("bankAccountNumber", e.target.value)} />
            </div>
            <div>
              <Label>IFSC Code</Label>
              <Input aria-label="IFSC Code" value={form.bankIfsc} onChange={(e) => set("bankIfsc", e.target.value.toUpperCase())} placeholder="HDFC0001234" />
            </div>
            <div>
              <Label>Bank Name</Label>
              <Input aria-label="HDFC, SBI, etc" value={form.bankName} onChange={(e) => set("bankName", e.target.value)} placeholder="HDFC, SBI, etc." />
            </div>
            <div>
              <Label>Branch</Label>
              <Input aria-label="Bank Branch" value={form.bankBranch} onChange={(e) => set("bankBranch", e.target.value)} />
            </div>
            <div>
              <Label>Pay Day (1–31)</Label>
              <Input aria-label="Pay Day (1–31)" type="number" min={1} max={31} value={form.payDay} onChange={(e) => set("payDay", e.target.value)} placeholder="7" />
            </div>
          </div>
        </div>

        {/* ── Statutory IDs section ── */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">STATUTORY IDs</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>PAN Number</Label>
              <Input aria-label="PAN Number" value={form.panNumber} onChange={(e) => set("panNumber", e.target.value.toUpperCase())} placeholder="ABCDE1234F" />
            </div>
            <div>
              <Label>Aadhaar Number</Label>
              <Input aria-label="Aadhaar Number" value={form.aadhaarNumber} onChange={(e) => set("aadhaarNumber", e.target.value)} placeholder="1234 5678 9012" />
            </div>
            <div>
              <Label>PF Number</Label>
              <Input aria-label="PF Number" value={form.pfNumber} onChange={(e) => set("pfNumber", e.target.value)} />
            </div>
            <div>
              <Label>ESI Number</Label>
              <Input aria-label="ESI Number" value={form.esiNumber} onChange={(e) => set("esiNumber", e.target.value)} />
            </div>
            <div>
              <Label>UAN</Label>
              <Input aria-label="UAN" value={form.uan} onChange={(e) => set("uan", e.target.value)} />
            </div>
          </div>
        </div>

        {/* ── Emergency Contact section ── */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <Phone className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">EMERGENCY CONTACT</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label>Contact Name</Label>
              <Input aria-label="Emergency Contact Name" value={form.emergencyContactName} onChange={(e) => set("emergencyContactName", e.target.value)} />
            </div>
            <div>
              <Label>Contact Phone</Label>
              <Input aria-label="Contact Phone" value={form.emergencyContactPhone} onChange={(e) => set("emergencyContactPhone", e.target.value)} placeholder="+91..." />
            </div>
            <div>
              <Label>Relation</Label>
              <Input aria-label="Spouse, Parent, etc" value={form.emergencyContactRelation} onChange={(e) => set("emergencyContactRelation", e.target.value)} placeholder="Spouse, Parent, etc." />
            </div>
          </div>
        </div>

        {/* ── Address section ── */}
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
            <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-label text-muted-foreground">ADDRESS</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Permanent Address</Label>
              <textarea aria-label="Permanent Address"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-body min-h-[60px]"
                value={form.permanentAddress}
                onChange={(e) => set("permanentAddress", e.target.value)}
              />
            </div>
            <div>
              <Label>Current Address</Label>
              <textarea aria-label="Address"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-body min-h-[60px]"
                value={form.currentAddress}
                onChange={(e) => set("currentAddress", e.target.value)}
              />
            </div>
          </div>
        </div>

        <label className="flex items-center gap-2 text-body">
          <input type="checkbox" checked={form.active} onChange={(e) => set("active", e.target.checked)} className="rounded" />
          Active employee
        </label>
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? "Saving…" : isEdit ? "Update Employee" : "Add Employee"}</Button>
        </div>
      </form>
    </Dialog>
  );
}