import { prisma, type Prisma, type SalaryComponentType, type SalaryComponentCalcType, type SalaryUnitType, type PayrollComponentBucket } from "@nirman/db";
import Decimal from "decimal.js";
import { logAction } from "./audit";
import { advanceDeductionsForPayroll, creditAdvanceRecoveries } from "./employee-advance";
import { validateGovIds, saneDob } from "./employee-dossier";
import { postPayroll, postPayrollPayment } from "./gl-posting";
import { runDprVarianceAnalysis } from "./standard-consumption";
import { ServiceError } from "./errors";
import { canWaiveSelfApproval } from "./rbac";
import { reallocateProjectCosts } from "./valuation";
import { emitNotificationEvent, NotificationEventType } from "./notification-event-bus";
import { recordMovement, withStockTransaction } from "./stock-ledger";
import { postMaterialIssue } from "./gl-posting";
import { withSerializableTransaction } from "./transaction";
import { nextSequenceNumber, companyScopedPrefix } from "./sequence";

/**
 * Generate the next SA-YYMMDD-NNNN slip number for a DPR-generated material issue.
 * Called inside a transaction so the count is consistent.
 */
async function generateDprIssueNumber(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const prefix = await companyScopedPrefix(tx, companyId, `SA-${ymd}-`);
  return nextSequenceNumber(tx, prefix, 4);
}

/**
 * HR & Field Workforce Service — crews, attendance, payroll, and Daily
 * Progress Reports (DPR).
 *
 * This is the third whiteboard module. Employees (site labour) are grouped
 * into crews assigned to a project. Daily attendance (check-in/out, status,
 * hours) is recorded per worker. Payroll is generated from attendance:
 *   - DAILY workers  → dailyRate × daysWorked
 *   - MONTHLY workers → monthlySalary prorated by attendance
 *   - FIXED workers   → agreed monthlySalary (attendance informational)
 * Plus overtime (hours > 8 × hourlyRate × 1.5) and manual deductions.
 *
 * Payroll posts to the GL atomically:
 *   PROCESS: Dr Salaries Expense, Cr Salaries Payable
 *   PAY:     Dr Salaries Payable, Cr Cash
 *
 * DPRs capture site execution (work done, materials consumed, labour
 * utilised, progress %). DPR material lines are INFORMATIONAL — they report
 * consumption but do NOT auto-issue stock (the MaterialIssue flow remains
 * the single source of truth for stock). This avoids double-counting.
 *
 * Every mutation runs inside a Serializable transaction that appends an
 * AuditLog row.
 */

const STANDARD_HOURS_PER_DAY = 8;
const OVERTIME_MULTIPLIER = 1.5;

/** Error with an HTTP-ish status code (mirrors TaskError pattern). */
export class HrError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "HrError";
    this.status = status;
  }
}

// ───────────────────────────────────────────────────────────
//  Pure helpers (unit-testable — no DB access)
// ───────────────────────────────────────────────────────────

/** Weight of an attendance status toward "days worked". */
export function attendanceWeight(status: string): number {
  switch (status) {
    case "PRESENT":
    case "OVERTIME":
    case "LATE": // late counts as full day (but tracked separately for half-day deduction rule)
      return 1;
    case "HALF_DAY":
      return 0.5;
    case "PAID_LEAVE":
      return 1; // paid leave counts as a paid day
    default: // ABSENT, LEAVE, NON_PAID_LEAVE
      return 0;
  }
}

/** Sum present-days from a list of attendance records. */
export function computeDaysWorked(
  attendances: { status: string }[],
): Decimal {
  return attendances.reduce(
    (sum, a) => sum.plus(attendanceWeight(a.status)),
    new Decimal(0),
  );
}

/** Overtime hours = Σ max(0, hoursWorked − 8) for attended days. */
export function computeOvertimeHours(
  attendances: { status: string; hoursWorked?: Decimal | number | string | null }[],
): Decimal {
  return attendances.reduce((sum, a) => {
    if (a.status === "ABSENT" || a.status === "LEAVE" || a.status === "PAID_LEAVE" || a.status === "NON_PAID_LEAVE") return sum;
    const hrs = a.hoursWorked != null ? new Decimal(a.hoursWorked) : new Decimal(0);
    const ot = hrs.minus(STANDARD_HOURS_PER_DAY);
    return ot.gt(0) ? sum.plus(ot) : sum;
  }, new Decimal(0));
}

// ───────────────────────────────────────────────────────────
//  Late tracking & half-day deduction rule
//  Per the user's policy: 4 lates in a month → 1 half-day deducted.
//  "Late" = arrived at 85-100% of working hours.
//  Below 85% = half-day (handled as HALF_DAY status directly).
// ───────────────────────────────────────────────────────────

/**
 * Compute the attendance status from hours worked, using the owner's
 * 85% rule:
 *   ≥ 100% of standard hours → PRESENT (or OVERTIME if > 100%)
 *   ≥ 85% but < 100%         → LATE
 *   > 0 but < 85%            → HALF_DAY
 *   0                         → ABSENT
 *
 * This is a pure helper — callers should use it when recording
 * attendance with check-in/check-out times to auto-classify the
 * status instead of requiring the supervisor to manually pick.
 */
export function computeStatusFromHours(
  hoursWorked: Decimal | number | string | null,
  standardHours: Decimal | number | string = STANDARD_HOURS_PER_DAY,
): "PRESENT" | "LATE" | "HALF_DAY" | "ABSENT" | "OVERTIME" {
  if (hoursWorked == null) return "ABSENT";
  const hrs = new Decimal(hoursWorked);
  const std = new Decimal(standardHours);
  if (hrs.lte(0)) return "ABSENT";
  if (std.lte(0)) return "PRESENT"; // no standard hours defined — treat as present
  const pct = hrs.div(std);
  if (pct.gte(1)) {
    // More than 100% — check if it's overtime (>8h standard)
    if (hrs.gt(std)) return "OVERTIME";
    return "PRESENT";
  }
  if (pct.gte(0.85)) return "LATE";
  return "HALF_DAY";
}

/** Count the number of LATE days in an attendance list. */
export function countLateDays(
  attendances: { status: string }[],
): number {
  return attendances.filter((a) => a.status === "LATE").length;
}

/**
 * Compute half-day deductions from the late rule.
 * 4 lates in a month → 1 half-day deducted.
 * Returns the number of half-days to deduct from payroll.
 */
export function computeLateHalfDayDeductions(
  attendances: { status: string }[],
): number {
  const lateCount = countLateDays(attendances);
  return Math.floor(lateCount / 4);
}

// ───────────────────────────────────────────────────────────
//  Three-tier attendance status (RED / YELLOW / GREEN)
//  RED    = absent (not at reporting location)
//  YELLOW = at location but DPR not approved yet
//  GREEN  = at location + DPR approved by manager
// ───────────────────────────────────────────────────────────

export type AttendanceTier = "RED" | "YELLOW" | "GREEN";

/**
 * Compute the three-tier attendance status for a single attendance record.
 * - If status is ABSENT, NON_PAID_LEAVE, or LEAVE → RED
 * - If at location (has checkInLat/Lng) but DPR not approved → YELLOW
 * - If at location + DPR approved → GREEN
 * - If PAID_LEAVE → GREEN (authorized leave)
 * - If no GPS data, falls back to status-based logic
 */
export function computeAttendanceTier(input: {
  status: string;
  hasGpsCheckIn?: boolean;
  dprApproved?: boolean;
  geoFenceOk?: boolean | null;
  offSiteReview?: string | null;
}): AttendanceTier {
  // Authorized leave counts as green
  if (input.status === "PAID_LEAVE") return "GREEN";
  // Absent / unpaid leave → red
  if (input.status === "ABSENT" || input.status === "NON_PAID_LEAVE" || input.status === "LEAVE") return "RED";
  // Present / late / overtime / half-day → check DPR approval
  if (input.status === "PRESENT" || input.status === "LATE" || input.status === "OVERTIME" || input.status === "HALF_DAY") {
    // If geofence was checked and the worker was OUTSIDE the geofence → RED
    // (they checked in but weren't at the site) unless a senior approved the off-site visit.
    if (input.geoFenceOk === false && input.offSiteReview !== "APPROVED") return "RED";
    // If we have GPS data, use the three-tier logic
    if (input.hasGpsCheckIn === true) {
      if (input.dprApproved) return "GREEN";
      return "YELLOW";
    }
    // No GPS data (manual entry by supervisor) — fall back to status-based logic.
    // A manually-marked PRESENT is still present; don't penalize as RED just
    // because no GPS was captured. Use DPR approval to determine yellow vs green.
    if (input.dprApproved) return "GREEN";
    return "YELLOW";
  }
  return "RED";
}

// ───────────────────────────────────────────────────────────
//  Traffic-light rollup — queries DPR approval status for each
//  attendance record's project+date and computes the tier.
//  Consumed by /hr/attendance + /m/attendance via
//  getAttendanceWithTiers below.
// ───────────────────────────────────────────────────────────

export type AttendanceWithTier = {
  id: string;
  employeeId: string;
  employeeName: string;
  date: Date;
  status: string;
  projectId: string | null;
  projectName: string | null;
  checkIn: Date | null;
  checkOut: Date | null;
  hoursWorked: number | null;
  checkInLat: number | null;
  checkInLng: number | null;
  geoFenceOk: boolean | null;
  geoFenceDistance: number | null;
  tier: AttendanceTier;
  dprApproved: boolean;
  pendingDprId: string | null;
};

/**
 * Fetch attendance records for a company+date range with their
 * traffic-light tier computed. For each record, looks up whether
 * a DPR exists for the record's project+date with approvalStatus
 * = APPROVED, and passes that flag to `computeAttendanceTier`.
 *
 * Records without a project are always YELLOW (present) or RED
 * (absent) — no DPR to link to.
 */
export async function getAttendanceWithTiers(opts: {
  companyId: string;
  from: Date;
  to: Date;
  projectId?: string;
}): Promise<AttendanceWithTier[]> {
  const records = await prisma.workerAttendance.findMany({
    where: {
      companyId: opts.companyId,
      date: { gte: opts.from, lte: opts.to },
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
    },
    include: {
      employee: { select: { id: true, name: true } },
      project: { select: { id: true, name: true } },
    },
    orderBy: { date: "desc" },
  });

  if (records.length === 0) return [];

  // Collect unique project+date combos to batch-query DPR approval status
  const projectDateKeys = new Set<string>();
  for (const r of records) {
    if (r.projectId) {
      const dateKey = r.date.toISOString().slice(0, 10);
      projectDateKeys.add(`${r.projectId}|${dateKey}`);
    }
  }

  // Query approved DPRs for all relevant project+date combos
  const projectIds = [...new Set(
    records.map((r) => r.projectId).filter(Boolean) as string[]
  )];
  const dateFrom = opts.from;
  const dateTo = opts.to;

  const approvedDprs = projectIds.length > 0
    ? await prisma.dailyProgressReport.findMany({
        where: {
          projectId: { in: projectIds },
          date: { gte: dateFrom, lte: dateTo },
          approvalStatus: "APPROVED",
        },
        select: { projectId: true, date: true },
      })
    : [];

  // Build a set of "projectId|dateKey" for quick lookup
  const approvedDprKeys = new Set<string>();
  for (const d of approvedDprs) {
    approvedDprKeys.add(`${d.projectId}|${d.date.toISOString().slice(0, 10)}`);
  }

  const pendingDprs = projectIds.length > 0
    ? await prisma.dailyProgressReport.findMany({
        where: {
          projectId: { in: projectIds },
          date: { gte: dateFrom, lte: dateTo },
          approvalStatus: { not: "APPROVED" },
        },
        select: { id: true, projectId: true, date: true },
      })
    : [];
  const pendingDprByKey = new Map<string, string>();
  for (const d of pendingDprs) {
    pendingDprByKey.set(`${d.projectId}|${d.date.toISOString().slice(0, 10)}`, d.id);
  }

  return records.map((r) => {
    const dateKey = r.date.toISOString().slice(0, 10);
    const dprApproved = r.projectId
      ? approvedDprKeys.has(`${r.projectId}|${dateKey}`)
      : false;

    const tier = computeAttendanceTier({
      status: r.status,
      hasGpsCheckIn: !!(r.checkInLat != null && r.checkInLng != null),
      dprApproved,
      geoFenceOk: r.geoFenceOk,
      offSiteReview: r.offSiteReview,
    });

    const pendingDprId = r.projectId
      ? (pendingDprByKey.get(`${r.projectId}|${dateKey}`) ?? null)
      : null;

    return {
      id: r.id,
      employeeId: r.employeeId,
      employeeName: r.employee?.name ?? "Unknown",
      date: r.date,
      status: r.status,
      projectId: r.projectId,
      projectName: r.project?.name ?? null,
      checkIn: r.checkIn,
      checkOut: r.checkOut,
      hoursWorked: r.hoursWorked ? Number(r.hoursWorked) : null,
      checkInLat: r.checkInLat,
      checkInLng: r.checkInLng,
      geoFenceOk: r.geoFenceOk,
      geoFenceDistance: r.geoFenceDistance,
      tier,
      dprApproved,
      pendingDprId,
    };
  });
}

/**
 * Get tier counts for a company+date range — powers dashboard tiles.
 * Returns { RED, YELLOW, GREEN } counts.
 */
export async function getAttendanceTierCounts(opts: {
  companyId: string;
  from: Date;
  to: Date;
  projectId?: string;
}): Promise<{ RED: number; YELLOW: number; GREEN: number }> {
  const records = await getAttendanceWithTiers(opts);
  const counts = { RED: 0, YELLOW: 0, GREEN: 0 };
  for (const r of records) {
    counts[r.tier]++;
  }
  return counts;
}

/** Count working days (Mon–Sat, excluding Sunday) in a date range. */
export function computeWorkingDays(startDate: Date, endDate: Date): number {
  let count = 0;
  const cur = new Date(startDate);
  cur.setUTCHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setUTCHours(0, 0, 0, 0);
  while (cur.getTime() <= end.getTime()) {
    if (cur.getUTCDay() !== 0) count++; // 0 = Sunday
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return Math.max(count, 1);
}

/** Hourly rate implied by a worker's wage structure. */
export function hourlyRateFor(
  employee: { wageType: string; dailyRate: Decimal | number | string; monthlySalary?: Decimal | number | string | null },
  workingDaysInPeriod: number,
): Decimal {
  const daily = new Decimal(employee.dailyRate || 0);
  if (employee.wageType === "DAILY") {
    return daily.div(STANDARD_HOURS_PER_DAY);
  }
  if (employee.wageType === "MONTHLY" && employee.monthlySalary != null) {
    if (workingDaysInPeriod <= 0) return new Decimal(0);
    return new Decimal(employee.monthlySalary)
      .div(workingDaysInPeriod * STANDARD_HOURS_PER_DAY);
  }
  // FIXED → no implied overtime (piece-rate); overtime tracked separately.
  return new Decimal(0);
}

/** Basic pay for the period given the wage type and days worked. */
export function computeBasicAmount(
  employee: { wageType: string; dailyRate: Decimal | number | string; monthlySalary?: Decimal | number | string | null },
  daysWorked: Decimal,
  workingDaysInPeriod: number,
): Decimal {
  const days = daysWorked;
  if (employee.wageType === "DAILY") {
    return new Decimal(employee.dailyRate || 0).times(days);
  }
  if (employee.wageType === "MONTHLY" && employee.monthlySalary != null) {
    // Prorate by attendance: salary × (daysWorked / workingDays).
    if (workingDaysInPeriod <= 0) return new Decimal(employee.monthlySalary);
    return new Decimal(employee.monthlySalary)
      .times(days)
      .div(workingDaysInPeriod);
  }
  // FIXED → agreed amount, paid in full regardless of attendance.
  return employee.monthlySalary != null ? new Decimal(employee.monthlySalary) : new Decimal(0);
}

/**
 * Rate-accurate DAILY basic — Σ attendanceWeight(status) × the rate stamped on
 * each attendance row (falls back to the current employee.dailyRate for rows
 * marked before the snapshot existed). A mid-period raise pays the early days
 * at the old rate instead of retro-applying the new one.
 */
export function computeDailyBasicFromAttendance(
  attendances: { status: string; dailyRate?: Decimal | number | string | null }[],
  fallbackRate: Decimal | number | string,
): Decimal {
  return attendances.reduce(
    (sum, a) => sum.plus(attendanceWeight(a.status) ? new Decimal(a.dailyRate ?? fallbackRate ?? 0).times(attendanceWeight(a.status)) : 0),
    new Decimal(0),
  );
}

/** grossPay = basic + overtime + allowance + bonus. */
export function computeGrossPay(
  basic: Decimal | number | string,
  overtime: Decimal | number | string,
  allowance: Decimal | number | string = 0,
  bonus: Decimal | number | string = 0,
): Decimal {
  return new Decimal(basic).plus(overtime).plus(allowance).plus(bonus);
}

/** totalDeductions = deductions + pf + esi + professionTax + tax. */
export function computeTotalDeductions(
  deductions: Decimal | number | string,
  pf: Decimal | number | string = 0,
  esi: Decimal | number | string = 0,
  professionTax: Decimal | number | string = 0,
  tax: Decimal | number | string = 0,
): Decimal {
  return new Decimal(deductions).plus(pf).plus(esi).plus(professionTax).plus(tax);
}

/** netPay = grossPay − totalDeductions. */
export function computeNetPay(
  basic: Decimal | number | string,
  overtime: Decimal | number | string,
  deductions: Decimal | number | string,
  allowance: Decimal | number | string = 0,
  bonus: Decimal | number | string = 0,
  pf: Decimal | number | string = 0,
  esi: Decimal | number | string = 0,
  professionTax: Decimal | number | string = 0,
  tax: Decimal | number | string = 0,
): Decimal {
  const gross = computeGrossPay(basic, overtime, allowance, bonus);
  const totalDed = computeTotalDeductions(deductions, pf, esi, professionTax, tax);
  return gross.minus(totalDed);
}

// ───────────────────────────────────────────────────────────
//  Crews
// ───────────────────────────────────────────────────────────

export interface CreateCrewInput {
  companyId: string;
  name: string;
  projectId?: string;
  supervisorId?: string;
  memberIds?: string[];
  userId?: string;
}

export async function createCrew(input: CreateCrewInput) {
  return withSerializableTransaction(async (tx) => {
    if (input.supervisorId) {
      const sup = await tx.employee.findFirst({
        where: { id: input.supervisorId, companyId: input.companyId, deletedAt: null },
      });
      if (!sup) throw new HrError("Supervisor not found in this company", 404);
    }
    if (input.projectId) {
      const proj = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
      });
      if (!proj) throw new HrError("Project not found in this company", 404);
    }
    const crew = await tx.crew.create({
      data: {
        companyId: input.companyId,
        name: input.name,
        projectId: input.projectId ?? null,
        supervisorId: input.supervisorId ?? null,
        active: true,
      },
    });
    // Assign members by setting their crewId.
    if (input.memberIds?.length) {
      await tx.employee.updateMany({
        where: { id: { in: input.memberIds }, companyId: input.companyId, deletedAt: null },
        data: { crewId: crew.id },
      });
    }
    await logAction(tx, {
      userId: input.userId,
      action: "CREW_CREATE",
      entityType: "Crew",
      entityId: crew.id,
      after: { name: crew.name, projectId: crew.projectId, supervisorId: crew.supervisorId, members: input.memberIds?.length ?? 0 },
    });
    return crew;
  });
}

export interface UpdateCrewInput {
  crewId: string;
  companyId: string;
  name?: string;
  projectId?: string | null;
  supervisorId?: string | null;
  memberIds?: string[];
  active?: boolean;
  userId?: string;
}

export async function updateCrew(input: UpdateCrewInput) {
  return withSerializableTransaction(async (tx) => {
    const existing = await tx.crew.findUnique({ where: { id: input.crewId } });
    if (!existing || existing.companyId !== input.companyId) {
      throw new HrError("Crew not found", 404);
    }

    // Every connected reference must resolve inside the SAME company —
    // otherwise a forged id attaches a cross-tenant project/supervisor.
    if (input.projectId) {
      const proj = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
      });
      if (!proj) throw new HrError("Project not found in this company", 404);
    }
    if (input.supervisorId) {
      const sup = await tx.employee.findFirst({
        where: { id: input.supervisorId, companyId: input.companyId, deletedAt: null },
      });
      if (!sup) throw new HrError("Supervisor not found in this company", 404);
    }

    const data: Prisma.CrewUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.active !== undefined) data.active = input.active;
    if (input.projectId !== undefined) {
      if (input.projectId === null) data.project = { disconnect: true };
      else data.project = { connect: { id: input.projectId } };
    }
    if (input.supervisorId !== undefined) {
      if (input.supervisorId === null) data.supervisor = { disconnect: true };
      else data.supervisor = { connect: { id: input.supervisorId } };
    }

    const updated = await tx.crew.update({ where: { id: input.crewId }, data });

    // Replace membership if memberIds provided.
    if (input.memberIds !== undefined) {
      await tx.employee.updateMany({
        where: { crewId: input.crewId },
        data: { crewId: null },
      });
      if (input.memberIds.length) {
        await tx.employee.updateMany({
          where: { id: { in: input.memberIds }, companyId: existing.companyId, deletedAt: null },
          data: { crewId: input.crewId },
        });
      }
    }

    await logAction(tx, {
      userId: input.userId,
      action: "CREW_UPDATE",
      entityType: "Crew",
      entityId: input.crewId,
      before: { name: existing.name, projectId: existing.projectId, active: existing.active },
      after: { name: updated.name, projectId: updated.projectId, active: updated.active, members: input.memberIds?.length },
    });
    return updated;
  });
}

export async function deleteCrew(crewId: string, companyId: string, userId?: string) {
  return withSerializableTransaction(async (tx) => {
    const crew = await tx.crew.findUnique({
      where: { id: crewId },
      include: { _count: { select: { members: true } } },
    });
    if (!crew || crew.companyId !== companyId) throw new HrError("Crew not found", 404);
    if (crew._count.members > 0) {
      throw new HrError(
        `Cannot delete crew with ${crew._count.members} member(s). Reassign them first.`,
        409,
      );
    }
    await tx.crew.delete({ where: { id: crewId } });
    await logAction(tx, {
      userId,
      action: "CREW_DELETE",
      entityType: "Crew",
      entityId: crewId,
      before: { name: crew.name },
    });
    return { deleted: true };
  });
}

// ───────────────────────────────────────────────────────────
//  Employees — master CRUD with audit logging
// ───────────────────────────────────────────────────────────

export interface CreateEmployeeInput {
  companyId: string;
  name: string;
  trade?: string;
  phone?: string;
  email?: string;
  dailyRate?: Decimal | number | string;
  wageType?: "DAILY" | "MONTHLY" | "FIXED";
  monthlySalary?: Decimal | number | string | null;
  overtimeMultiplier?: Decimal | number | string | null;
  designation?: string;
  departmentId?: string | null;
  joinDate?: Date;
  crewId?: string;
  activeProjectId?: string;
  active?: boolean;
  reportingLocationId?: string;
  hierarchyLevel?: number;
  userId?: string;
  // Employment terms (dossier) — accepted at creation time
  employmentType?: "PERMANENT" | "CONTRACT" | "CASUAL" | "PROBATION" | "INTERN";
  noticePeriodDays?: number;
  paidLeaveQuota?: number | null;
  contractStartDate?: Date;
  contractEndDate?: Date;
  // Dossier fields — collected during hiring for complete onboarding
  payDay?: number;
  bankAccountHolder?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  bankName?: string;
  bankBranch?: string;
  panNumber?: string;
  aadhaarNumber?: string;
  pfNumber?: string;
  esiNumber?: string;
  uan?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelation?: string;
  permanentAddress?: string;
  currentAddress?: string;
  // Identity / personal (for ID card & compliance)
  dateOfBirth?: Date;
  bloodGroup?: string;
  photoUrl?: string;
  // Reporting line — manager employee id. Hire-time field that previously
  // dropped silently: the POST accepted it in the schema but never passed it.
  reportsToEmployeeId?: string | null;
  // Onboarding checklist flags — schema-accepted at creation.
  documentsSubmitted?: boolean;
  backgroundVerified?: boolean;
}

export async function createEmployee(input: CreateEmployeeInput) {
  return withSerializableTransaction(async (tx) => {
    if (input.crewId) {
      const crew = await tx.crew.findFirst({
        where: { id: input.crewId, companyId: input.companyId },
      });
      if (!crew) throw new HrError("Crew not found in this company", 404);
    }
    if (input.activeProjectId) {
      const proj = await tx.project.findFirst({
        where: { id: input.activeProjectId, companyId: input.companyId, deletedAt: null },
      });
      if (!proj) throw new HrError("Project not found in this company", 404);
    }
    // Same tenant check as updateEmployee — without it a caller could create
    // an employee linked to another company's department / location, or hit
    // a raw Prisma error on a bad id.
    if (input.departmentId) {
      const dept = await tx.department.findFirst({
        where: { id: input.departmentId, companyId: input.companyId, deletedAt: null },
      });
      if (!dept) throw new HrError("Department not found in this company", 404);
    }
    if (input.reportingLocationId) {
      const loc = await tx.stockLocation.findFirst({
        where: { id: input.reportingLocationId, companyId: input.companyId, deletedAt: null },
      });
      if (!loc) throw new HrError("Reporting location not found in this company", 404);
    }
    if (input.reportsToEmployeeId) {
      const mgr = await tx.employee.findFirst({
        where: { id: input.reportsToEmployeeId, companyId: input.companyId, deletedAt: null },
      });
      if (!mgr) throw new HrError("Reporting manager not found in this company", 404);
    }
    // Same RBI format rule as setupAutoDeposit / updateEmployeeDossier —
    // catch bad values at write time instead of when auto-deposit is enabled.
    const bankIfsc = input.bankIfsc?.trim().toUpperCase() || null;
    if (bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc)) {
      throw new HrError("Bank IFSC code is invalid (e.g. HDFC0001234).", 400);
    }
    // Same statutory-ID validation + ghost-worker dedupe as the dossier
    // update path — hiring is the main entry point for duplicate identities.
    const govIds = await validateGovIds(tx, input.companyId, input);
    const employee = await tx.employee.create({
      data: {
        name: input.name,
        trade: input.trade ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        dailyRate: input.dailyRate ?? 0,
        wageType: input.wageType ?? "DAILY",
        monthlySalary: input.monthlySalary ?? null,
        overtimeMultiplier: input.overtimeMultiplier != null ? new Decimal(input.overtimeMultiplier) : null,
        designation: input.designation ?? null,
        departmentId: input.departmentId || null,
        joinDate: input.joinDate ?? null,
        crewId: input.crewId || null,
        activeProjectId: input.activeProjectId || null,
        active: input.active ?? true,
        reportingLocationId: input.reportingLocationId || null,
        hierarchyLevel: input.hierarchyLevel ?? null,
        companyId: input.companyId,
        // Employment terms (dossier)
        employmentType: input.employmentType ?? null,
        noticePeriodDays: input.noticePeriodDays ?? null,
        paidLeaveQuota: input.paidLeaveQuota ?? null,
        contractStartDate: input.contractStartDate ?? null,
        contractEndDate: input.contractEndDate ?? null,
        // Dossier fields — collected during hiring
        payDay: input.payDay ?? null,
        bankAccountHolder: input.bankAccountHolder ?? null,
        bankAccountNumber: input.bankAccountNumber ?? null,
        bankIfsc,
        bankName: input.bankName ?? null,
        bankBranch: input.bankBranch ?? null,
        panNumber: govIds.panNumber ?? null,
        aadhaarNumber: govIds.aadhaarNumber ?? null,
        pfNumber: govIds.pfNumber ?? null,
        esiNumber: govIds.esiNumber ?? null,
        uan: govIds.uan ?? null,
        emergencyContactName: input.emergencyContactName ?? null,
        emergencyContactPhone: input.emergencyContactPhone ?? null,
        emergencyContactRelation: input.emergencyContactRelation ?? null,
        permanentAddress: input.permanentAddress ?? null,
        currentAddress: input.currentAddress ?? null,
        // Identity / personal (for ID card & compliance)
        dateOfBirth: input.dateOfBirth ? saneDob(input.dateOfBirth) : null,
        bloodGroup: input.bloodGroup ?? null,
        photoUrl: input.photoUrl ?? null,
        reportsToEmployeeId: input.reportsToEmployeeId || null,
        documentsSubmitted: input.documentsSubmitted ?? false,
        backgroundVerified: input.backgroundVerified ?? false,
      },
    });
    await logAction(tx, {
      userId: input.userId,
      action: "EMPLOYEE_CREATE",
      entityType: "Employee",
      entityId: employee.id,
      after: { name: employee.name, trade: employee.trade, wageType: employee.wageType, dailyRate: employee.dailyRate.toString() },
    });
    return employee;
  });
}

export interface UpdateEmployeeInput {
  employeeId: string;
  companyId: string;
  name?: string;
  trade?: string | null;
  phone?: string | null;
  email?: string | null;
  dailyRate?: Decimal | number | string | null;
  wageType?: "DAILY" | "MONTHLY" | "FIXED";
  monthlySalary?: Decimal | number | string | null;
  overtimeMultiplier?: Decimal | number | string | null;
  designation?: string | null;
  departmentId?: string | null;
  joinDate?: Date | null;
  crewId?: string | null;
  activeProjectId?: string | null;
  active?: boolean;
  reportingLocationId?: string | null;
  hierarchyLevel?: number | null;
  reportsToEmployeeId?: string | null;
  userId?: string;
  // Identity / personal (for ID card & compliance)
  dateOfBirth?: Date | null;
  bloodGroup?: string | null;
  paidLeaveQuota?: number | null;
}

export async function updateEmployee(input: UpdateEmployeeInput) {
  return withSerializableTransaction(async (tx) => {
    const existing = await tx.employee.findFirst({
      where: { id: input.employeeId, companyId: input.companyId, deletedAt: null },
    });
    if (!existing) throw new HrError("Employee not found in this company", 404);

    if (input.crewId) {
      const crew = await tx.crew.findFirst({
        where: { id: input.crewId, companyId: input.companyId },
      });
      if (!crew) throw new HrError("Crew not found in this company", 404);
    }
    if (input.activeProjectId) {
      const proj = await tx.project.findFirst({
        where: { id: input.activeProjectId, companyId: input.companyId, deletedAt: null },
      });
      if (!proj) throw new HrError("Project not found in this company", 404);
    }
    // Same tenant check for the remaining relation fields — without it a
    // caller could connect the employee to another company's department /
    // location / manager, or hit a Prisma P2025 500 on a bad id.
    if (input.departmentId) {
      const dept = await tx.department.findFirst({
        where: { id: input.departmentId, companyId: input.companyId, deletedAt: null },
      });
      if (!dept) throw new HrError("Department not found in this company", 404);
    }
    if (input.reportingLocationId) {
      const loc = await tx.stockLocation.findFirst({
        where: { id: input.reportingLocationId, companyId: input.companyId, deletedAt: null },
      });
      if (!loc) throw new HrError("Reporting location not found in this company", 404);
    }
    if (input.reportsToEmployeeId) {
      if (input.reportsToEmployeeId === input.employeeId) {
        throw new HrError("An employee cannot report to themselves", 400);
      }
      const mgr = await tx.employee.findFirst({
        where: { id: input.reportsToEmployeeId, companyId: input.companyId, deletedAt: null },
      });
      if (!mgr) throw new HrError("Reporting manager not found in this company", 404);
      // Cycle check BEFORE the write — walk up from the new manager; if the
      // chain ever reaches this employee, the assignment would create a loop
      // (A→B while B→A). Doing this after the update would detect the loop
      // but leave the bad reportsTo committed to the DB.
      let current: string | null = mgr.reportsToEmployeeId;
      const visited = new Set<string>([input.employeeId, input.reportsToEmployeeId]);
      while (current) {
        if (visited.has(current)) {
          throw new HrError("That reporting line would create a cycle", 400);
        }
        visited.add(current);
        const up = await tx.employee.findUnique({
          where: { id: current },
          select: { reportsToEmployeeId: true },
        });
        current = up?.reportsToEmployeeId ?? null;
      }
    }

    const data: Prisma.EmployeeUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.trade !== undefined) data.trade = input.trade ?? null;
    if (input.phone !== undefined) data.phone = input.phone ?? null;
    if (input.email !== undefined) data.email = input.email ?? null;
    if (input.dailyRate !== undefined) data.dailyRate = input.dailyRate ?? 0;
    if (input.wageType !== undefined) data.wageType = input.wageType;
    if (input.monthlySalary !== undefined) data.monthlySalary = input.monthlySalary ?? null;
    if (input.overtimeMultiplier !== undefined) data.overtimeMultiplier = input.overtimeMultiplier != null ? new Decimal(input.overtimeMultiplier) : null;
    if (input.designation !== undefined) data.designation = input.designation ?? null;
    if (input.departmentId !== undefined) data.department = input.departmentId ? { connect: { id: input.departmentId } } : { disconnect: true };
    if (input.joinDate !== undefined) data.joinDate = input.joinDate;
    if (input.crewId !== undefined) data.crew = input.crewId ? { connect: { id: input.crewId } } : { disconnect: true };
    if (input.activeProjectId !== undefined) data.activeProject = input.activeProjectId ? { connect: { id: input.activeProjectId } } : { disconnect: true };
    if (input.reportingLocationId !== undefined) data.reportingLocation = input.reportingLocationId ? { connect: { id: input.reportingLocationId } } : { disconnect: true };
    if (input.hierarchyLevel !== undefined) data.hierarchyLevel = input.hierarchyLevel;
    if (input.reportsToEmployeeId !== undefined) data.reportsTo = input.reportsToEmployeeId ? { connect: { id: input.reportsToEmployeeId } } : { disconnect: true };
    if (input.active !== undefined) data.active = input.active;
    // Auto-deposit requires an active employee — clear the flag on
    // deactivation so an inactive employee can't keep receiving salary
    // credit. Bank details are preserved; re-activation + one setup call
    // restores it. Termination clears it too (see terminateEmployee).
    if (input.active === false) data.autoDepositEnabled = false;
    if (input.dateOfBirth !== undefined) data.dateOfBirth = input.dateOfBirth ? saneDob(input.dateOfBirth) : null;
    if (input.paidLeaveQuota !== undefined) data.paidLeaveQuota = input.paidLeaveQuota ?? null;
    if (input.bloodGroup !== undefined) data.bloodGroup = input.bloodGroup;

    const updated = await tx.employee.update({ where: { id: input.employeeId }, data });

    // ── reportsTo sync (employee → membership) — reportsToEmployeeId is
    //    the org chart; reportsToUserCompanyId is the approval/delegation
    //    chain. Mirror the org-chart line onto the member's membership so
    //    the two can't drift. Only writes when both sides have accounts in
    //    this company; cycle-checked on the membership side. ──
    if (
      input.reportsToEmployeeId !== undefined &&
      (input.reportsToEmployeeId ?? null) !== (existing.reportsToEmployeeId ?? null) &&
      existing.userId
    ) {
      const mgrEmployee = input.reportsToEmployeeId
        ? await tx.employee.findUnique({ where: { id: input.reportsToEmployeeId }, select: { userId: true } })
        : null;
      const empMembership = await tx.userCompany.findUnique({
        where: { userId_companyId: { userId: existing.userId, companyId: input.companyId } },
        select: { id: true },
      });
      const mgrMembership = mgrEmployee?.userId
        ? await tx.userCompany.findUnique({
            where: { userId_companyId: { userId: mgrEmployee.userId, companyId: input.companyId } },
            select: { id: true, reportsToUserCompanyId: true },
          })
        : null;
      if (empMembership) {
        const target = mgrMembership?.id ?? null;
        let cyclic = target !== null && target === empMembership.id;
        if (target && !cyclic) {
          let cur: string | null = mgrMembership!.reportsToUserCompanyId;
          const visited = new Set<string>([empMembership.id, target]);
          while (cur) {
            if (visited.has(cur)) {
              cyclic = true;
              break;
            }
            visited.add(cur);
            const up = await tx.userCompany.findUnique({
              where: { id: cur },
              select: { reportsToUserCompanyId: true },
            });
            cur = up?.reportsToUserCompanyId ?? null;
          }
        }
        if (!cyclic) {
          await tx.userCompany.update({
            where: { id: empMembership.id },
            data: { reportsToUserCompanyId: target },
          });
        }
      }
    }

    // ── Bidirectional sync: if the Employee has a linked User, mirror
    //    name/phone/email/designation/joinDate/department changes to the User
    //    record so they stay in sync (editing from either side updates both).
    //    Department is synced from Employee.departmentId → User.department (name).
    if (existing.userId && (data.name || data.phone !== undefined || data.email !== undefined || data.designation !== undefined || data.joinDate !== undefined || data.department !== undefined)) {
      const userData: Prisma.UserUpdateInput = {};
      if (data.name) userData.name = data.name;
      if (input.phone !== undefined) {
        userData.phone = input.phone ?? null;
        // Update normalized phone for OTP login lookup — but never into a
        // collision: two active users sharing a phoneNormalized turns OTP
        // sign-in into a pick-an-account screen (the Change-Phone flow
        // already enforces this; the mirror must too). A non-OTP-capable
        // number (landline, partial) clears the identity rather than leaving
        // a stale one pointing at the previous number.
        if (input.phone) {
          const digits = input.phone.replace(/\D/g, "");
          if (digits.length >= 10) {
            const holder = await tx.user.findFirst({
              where: { phoneNormalized: digits, active: true, id: { not: existing.userId } },
              select: { name: true },
            });
            if (holder) {
              throw new HrError(`Phone ${input.phone} is already the login number for ${holder.name}`, 409);
            }
            const poolHolder = await tx.companyPhone.findFirst({
              where: {
                phoneNormalized: digits,
                deletedAt: null,
                assignedToUserId: { not: null },
                assignedTo: { id: { not: existing.userId } },
              },
              select: { assignedTo: { select: { name: true } } },
            });
            if (poolHolder) {
              throw new HrError(
                `Phone ${input.phone} is a company number assigned to ${poolHolder.assignedTo?.name ?? "another user"}`,
                409,
              );
            }
            userData.phoneNormalized = digits;
          } else {
            // Non-OTP-capable number (landline/short) — clear the login
            // identity rather than leaving the old normalized number live.
            userData.phoneNormalized = null;
          }
        } else {
          userData.phoneNormalized = null;
        }
      }
      if (input.email !== undefined && input.email !== null) userData.email = input.email;
      if (input.designation !== undefined) userData.designation = input.designation ?? null;
      if (data.joinDate !== undefined) userData.joiningDate = data.joinDate;
      // Sync department name from the linked Department record
      if (input.departmentId !== undefined) {
        if (input.departmentId) {
          const dept = await tx.department.findUnique({ where: { id: input.departmentId }, select: { name: true } });
          userData.department = dept?.name ?? null;
        } else {
          userData.department = null;
        }
      }
      if (Object.keys(userData).length > 0) {
        await tx.user.update({ where: { id: existing.userId }, data: userData });
      }
    }

    await logAction(tx, {
      userId: input.userId,
      action: "EMPLOYEE_UPDATE",
      entityType: "Employee",
      entityId: input.employeeId,
      before: { name: existing.name, trade: existing.trade, wageType: existing.wageType, active: existing.active },
      after: { name: updated.name, trade: updated.trade, wageType: updated.wageType, active: updated.active },
    });
    return updated;
  });
}

// ───────────────────────────────────────────────────────────
//  Attendance
// ───────────────────────────────────────────────────────────

export interface LogAttendanceInput {
  companyId: string;
  employeeId: string;
  date: Date; // working day
  projectId?: string;
  checkIn?: Date;
  checkOut?: Date;
  hoursWorked?: Decimal | number | string;
  /** PAID_LEAVE excluded — paid leave is minted only by approveLeaveRequest
   *  (balance + approval + audit trail), never by a direct attendance mark. */
  status: "PRESENT" | "ABSENT" | "HALF_DAY" | "OVERTIME" | "LEAVE" | "LATE" | "NON_PAID_LEAVE";
  notes?: string;
  recordedById?: string;
  // GPS coordinates from mobile check-in/check-out
  checkInLat?: number;
  checkInLng?: number;
  checkOutLat?: number;
  checkOutLng?: number;
  checkInLocation?: string;
  checkOutLocation?: string;
  // Geofence enforcement (computed by caller from project site boundary)
  geoFenceOk?: boolean;
  geoFenceDistance?: number;
  /** Off-site review flag — set PENDING when check-in lands outside the
   *  geofence; HR approves (stays PRESENT) or rejects (→ ABSENT). */
  offSiteReview?: string | null;
  userId?: string;
}

export async function recordAttendance(input: LogAttendanceInput) {
  return withSerializableTransaction(async (tx) => {
    const employee = await tx.employee.findFirst({
      where: { id: input.employeeId, companyId: input.companyId, deletedAt: null },
    });
    if (!employee) throw new HrError("Employee not found in this company", 404);
    if (!employee.active) throw new HrError("Employee is inactive", 400);

    if (input.projectId) {
      const proj = await tx.project.findFirst({
        where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
      });
      if (!proj) throw new HrError("Project not found in this company", 404);
    }

    const dateOnly = dateOnlyUTC(input.date);

    // Nobody worked before their join date — a pre-join mark would pay
    // phantom days on a DAILY wage or credit days on a MONTHLY one.
    if (employee.joinDate && dateOnly < dateOnlyUTC(employee.joinDate)) {
      throw new HrError(
        `Cannot mark attendance before the join date (${dateOnlyUTC(employee.joinDate).toISOString().slice(0, 10)})`,
        400,
      );
    }

    // PAID_LEAVE may only be minted by an approved LeaveRequest (balance +
    // approval + audit). A direct mark would credit a paid day for free.
    // Runtime-checked: raw JS callers can still smuggle the string in.
    if ((input.status as string) === "PAID_LEAVE") {
      throw new HrError("Paid leave is recorded through an approved leave request", 400);
    }

    // Payment-bearing statuses can't be pre-marked for future days —
    // "present next Tuesday" pays a day nobody has worked. Absence/leave
    // pre-marks are allowed (rota planning).
    const todayOnly = todayISTUTC();
    const markStatus = input.status;
    if (dateOnly > todayOnly && (markStatus === "PRESENT" || markStatus === "LATE" || markStatus === "HALF_DAY" || markStatus === "OVERTIME")) {
      throw new HrError("Cannot mark present-type attendance for a future date", 400);
    }

    // Paid/processed payroll periods are locked — writing attendance into
    // them would diverge the record from the payslip already issued.
    await assertAttendancePeriodOpen(input.companyId, dateOnly, tx);

    // ── Auto-compute hoursWorked from check-in/check-out if not provided ──
    let hoursWorked = input.hoursWorked;
    let status = input.status;
    if (input.checkIn && input.checkOut) {
      const diffMs = input.checkOut.getTime() - input.checkIn.getTime();
      // A check-out before check-in is a data-entry bug — silently storing a
      // zero-hour day pays nothing and never alerts anyone. Refuse it.
      if (diffMs <= 0) {
        throw new HrError("Check-out cannot be at or before check-in", 400);
      }
      if (hoursWorked == null) {
        hoursWorked = new Decimal(diffMs).div(1000 * 60 * 60); // ms → hours
      }
    }
    // ── Auto-classify status from hours using the 85% rule ──
    // Only override if the caller passed a generic PRESENT but we have
    // enough data to be more precise. Don't override explicit ABSENT/LEAVE/etc.
    if (hoursWorked != null && (status === "PRESENT" || status === "LATE" || status === "HALF_DAY" || status === "OVERTIME")) {
      const autoStatus = computeStatusFromHours(hoursWorked);
      // Only upgrade from PRESENT to a more specific status (LATE/HALF_DAY/OVERTIME)
      // Don't downgrade an explicit OVERTIME to PRESENT, etc.
      if (autoStatus === "LATE" || autoStatus === "HALF_DAY" || autoStatus === "OVERTIME") {
        status = autoStatus;
      }
    }

    // Upsert on [employeeId, date]
    const existing = await tx.workerAttendance.findUnique({
      where: { employeeId_date: { employeeId: input.employeeId, date: dateOnly } },
    });

    const data = {
      companyId: input.companyId,
      projectId: input.projectId ?? null,
      checkIn: input.checkIn ?? null,
      checkOut: input.checkOut ?? null,
      hoursWorked: hoursWorked != null ? new Decimal(hoursWorked) : null,
      // Snapshot the worker's daily rate at record-time — a mid-period raise
      // must not retro-apply to days already worked at the old rate.
      dailyRate: employee.dailyRate ?? null,
      status,
      notes: input.notes ?? null,
      recordedById: input.recordedById ?? null,
      checkInLat: input.checkInLat ?? null,
      checkInLng: input.checkInLng ?? null,
      checkOutLat: input.checkOutLat ?? null,
      checkOutLng: input.checkOutLng ?? null,
      checkInLocation: input.checkInLocation ?? null,
      checkOutLocation: input.checkOutLocation ?? null,
      geoFenceOk: input.geoFenceOk ?? null,
      geoFenceDistance: input.geoFenceDistance ?? null,
      offSiteReview: input.offSiteReview ?? null,
    };

    let record;
    if (existing) {
      // PAID_LEAVE rows are owned by the leave flow — overwriting one here
      // would detach the paid day from its LeaveRequest (balance stays
      // consumed while the record changes). Cancel the leave to remove it.
      if (existing.status === "PAID_LEAVE") {
        throw new HrError("Paid-leave days are managed through the leave request — cancel the approved leave instead", 409);
      }
      // Review-state preservation: a re-recorded check-in keeps an existing
      // APPROVED/REJECTED decision. A PENDING flag clears only when the new
      // check-in lands inside the fence (the off-site question resolved
      // itself) or the caller explicitly sets a new review state.
      const offSiteReview =
        input.offSiteReview !== undefined
          ? input.offSiteReview
          : existing.offSiteReview === "PENDING" && input.geoFenceOk === true
            ? null
            : existing.offSiteReview;
      record = await tx.workerAttendance.update({
        where: { id: existing.id },
        data: { ...data, offSiteReview },
      });
    } else {
      record = await tx.workerAttendance.create({
        data: { employeeId: input.employeeId, date: dateOnly, ...data },
      });
    }

    await logAction(tx, {
      userId: input.userId,
      action: "ATTENDANCE_LOG",
      entityType: "WorkerAttendance",
      entityId: record.id,
      after: { employeeId: input.employeeId, date: dateOnly.toISOString().slice(0, 10), status: input.status, hoursWorked: data.hoursWorked?.toString() ?? null },
    });
    return record;
  });
}

export interface BulkAttendanceRecord {
  employeeId: string;
  /** PAID_LEAVE excluded — see LogAttendanceInput.status. */
  status: "PRESENT" | "ABSENT" | "HALF_DAY" | "OVERTIME" | "LEAVE" | "LATE" | "NON_PAID_LEAVE";
  hoursWorked?: number;
  checkIn?: string;
  checkOut?: string;
  notes?: string;
  checkInLat?: number;
  checkInLng?: number;
  checkOutLat?: number;
  checkOutLng?: number;
  checkInLocation?: string;
  checkOutLocation?: string;
}

export interface BulkAttendanceInput {
  companyId: string;
  date: Date;
  projectId?: string;
  records: BulkAttendanceRecord[];
  recordedById?: string;
  userId?: string;
}

/** Log attendance for many workers on one day in a single transaction. */
export async function bulkRecordAttendance(input: BulkAttendanceInput) {
  const dateOnly = dateOnlyUTC(input.date);
  return withSerializableTransaction(async (tx) => {
    const results: { employeeId: string; status: string }[] = [];

    // Paid/processed payroll periods are locked — bulk-marking into them
    // would diverge the record from issued payslips.
    await assertAttendancePeriodOpen(input.companyId, dateOnly, tx);

    // Payment-bearing statuses can't be pre-marked for future days —
    // "present next Tuesday" pays a day nobody has worked. And PAID_LEAVE
    // may only be minted by an approved LeaveRequest (balance + approval).
    const todayOnly = todayISTUTC();
    if (dateOnly > todayOnly) {
      const paidMarks = input.records.filter((r) =>
        r.status === "PRESENT" || r.status === "LATE" || r.status === "HALF_DAY" || r.status === "OVERTIME",
      );
      if (paidMarks.length > 0) {
        throw new HrError("Cannot mark present-type attendance for a future date", 400);
      }
    }
    if (input.records.some((r) => (r.status as string) === "PAID_LEAVE")) {
      throw new HrError("Paid leave is recorded through an approved leave request", 400);
    }

    // Batch-fetch all needed employees and existing attendance rows once,
    // instead of per-record queries inside the loop.
    const employeeIds = input.records.map((r) => r.employeeId);
    const employees = employeeIds.length > 0
      ? await tx.employee.findMany({
          where: { id: { in: employeeIds }, companyId: input.companyId, deletedAt: null, active: true },
          select: { id: true, joinDate: true, active: true, dailyRate: true },
        })
      : [];
    const validEmployeeIds = new Set(employees.map((e) => e.id));

    const existingAttendances = employeeIds.length > 0
      ? await tx.workerAttendance.findMany({
          where: { employeeId: { in: employeeIds }, date: dateOnly },
          select: { id: true, employeeId: true, status: true },
        })
      : [];
    const existingByEmployeeId = new Map(existingAttendances.map((a) => [a.employeeId, a]));

    const toCreate: Prisma.WorkerAttendanceCreateManyInput[] = [];
    const toUpdate: { where: { id: string }; data: Prisma.WorkerAttendanceUpdateInput }[] = [];

    for (const r of input.records) {
      if (!validEmployeeIds.has(r.employeeId)) continue; // skip unknown workers in bulk mode
      // Nobody worked before their join date — skip phantom pre-join marks
      // the same way unknown workers are skipped.
      const emp = employees.find((e) => e.id === r.employeeId);
      if (emp?.joinDate && dateOnly < dateOnlyUTC(emp.joinDate)) continue;

      // ── Auto-compute hoursWorked from check-in/check-out if not provided ──
      let hoursWorked: Decimal | number | undefined = r.hoursWorked;
      let status = r.status;
      if (r.checkIn && r.checkOut && hoursWorked == null) {
        const checkInDate = combineTimeWithDate(dateOnly, r.checkIn);
        const checkOutDate = combineTimeWithDate(dateOnly, r.checkOut);
        const diffMs = checkOutDate.getTime() - checkInDate.getTime();
        // Handle overnight shifts: if check-out is before check-in, assume it's the next day
        const adjustedDiffMs = diffMs <= 0 ? diffMs + 24 * 60 * 60 * 1000 : diffMs;
        if (adjustedDiffMs > 0) {
          hoursWorked = new Decimal(adjustedDiffMs).div(1000 * 60 * 60); // ms → hours
        }
      }
      // If hoursWorked is still null and status is not explicitly set, default to PRESENT
      if (hoursWorked == null && !status) {
        status = "PRESENT";
      }
      // ── Auto-classify status from hours using the 85% rule ──
      // Only override if the caller passed a generic PRESENT but we have
      // enough data to be more precise. Don't override explicit ABSENT/LEAVE/etc.
      if (hoursWorked != null && (status === "PRESENT" || status === "LATE" || status === "HALF_DAY" || status === "OVERTIME")) {
        const autoStatus = computeStatusFromHours(hoursWorked);
        // Only upgrade from PRESENT to a more specific status (LATE/HALF_DAY/OVERTIME)
        // Don't downgrade an explicit OVERTIME to PRESENT, etc.
        if (autoStatus === "LATE" || autoStatus === "HALF_DAY" || autoStatus === "OVERTIME") {
          status = autoStatus;
        }
      }

      const data = {
        companyId: input.companyId,
        projectId: input.projectId ?? null,
        // Snapshot the day's rate so a later wage change doesn't retro-apply —
        // payroll prices this day at the rate the worker actually worked.
        dailyRate: emp?.dailyRate ?? null,
        checkIn: r.checkIn ? combineTimeWithDate(dateOnly, r.checkIn) : null,
        checkOut: r.checkOut ? combineTimeWithDate(dateOnly, r.checkOut) : null,
        hoursWorked: hoursWorked != null ? new Decimal(hoursWorked) : null,
        status,
        recordedById: input.recordedById ?? null,
        checkInLat: r.checkInLat ?? null,
        checkInLng: r.checkInLng ?? null,
        checkOutLat: r.checkOutLat ?? null,
        checkOutLng: r.checkOutLng ?? null,
        checkInLocation: r.checkInLocation ?? null,
        checkOutLocation: r.checkOutLocation ?? null,
      };

      const existing = existingByEmployeeId.get(r.employeeId);
      // PAID_LEAVE rows are owned by the leave flow — re-marking the day
      // would detach the paid day from its LeaveRequest. Skip it loudly in
      // the results (same convention as out-of-scope/unknown skips).
      if (existing?.status === "PAID_LEAVE") {
        results.push({ employeeId: r.employeeId, status: "SKIPPED_PAID_LEAVE" });
        continue;
      }
      if (existing) {
        // Issue 8: Don't overwrite existing notes with null when the bulk
        // re-save doesn't include notes. Only set notes if the incoming
        // record actually has them; otherwise preserve the existing value.
        const updateData: Prisma.WorkerAttendanceUpdateInput = { ...data };
        if (r.notes != null) {
          updateData.notes = r.notes;
        }
        toUpdate.push({ where: { id: existing.id }, data: updateData });
      } else {
        // For new records, set notes from the incoming record (or null).
        toCreate.push({ employeeId: r.employeeId, date: dateOnly, ...data, notes: r.notes ?? null });
      }
      results.push({ employeeId: r.employeeId, status });
    }

    if (toCreate.length > 0) {
      await tx.workerAttendance.createMany({ data: toCreate });
    }
    await Promise.all(
      toUpdate.map((u) => tx.workerAttendance.update(u)),
    );

    await logAction(tx, {
      userId: input.userId,
      action: "ATTENDANCE_BULK_LOG",
      entityType: "WorkerAttendance",
      entityId: `${input.companyId}:${dateOnly.toISOString().slice(0, 10)}`,
      after: { date: dateOnly.toISOString().slice(0, 10), projectId: input.projectId ?? null, count: results.length },
    });
    return { count: results.length, date: dateOnly };
  });
}

// ───────────────────────────────────────────────────────────
//  Payroll
// ───────────────────────────────────────────────────────────

// ───────────────────────────────────────────────────────────
//  Payroll line components — itemized salary-structure breakdown
// ───────────────────────────────────────────────────────────

/** Display labels for salary component types — snapshot onto
 *  PayrollLineComponent.label so payslips survive structure edits. */
export const SALARY_COMPONENT_LABELS: Record<string, string> = {
  BASIC: "Basic Salary",
  HRA: "House Rent Allowance (HRA)",
  DA: "Dearness Allowance (DA)",
  TA: "Travelling Allowance (TA)",
  SPECIAL_ALLOWANCE: "Special Allowance",
  FOOD_ALLOWANCE: "Food Allowance",
  MEDICAL_ALLOWANCE: "Medical Allowance",
  UNIFORM_ALLOWANCE: "Uniform Allowance",
  WASHING_ALLOWANCE: "Washing Allowance",
  LTA: "Leave Travel Allowance (LTA)",
  PERFORMANCE_BONUS: "Performance Bonus",
  JOINING_BONUS: "Joining Bonus",
  RETENTION_BONUS: "Retention Bonus",
  EMPLOYER_PF: "Employer PF Contribution",
  EMPLOYEE_PF: "Employee PF Contribution",
  EMPLOYER_ESI: "Employer ESI Contribution",
  EMPLOYEE_ESI: "Employee ESI Contribution",
  GRATUITY: "Gratuity",
  PROFESSION_TAX: "Profession Tax",
  TDS: "Income Tax (TDS)",
  OTHER: "Other",
};

export type PayrollComponentBucketName = PayrollComponentBucket;

/** Which PayrollLine bucket a salary component type feeds. */
export function bucketForComponent(
  type: string,
  isDeduction: boolean,
): PayrollComponentBucketName {
  switch (type) {
    case "EMPLOYEE_PF": return "PF";
    case "EMPLOYER_PF": return "EMPLOYER_PF";
    case "EMPLOYEE_ESI": return "ESI";
    case "PROFESSION_TAX": return "PROFESSION_TAX";
    case "TDS": return "TAX";
    // Employer-side statutory costs — itemized on the payslip but not
    // deducted from the employee's net pay.
    case "EMPLOYER_ESI":
    case "GRATUITY": return "EMPLOYER_ONLY";
    case "PERFORMANCE_BONUS":
    case "JOINING_BONUS":
    case "RETENTION_BONUS": return "BONUS";
    default: return isDeduction ? "DEDUCTIONS" : "ALLOWANCE";
  }
}

type SalaryComponentRow = {
  type: SalaryComponentType;
  amount: Decimal | number | string;
  frequency: string;
  isDeduction: boolean;
  isPercentage: boolean;
  percentageOfBasic: Decimal | number | string | null;
  calculationType: SalaryComponentCalcType;
  unitType: SalaryUnitType | null;
  unitLabel: string | null;
  wageCap: Decimal | number | string | null;
  wageCeiling: Decimal | number | string | null;
  notes: string | null;
};

export type LineComponentRow = {
  type: SalaryComponentType;
  label: string;
  calculationType: SalaryComponentCalcType;
  unitType: SalaryUnitType | null;
  unitLabel: string | null;
  rate: Decimal;
  quantity: Decimal | null;
  amount: Decimal;
  bucket: PayrollComponentBucketName;
  isDeduction: boolean;
  notes: string | null;
  /** Links the row to an EmployeeAdvance for recovery crediting on pay. */
  advanceId?: string | null;
};

function componentCalcType(c: {
  calculationType: SalaryComponentCalcType;
  isPercentage: boolean;
}): SalaryComponentCalcType {
  if (c.calculationType === "UNIT_RATE") return "UNIT_RATE";
  // calculationType is the source of truth; isPercentage is the legacy flag —
  // honor either so rows written before the backfill still compute correctly.
  if (c.calculationType === "PERCENTAGE_OF_BASIC" || c.isPercentage) {
    return "PERCENTAGE_OF_BASIC";
  }
  return "FIXED";
}

/**
 * Turn an employee's active salary components into itemized payroll-line
 * component rows for one period.
 *   FIXED               → amount = rate
 *   PERCENTAGE_OF_BASIC → amount = rate% × basicAmount
 *   UNIT_RATE           → amount = rate × qty; qty auto-fills from
 *                         daysWorked for DAY units, starts at 0 for others
 *                         (HR enters actual km/trips on the draft line)
 *
 * BASIC is skipped — it's already represented by the line's basicAmount
 * (wage formula), so including it would double-pay.
 * Only MONTHLY components auto-apply — quarterly/yearly/one-time items have
 * no due-date tracking, so HR adds them to the relevant period manually.
 */
export function buildLineComponents(
  components: SalaryComponentRow[],
  ctx: { basicAmount: Decimal; daysWorked: Decimal; wageType?: string; workingDays?: number },
): LineComponentRow[] {
  const rows: LineComponentRow[] = [];
  // A daily-wage worker earns rate × days — a flat monthly allowance paid at
  // full value after one worked day is a clear overpay. Prorate FIXED monthly
  // components by days worked, exactly like a monthly salary prorates.
  const prorateFixed = ctx.wageType === "DAILY" && (ctx.workingDays ?? 0) > 0;
  for (const c of components) {
    if (c.type === "BASIC") continue;
    if (c.frequency !== "MONTHLY") continue;
    const calc = componentCalcType(c);
    const rate = calc === "PERCENTAGE_OF_BASIC"
      ? new Decimal(c.percentageOfBasic ?? 0)
      : new Decimal(c.amount);
    // Statutory eligibility ceiling — e.g. ESI applies only while the wage
    // is ≤ ₹21,000/mo; an employee over the ceiling gets zero contribution.
    if (c.wageCeiling != null && ctx.basicAmount.gt(c.wageCeiling)) continue;
    let quantity: Decimal | null = null;
    let amount: Decimal;
    let lineNotes = c.notes;
    if (calc === "PERCENTAGE_OF_BASIC") {
      // Statutory base cap — e.g. EPF is 12% of min(basic, ₹15,000), not of
      // the full basic. Without this, a ₹40k basic over-deducts ₹3,000/mo.
      const capped = c.wageCap != null && ctx.basicAmount.gt(c.wageCap);
      const wageBase = c.wageCap != null ? Decimal.min(ctx.basicAmount, new Decimal(c.wageCap)) : ctx.basicAmount;
      amount = wageBase.times(rate).div(100).toDecimalPlaces(2);
      if (capped) lineNotes = `${lineNotes ? lineNotes + " — " : ""}statutory: ${rate}% of ₹${c.wageCap} ceiling`;
    } else if (calc === "UNIT_RATE") {
      quantity = c.unitType === "DAY" ? ctx.daysWorked : new Decimal(0);
      amount = rate.times(quantity).toDecimalPlaces(2);
    } else {
      amount = prorateFixed
        ? Decimal.min(rate, rate.times(ctx.daysWorked).div(ctx.workingDays!).toDecimalPlaces(2))
        : rate;
    }
    rows.push({
      type: c.type,
      label: SALARY_COMPONENT_LABELS[c.type] ?? c.type,
      calculationType: calc,
      unitType: calc === "UNIT_RATE" ? c.unitType : null,
      unitLabel: c.unitLabel,
      rate,
      quantity,
      amount,
      bucket: bucketForComponent(c.type, c.isDeduction),
      isDeduction: c.isDeduction,
      notes: lineNotes,
    });
  }
  return rows;
}

/** Sum component rows into the PayrollLine bucket fields. */
function sumComponentBuckets(rows: { amount: Decimal; bucket: PayrollComponentBucketName }[]) {
  const sums = {
    allowance: new Decimal(0),
    bonus: new Decimal(0),
    pf: new Decimal(0),
    employerPf: new Decimal(0),
    esi: new Decimal(0),
    professionTax: new Decimal(0),
    tax: new Decimal(0),
    deductions: new Decimal(0),
  };
  for (const r of rows) {
    switch (r.bucket) {
      case "ALLOWANCE": sums.allowance = sums.allowance.plus(r.amount); break;
      case "BONUS": sums.bonus = sums.bonus.plus(r.amount); break;
      case "PF": sums.pf = sums.pf.plus(r.amount); break;
      case "EMPLOYER_PF": sums.employerPf = sums.employerPf.plus(r.amount); break;
      case "ESI": sums.esi = sums.esi.plus(r.amount); break;
      case "PROFESSION_TAX": sums.professionTax = sums.professionTax.plus(r.amount); break;
      case "TAX": sums.tax = sums.tax.plus(r.amount); break;
      case "DEDUCTIONS": sums.deductions = sums.deductions.plus(r.amount); break;
      // EMPLOYER_ONLY — no line field; informational on the payslip only
    }
  }
  return sums;
}

export interface GeneratePayrollInput {
  companyId: string;
  month: number; // 1-12
  year: number;
  userId?: string;
}

/**
 * Generate (or regenerate, if still DRAFT) a payroll period and its lines
 * from attendance records in the period. Lines are computed:
 *   daysWorked  = Σ attendance weights
 *   basicAmount = wage-type formula (see computeBasicAmount)
 *   overtime    = overtimeHours × hourlyRate × 1.5
 *   deductions  = 0 (editable via adjustPayrollLine before processing)
 *   netPay      = basic + overtime − deductions
 */
export async function generatePayroll(input: GeneratePayrollInput) {
  if (input.month < 1 || input.month > 12) throw new HrError("Month must be 1-12", 400);
  // Horizon guard — payroll for year 2079 pays nobody's attendance; a
  // far-future period is a typo or a test gone wrong. One year ahead is the
  // furthest a real company ever prepares payroll.
  const yearNow = new Date().getFullYear();
  if (input.year < 2000 || input.year > yearNow + 1) {
    throw new HrError(`Payroll year must be between 2000 and ${yearNow + 1}`, 400);
  }

  const { startDate, endDate } = monthRange(input.year, input.month);
  const workingDays = computeWorkingDays(startDate, endDate);

  const result = await withSerializableTransaction(async (tx) => {
    // Find or create the period.
    let period = await tx.payrollPeriod.findUnique({
      where: { companyId_year_month: { companyId: input.companyId, year: input.year, month: input.month } },
    });

    if (period && period.status !== "DRAFT") {
      throw new HrError(
        `Payroll for ${input.year}-${String(input.month).padStart(2, "0")} is already ${period.status}`,
        409,
      );
    }

    if (!period) {
      period = await tx.payrollPeriod.create({
        data: {
          companyId: input.companyId,
          month: input.month,
          year: input.year,
          startDate,
          endDate,
          status: "DRAFT",
        },
      });
    } else {
      period = await tx.payrollPeriod.update({
        where: { id: period.id },
        data: { startDate, endDate },
      });
    }

    // Regenerate lines: delete existing draft lines, recompute from attendance.
    await tx.payrollLine.deleteMany({ where: { payrollPeriodId: period.id } });

    const employees = await tx.employee.findMany({
      where: {
        companyId: input.companyId,
        OR: [
          { deletedAt: null, active: true },
          // Terminated/deactivated workers who logged attendance in this
          // period are still owed those days — dropping them here would
          // silently zero out their final settlement.
          { active: false, attendances: { some: { date: { gte: startDate, lte: endDate } } } },
        ],
      },
    });

    // Batch fetch all attendances for all employees in one query (avoids N+1)
    const allAttendances = await tx.workerAttendance.findMany({
      where: {
        employeeId: { in: employees.map((e) => e.id) },
        date: { gte: startDate, lte: endDate },
      },
    });
    const attendancesByEmployee = new Map<string, typeof allAttendances>();
    for (const att of allAttendances) {
      const arr = attendancesByEmployee.get(att.employeeId) ?? [];
      arr.push(att);
      attendancesByEmployee.set(att.employeeId, arr);
    }

    // Batch fetch active salary components — these drive the itemized
    // per-line breakdown (HRA, TA ₹3/km, food ₹150/day, PF, ESI, …).
    const allComponents = await tx.salaryComponent.findMany({
      where: { employeeId: { in: employees.map((e) => e.id) }, active: true },
    });
    const componentsByEmployee = new Map<string, typeof allComponents>();
    for (const comp of allComponents) {
      const arr = componentsByEmployee.get(comp.employeeId) ?? [];
      arr.push(comp);
      componentsByEmployee.set(comp.employeeId, arr);
    }

    // Active salary advances → per-line recovery deductions. One row per
    // outstanding advance, capped at the remaining balance; recovery is
    // credited only when the line is PAID (see markPayrollPaid).
    const advancesByEmployee = await advanceDeductionsForPayroll(
      input.companyId,
      employees.map((e) => e.id),
    );

    let totalGross = new Decimal(0);
    let totalOvertime = new Decimal(0);
    let totalDeductions = new Decimal(0);
    let totalNet = new Decimal(0);
    const zeroGrossEmployees: string[] = [];
    const noDeductionEmployees: string[] = [];
    const sparseMarkedEmployees: string[] = [];
    const skippedNoAttendance: string[] = [];
    const skippedJoinAfter: string[] = [];
    let linesCreated = 0;

    for (const emp of employees) {
      const attendances = attendancesByEmployee.get(emp.id) ?? [];
      // For DAILY wage workers, no attendance means nothing to pay — skip.
      // For MONTHLY/FIXED employees, salary is owed even without daily
      // attendance records, so we synthesize a full-month line.
      if (attendances.length === 0 && emp.wageType === "DAILY") {
        skippedNoAttendance.push(emp.name);
        continue;
      }

      // ── Join-date boundary ──
      // Someone hired after the period ends is owed nothing; a mid-month
      // joiner is owed only their eligible working days, not the full month.
      const joinDateOnly = emp.joinDate ? dateOnlyUTC(emp.joinDate) : null;
      if (joinDateOnly && joinDateOnly > endDate) {
        skippedJoinAfter.push(emp.name);
        continue;
      }
      const eligibleDays = joinDateOnly && joinDateOnly > startDate
        ? computeWorkingDays(joinDateOnly, endDate)
        : workingDays;

      // When a MONTHLY/FIXED employee has no attendance records, treat them
      // as having worked all their ELIGIBLE days — a mid-month joiner gets
      // pro-rated, not the full month.
      const daysWorked = attendances.length === 0
        ? new Decimal(eligibleDays)
        : computeDaysWorked(attendances);
      // Apply the "4 lates = 1 half-day" deduction rule (owner's explicit policy).
      // Each 4 LATE days in the month deducts 0.5 from daysWorked.
      const lateHalfDayDeductions = computeLateHalfDayDeductions(attendances);
      const adjustedDaysWorked = daysWorked.minus(new Decimal(lateHalfDayDeductions * 0.5));
      let basicAmount = emp.wageType === "DAILY"
        // Per-day rate from the attendance snapshot — a mid-period raise pays
        // the early days at the old rate, not retroactively at the new one.
        ? computeDailyBasicFromAttendance(attendances, emp.dailyRate)
            .minus(new Decimal(lateHalfDayDeductions * 0.5).times(emp.dailyRate ?? 0))
        : computeBasicAmount(emp, adjustedDaysWorked, workingDays);
      // FIXED wage ignores daysWorked (flat amount) — but a mid-month joiner
      // still only earns the fraction of the period they were employed.
      if (emp.wageType === "FIXED" && joinDateOnly && joinDateOnly > startDate) {
        basicAmount = basicAmount.times(new Decimal(eligibleDays).div(workingDays));
      }
      const otHours = computeOvertimeHours(attendances);
      const hr = hourlyRateFor(emp, workingDays);
      // Per-employee override — BOCW §29 entitles building workers to 2×;
      // the 1.5× default is company policy for staff not covered by it.
      const otMultiplier = emp.overtimeMultiplier != null ? new Decimal(emp.overtimeMultiplier) : new Decimal(OVERTIME_MULTIPLIER);
      const overtimeAmount = otHours.times(hr).times(otMultiplier);

      // ── Itemized components from the employee's salary structure ──
      // Fixed/percentage/unit-rate components become PayrollLineComponent
      // rows; their amounts feed the line's bucket fields. UNIT_RATE items
      // with non-DAY units start at qty 0 — HR enters actual km/trips on
      // the draft before processing.
      const lineComponents = buildLineComponents(
        componentsByEmployee.get(emp.id) ?? [],
        { basicAmount, daysWorked: adjustedDaysWorked, wageType: emp.wageType, workingDays },
      );

      // No deduction components configured → nothing statutory (PF/ESI/PT/TDS)
      // can ever reach the payslip. Legal for contractors, but a covered
      // employee whose salary structure was never set up silently skips
      // statutory deduction — flag it so the draft gets a second look.
      if (!(componentsByEmployee.get(emp.id) ?? []).some((c) => c.isDeduction)) {
        noDeductionEmployees.push(emp.name);
      }

      // Salary-advance recovery — auto-deducted until the advance settles.
      for (const adv of advancesByEmployee.get(emp.id) ?? []) {
        lineComponents.push({
          type: "OTHER",
          label: adv.label,
          calculationType: "FIXED",
          unitType: null,
          unitLabel: null,
          rate: new Decimal(adv.amount),
          quantity: null,
          amount: new Decimal(adv.amount),
          bucket: "DEDUCTIONS",
          isDeduction: true,
          notes: "Salary advance recovery",
          advanceId: adv.advanceId,
        });
      }

      // ── Net-pay floor: deductions can never exceed gross earnings. ──
      // Advance recovery + statutory + fixed-component deductions are each
      // valid alone, but stacked they can exceed what the worker earned
      // (₹1.5K wage − ₹4K recovery = negative net; a ₹0-worked month with a
      // fixed "tools deduction" is the same hole). Statutory percentage rows
      // self-scale with the wage, but FIXED statutory amounts don't — PT
      // ₹200 still deducted on a ₹0-gross line would push net negative.
      // Every deduction row clamps FIFO against remaining gross, statutory
      // buckets first (first claim), then general deductions — configured
      // components keep priority, the late-deduction row next, advance
      // recovery last: an advance that doesn't fit stays outstanding.
      const firstBuckets = sumComponentBuckets(lineComponents);
      const grossBefore = computeGrossPay(basicAmount, overtimeAmount, firstBuckets.allowance, firstBuckets.bonus);
      let headroom = grossBefore.lt(0) ? new Decimal(0) : grossBefore;
      const deductionOrder = [...lineComponents].sort(
        (a, b) => (a.bucket === "DEDUCTIONS" ? 1 : 0) - (b.bucket === "DEDUCTIONS" ? 1 : 0),
      );
      for (const c of deductionOrder) {
        if (!c.isDeduction) continue;
        const amt = new Decimal(c.amount);
        if (amt.lte(headroom)) { headroom = headroom.minus(amt); continue; }
        const capped = headroom;
        c.amount = capped;
        c.rate = capped;
        c.notes = `${c.notes ?? ""} — capped at available wages (₹${amt.minus(capped)} ${c.advanceId ? "deferred to next month" : "not deducted this period"})`.trim();
        headroom = new Decimal(0);
      }

      const buckets = sumComponentBuckets(lineComponents);
      const allowance = buckets.allowance;
      const bonus = buckets.bonus;
      const pf = buckets.pf;
      const employerPf = buckets.employerPf;
      const esi = buckets.esi;
      const professionTax = buckets.professionTax;
      const tax = buckets.tax;
      const deductions = buckets.deductions;
      const grossPay = computeGrossPay(basicAmount, overtimeAmount, allowance, bonus);
      const lineTotalDeductions = computeTotalDeductions(deductions, pf, esi, professionTax, tax);
      const netPay = computeNetPay(basicAmount, overtimeAmount, deductions, allowance, bonus, pf, esi, professionTax, tax);

      await tx.payrollLine.create({
        data: {
          payrollPeriodId: period.id,
          employeeId: emp.id,
          daysWorked: adjustedDaysWorked,
          basicAmount,
          overtimeAmount,
          allowance,
          bonus,
          pf,
          employerPf,
          esi,
          professionTax,
          tax,
          deductions,
          grossPay,
          totalDeductions: lineTotalDeductions,
          netPay,
          components: { create: lineComponents },
        },
      });
      linesCreated += 1;

      // A worker who put in days but earned ₹0 almost always has no dailyRate
      // set (quick-added day labour without an agreed wage). Track them so we
      // can flag it — a ₹0 payslip is a silent under-payment the owner must
      // catch on the draft, not discover at the end of the month.
      if (adjustedDaysWorked.gt(0) && grossPay.lte(0)) {
        zeroGrossEmployees.push(emp.name);
      }
      // A salaried employee whose pay collapsed to ₹0 because only a few
      // days were marked (unmarked days count as absent under present-
      // marking) is almost always exception-marking data — the site logged
      // only leave days. A fully-marked absent month (marks ≥ eligible
      // days) is a legitimate ₹0 and doesn't flag. Surface the smell so
      // the draft gets a second look before processing.
      if (
        emp.wageType === "MONTHLY" &&
        attendances.length > 0 &&
        attendances.length < eligibleDays &&
        adjustedDaysWorked.lte(0)
      ) {
        sparseMarkedEmployees.push(`${emp.name} (${attendances.length}/${eligibleDays} days marked)`);
      }

      totalGross = totalGross.plus(grossPay);
      totalOvertime = totalOvertime.plus(overtimeAmount);
      totalDeductions = totalDeductions.plus(lineTotalDeductions);
      totalNet = totalNet.plus(netPay);
    }

    const updated = await tx.payrollPeriod.update({
      where: { id: period.id },
      data: { totalGross, totalOvertime, totalDeductions, totalNet },
    });

    await logAction(tx, {
      userId: input.userId,
      action: "PAYROLL_GENERATE",
      entityType: "PayrollPeriod",
      entityId: period.id,
      after: { month: input.month, year: input.year, employees: employees.length, totalNet: totalNet.toString(), zeroGrossEmployees, sparseMarkedEmployees },
    });
    return { period: updated, zeroGrossEmployees, noDeductionEmployees, sparseMarkedEmployees, linesCreated, skippedNoAttendance, skippedJoinAfter };
  });

  // Flag ₹0-earners AFTER the tx commits — emitting inside the Serializable
  // callback would re-fire on every serialization retry (duplicate alerts)
  // and could send for a period that rolled back. Post-commit is the only
  // safe boundary.
  if (result.zeroGrossEmployees.length > 0) {
    void emitNotificationEvent({
      eventType: NotificationEventType.PAYROLL_ZERO_GROSS,
      companyId: input.companyId,
      entityType: "PayrollPeriod",
      entityId: result.period.id,
      variables: {
        month: `${input.month}/${input.year}`,
        zeroGross: `${result.zeroGrossEmployees.length} worker${result.zeroGrossEmployees.length !== 1 ? "s" : ""} earned ₹0 (no daily rate set): ${result.zeroGrossEmployees.slice(0, 5).join(", ")}`,
      },
      // Draft regeneration re-emits the same warning — once a day is enough;
      // a changed worker set produces a different message and still alerts.
      dedupeWindowMinutes: 24 * 60,
      timestamp: new Date(),
    });
  }

  // Surface setup gaps on the period itself so the generate endpoint can warn
  // the person running payroll — the notification above is for everyone else.
  const payrollWarnings: string[] = [];
  if (result.noDeductionEmployees.length > 0) {
    payrollWarnings.push(
      `${result.noDeductionEmployees.length} employee${result.noDeductionEmployees.length === 1 ? "" : "s"} have no deduction components — no PF/ESI/PT will be deducted. Check their salary structure: ${result.noDeductionEmployees.slice(0, 5).join(", ")}`,
    );
  }
  if (result.sparseMarkedEmployees.length > 0) {
    payrollWarnings.push(
      `${result.sparseMarkedEmployees.length} salaried employee${result.sparseMarkedEmployees.length === 1 ? "" : "s"} computed ₹0 pay — attendance marked on only a fraction of working days (unmarked days count as absent): ${result.sparseMarkedEmployees.slice(0, 5).join(", ")}`,
    );
  }
  // A zero-line period is almost always a setup/timing mistake (wrong month,
  // staff not hired yet, no attendance marked) — say why instead of leaving
  // a silently-empty draft.
  if (result.linesCreated === 0) {
    const parts: string[] = [];
    if (result.skippedJoinAfter.length > 0) {
      parts.push(`${result.skippedJoinAfter.length} joined after this period`);
    }
    if (result.skippedNoAttendance.length > 0) {
      parts.push(`${result.skippedNoAttendance.length} daily-wage with no attendance marked`);
    }
    payrollWarnings.push(
      `No payable employees for this period${parts.length > 0 ? ` — ${parts.join("; ")}` : " — no active employees found"}. Check the month, join dates, and attendance.`,
    );
  }
  return Object.assign(result.period, { payrollWarnings });
}

export interface AdjustPayrollLineInput {
  payrollLineId: string;
  overtimeAmount?: Decimal | number | string;
  allowance?: Decimal | number | string;
  bonus?: Decimal | number | string;
  pf?: Decimal | number | string;
  employerPf?: Decimal | number | string;
  esi?: Decimal | number | string;
  professionTax?: Decimal | number | string;
  tax?: Decimal | number | string;
  deductions?: Decimal | number | string;
  userId?: string;
}

/** Manually adjust overtime/deductions on a draft payroll line. */
export async function updatePayrollLine(input: AdjustPayrollLineInput) {
  return withSerializableTransaction(async (tx) => {
    const line = await tx.payrollLine.findUnique({
      where: { id: input.payrollLineId },
      include: { payrollPeriod: true },
    });
    if (!line) throw new HrError("Payroll line not found", 404);
    if (line.payrollPeriod.status !== "DRAFT") {
      throw new HrError("Cannot adjust a payroll line after it is processed", 409);
    }

    const overtimeAmount =
      input.overtimeAmount !== undefined ? new Decimal(input.overtimeAmount) : line.overtimeAmount;
    const allowance =
      input.allowance !== undefined ? new Decimal(input.allowance) : line.allowance;
    const bonus =
      input.bonus !== undefined ? new Decimal(input.bonus) : line.bonus;
    const pf =
      input.pf !== undefined ? new Decimal(input.pf) : line.pf;
    const employerPf =
      input.employerPf !== undefined ? new Decimal(input.employerPf) : line.employerPf;
    const esi =
      input.esi !== undefined ? new Decimal(input.esi) : line.esi;
    const professionTax =
      input.professionTax !== undefined ? new Decimal(input.professionTax) : line.professionTax;
    const tax =
      input.tax !== undefined ? new Decimal(input.tax) : line.tax;
    const deductions =
      input.deductions !== undefined ? new Decimal(input.deductions) : line.deductions;
    const grossPay = computeGrossPay(line.basicAmount, overtimeAmount, allowance, bonus);
    const totalDeductions = computeTotalDeductions(deductions, pf, esi, professionTax, tax);
    const netPay = computeNetPay(line.basicAmount, overtimeAmount, deductions, allowance, bonus, pf, esi, professionTax, tax);

    const updated = await tx.payrollLine.update({
      where: { id: input.payrollLineId },
      data: { overtimeAmount, allowance, bonus, pf, employerPf, esi, professionTax, tax, deductions, grossPay, totalDeductions, netPay },
    });

    // Keep the itemized breakdown consistent with lump overrides: when a
    // bucket field is set directly, replace that bucket's component rows
    // with a single "Manual adjustment" row so Σ components always equals
    // the line field. (overtimeAmount stays lump — it's attendance-computed,
    // not component-driven.)
    const bucketOverrides: [Decimal | number | string | undefined, PayrollComponentBucketName, Decimal][] = [
      [input.allowance, "ALLOWANCE", allowance],
      [input.bonus, "BONUS", bonus],
      [input.pf, "PF", pf],
      [input.employerPf, "EMPLOYER_PF", employerPf],
      [input.esi, "ESI", esi],
      [input.professionTax, "PROFESSION_TAX", professionTax],
      [input.tax, "TAX", tax],
      [input.deductions, "DEDUCTIONS", deductions],
    ];
    for (const [provided, bucket, value] of bucketOverrides) {
      if (provided === undefined) continue;
      await tx.payrollLineComponent.deleteMany({
        where: { payrollLineId: input.payrollLineId, bucket },
      });
      if (value.gt(0)) {
        await tx.payrollLineComponent.create({
          data: {
            payrollLineId: input.payrollLineId,
            type: "OTHER",
            label: "Manual adjustment",
            calculationType: "FIXED",
            rate: value,
            quantity: null,
            amount: value,
            bucket,
            isDeduction: bucket === "PF" || bucket === "ESI" || bucket === "PROFESSION_TAX" || bucket === "TAX" || bucket === "DEDUCTIONS",
          },
        });
      }
    }

    // Recompute period totals from all lines.
    const allLines = await tx.payrollLine.findMany({
      where: { payrollPeriodId: line.payrollPeriodId },
    });
    const totals = allLines.reduce(
      (acc, l) => ({
        gross: acc.gross.plus(l.grossPay),
        ot: acc.ot.plus(l.overtimeAmount),
        ded: acc.ded.plus(l.totalDeductions),
        net: acc.net.plus(l.netPay),
      }),
      { gross: new Decimal(0), ot: new Decimal(0), ded: new Decimal(0), net: new Decimal(0) },
    );
    await tx.payrollPeriod.update({
      where: { id: line.payrollPeriodId },
      data: {
        totalGross: totals.gross,
        totalOvertime: totals.ot,
        totalDeductions: totals.ded,
        totalNet: totals.net,
      },
    });

    await logAction(tx, {
      userId: input.userId,
      action: "PAYROLL_LINE_ADJUST",
      entityType: "PayrollLine",
      entityId: input.payrollLineId,
      before: { overtimeAmount: line.overtimeAmount.toString(), allowance: line.allowance.toString(), bonus: line.bonus.toString(), pf: line.pf.toString(), employerPf: line.employerPf.toString(), esi: line.esi.toString(), professionTax: line.professionTax.toString(), tax: line.tax.toString(), deductions: line.deductions.toString(), netPay: line.netPay.toString() },
      after: { overtimeAmount: overtimeAmount.toString(), allowance: allowance.toString(), bonus: bonus.toString(), pf: pf.toString(), employerPf: employerPf.toString(), esi: esi.toString(), professionTax: professionTax.toString(), tax: tax.toString(), deductions: deductions.toString(), netPay: netPay.toString() },
    });
    return updated;
  });
}

export interface PayrollLineComponentInput {
  type: string;
  /** Display label — defaults to the type's standard label. For OTHER
   *  components a custom label is recommended ("Site allowance"). */
  label?: string | null;
  calculationType?: "FIXED" | "PERCENTAGE_OF_BASIC" | "UNIT_RATE";
  unitType?: "DAY" | "KM" | "TRIP" | "HOUR" | "MONTH" | "CUSTOM" | null;
  unitLabel?: string | null;
  /** FIXED: the amount. PERCENTAGE_OF_BASIC: the % value. UNIT_RATE: per-unit rate. */
  rate: Decimal | number | string;
  /** UNIT_RATE only — units consumed this period (km, days, trips). */
  quantity?: Decimal | number | string | null;
  isDeduction?: boolean;
  notes?: string | null;
}

/**
 * Replace the itemized component breakdown on a DRAFT payroll line and
 * recompute the line's bucket fields + period totals. This is how HR
 * enters variable quantities (e.g. 420 km on a ₹3/km travel component)
 * and one-off adjustments before processing.
 *
 * Amounts are computed server-side — the client sends rate + quantity,
 * never a trusted amount:
 *   FIXED               → amount = rate
 *   PERCENTAGE_OF_BASIC → amount = rate% × line.basicAmount
 *   UNIT_RATE           → amount = rate × quantity (0 when qty null)
 */
export async function updatePayrollLineComponents(input: {
  payrollLineId: string;
  components: PayrollLineComponentInput[];
  userId?: string;
}) {
  return withSerializableTransaction(async (tx) => {
    const line = await tx.payrollLine.findUnique({
      where: { id: input.payrollLineId },
      include: { payrollPeriod: true },
    });
    if (!line) throw new HrError("Payroll line not found", 404);
    if (line.payrollPeriod.status !== "DRAFT") {
      throw new HrError("Cannot adjust a payroll line after it is processed", 409);
    }

    const rows: LineComponentRow[] = input.components.map((c) => {
      if (!SALARY_COMPONENT_LABELS[c.type]) {
        throw new HrError(`Unknown salary component type "${c.type}"`, 400);
      }
      const calc = c.calculationType ?? "FIXED";
      if (calc === "UNIT_RATE" && !c.unitType) {
        throw new HrError(`Unit-rate component "${c.label ?? c.type}" needs a unitType`, 400);
      }
      const rate = new Decimal(c.rate);
      if (rate.lt(0)) throw new HrError("Component rate cannot be negative", 400);
      const quantity = c.quantity != null ? new Decimal(c.quantity) : null;
      if (quantity != null && quantity.lt(0)) {
        throw new HrError("Component quantity cannot be negative", 400);
      }
      let amount: Decimal;
      if (calc === "PERCENTAGE_OF_BASIC") {
        amount = new Decimal(line.basicAmount).times(rate).div(100).toDecimalPlaces(2);
      } else if (calc === "UNIT_RATE") {
        amount = rate.times(quantity ?? 0).toDecimalPlaces(2);
      } else {
        amount = rate;
      }
      return {
        type: c.type as SalaryComponentType,
        label: c.label ?? SALARY_COMPONENT_LABELS[c.type] ?? c.type,
        calculationType: calc,
        unitType: calc === "UNIT_RATE" ? (c.unitType as SalaryUnitType) ?? null : null,
        unitLabel: c.unitLabel ?? null,
        rate,
        quantity: calc === "UNIT_RATE" ? quantity : null,
        amount,
        bucket: bucketForComponent(c.type, c.isDeduction ?? false),
        isDeduction: c.isDeduction ?? false,
        notes: c.notes ?? null,
      };
    });

    // Advance-recovery rows are system-owned — re-adding a line for an
    // allowance edit must not drop them (the advance would silently stop
    // recovering). They're preserved verbatim; HR adjusts the advance
    // itself via pause/settle, not by editing the line.
    const preservedAdvances = await tx.payrollLineComponent.findMany({
      where: { payrollLineId: input.payrollLineId, advanceId: { not: null } },
      select: {
        type: true, label: true, calculationType: true, unitType: true,
        unitLabel: true, rate: true, quantity: true, amount: true,
        bucket: true, isDeduction: true, notes: true, advanceId: true,
      },
    });
    const allRows = [...rows, ...preservedAdvances];

    await tx.payrollLineComponent.deleteMany({ where: { payrollLineId: input.payrollLineId } });
    if (allRows.length > 0) {
      await tx.payrollLineComponent.createMany({
        data: allRows.map((r) => ({ ...r, payrollLineId: input.payrollLineId })),
      });
    }

    const buckets = sumComponentBuckets(allRows);
    const grossPay = computeGrossPay(line.basicAmount, line.overtimeAmount, buckets.allowance, buckets.bonus);
    const totalDeductions = computeTotalDeductions(buckets.deductions, buckets.pf, buckets.esi, buckets.professionTax, buckets.tax);
    const netPay = grossPay.minus(totalDeductions);

    // Net-pay floor on manual edits — deductions can never exceed gross.
    // (Advance recovery is auto-capped at generate; manual deductions are
    // user-authored, so reject visibly rather than silently shrinking them.)
    if (netPay.lt(0)) {
      throw new HrError(
        `Total deductions ₹${totalDeductions} exceed gross ₹${grossPay} — net pay can't go below zero. Reduce the deduction or split it across periods.`,
        400,
      );
    }

    const updated = await tx.payrollLine.update({
      where: { id: input.payrollLineId },
      data: {
        allowance: buckets.allowance,
        bonus: buckets.bonus,
        pf: buckets.pf,
        employerPf: buckets.employerPf,
        esi: buckets.esi,
        professionTax: buckets.professionTax,
        tax: buckets.tax,
        deductions: buckets.deductions,
        grossPay,
        totalDeductions,
        netPay,
      },
    });

    // Recompute period totals from all lines.
    const allLines = await tx.payrollLine.findMany({
      where: { payrollPeriodId: line.payrollPeriodId },
    });
    const totals = allLines.reduce(
      (acc, l) => ({
        gross: acc.gross.plus(l.grossPay),
        ot: acc.ot.plus(l.overtimeAmount),
        ded: acc.ded.plus(l.totalDeductions),
        net: acc.net.plus(l.netPay),
      }),
      { gross: new Decimal(0), ot: new Decimal(0), ded: new Decimal(0), net: new Decimal(0) },
    );
    await tx.payrollPeriod.update({
      where: { id: line.payrollPeriodId },
      data: {
        totalGross: totals.gross,
        totalOvertime: totals.ot,
        totalDeductions: totals.ded,
        totalNet: totals.net,
      },
    });

    await logAction(tx, {
      userId: input.userId,
      action: "PAYROLL_LINE_COMPONENTS_SET",
      entityType: "PayrollLine",
      entityId: input.payrollLineId,
      after: {
        components: rows.map((r) => ({
          type: r.type, label: r.label, rate: r.rate.toString(),
          quantity: r.quantity?.toString() ?? null, amount: r.amount.toString(), bucket: r.bucket,
        })),
        netPay: netPay.toString(),
      },
    });
    return updated;
  });
}

/** Lock a DRAFT payroll and post the salary expense to the GL. */
export async function processPayroll(input: { payrollPeriodId: string; userId?: string; companyId?: string }) {
  return withSerializableTransaction(async (tx) => {
    // companyId scopes the lookup — without it a caller could process (or
    // pay) ANOTHER company's payroll by id, corrupting their books.
    const period = await tx.payrollPeriod.findFirst({
      where: { id: input.payrollPeriodId, ...(input.companyId ? { companyId: input.companyId } : {}) },
      include: { lines: { include: { employee: { select: { activeProjectId: true } } } } },
    });
    if (!period) throw new HrError("Payroll period not found", 404);
    if (period.status !== "DRAFT") {
      throw new HrError(`Payroll is already ${period.status}`, 409);
    }
    if (period.lines.length === 0) {
      throw new HrError("Cannot process a payroll with no lines — generate first", 400);
    }

    // ── DPR approval gate ──
    // Per the owner's required HR flow: Attendance → DPR → DPR Approval → Payroll.
    // Before payroll can be processed, all DPRs for the payroll period's date
    // range (for projects that have employees in this payroll) must be APPROVED.
    // Projects with no DPRs in the period are OK (not all projects have daily reports).
    const projectIds = new Set<string>();
    for (const line of period.lines) {
      const pid = line.employee?.activeProjectId;
      if (pid) projectIds.add(pid);
    }

    if (projectIds.size > 0) {
      const unapprovedDprs = await tx.dailyProgressReport.findMany({
        where: {
          companyId: period.companyId,
          projectId: { in: Array.from(projectIds) },
          date: { gte: period.startDate, lte: period.endDate },
          approvalStatus: { in: ["SUBMITTED", "SUB_ADMIN_APPROVED"] },
        },
        select: { id: true, projectId: true, date: true, approvalStatus: true },
      });
      if (unapprovedDprs.length > 0) {
        const count = unapprovedDprs.length;
        const sample = unapprovedDprs.slice(0, 3).map((d) => d.date.toISOString().slice(0, 10)).join(", ");
        throw new HrError(
          `Cannot process payroll: ${count} DPR(s) in this period are not yet fully approved (e.g. ${sample}). ` +
          "Please approve all DPRs for the payroll period before processing payroll.",
          409,
        );
      }
    }

    // Sum line-level PF, employer PF, ESI, profession tax, and TDS
    // (PayrollPeriod has no aggregate fields for these — computed from lines).
    const totalPF = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.pf)), new Decimal(0));
    const totalEmployerPf = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.employerPf)), new Decimal(0));
    const totalESI = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.esi)), new Decimal(0));
    const totalProfessionTax = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.professionTax)), new Decimal(0));
    const totalTDS = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.tax)), new Decimal(0));

    // Recompute headline totals from the lines that exist NOW — the period's
    // stored totalGross/totalNet/totalDeductions are a generate-time snapshot
    // and go stale the moment a draft line is edited or deleted. Posting GL
    // from the snapshot would book expense + payables for lines that aren't
    // being processed.
    const totalGross = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.grossPay)), new Decimal(0));
    const totalDeductions = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.totalDeductions)), new Decimal(0));
    const totalNet = period.lines.reduce((sum, l) => sum.plus(new Decimal(l.netPay)), new Decimal(0));

    // Advance recoveries are deductions too, but their credit leg is NOT a
    // liability — the employee already received the cash when the advance
    // was issued. Split them out so the GL credits the Advances-to-Employees
    // asset instead of leaving a phantom balance in Salaries Payable.
    const advanceComponentAgg = await tx.payrollLineComponent.aggregate({
      where: {
        payrollLineId: { in: period.lines.map((l) => l.id) },
        advanceId: { not: null },
      },
      _sum: { amount: true },
    });
    const totalAdvanceRecovery = new Decimal(advanceComponentAgg._sum.amount ?? 0);

    // Allocate labor costs to projects — group payroll lines by the employee's
    // activeProjectId and create a ProjectCost(LABOUR) record for each project.
    // This connects the HR payroll flow to the asset-value pipeline: the
    // ProjectCost records are picked up by reallocateProjectCosts() which
    // updates BuiltUnit.productionCost. We create the ProjectCost records
    // directly (without calling addProjectCost) — the payroll GL entry carries
    // the matching Dr WIP legs, so a separate PROJECT_COST JE would double-post.
    const projectLabour = new Map<string, Decimal>();
    // Split each line's gross across the projects the employee actually worked
    // on — a theke-wala on Site A Mon–Tue + Site B Wed–Fri must cost those days
    // to the right project, not all to their default activeProjectId. Day-share
    // = Σ attendance weight per project ÷ total worked weight.
    const empIds = period.lines.map((l) => l.employeeId);
    const periodAttendances = await tx.workerAttendance.findMany({
      where: {
        companyId: period.companyId,
        employeeId: { in: empIds },
        date: { gte: period.startDate, lte: period.endDate },
        projectId: { not: null },
      },
      select: { employeeId: true, projectId: true, status: true },
    }).catch(() => [] as { employeeId: string; projectId: string | null; status: string }[]);
    // employeeId → projectId → worked-weight
    const perProjectDays = new Map<string, Map<string, number>>();
    for (const a of periodAttendances) {
      if (!a.projectId) continue;
      const w = attendanceWeight(a.status);
      if (w <= 0) continue;
      const m = perProjectDays.get(a.employeeId) ?? new Map<string, number>();
      m.set(a.projectId, (m.get(a.projectId) ?? 0) + w);
      perProjectDays.set(a.employeeId, m);
    }
    for (const line of period.lines) {
      const grossPay = new Decimal(line.grossPay);
      if (grossPay.lte(0)) continue;
      const splits = perProjectDays.get(line.employeeId);
      const totalWeight = splits ? [...splits.values()].reduce((s, w) => s + w, 0) : 0;
      if (splits && totalWeight > 0) {
        // Apportion gross across worked projects by day-share.
        let allocated = new Decimal(0);
        const entries = [...splits.entries()];
        entries.forEach(([projectId, w], i) => {
          // Last entry takes the remainder so Σ shares == grossPay exactly.
          const share = i === entries.length - 1
            ? grossPay.minus(allocated)
            : grossPay.times(new Decimal(w).div(totalWeight)).toDecimalPlaces(2);
          allocated = allocated.plus(share);
          projectLabour.set(projectId, (projectLabour.get(projectId) ?? new Decimal(0)).plus(share));
        });
      } else if (line.employee?.activeProjectId) {
        // No per-day project tags — fall back to the default project.
        projectLabour.set(line.employee.activeProjectId, (projectLabour.get(line.employee.activeProjectId) ?? new Decimal(0)).plus(grossPay));
      }
    }

    // Post the GL entry inside the same transaction — project-tagged gross
    // debits WIP per project (matching the ProjectCost(LABOUR) rows below);
    // the unallocated remainder + employer PF debits Salaries Expense.
    // Statutory payables stay as separate credit legs.
    await postPayroll(tx, {
      companyId: period.companyId,
      payrollPeriodId: period.id,
      totalGross,
      totalNet,
      totalPF,
      totalEmployerPf,
      totalESI,
      totalProfessionTax,
      totalTDS,
      totalDeductions,
      totalAdvanceRecovery,
      projectLabour,
      postedById: input.userId,
    });

    for (const [projectId, amount] of projectLabour) {
      await tx.projectCost.create({
        data: {
          projectId,
          costType: "LABOUR",
          amount,
          date: new Date(),
          notes: `Auto-allocated from payroll ${period.month}/${period.year}`,
          createdById: input.userId,
        },
      });
      await reallocateProjectCosts(tx, projectId);
    }

    const updated = await tx.payrollPeriod.update({
      where: { id: input.payrollPeriodId },
      data: {
        status: "PROCESSED",
        processedById: input.userId ?? null,
        processedAt: new Date(),
        totalGross,
        totalDeductions,
        totalNet,
      },
    });

    await logAction(tx, {
      userId: input.userId,
      action: "PAYROLL_PROCESS",
      entityType: "PayrollPeriod",
      entityId: input.payrollPeriodId,
      before: { status: "DRAFT" },
      after: { status: "PROCESSED", totalNet: totalNet.toString(), lines: period.lines.length, projectsAllocated: projectLabour.size },
    });
    return updated;
  });
}

/** Settle a PROCESSED payroll (pay it) and clear the Salaries Payable liability. */
export async function payPayroll(input: { payrollPeriodId: string; userId?: string; companyId?: string }) {
  const notifyVars = {
    companyId: "",
    month: "",
    totalNet: "",
    employeeUserIds: [] as string[],
  };
  const updated = await withSerializableTransaction(async (tx) => {
    const period = await tx.payrollPeriod.findFirst({
      where: { id: input.payrollPeriodId, ...(input.companyId ? { companyId: input.companyId } : {}) },
      include: { lines: { select: { id: true, employee: { select: { userId: true } } } } },
    });
    if (!period) throw new HrError("Payroll period not found", 404);
    if (period.status === "PAID") {
      throw new HrError("Payroll has already been paid — cannot pay twice", 409);
    }
    if (period.status !== "PROCESSED") {
      throw new HrError(`Payroll must be PROCESSED before paying (current: ${period.status})`, 409);
    }

    await postPayrollPayment(tx, {
      companyId: period.companyId,
      payrollPeriodId: period.id,
      totalNet: period.totalNet,
      postedById: input.userId,
    });

    const updated = await tx.payrollPeriod.update({
      where: { id: input.payrollPeriodId },
      data: { status: "PAID", paidAt: new Date() },
    });

    // Credit advance recoveries — each advanceId-linked deduction component
    // on the paid lines increments recoveredAmount; fully recovered advances
    // auto-settle. Only PAID lines count — a deleted/regenerated draft can
    // never double-recover.
    await creditAdvanceRecoveries(
      tx,
      period.lines.map((l) => l.id),
      input.userId,
      period.companyId,
    );

    await logAction(tx, {
      userId: input.userId,
      action: "PAYROLL_PAID",
      entityType: "PayrollPeriod",
      entityId: input.payrollPeriodId,
      before: { status: "PROCESSED" },
      after: { status: "PAID", totalNet: period.totalNet.toString() },
    });

    notifyVars.companyId = period.companyId;
    notifyVars.month = `${period.year}-${String(period.month).padStart(2, "0")}`;
    notifyVars.totalNet = period.totalNet?.toString() ?? "";
    notifyVars.employeeUserIds = period.lines
      .map((l) => l.employee?.userId)
      .filter((id): id is string => Boolean(id));
    return updated;
  });

  // Tell every paid employee — salary actually moved. Targeted at each
  // line's employee userId; the actor (whoever clicked Pay) is excluded.
  // NB: no totalAmount — the period's company-wide net must never reach a
  // worker's notification (they'd learn the whole payroll bill).
  if (notifyVars.employeeUserIds.length > 0) {
    void emitNotificationEvent({
      eventType: NotificationEventType.PAYROLL_PROCESSED,
      companyId: notifyVars.companyId,
      recipientIds: notifyVars.employeeUserIds,
      excludeIds: [input.userId],
      entityType: "PayrollPeriod",
      entityId: input.payrollPeriodId,
      variables: { month: notifyVars.month },
      timestamp: new Date(),
    });
  }
  return updated;
}

// ───────────────────────────────────────────────────────────
//  Daily Progress Reports (DPR)
// ───────────────────────────────────────────────────────────

export interface DprMaterialLineInput {
  materialId: string;
  qty: Decimal | number | string;
  unitCost: Decimal | number | string;
}

export interface DprLaborLineInput {
  employeeId?: string;
  crewId?: string;
  hoursWorked: Decimal | number | string;
  taskDescription: string;
}

export interface SubmitDprInput {
  companyId: string;
  projectId: string;
  date: Date;
  submittedById?: string;
  weather?: string;
  workSummary: string;
  workType?: string; // for benchmark comparison + auto-scrap detection
  workQty?: Decimal | number | string | null; // quantity of work done (e.g. 500 sqft of foundation)
  workUnit?: string | null; // unit of work (e.g. "sqft", "cubic meter")
  progressPct?: Decimal | number | string;
  blockers?: string;
  tomorrowPlan?: string;
  notes?: string;
  photoUrls?: string[];
  materialLines?: DprMaterialLineInput[];
  laborLines?: DprLaborLineInput[];
  userId?: string;
  /** Waiver: skip the attendance/labor check. Use for no-work days or material-only DPRs. */
  skipAttendanceCheck?: boolean;
  /**
   * Owner/manager override for filing into a locked (payroll-processed) period.
   * Only honoured when supplied — the route gates it to DPR_APPROVE_ADMIN. The
   * DPR is filed and flagged `backDated`; its labour surfaces as a next-period
   * adjustment rather than rewriting the settled month. A reason is required.
   */
  lockOverrideReason?: string;
}

/**
 * Submit (or update) a DPR for a project on a given day. Upserts on
 * [projectId, date]. Material lines are informational — they do NOT issue
 * stock (use the MaterialIssue flow for actual consumption).
 */
export async function submitDPR(input: SubmitDprInput) {
  const dpr = await withSerializableTransaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: input.projectId, companyId: input.companyId, deletedAt: null },
    });
    if (!project) throw new HrError("Project not found in this company", 404);

    // Every line-level reference must resolve inside the SAME company —
    // otherwise a forged materialId/employeeId/crewId attaches another
    // tenant's row and leaks its name back in DPR reads/prints.
    if (input.materialLines?.length) {
      const materialIds = [...new Set(input.materialLines.map((l) => l.materialId))];
      const found = await tx.material.count({
        where: { id: { in: materialIds }, companyId: input.companyId, deletedAt: null },
      });
      if (found !== materialIds.length) throw new HrError("One or more materials not found in this company", 400);
    }
    const employeeIds = [...new Set((input.laborLines ?? []).map((l) => l.employeeId).filter(Boolean))] as string[];
    if (employeeIds.length) {
      const found = await tx.employee.count({
        where: { id: { in: employeeIds }, companyId: input.companyId, deletedAt: null },
      });
      if (found !== employeeIds.length) throw new HrError("One or more employees not found in this company", 400);
    }
    const crewIds = [...new Set((input.laborLines ?? []).map((l) => l.crewId).filter(Boolean))] as string[];
    if (crewIds.length) {
      const found = await tx.crew.count({
        where: { id: { in: crewIds }, companyId: input.companyId },
      });
      if (found !== crewIds.length) throw new HrError("One or more crews not found in this company", 400);
    }

    const dateOnly = dateOnlyUTC(input.date);
    // A DPR reports work already done — filing for a future day fabricates
    // progress (attendance has the same guard for payment-bearing marks).
    // Compare against the IST business day — a UTC "today" reads the Indian
    // day's early-morning (00:00–05:30 IST) filings as "future."
    if (dateOnly > todayISTUTC()) {
      throw new HrError("Cannot file a DPR for a future date", 400);
    }
    // A DPR posts labour cost + attendance for its date — filing it into a
    // PROCESSED/PAID payroll period lands cost in a closed month whose payroll
    // already ran, so the labour is never captured there but still hits the
    // project ledger. Correct it with an adjustment in the open period.
    const overrideReason = input.lockOverrideReason?.trim();
    if (overrideReason) {
      // Owner/manager back-dated filing: the period is locked, but the work was
      // genuinely done. File the DPR flagged `backDated` — the labour surfaces
      // as a next-period adjustment (manual payroll adjustment), not a rewrite
      // of the settled month. The override is authorised upstream + audited.
    } else {
      await assertAttendancePeriodOpen(input.companyId, dateOnly, tx);
    }
    const progressPct = input.progressPct != null ? new Decimal(input.progressPct) : new Decimal(0);

    const headerData = {
      weather: input.weather ?? null,
      workSummary: input.workSummary,
      workType: input.workType ?? null,
      workQty: input.workQty != null ? new Decimal(input.workQty) : null,
      workUnit: input.workUnit ?? null,
      progressPct,
      blockers: input.blockers ?? null,
      tomorrowPlan: input.tomorrowPlan ?? null,
      notes: input.notes ?? null,
      photoUrls: input.photoUrls ?? [],
      submittedById: input.submittedById ?? null,
      ...(overrideReason ? { backDated: true, lockOverrideReason: overrideReason } : {}),
    };

    const existing = await tx.dailyProgressReport.findUnique({
      where: { projectId_date: { projectId: input.projectId, date: dateOnly } },
      include: { materialLines: true, laborLines: true },
    });

    let dpr;
    if (existing) {
      // Block editing of approved DPRs — only SUBMITTED or REJECTED DPRs can be re-submitted
      if (existing.approvalStatus === "APPROVED" || existing.approvalStatus === "SUB_ADMIN_APPROVED") {
        throw new HrError(
          `Cannot edit a DPR that has been approved (current status: ${existing.approvalStatus}). Reject it first if changes are needed.`,
          409,
        );
      }
      // Replace child lines and reset approval status to SUBMITTED on re-submission
      await tx.dPRMaterialLine.deleteMany({ where: { dprId: existing.id } });
      await tx.dPRLaborLine.deleteMany({ where: { dprId: existing.id } });
      dpr = await tx.dailyProgressReport.update({
        where: { id: existing.id },
        data: { ...headerData, approvalStatus: "SUBMITTED", adminApprovedById: null, adminApprovedAt: null, subAdminApprovedById: null, subAdminApprovedAt: null, approvalNotes: null },
      });
    } else {
      dpr = await tx.dailyProgressReport.create({
        data: {
          companyId: input.companyId,
          projectId: input.projectId,
          date: dateOnly,
          ...headerData,
        },
      });
    }

    if (input.materialLines?.length) {
      await tx.dPRMaterialLine.createMany({
        data: input.materialLines.map((l) => ({
          dprId: dpr.id,
          materialId: l.materialId,
          qty: new Decimal(l.qty),
          unitCost: new Decimal(l.unitCost),
        })),
      });
    }
    if (input.laborLines?.length) {
      await tx.dPRLaborLine.createMany({
        data: input.laborLines.map((l) => ({
          dprId: dpr.id,
          employeeId: l.employeeId ?? null,
          crewId: l.crewId ?? null,
          hoursWorked: new Decimal(l.hoursWorked),
          taskDescription: l.taskDescription,
        })),
      });
    }

    // Auto-populate labor lines from attendance records for this project+date.
    // If no explicit labor lines were provided, fetch attendance for the project
    // on this date and create labor lines with check-in/out times and hours worked.
    if (!input.laborLines?.length || input.laborLines.length === 0) {
      const attendances = await tx.workerAttendance.findMany({
        where: {
          projectId: input.projectId,
          date: dateOnly,
          status: { in: ["PRESENT", "OVERTIME", "LATE", "HALF_DAY"] },
        },
        include: { employee: { select: { id: true, name: true, trade: true } } },
      });
      if (attendances.length > 0) {
        await tx.dPRLaborLine.createMany({
          data: attendances.map((a) => ({
            dprId: dpr.id,
            employeeId: a.employeeId,
            hoursWorked: a.hoursWorked ?? new Decimal(8),
            taskDescription: `${a.employee?.trade ?? "Labor"} — auto-populated from attendance (in: ${a.checkIn?.toISOString().slice(11, 16) ?? "N/A"}, out: ${a.checkOut?.toISOString().slice(11, 16) ?? "N/A"})`,
          })),
        });
      }
    }

    // ── Attendance/Labor gate ──
    // A DPR should reflect actual work done. If there are no labor lines
    // (neither explicit nor auto-populated from attendance) AND no material
    // lines, the DPR is empty and should be rejected unless an explicit
    // waiver is provided (e.g. no-work days, planning-only days).
    if (!input.skipAttendanceCheck) {
      const laborCount = await tx.dPRLaborLine.count({ where: { dprId: dpr.id } });
      const materialCount = input.materialLines?.length ?? 0;
      if (laborCount === 0 && materialCount === 0) {
        throw new HrError(
          "DPR has no labor or material data. Either mark attendance for this project+date, provide explicit labor/material lines, or set skipAttendanceCheck=true for no-work days.",
          400,
        );
      }
    }

    await logAction(tx, {
      userId: input.userId,
      action: existing ? "DPR_UPDATE" : "DPR_SUBMIT",
      entityType: "DailyProgressReport",
      entityId: dpr.id,
      after: { projectId: input.projectId, date: dateOnly.toISOString().slice(0, 10), progressPct: progressPct.toString(), materialLines: input.materialLines?.length ?? 0, laborLines: input.laborLines?.length ?? 0, ...(overrideReason ? { backDated: true, lockOverrideReason: overrideReason } : {}) },
    });
    return dpr;
  });

  // Auto-run variance analysis if a workType is set and material lines exist.
  // This stores the variance results on the DPR so over-consumption is visible
  // immediately. Auto-scrap generation remains a separate manual action
  // (the system prompts the manager — see POST /api/dprs/[id]/variance).
  if (input.workType && input.materialLines?.length) {
    try {
      await runDprVarianceAnalysis(dpr.id);
    } catch {
      // Variance analysis is best-effort — don't fail the DPR submission
    }
  }

  void emitNotificationEvent({
    eventType: NotificationEventType.DPR_SUBMITTED,
    companyId: input.companyId,
    entityType: "DailyProgressReport",
    entityId: dpr.id,
    variables: {
      projectId: input.projectId,
      date: dpr.date.toISOString().slice(0, 10),
      progressPct: dpr.progressPct.toString(),
    },
    // The submitter can't approve their own DPR — don't tell them to.
    excludeIds: [input.userId],
    timestamp: new Date(),
  });

  return dpr;
}

// Aliases used by callers that distinguish create vs update semantics.
// submitDPR upserts on [projectId, date], so both resolve to the same op.
export const createDpr = submitDPR;
export const updateDpr = submitDPR;

/** Delete a DPR and its child lines, with audit logging.
 *  Blocks deletion if the DPR has an auto-generated scrap generation linked
 *  to it — the scrap record (and its stock movements) must be resolved first. */
export async function deleteDpr(dprId: string, userId?: string) {
  return withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({
      where: { id: dprId },
      include: { _count: { select: { materialLines: true, laborLines: true } } },
    });
    if (!dpr) throw new HrError("DPR not found", 404);

    // An APPROVED DPR has posted real cost — the generated material issue
    // deducted stock + wrote GL, and the labour ProjectCost landed. Deleting
    // it (sourceDprId is SetNull) would orphan all of that: the books keep a
    // cost with no field record, and the issued material is "gone" with no
    // DPR justifying it. Only a pre-approval DPR (SUBMITTED/REJECTED, nothing
    // posted yet) is safely deletable.
    if (dpr.approvalStatus === "APPROVED" || dpr.costPostedDate != null) {
      throw new HrError(
        "Cannot delete an approved DPR — its material issue and labour cost have already posted. Reject/void it through the approval flow instead.",
        409,
      );
    }

    // Prevent deleting a DPR that has auto-generated scrap — the scrap
    // record and its stock movements have financial implications and
    // must be handled explicitly (reverse the movements, delete the
    // scrap generation) before the DPR can be removed.
    if (dpr.autoScrapGenerationId) {
      const scrap = await tx.scrapGeneration.findUnique({
        where: { id: dpr.autoScrapGenerationId },
        select: { scrapNumber: true },
      });
      throw new HrError(
        `Cannot delete this DPR because it has an auto-generated scrap record (${scrap?.scrapNumber ?? dpr.autoScrapGenerationId}). ` +
          "Reverse or delete the scrap generation first, then retry.",
        409,
      );
    }

    await tx.dPRMaterialLine.deleteMany({ where: { dprId } });
    await tx.dPRLaborLine.deleteMany({ where: { dprId } });
    await tx.dailyProgressReport.delete({ where: { id: dprId } });
    await logAction(tx, {
      userId,
      action: "DPR_DELETE",
      entityType: "DailyProgressReport",
      entityId: dprId,
      before: { date: dpr.date.toISOString().slice(0, 10), projectId: dpr.projectId, progressPct: dpr.progressPct.toString() },
    });
    return { deleted: true };
  });
}

// ── DPR Multi-Tier Approval ───────────────────────────────
// SRS transcript: Sub-Admins (MANAGER) approve DPRs before final
// Admin (OWNER/ADMIN) approval. Flow:
//   SUBMITTED → SUB_ADMIN_APPROVED → APPROVED
//   (any pre-final stage can be REJECTED)

export async function subAdminApproveDpr(dprId: string, approverId: string, notes?: string, actorRole?: string) {
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({ where: { id: dprId } });
    if (!dpr) throw new HrError("DPR not found", 404);
    if (dpr.approvalStatus !== "SUBMITTED") {
      throw new HrError(`DPR must be in SUBMITTED status to approve (current: ${dpr.approvalStatus})`, 409);
    }
    // Prevent self-approval — the submitter cannot approve their own DPR,
    // unless the OWNER, where no higher approver exists.
    if (dpr.submittedById === approverId && !canWaiveSelfApproval(actorRole)) {
      throw new HrError("You cannot approve your own DPR. Ask another approver to review it.", 403);
    }
    const updated = await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: {
        approvalStatus: "SUB_ADMIN_APPROVED",
        subAdminApprovedById: approverId,
        subAdminApprovedAt: new Date(),
        approvalNotes: notes ?? null,
      },
    });
    await logAction(tx, {
      userId: approverId,
      action: "DPR_SUB_ADMIN_APPROVE",
      entityType: "DailyProgressReport",
      entityId: dprId,
      after: { approvalStatus: "SUB_ADMIN_APPROVED", notes: notes ?? null },
    });
    return { updated, companyId: dpr.companyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.DPR_SUB_ADMIN_APPROVED,
    companyId,
    entityType: "DailyProgressReport",
    entityId: dprId,
    variables: { dprId, notes: notes ?? "" },
    extraRecipientIds: [updated.submittedById],
    excludeIds: [approverId],
    timestamp: new Date(),
  });

  return updated;
}

export async function adminApproveDpr(dprId: string, approverId: string, notes?: string, actorRole?: string) {
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({ where: { id: dprId }, include: { _count: { select: { materialLines: true } } } });
    if (!dpr) throw new HrError("DPR not found", 404);
    if (dpr.approvalStatus !== "SUB_ADMIN_APPROVED") {
      throw new HrError(`DPR must be Sub-Admin approved first (current: ${dpr.approvalStatus})`, 409);
    }
    // Prevent self-approval — the submitter cannot approve their own DPR,
    // unless the OWNER, where no higher approver exists.
    if (dpr.submittedById === approverId && !canWaiveSelfApproval(actorRole)) {
      throw new HrError("You cannot approve your own DPR. Ask another admin to review it.", 403);
    }
    if ((dpr._count?.materialLines ?? 0) > 0) {
      const siteStore = await tx.stockLocation.findFirst({
        where: { projectId: dpr.projectId, type: "PROJECT_SITE", deletedAt: null },
        select: { id: true },
      });
      if (!siteStore) {
        throw new HrError("This DPR consumes materials, but its project has no site store to issue them from. Create a project site location, then approve.", 409);
      }
    }
    const updated = await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: {
        approvalStatus: "APPROVED",
        adminApprovedById: approverId,
        adminApprovedAt: new Date(),
        approvalNotes: notes ?? null,
      },
    });
    await logAction(tx, {
      userId: approverId,
      action: "DPR_ADMIN_APPROVE",
      entityType: "DailyProgressReport",
      entityId: dprId,
      after: { approvalStatus: "APPROVED", notes: notes ?? null },
    });
    return { updated, companyId: dpr.companyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.DPR_APPROVED,
    companyId,
    entityType: "DailyProgressReport",
    entityId: dprId,
    variables: { dprId, notes: notes ?? "" },
    extraRecipientIds: [updated.submittedById],
    excludeIds: [approverId],
    timestamp: new Date(),
  });

  return updated;
}

export async function rejectDpr(dprId: string, rejecterId: string, reason: string) {
  if (!reason?.trim()) throw new HrError("Rejection reason is required", 400);
  const { updated, companyId } = await withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({ where: { id: dprId } });
    if (!dpr) throw new HrError("DPR not found", 404);
    if (dpr.approvalStatus === "APPROVED") {
      throw new HrError("Cannot reject an already-approved DPR", 409);
    }
    if (dpr.approvalStatus === "REJECTED") {
      throw new HrError("Cannot reject an already-rejected DPR — resubmit it first", 409);
    }
    // Prevent self-rejection — the submitter cannot reject their own DPR.
    if (dpr.submittedById === rejecterId) {
      throw new HrError("You cannot reject your own DPR.", 403);
    }
    const previousStatus = dpr.approvalStatus;
    const updated = await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: {
        approvalStatus: "REJECTED",
        approvalNotes: reason,
      },
    });
    await logAction(tx, {
      userId: rejecterId,
      action: "DPR_REJECT",
      entityType: "DailyProgressReport",
      entityId: dprId,
      before: { approvalStatus: previousStatus },
      after: { approvalStatus: "REJECTED", reason },
    });
    return { updated, companyId: dpr.companyId };
  });

  void emitNotificationEvent({
    eventType: NotificationEventType.DPR_REJECTED,
    companyId,
    entityType: "DailyProgressReport",
    entityId: dprId,
    variables: { dprId, reason },
    extraRecipientIds: [updated.submittedById],
    excludeIds: [rejecterId],
    timestamp: new Date(),
  });

  return updated;
}

/** Reset a rejected DPR back to SUBMITTED so it can be re-approved. */
export async function resubmitDpr(dprId: string, userId: string) {
  return withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({ where: { id: dprId } });
    if (!dpr) throw new HrError("DPR not found", 404);
    if (dpr.approvalStatus !== "REJECTED") {
      throw new HrError("Only rejected DPRs can be resubmitted", 409);
    }
    const updated = await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: {
        approvalStatus: "SUBMITTED",
        subAdminApprovedById: null,
        subAdminApprovedAt: null,
        adminApprovedById: null,
        adminApprovedAt: null,
        approvalNotes: null,
      },
    });
    await logAction(tx, {
      userId,
      action: "DPR_RESUBMIT",
      entityType: "DailyProgressReport",
      entityId: dprId,
      before: { approvalStatus: "REJECTED" },
      after: { approvalStatus: "SUBMITTED" },
    });
    return updated;
  });
}

/** Delete an attendance record, with audit logging. */
/**
 * Attendance inside a processed/paid payroll period is immutable — editing
 * it would diverge the record from the payslip the worker already received.
 * Corrections after payment happen through the NEXT period (deduction or
 * adjustment line), not by rewriting history.
 */
export async function attendancePeriodLocked(
  companyId: string,
  date: Date,
  tx?: Prisma.TransactionClient,
): Promise<{ month: number; year: number; status: string } | null> {
  const db = tx ?? prisma;
  return db.payrollPeriod.findFirst({
    where: {
      companyId,
      status: { in: ["PROCESSED", "PAID"] },
      startDate: { lte: date },
      endDate: { gte: date },
    },
    select: { month: true, year: true, status: true },
  });
}

/**
 * All processed/paid payroll periods for a company — the list version of
 * attendancePeriodLocked for UIs that paint a whole date range as locked
 * (attendance sheet, back-dated DPR picker) instead of checking one date.
 */
export async function lockedPayrollPeriods(
  companyId: string,
  tx?: Prisma.TransactionClient,
): Promise<{ month: number; year: number; status: string; startDate: Date; endDate: Date }[]> {
  const db = tx ?? prisma;
  return db.payrollPeriod.findMany({
    where: { companyId, status: { in: ["PROCESSED", "PAID"] } },
    select: { month: true, year: true, status: true, startDate: true, endDate: true },
    orderBy: { startDate: "desc" },
  });
}

export async function assertAttendancePeriodOpen(
  companyId: string,
  date: Date,
  tx?: Prisma.TransactionClient,
) {
  const locked = await attendancePeriodLocked(companyId, date, tx);
  if (locked) {
    throw new HrError(
      `Attendance is locked — ${locked.month}/${locked.year} payroll is already ${locked.status.toLowerCase()}. Correct it with an adjustment in the next period.`,
      409,
    );
  }
}

export async function deleteAttendance(attendanceId: string, userId?: string) {
  return withSerializableTransaction(async (tx) => {
    const record = await tx.workerAttendance.findUnique({ where: { id: attendanceId } });
    if (!record) throw new HrError("Attendance record not found", 404);
    await assertAttendancePeriodOpen(record.companyId, record.date, tx);
    await tx.workerAttendance.delete({ where: { id: attendanceId } });
    await logAction(tx, {
      userId,
      action: "ATTENDANCE_DELETE",
      entityType: "WorkerAttendance",
      entityId: attendanceId,
      before: { employeeId: record.employeeId, date: record.date.toISOString().slice(0, 10), status: record.status },
    });
    return { deleted: true };
  });
}

/**
 * Attendance summary for a date range — counts by status + attendance rate.
 * Powers the HR dashboard tiles.
 */
export async function attendanceSummary(opts: {
  companyId: string;
  projectId?: string;
  from: Date;
  to: Date;
}) {
  return workforceProductivity(opts);
}

/**
 * DPR analysis for a project — progress-over-time + labour/material totals.
 * Powers the comparative-analysis (planned vs actual) view.
 */
export async function dprAnalysis(projectId: string) {
  const dprs = await prisma.dailyProgressReport.findMany({
    where: { projectId },
    orderBy: { date: "asc" },
    include: {
      _count: { select: { materialLines: true, laborLines: true } },
      laborLines: { select: { hoursWorked: true } },
    },
  });

  const history = dprs.map((d) => ({
    id: d.id,
    date: d.date,
    progressPct: new Decimal(d.progressPct).toNumber(),
    workSummary: d.workSummary,
    laborHours: d.laborLines.reduce(
      (s, l) => s.plus(new Decimal(l.hoursWorked)),
      new Decimal(0),
    ).toNumber(),
    materialLineCount: d._count.materialLines,
  }));

  const totalLaborHours = history.reduce((s, h) => s + h.laborHours, 0);
  const latest = history[history.length - 1]?.progressPct ?? 0;
  const first = history[0]?.progressPct ?? 0;

  return {
    dprCount: dprs.length,
    totalLaborHours,
    latestProgressPct: latest,
    progressDelta: latest - first,
    history,
  };
}

// ───────────────────────────────────────────────────────────
//  Reporting / comparative analysis
// ───────────────────────────────────────────────────────────

/** DPR history for a project — progress % over time (planned-vs-actual input). */
export async function projectProgressHistory(projectId: string) {
  const dprs = await prisma.dailyProgressReport.findMany({
    where: { projectId },
    orderBy: { date: "asc" },
    select: { id: true, date: true, progressPct: true, workSummary: true, submittedById: true },
  });
  return dprs.map((d) => ({
    id: d.id,
    date: d.date,
    progressPct: new Decimal(d.progressPct).toNumber(),
    workSummary: d.workSummary,
  }));
}

/** Workforce productivity: labour hours + attendance summary for a date range. */
export async function workforceProductivity(opts: {
  companyId: string;
  projectId?: string;
  from: Date;
  to: Date;
}) {
  const attendances = await prisma.workerAttendance.findMany({
    where: {
      companyId: opts.companyId,
      date: { gte: startOfDay(opts.from), lte: endOfDay(opts.to) },
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
    },
    include: { employee: { select: { id: true, name: true, trade: true } } },
  });

  const totalHours = attendances.reduce(
    (s, a) => s.plus(a.hoursWorked ? new Decimal(a.hoursWorked) : new Decimal(0)),
    new Decimal(0),
  );
  const present = attendances.filter((a) => a.status === "PRESENT" || a.status === "OVERTIME").length;
  const halfDays = attendances.filter((a) => a.status === "HALF_DAY").length;
  const absent = attendances.filter((a) => a.status === "ABSENT").length;
  const leave = attendances.filter((a) => a.status === "LEAVE").length;

  return {
    totalRecords: attendances.length,
    totalHours: totalHours.toNumber(),
    present,
    halfDays,
    absent,
    leave,
    attendanceRate: attendances.length > 0
      ? ((present + halfDays * 0.5) / attendances.length) * 100
      : 0,
  };
}

/** Yearly payroll summary — net pay per month. */
export async function payrollSummary(companyId: string, year: number) {
  const periods = await prisma.payrollPeriod.findMany({
    where: { companyId, year },
    orderBy: { month: "asc" },
    select: { month: true, status: true, totalGross: true, totalOvertime: true, totalDeductions: true, totalNet: true },
  });
  return periods.map((p) => ({
    month: p.month,
    status: p.status,
    totalGross: new Decimal(p.totalGross).toNumber(),
    totalOvertime: new Decimal(p.totalOvertime).toNumber(),
    totalDeductions: new Decimal(p.totalDeductions).toNumber(),
    totalNet: new Decimal(p.totalNet).toNumber(),
  }));
}

// ───────────────────────────────────────────────────────────
//  Date helpers
// ───────────────────────────────────────────────────────────

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/**
 * Create a UTC-midnight Date from a date string or Date.
 * Use this for @db.Date columns to avoid timezone shifts where
 * startOfDay() (local midnight) shifts back a day in non-UTC timezones.
 */
function dateOnlyUTC(d: Date | string): Date {
  const s = typeof d === "string" ? d : d.toISOString().slice(0, 10);
  return new Date(s + "T00:00:00.000Z");
}

/**
 * The current IST business date anchored to UTC-midnight — the correct
 * "today" for same-day guards regardless of the process timezone. Without
 * this, `dateOnlyUTC(new Date())` returns the *UTC* date: in the
 * 00:00–05:30 IST window the Indian business day has already rolled to the
 * next day while UTC is still on the prior one, so the server rejects a
 * legit same-day morning attendance mark as "a future date." (IST is fixed
 * UTC+5:30, no DST.)
 */
function todayISTUTC(): Date {
  const istNow = new Date(Date.now() + 5.5 * 3600_000);
  return new Date(istNow.toISOString().slice(0, 10) + "T00:00:00.000Z");
}

/**
 * Combine a date-only Date with a time string (e.g. "09:00" or "09:00:00")
 * into a full datetime. If the time string is already a full ISO datetime,
 * parse it directly. This prevents `new Date("09:00")` → Invalid Date.
 */
export function combineTimeWithDate(baseDate: Date, time: string): Date {
  // If it's already a full datetime (contains 'T' or is ISO format), parse directly
  if (time.includes("T") || /^\d{4}-\d{2}-\d{2}/.test(time)) {
    return new Date(time);
  }
  // Time-only string like "09:00" or "09:00:00" — combine with base date
  const result = new Date(baseDate);
  const parts = time.split(":");
  result.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, Number(parts[2]) || 0, 0);
  return result;
}

function endOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

export function monthRange(year: number, month: number): { startDate: Date; endDate: Date } {
  const startDate = new Date(Date.UTC(year, month - 1, 1));
  const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)); // day 0 of next month = last day of this month
  return { startDate, endDate };
}

// ───────────────────────────────────────────────────────────
//  DPR-Finance Bridge: reconciliation between DPR costs and GL postings
// ───────────────────────────────────────────────────────────

export interface DprFinanceReconciliation {
  dprId: string;
  projectName: string;
  date: string;
  workSummary: string;
  approvalStatus: string;
  // DPR-recorded costs (from material + labor lines)
  dprMaterialCost: string;
  dprLaborCost: string;
  dprTotalCost: string;
  // GL-posted costs linked to this DPR (via sourceDprId)
  postedMaterialIssueCost: string;
  postedProjectCost: string;
  postedTotal: string;
  // Reconciliation
  variance: string; // dprTotalCost - postedTotal
  isPosted: boolean; // costPostedDate is set
  costPostedDate: string | null;
}

/**
 * Get DPR-Finance reconciliation for a company within a date range.
 * Shows each DPR's recorded costs vs the costs actually posted to the GL
 * (via MaterialIssue.sourceDprId and ProjectCost.sourceDprId).
 */
export async function dprFinanceReconciliation(
  companyId: string,
  startDate?: Date,
  endDate?: Date,
): Promise<DprFinanceReconciliation[]> {
  const where: Prisma.DailyProgressReportWhereInput = { companyId };
  if (startDate || endDate) {
    where.date = {};
    if (startDate) where.date.gte = startDate;
    if (endDate) where.date.lte = endDate;
  }

  const dprs = await prisma.dailyProgressReport.findMany({
    where,
    include: {
      project: { select: { name: true } },
      materialLines: { select: { qty: true, unitCost: true } },
      laborLines: { select: { hoursWorked: true, employee: { select: { dailyRate: true } } } },
      materialIssues: { select: { totalAmount: true } },
      projectCosts: { select: { amount: true } },
    },
    orderBy: { date: "desc" },
    take: 100,
  });

  return dprs.map((d) => {
    const dprMaterialCost = d.materialLines.reduce(
      (sum, l) => sum.plus(new Decimal(l.qty).mul(new Decimal(l.unitCost))),
      new Decimal(0),
    );
    const dprLaborCost = d.laborLines.reduce((sum, l) => {
      const rate = l.employee?.dailyRate ?? new Decimal(0);
      return sum.plus(new Decimal(l.hoursWorked).mul(new Decimal(rate)).div(new Decimal(8)));
    }, new Decimal(0));
    const dprTotalCost = dprMaterialCost.plus(dprLaborCost);

    const postedMaterialIssueCost = d.materialIssues.reduce(
      (sum, mi) => sum.plus(new Decimal(mi.totalAmount)),
      new Decimal(0),
    );
    const postedProjectCost = d.projectCosts.reduce(
      (sum, pc) => sum.plus(new Decimal(pc.amount)),
      new Decimal(0),
    );
    const postedTotal = postedMaterialIssueCost.plus(postedProjectCost);

    return {
      dprId: d.id,
      projectName: d.project.name,
      date: d.date.toISOString().slice(0, 10),
      workSummary: d.workSummary,
      approvalStatus: d.approvalStatus,
      dprMaterialCost: dprMaterialCost.toString(),
      dprLaborCost: dprLaborCost.toString(),
      dprTotalCost: dprTotalCost.toString(),
      postedMaterialIssueCost: postedMaterialIssueCost.toString(),
      postedProjectCost: postedProjectCost.toString(),
      postedTotal: postedTotal.toString(),
      variance: dprTotalCost.minus(postedTotal).toString(),
      isPosted: d.costPostedDate != null,
      costPostedDate: d.costPostedDate?.toISOString() ?? null,
    };
  });
}

/**
 * Mark a DPR's costs as posted to the GL. Called after the finance team
 * has created the corresponding MaterialIssue / ProjectCost records linked
 * to this DPR via sourceDprId.
 */
export async function markDprCostPosted(dprId: string, userId?: string) {
  return withSerializableTransaction(async (tx) => {
    const dpr = await tx.dailyProgressReport.findUnique({ where: { id: dprId } });
    if (!dpr) throw new ServiceError("DPR not found", 404);

    // Calculate total posted amount from linked records
    const [materialIssues, projectCosts] = await Promise.all([
      tx.materialIssue.findMany({ where: { sourceDprId: dprId }, select: { totalAmount: true } }),
      tx.projectCost.findMany({ where: { sourceDprId: dprId }, select: { amount: true } }),
    ]);
    const postedAmount =
      materialIssues.reduce((s, mi) => s.plus(new Decimal(mi.totalAmount)), new Decimal(0))
        .plus(projectCosts.reduce((s, pc) => s.plus(new Decimal(pc.amount)), new Decimal(0)));

    const updated = await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: {
        costPostedDate: new Date(),
        costPostedAmount: postedAmount,
      },
    });

    if (userId) {
      await logAction(tx, {
        userId,
        action: "DPR_COST_POSTED",
        entityType: "DailyProgressReport",
        entityId: dprId,
        after: { costPostedDate: updated.costPostedDate?.toISOString(), costPostedAmount: postedAmount.toString() },
      });
    }

    return updated;
  });
}

// ───────────────────────────────────────────────────────────
//  DPR-Finance Bridge — auto-generate MaterialIssue from approved DPR
// ───────────────────────────────────────────────────────────

/**
 * Generate a MaterialIssue from an approved DPR's material lines.
 *
 * Key principle: DPR remains informational; MaterialIssue remains the
 * financial source of truth. This bridge auto-creates a MaterialIssue
 * ONLY when:
 * 1. The DPR is APPROVED (admin approval)
 * 2. No matching MaterialIssue with sourceDprId already exists (dedup guard)
 * 3. Stock is available at the project's site location
 *
 * The generated MaterialIssue is linked back to the DPR via sourceDprId
 * and posts to the GL (WIP debit, Inventory credit).
 */
export async function generateMaterialIssueFromDPR(
  dprId: string,
  userId?: string,
): Promise<{ materialIssueId: string; linesCreated: number; skipped: number } | null> {
  return withStockTransaction(async (tx) => {
    // 1. Load the DPR with material lines
    const dpr = await tx.dailyProgressReport.findUnique({
      where: { id: dprId },
      include: {
        materialLines: { include: { material: { select: { name: true } } } },
        project: { select: { id: true, name: true, companyId: true } },
      },
    });
    if (!dpr) throw new HrError("DPR not found", 404);

    // 2. Only generate from APPROVED DPRs
    if (dpr.approvalStatus !== "APPROVED") {
      throw new HrError(`DPR must be APPROVED to generate MaterialIssue (current: ${dpr.approvalStatus})`, 409);
    }

    // 3. Deduplication guard — check if a MaterialIssue already exists for this DPR
    const existingIssue = await tx.materialIssue.findFirst({
      where: { sourceDprId: dprId },
      select: { id: true },
    });
    if (existingIssue) {
      return null; // Already generated — dedup guard
    }

    // 4. No material lines → nothing to generate
    if (dpr.materialLines.length === 0) {
      return null;
    }

    // 5. Find the project's site location for stock issuance
    const siteLocation = await tx.stockLocation.findFirst({
      where: {
        projectId: dpr.projectId,
        type: "PROJECT_SITE",
        deletedAt: null,
      },
      select: { id: true, name: true },
    });
    if (!siteLocation) {
      throw new HrError(
        `No PROJECT_SITE stock location found for project "${dpr.project.name}". ` +
        `Create a project site location before generating issues from DPRs.`,
        404,
      );
    }

    // 6. Check stock availability for each material line
    let linesCreated = 0;
    let skipped = 0;
    const skippedMaterials: { name: string; qty: Decimal; available: Decimal }[] = [];
    const issueLines: { materialId: string; qty: Decimal; unitCost: Decimal }[] = [];

    for (const dprLine of dpr.materialLines) {
      const stockItem = await tx.stockLocationItem.findUnique({
        where: {
          locationId_materialId: {
            locationId: siteLocation.id,
            materialId: dprLine.materialId,
          },
        },
      });

      if (!stockItem || new Decimal(stockItem.qty).lt(new Decimal(dprLine.qty))) {
        // Skip this line — not enough stock. Track it: a skipped material was
        // reported consumed on the DPR but never posts a movement or cost, so
        // it must surface to a human (not silently drop from project cost).
        skipped++;
        skippedMaterials.push({
          name: dprLine.material?.name ?? dprLine.materialId,
          qty: new Decimal(dprLine.qty),
          available: stockItem ? new Decimal(stockItem.qty) : new Decimal(0),
        });
        continue;
      }

      issueLines.push({
        materialId: dprLine.materialId,
        qty: new Decimal(dprLine.qty),
        unitCost: new Decimal(dprLine.unitCost),
      });
      linesCreated++;
    }

    if (issueLines.length === 0) {
      return { materialIssueId: "", linesCreated: 0, skipped };
    }

    // 7. Create the MaterialIssue
    const totalCost = issueLines.reduce(
      (sum, l) => sum.plus(l.qty.times(l.unitCost)),
      new Decimal(0),
    );

    const materialIssue = await tx.materialIssue.create({
      data: {
        issueNumber: await generateDprIssueNumber(tx, dpr.project.companyId),
        projectId: dpr.projectId,
        fromLocationId: siteLocation.id,
        sourceDprId: dprId,
        issuedById: userId ?? null,
        issueDate: new Date(),
        totalCost,
        totalAmount: totalCost,
        notes: `Auto-generated from DPR ${dpr.date.toISOString().slice(0, 10)}`,
      },
    });

    // 8. Create issue lines + record stock movements
    for (const line of issueLines) {
      await tx.materialIssueLine.create({
        data: {
          materialIssueId: materialIssue.id,
          materialId: line.materialId,
          qty: line.qty,
          unitCost: line.unitCost,
        },
      });

      // Record stock movement (decrement stock)
      await recordMovement(tx, {
        fromLocationId: siteLocation.id,
        materialId: line.materialId,
        movementType: "ISSUE_TO_PROJECT",
        qty: line.qty,
        unitCost: line.unitCost,
        refType: "MaterialIssue",
        refId: materialIssue.id,
        userId,
      });
    }

    // 9. Post to GL (WIP debit, Inventory credit)
    await postMaterialIssue(tx, {
      companyId: dpr.project.companyId,
      materialIssueId: materialIssue.id,
      projectId: dpr.projectId,
      postedById: userId,
      totalCost,
    });

    // Keep the project cost caches honest in the same tx — issue.ts does this
    // for manual issues; the DPR bridge must too, or costPerSqft /
    // totalProjectCost stay stale until the next unrelated mutation.
    await reallocateProjectCosts(tx, dpr.projectId);

    // 10. Mark the DPR's costPostedDate
    await tx.dailyProgressReport.update({
      where: { id: dprId },
      data: { costPostedDate: new Date() },
    });

    // 11. Audit log
    await logAction(tx, {
      userId,
      companyId: dpr.project.companyId,
      action: "DPR_GENERATE_MATERIAL_ISSUE",
      entityType: "DailyProgressReport",
      entityId: dprId,
      after: {
        materialIssueId: materialIssue.id,
        linesCreated,
        skipped,
        totalCost: totalCost.toString(),
      },
    });

    // 12. Surface skipped lines — a DPR material that didn't post (insufficient
    // stock at approval) reported consumption but never hit project cost or the
    // ledger. Notify stock/procurement managers so the shortage is investigated
    // instead of silently dropped from the project's books.
    if (skippedMaterials.length > 0) {
      const names = skippedMaterials
        .map((s) => `${s.name} (needed ${s.qty}, had ${s.available})`)
        .join(", ");
      void emitNotificationEvent({
        eventType: NotificationEventType.LOW_STOCK_ALERT,
        companyId: dpr.project.companyId,
        entityType: "DailyProgressReport",
        entityId: dprId,
        variables: {
          materialName: names,
          currentQty: "0",
          projectId: dpr.projectId,
          projectName: dpr.project.name,
        },
        timestamp: new Date(),
      });
    }

    return { materialIssueId: materialIssue.id, linesCreated, skipped };
  });
}

// ───────────────────────────────────────────────────────────
//  checkExpiringEmploymentTerms — cron sweep: CONTRACT employees whose
//  contractEndDate and PROBATION employees whose probationEndDate fall
//  within the next `daysAhead` days. Emits CONTRACT_EXPIRING /
//  PROBATION_ENDING to HR-managing roles (OWNER/ADMIN/HR_MANAGER),
//  deduped per employee+term within 14 days so the sweep doesn't spam.
// ───────────────────────────────────────────────────────────

export async function checkExpiringEmploymentTerms(daysAhead = 30): Promise<{
  checked: number;
  expiring: number;
  notified: number;
}> {
  const now = new Date();
  const cutoff = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const dedupeSince = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

  const employees = await prisma.employee.findMany({
    where: {
      active: true,
      deletedAt: null,
      OR: [
        { employmentType: "CONTRACT", contractEndDate: { gte: now, lte: cutoff } },
        { employmentType: "PROBATION", probationEndDate: { gte: now, lte: cutoff } },
      ],
    },
    select: {
      id: true,
      name: true,
      companyId: true,
      employmentType: true,
      contractEndDate: true,
      probationEndDate: true,
    },
  });

  let notified = 0;
  for (const emp of employees) {
    const isContract = emp.employmentType === "CONTRACT";
    const endDate = isContract ? emp.contractEndDate : emp.probationEndDate;
    if (!endDate) continue;
    const daysLeft = Math.ceil((endDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
    const eventType = isContract
      ? NotificationEventType.CONTRACT_EXPIRING
      : NotificationEventType.PROBATION_ENDING;

    // De-dupe — skip if the same employee+term notified within 14 days
    const recent = await prisma.inAppNotification.findFirst({
      where: {
        companyId: emp.companyId,
        eventType,
        createdAt: { gte: dedupeSince },
        metadata: { path: ["employeeId"], equals: emp.id },
      },
      select: { id: true },
    });
    if (recent) continue;

    void emitNotificationEvent({
      eventType,
      companyId: emp.companyId,
      entityType: "Employee",
      entityId: emp.id,
      variables: {
        employeeId: emp.id,
        employeeName: emp.name,
        daysLeft: String(daysLeft),
        endDate: endDate.toLocaleDateString("en-IN"),
      },
      timestamp: new Date(),
    });
    notified++;
  }

  return { checked: employees.length, expiring: notified, notified };
}

// ───────────────────────────────────────────────────────────
//  checkExpiringEmployeeDocs — cron sweep: employee attachments
//  (medical certs, licences, safety docs) whose expiresAt falls
//  within the next `daysAhead` days. Emits EMPLOYEE_DOC_EXPIRING
//  to OWNER/ADMIN/HR_MANAGER, deduped per attachment within 14 days.
// ───────────────────────────────────────────────────────────

export async function checkExpiringEmployeeDocs(daysAhead = 30): Promise<{
  checked: number;
  expiring: number;
  notified: number;
}> {
  const now = new Date();
  const cutoff = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const dedupeSince = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

  const docs = await prisma.entityAttachment.findMany({
    where: {
      entityType: "Employee",
      expiresAt: { gte: now, lte: cutoff },
    },
    select: {
      id: true,
      companyId: true,
      entityId: true,
      category: true,
      label: true,
      expiresAt: true,
      createdById: true,
    },
  });
  if (docs.length === 0) return { checked: 0, expiring: 0, notified: 0 };

  // Resolve employee names (a doc for a deleted/inactive employee is noise).
  const employeeIds = [...new Set(docs.map((d) => d.entityId))];
  const employees = await prisma.employee.findMany({
    where: { id: { in: employeeIds }, active: true, deletedAt: null },
    select: { id: true, name: true },
  });
  const nameById = new Map(employees.map((e) => [e.id, e.name]));

  let notified = 0;
  for (const doc of docs) {
    const employeeName = nameById.get(doc.entityId);
    if (!employeeName || !doc.expiresAt) continue;
    const daysLeft = Math.ceil((doc.expiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));

    const recent = await prisma.inAppNotification.findFirst({
      where: {
        companyId: doc.companyId,
        eventType: NotificationEventType.EMPLOYEE_DOC_EXPIRING,
        createdAt: { gte: dedupeSince },
        metadata: { path: ["attachmentId"], equals: doc.id },
      },
      select: { id: true },
    });
    if (recent) continue;

    void emitNotificationEvent({
      eventType: NotificationEventType.EMPLOYEE_DOC_EXPIRING,
      companyId: doc.companyId,
      entityType: "Employee",
      entityId: doc.entityId,
      variables: {
        employeeId: doc.entityId,
        employeeName,
        attachmentId: doc.id,
        docLabel: doc.label ?? doc.category,
        daysLeft: String(daysLeft),
        endDate: doc.expiresAt.toLocaleDateString("en-IN"),
      },
      timestamp: new Date(),
    });
    notified++;
  }

  return { checked: docs.length, expiring: notified, notified };
}

// ─── Attendance regularization — the third self-service pillar ──────────
// The worker says "I forgot to punch" — a real miss, not a payroll fraud.
// The request is auditable intent; approving upserts the actual
// WorkerAttendance row (one row per employee-day), rejecting closes the
// loop with a note. Mirrors the advance-request lifecycle exactly.

export interface RequestAttendanceCorrectionInput {
  employeeId: string;
  companyId: string;
  date: string;                 // YYYY-MM-DD — the day being corrected
  checkIn?: string | null;      // ISO — asked-for punch, null = no punch asked
  checkOut?: string | null;
  status: string;               // PRESENT | HALF_DAY | LATE | OVERTIME
  reason: string;
  actorUserId: string;
}

const CORRECTABLE_STATUSES = new Set(["PRESENT", "HALF_DAY", "LATE", "OVERTIME", "PAID_LEAVE"]);

export async function requestAttendanceCorrection(input: RequestAttendanceCorrectionInput) {
  if (!input.date) throw new HrError("Pick the day to correct", 400);
  if (!CORRECTABLE_STATUSES.has(input.status)) {
    throw new HrError("Attendance corrections can only ask for a worked status", 400);
  }
  if (!input.reason?.trim()) throw new HrError("Give a reason — HR decides on it", 400);

  const employee = await prisma.employee.findFirst({
    where: { id: input.employeeId, companyId: input.companyId, deletedAt: null },
    select: { id: true, active: true, name: true },
  });
  if (!employee) throw new HrError("Employee not found in this company", 404);
  if (!employee.active) throw new HrError("Inactive employees cannot request corrections", 400);

  // Future dates can't be corrected — the day hasn't happened yet.
  // dateOnlyUTC anchors the stored date to UTC-midnight (the @db.Date
  // convention — local-midnight would shift back a day in IST); the
  // guard compares against the IST business day, not UTC.
  const day = dateOnlyUTC(input.date);
  if (day.getTime() > todayISTUTC().getTime()) {
    throw new HrError("Can't correct a day that hasn't happened", 400);
  }

  // One open ask per day — "send it again" isn't a second correction.
  const pending = await prisma.attendanceCorrectionRequest.count({
    where: { employeeId: input.employeeId, date: day, status: "REQUESTED" },
  });
  if (pending > 0) {
    throw new HrError("A correction for this day is already pending — wait for HR", 400);
  }

  const request = await withSerializableTransaction(async (tx) => {
    const request = await tx.attendanceCorrectionRequest.create({
      data: {
        companyId: input.companyId,
        employeeId: input.employeeId,
        date: day,
        requestedCheckIn: input.checkIn ? new Date(input.checkIn) : null,
        requestedCheckOut: input.checkOut ? new Date(input.checkOut) : null,
        requestedStatus: input.status as never,
        reason: input.reason.trim(),
      },
    });
    await logAction(tx, {
      userId: input.actorUserId,
      companyId: input.companyId,
      action: "ATTENDANCE_CORRECTION_REQUEST",
      entityType: "AttendanceCorrectionRequest",
      entityId: request.id,
      after: { date: input.date, status: input.status, reason: input.reason.trim() },
    });
    return request;
  });

  // Tell the approvers — same hr.manage role-set as leave requests; the
  // asker is excluded, the backlog digest is the 48h backstop.
  if (!employee) throw new HrError("Employee not found in this company", 404);
  void emitNotificationEvent({
    eventType: NotificationEventType.ATTENDANCE_CORRECTION_REQUESTED,
    companyId: input.companyId,
    excludeIds: [input.actorUserId],
    entityType: "AttendanceCorrectionRequest",
    entityId: request.id,
    variables: {
      employeeName: employee.name ?? "Employee",
      date: input.date,
      status: input.status.replace(/_/g, " ").toLowerCase(),
      reason: input.reason.trim(),
    },
    timestamp: new Date(),
  });
  return request;
}

/** HR decides: approve upserts the day's WorkerAttendance row (the real fix);
    reject closes the request with a note. Both audit + notify. */
export async function decideAttendanceCorrection(input: {
  requestId: string;
  companyId: string;
  approve: boolean;
  note?: string;
  actorUserId: string;
}) {
  const request = await prisma.attendanceCorrectionRequest.findFirst({
    where: { id: input.requestId, companyId: input.companyId },
    include: { employee: { select: { name: true, userId: true } } },
  });
  if (!request) throw new HrError("Correction request not found", 404);
  if (request.status !== "REQUESTED") {
    throw new HrError(`This request was already ${request.status.toLowerCase()}`, 400);
  }

  return withSerializableTransaction(async (tx) => {
    const claimed = await tx.attendanceCorrectionRequest.updateMany({
      where: { id: request.id, status: "REQUESTED" },
      data: {
        status: input.approve ? "APPROVED" : "REJECTED",
        reviewedById: input.actorUserId,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
      },
    });
    if (claimed.count !== 1) {
      throw new HrError("This request was already decided — refresh to see the current state", 409);
    }
    const updated = await tx.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: request.id } });

    if (input.approve) {
      // A processed/paid period is locked — correcting past payroll rewrites
      // the record the payslip was computed on (attendance-vs-GL drift).
      // Those corrections belong in the NEXT period as an adjustment line.
      await assertAttendancePeriodOpen(request.companyId, request.date, tx);

      // The fix itself — one row per employee-day; upsert writes it cleanly
      // whether the punch was missing entirely or just wrong.
      await tx.workerAttendance.upsert({
        where: { employeeId_date: { employeeId: request.employeeId, date: request.date } },
        create: {
          companyId: request.companyId,
          employeeId: request.employeeId,
          date: request.date,
          status: request.requestedStatus,
          checkIn: request.requestedCheckIn,
          checkOut: request.requestedCheckOut,
          notes: `Corrected via request ${request.id.slice(-6)}: ${request.reason}`,
          recordedById: input.actorUserId,
        },
        update: {
          status: request.requestedStatus,
          checkIn: request.requestedCheckIn,
          checkOut: request.requestedCheckOut,
          notes: `Corrected via request ${request.id.slice(-6)}: ${request.reason}`,
        },
      });
    }

    await logAction(tx, {
      userId: input.actorUserId,
      companyId: input.companyId,
      action: input.approve ? "ATTENDANCE_CORRECTION_APPROVE" : "ATTENDANCE_CORRECTION_REJECT",
      entityType: "AttendanceCorrectionRequest",
      entityId: request.id,
      after: { note: input.note ?? null, employeeId: request.employeeId, date: request.date.toISOString().slice(0, 10) },
    });

    // Tell the worker — the ask had no channel before; the answer should.
    if (request.employee.userId) {
      const { emitNotificationEvent, NotificationEventType } = await import("./notification-event-bus");
      await emitNotificationEvent({
        eventType: NotificationEventType.ATTENDANCE_CORRECTION_DECIDED,
        recipientIds: [request.employee.userId],
        companyId: request.companyId,
        entityType: "AttendanceCorrectionRequest",
        entityId: request.id,
        variables: {
          decision: input.approve ? "APPROVED" : "REJECTED",
          date: request.date.toISOString().slice(0, 10),
          status: request.requestedStatus.replace(/_/g, " ").toLowerCase(),
          note: input.note ?? "",
        },
        timestamp: new Date(),
      }).catch(() => undefined); // notification loss shouldn't roll the decision back
    }

    return updated;
  });
}

/** The worker's own request history — same list as advances/leaves on /m/me. */
export async function listMyAttendanceCorrections(employeeId: string, companyId: string) {
  return prisma.attendanceCorrectionRequest.findMany({
    where: { employeeId, companyId },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: { reviewedBy: { select: { name: true } } },
  });
}

/** Pending queue for HR — the asks needing a decision. */
export async function listPendingAttendanceCorrections(companyId: string, employeeIds?: string[]) {
  return prisma.attendanceCorrectionRequest.findMany({
    where: {
      companyId,
      status: "REQUESTED",
      ...(employeeIds ? { employeeId: { in: employeeIds } } : {}),
    },
    orderBy: { createdAt: "asc" },
    include: {
      employee: { select: { id: true, name: true, designation: true } },
    },
  });
}
