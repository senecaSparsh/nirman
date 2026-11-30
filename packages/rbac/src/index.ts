/**
 * Role-based access control for Nirman Inventory OS.
 *
 * Enterprise-grade 5-tier hierarchy with 13 construction-specific roles.
 *
 * Tier 1 — Executive:     OWNER, ADMIN
 * Tier 2 — Senior Mgmt:   PROJECT_DIRECTOR, FINANCE_HEAD
 * Tier 3 — Middle Mgmt:   PROJECT_MANAGER, PROCUREMENT_MANAGER, HR_MANAGER
 * Tier 4 — Execution:     SITE_ENGINEER, STORE_KEEPER, ACCOUNTANT, SALES_MANAGER
 * Tier 5 — Field:         SUPERVISOR, QAQC_ENGINEER, SECURITY_GUARD
 *
 * Permission model: each module has a `*.view` (read) and
 * `*.manage` (write) permission, plus approval / high-impact actions.
 *
 * Used by:
 *  - API routes via `requirePermission()` / `requireRole()`
 *  - Server Components via `getUserRole()` + `can()`
 *  - Client components via the `usePermissions()` hook / session `role`
 */

export type Role =
  | "OWNER"
  | "ADMIN"
  | "DEVELOPER"
  | "PROJECT_DIRECTOR"
  | "FINANCE_HEAD"
  | "PROJECT_MANAGER"
  | "PROCUREMENT_MANAGER"
  | "HR_MANAGER"
  | "SITE_ENGINEER"
  | "STORE_KEEPER"
  | "ACCOUNTANT"
  | "SALES_MANAGER"
  | "SUPERVISOR"
  | "QAQC_ENGINEER"
  | "SECURITY_GUARD";

export const ALL_ROLES: Role[] = [
  "OWNER",
  "ADMIN",
  "DEVELOPER",
  "PROJECT_DIRECTOR",
  "FINANCE_HEAD",
  "PROJECT_MANAGER",
  "PROCUREMENT_MANAGER",
  "HR_MANAGER",
  "SITE_ENGINEER",
  "STORE_KEEPER",
  "ACCOUNTANT",
  "SALES_MANAGER",
  "SUPERVISOR",
  "QAQC_ENGINEER",
  "SECURITY_GUARD",
];

// ── 5-Tier Delegation Hierarchy ──
// Tier 1: Executive (OWNER/ADMIN) — can create any role below them
// Tier 2: Senior Mgmt (PROJECT_DIRECTOR/FINANCE_HEAD) — can create tier 3-5
// Tier 3: Middle Mgmt (PROJECT_MANAGER/PROCUREMENT_MANAGER/HR_MANAGER) — can create tier 4-5
// Tier 4: Execution (SITE_ENGINEER/STORE_KEEPER/ACCOUNTANT/SALES_MANAGER) — can create tier 5
// Tier 5: Field (SUPERVISOR/QAQC_ENGINEER) — cannot create accounts
//
// A role can only assign roles STRICTLY below it in the hierarchy.
const ROLE_TIER: Record<Role, number> = {
  OWNER: 1,
  ADMIN: 1,
  DEVELOPER: 1,
  PROJECT_DIRECTOR: 2,
  FINANCE_HEAD: 2,
  PROJECT_MANAGER: 3,
  PROCUREMENT_MANAGER: 3,
  HR_MANAGER: 3,
  SITE_ENGINEER: 4,
  STORE_KEEPER: 4,
  ACCOUNTANT: 4,
  SALES_MANAGER: 4,
  SUPERVISOR: 5,
  QAQC_ENGINEER: 5,
  SECURITY_GUARD: 5,
};

/** Numeric tier for a role (1 = top, 5 = bottom). */
export function roleTier(role: string | undefined | null): number {
  const r = normalizeRole(role);
  return ROLE_TIER[r];
}

/**
 * Prettify a raw role key for display when no label is available —
 * "CUSTOM_SITE_LEAD" → "Site Lead", "SITE_ENGINEER" → "Site Engineer".
 */
export function prettifyRoleKey(key: string): string {
  return key
    .replace(/^CUSTOM_/, "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Can the actor create/assign a membership with the target role?
 * Rules:
 *   - The actor must be at a HIGHER tier (lower number) than the target.
 *   - Same-tier cross-assignment is allowed ONLY for the OWNER assigning ADMIN.
 *   - Tier 5 roles cannot create any accounts.
 *   - Nobody can assign their own exact role (no self-cloning).
 */
export function canAssignRole(actorRole: string | undefined | null, targetRole: string | undefined | null): boolean {
  // DEVELOPER is the builder's internal hat — reserved, never assignable to
  // anyone through member/user APIs, and a membership holding it can't be
  // managed through them either.
  if (targetRole === "DEVELOPER") return false;
  const actor = normalizeRole(actorRole);
  const target = normalizeRole(targetRole);
  const actorTier = roleTier(actor);
  const targetTier = roleTier(target);
  // Tier 5 can't create anyone.
  if (actorTier >= 5) return false;
  // Can't assign your own exact role (no self-cloning).
  if (actor === target) return false;
  // Strictly below → always allowed.
  if (actorTier < targetTier) return true;
  // Same tier, different role → only the OWNER may assign another tier-1 role (ADMIN).
  if (actor === "OWNER" && targetTier === 1) return true;
  // Same tier for tiers 2-4 → not allowed (peers can't create peers).
  // Higher tier → never allowed.
  return false;
}

/**
 * Which roles can the actor assign? Used to filter the role dropdown in the
 * "Add member" / "Edit member" UI.
 */
export function assignableRoles(actorRole: string | undefined | null): Role[] {
  // DEVELOPER is the builder's internal hat — never offer it for assignment.
  return ALL_ROLES.filter((r) => r !== "DEVELOPER" && canAssignRole(actorRole, r));
}

/**
 * Can the actor assign a custom role? Custom roles are assignable if the
 * actor can assign the custom role's base role (i.e., the actor is at a
 * higher tier than the custom role's tier).
 */
export function canAssignCustomRole(
  actorRole: string | undefined | null,
  customRoleTier: number,
): boolean {
  const actorTier = roleTier(actorRole);
  // Tier 5 can't assign anyone.
  if (actorTier >= 5) return false;
  // Actor must be at a higher tier (lower number) than the custom role.
  return actorTier < customRoleTier;
}

export interface RoleDef {
  key: Role;
  label: string;
  description: string;
  /** "*" = all permissions; otherwise a list of permission keys. */
  permissions: string[] | "*";
  /** Can this role manage other users' roles? */
  canManageUsers: boolean;
  /** Can this role assign tasks to others? */
  canAssignTasks: boolean;
  /** Can this role create/edit workflows? */
  canManageWorkflows: boolean;
  /** Tier number for display. */
  tier: number;
  /** Category for grouping in UI. */
  category: "Executive" | "Senior Management" | "Middle Management" | "Execution" | "Field";
}

// ── Permission keys ──
export const PERM = {
  // Canvas / workflows
  CANVAS_VIEW: "canvas.view",
  CANVAS_EDIT: "canvas.edit",
  CANVAS_CREATE: "canvas.create",
  // Tasks
  TASKS_VIEW: "tasks.view",
  TASKS_ASSIGN: "tasks.assign",
  TASKS_MANAGE_ALL: "tasks.manageAll",
  // Users
  USERS_VIEW: "users.view",
  USERS_MANAGE: "users.manage",
  // Workflows
  WORKFLOWS_VIEW: "workflows.view",
  WORKFLOWS_MANAGE: "workflows.manage",
  WORKFLOWS_RUN: "workflows.run",
  // Projects
  PROJECTS_VIEW: "projects.view",
  PROJECTS_MANAGE: "projects.manage",
  // Project control / planning — BOQ, WBS, Measurement Book, EVM, budget variance
  BOQ_VIEW: "boq.view",
  BOQ_MANAGE: "boq.manage",
  WBS_VIEW: "wbs.view",
  WBS_MANAGE: "wbs.manage",
  MB_VIEW: "mb.view",
  MB_VERIFY: "mb.verify",
  MB_APPROVE: "mb.approve",
  PROJECT_CONTROL_VIEW: "project_control.view",
  // Inventory (materials + stock)
  INVENTORY_VIEW: "inventory.view",
  INVENTORY_MANAGE: "inventory.manage",
  STOCK_TRANSFER: "stock.transfer",
  STOCK_ISSUE: "stock.issue",
  // Procurement
  PROCUREMENT_VIEW: "procurement.view",
  PROCUREMENT_MANAGE: "procurement.manage",
  PO_APPROVE: "po.approve",
  REQUISITION_CREATE: "requisition.create",
  REQUISITION_APPROVE: "requisition.approve",
  QUOTATION_VIEW: "quotation.view",
  QUOTATION_MANAGE: "quotation.manage",
  // Assets (land + built units + equipment)
  ASSETS_VIEW: "assets.view",
  ASSETS_MANAGE: "assets.manage",
  ASSET_SELL: "asset.sell",
  LAND_PARTITION: "land.partition",
  LEGAL_MANAGE: "legal.manage",
  // Rentals (equipment leasing to customers/projects)
  RENTALS_VIEW: "rentals.view",
  RENTALS_MANAGE: "rentals.manage",
  // Finance
  FINANCE_VIEW: "finance.view",
  FINANCE_MANAGE: "finance.manage",
  EXPENSE_CREATE: "expense.create",
  EXPENSE_APPROVE: "expense.approve",
  // Self-service reimbursement claims — any staff member can file their
  // own claim; narrower than expense.create (which books company spend).
  CLAIM_CREATE: "claim.create",
  // Subcontractor / Work Orders
  WO_MANAGE: "wo.manage",
  RA_SUBMIT: "ra.submit",
  RA_APPROVE: "ra.approve",
  RA_PAY: "ra.pay",
  // Sales
  SALES_VIEW: "sales.view",
  SALES_MANAGE: "sales.manage",
  SALE_CREATE: "sale.create",
  // Company / settings
  COMPANY_MANAGE: "company.manage",
  // HR — workforce, attendance, payroll, DPR
  HR_VIEW: "hr.view",
  ATTENDANCE_LOG: "attendance.log",
  HR_MANAGE: "hr.manage",
  HR_SENSITIVE: "hr.sensitive",
  HR_SIGNING: "hr.signing",
  PAYROLL_VIEW: "payroll.view",
  PAYROLL_MANAGE: "payroll.manage",
  DPR_SUBMIT: "dpr.submit",
  DPR_VIEW: "dpr.view",
  DPR_APPROVE_SUB_ADMIN: "dpr.approve_sub_admin",
  DPR_APPROVE_ADMIN: "dpr.approve_admin",
  // Vehicles
  VEHICLE_VIEW: "vehicle.view",
  VEHICLE_MANAGE: "vehicle.manage",
  // Gate Pass — outbound gate pass with approval workflow
  GATE_PASS_VIEW: "gate_pass.view",
  GATE_PASS_CREATE: "gate_pass.create",
  GATE_PASS_APPROVE: "gate_pass.approve",
  GATE_PASS_EXIT: "gate_pass.exit",     // security guard confirms exit
  GATE_PASS_MANAGE: "gate_pass.manage",  // edit/cancel
  // Generic document attachments — link uploads to any entity
  ATTACHMENT_MANAGE: "attachment.manage",
  // Call tracking & recording
  CALL_VIEW: "call.view",
  CALL_VIEW_ALL: "call.view_all",
  CALL_VIEW_CHILD: "call.view_child_companies",
  CALL_VIEW_FULL_NUMBER: "call.view_full_number",
  CALL_CREATE: "call.create",
  CALL_EDIT: "call.edit",
  CALL_DELETE: "call.delete",
  CALL_MANAGE: "call.manage",
  CALL_RECORDING_LISTEN: "call.recording.listen",
  CALL_RECORDING_DELETE: "call.recording.delete",
  CALL_ANALYTICS: "call.analytics",
  TELEPHONY_VIEW: "telephony.view",
  TELEPHONY_MANAGE: "telephony.manage",
  // Safety — incidents, hazards, inspections
  SAFETY_VIEW: "safety.view",
  SAFETY_MANAGE: "safety.manage",
  // Quality control — NCRs and CAPA
  QC_VIEW: "qc.view",
  QC_MANAGE: "qc.manage",
  // Audit — view audit logs (before/after payloads)
  AUDIT_VIEW: "audit.view",
} as const;

export type Permission = (typeof PERM)[keyof typeof PERM];

export const ALL_PERMISSIONS: string[] = Object.values(PERM);

/**
 * Permission groups by module — used by the permissions UI to show
 * toggles grouped by functional area. Each module has a label, icon
 * name, and the list of permission keys that belong to it.
 */
export const PERMISSION_MODULES: {
  key: string;
  label: string;
  icon: string;
  permissions: string[];
}[] = [
  {
    key: "projects",
    label: "Projects & Planning",
    icon: "HardHat",
    permissions: [PERM.PROJECTS_VIEW, PERM.PROJECTS_MANAGE, PERM.BOQ_VIEW, PERM.BOQ_MANAGE, PERM.WBS_VIEW, PERM.WBS_MANAGE, PERM.MB_VIEW, PERM.MB_VERIFY, PERM.MB_APPROVE, PERM.PROJECT_CONTROL_VIEW],
  },
  {
    key: "inventory",
    label: "Inventory & Stock",
    icon: "Package",
    permissions: [PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE, PERM.STOCK_TRANSFER, PERM.STOCK_ISSUE],
  },
  {
    key: "procurement",
    label: "Procurement",
    icon: "ShoppingCart",
    permissions: [PERM.PROCUREMENT_VIEW, PERM.PROCUREMENT_MANAGE, PERM.PO_APPROVE, PERM.REQUISITION_CREATE, PERM.REQUISITION_APPROVE, PERM.QUOTATION_VIEW, PERM.QUOTATION_MANAGE],
  },
  {
    key: "assets",
    label: "Assets & Land",
    icon: "MapPin",
    permissions: [PERM.ASSETS_VIEW, PERM.ASSETS_MANAGE, PERM.ASSET_SELL, PERM.LAND_PARTITION, PERM.LEGAL_MANAGE, PERM.RENTALS_VIEW, PERM.RENTALS_MANAGE],
  },
  {
    key: "finance",
    label: "Finance & Books",
    icon: "Calculator",
    permissions: [PERM.FINANCE_VIEW, PERM.FINANCE_MANAGE, PERM.EXPENSE_CREATE, PERM.EXPENSE_APPROVE, PERM.CLAIM_CREATE],
  },
  {
    key: "sales",
    label: "Sales",
    icon: "TrendingUp",
    permissions: [PERM.SALES_VIEW, PERM.SALES_MANAGE, PERM.SALE_CREATE],
  },
  {
    key: "hr",
    label: "People & HR",
    icon: "Users",
    permissions: [PERM.HR_VIEW, PERM.ATTENDANCE_LOG, PERM.HR_MANAGE, PERM.HR_SENSITIVE, PERM.HR_SIGNING, PERM.PAYROLL_VIEW, PERM.PAYROLL_MANAGE, PERM.DPR_SUBMIT, PERM.DPR_VIEW, PERM.DPR_APPROVE_SUB_ADMIN, PERM.DPR_APPROVE_ADMIN],
  },
  {
    key: "subcontractor",
    label: "Subcontractors & RA",
    icon: "FileText",
    permissions: [PERM.WO_MANAGE, PERM.RA_SUBMIT, PERM.RA_APPROVE, PERM.RA_PAY],
  },
  {
    key: "vehicles",
    label: "Vehicles",
    icon: "Truck",
    permissions: [PERM.VEHICLE_VIEW, PERM.VEHICLE_MANAGE],
  },
  {
    key: "gate",
    label: "Gate Pass",
    icon: "DoorOpen",
    permissions: [PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_APPROVE, PERM.GATE_PASS_EXIT, PERM.GATE_PASS_MANAGE],
  },
  {
    key: "tasks",
    label: "Tasks & Workflows",
    icon: "CheckSquare",
    permissions: [PERM.TASKS_VIEW, PERM.TASKS_ASSIGN, PERM.TASKS_MANAGE_ALL, PERM.WORKFLOWS_VIEW, PERM.WORKFLOWS_MANAGE, PERM.WORKFLOWS_RUN, PERM.CANVAS_VIEW, PERM.CANVAS_EDIT, PERM.CANVAS_CREATE],
  },
  {
    key: "calls",
    label: "Calls & Telephony",
    icon: "Phone",
    permissions: [PERM.CALL_VIEW, PERM.CALL_VIEW_ALL, PERM.CALL_VIEW_CHILD, PERM.CALL_VIEW_FULL_NUMBER, PERM.CALL_CREATE, PERM.CALL_EDIT, PERM.CALL_DELETE, PERM.CALL_MANAGE, PERM.CALL_RECORDING_LISTEN, PERM.CALL_RECORDING_DELETE, PERM.CALL_ANALYTICS, PERM.TELEPHONY_VIEW, PERM.TELEPHONY_MANAGE],
  },
  {
    key: "admin",
    label: "Admin & Settings",
    icon: "Settings",
    permissions: [PERM.USERS_VIEW, PERM.USERS_MANAGE, PERM.COMPANY_MANAGE, PERM.ATTACHMENT_MANAGE, PERM.AUDIT_VIEW],
  },
  {
    key: "safety",
    label: "Safety",
    icon: "ShieldAlert",
    permissions: [PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE],
  },
  {
    key: "quality",
    label: "Quality Control",
    icon: "ClipboardCheck",
    permissions: [PERM.QC_VIEW, PERM.QC_MANAGE],
  },
];

/**
 * Modules a company can switch off (Settings → Modules). A switched-off
 * module's permissions are removed from every member, so its nav entries,
 * pages and APIs disappear together. Core modules (projects, inventory,
 * procurement, finance, tasks, admin) stay on: other flows depend on them.
 */
export const OPTIONAL_MODULE_KEYS = ["sales", "assets", "hr", "subcontractor", "vehicles", "gate", "safety", "quality", "calls"] as const;
export type OptionalModuleKey = (typeof OPTIONAL_MODULE_KEYS)[number];

/** Starting module set per business type — the owner can change it any time. */
export const MODULE_PRESETS: Record<string, OptionalModuleKey[]> = {
  CONTRACTOR: ["hr", "subcontractor", "vehicles", "gate", "safety", "quality"],
  DEVELOPER: ["sales", "assets", "hr", "subcontractor", "gate", "safety", "quality"],
  TRADER: ["sales", "vehicles", "gate"],
};

export function withoutDisabledModules(permissions: string[], disabledModules: readonly string[] | null | undefined): string[] {
  if (!disabledModules?.length) return permissions;
  const blocked = new Set(
    PERMISSION_MODULES.filter((m) => disabledModules.includes(m.key) && (OPTIONAL_MODULE_KEYS as readonly string[]).includes(m.key)).flatMap((m) => m.permissions),
  );
  return blocked.size ? permissions.filter((p) => !blocked.has(p)) : permissions;
}

export const ROLES: Record<Role, RoleDef> = {
  // ── Tier 1: Executive ──
  OWNER: {
    key: "OWNER",
    label: "Owner",
    description: "Business owner — full access to everything.",
    permissions: "*",
    canManageUsers: true,
    canAssignTasks: true,
    canManageWorkflows: true,
    tier: 1,
    category: "Executive",
  },
  ADMIN: {
    key: "ADMIN",
    label: "System Administrator",
    description: "Full system access — manages users, settings, and all modules.",
    permissions: "*",
    canManageUsers: true,
    canAssignTasks: true,
    canManageWorkflows: true,
    tier: 1,
    category: "Executive",
  },
  DEVELOPER: {
    key: "DEVELOPER",
    label: "Developer",
    description: "Platform developer — full access to everything + receives all user feedback.",
    permissions: "*",
    canManageUsers: true,
    canAssignTasks: true,
    canManageWorkflows: true,
    tier: 1,
    category: "Executive",
  },

  // ── Tier 2: Senior Management ──
  PROJECT_DIRECTOR: {
    key: "PROJECT_DIRECTOR",
    label: "Project Director",
    description: "Oversees multiple projects — strategic decisions, approvals, cost control.",
    permissions: [
      PERM.CANVAS_VIEW, PERM.CANVAS_EDIT, PERM.CANVAS_CREATE,
      PERM.TASKS_VIEW, PERM.TASKS_ASSIGN, PERM.TASKS_MANAGE_ALL,
      PERM.WORKFLOWS_VIEW, PERM.WORKFLOWS_RUN,
      PERM.PROJECTS_VIEW, PERM.PROJECTS_MANAGE,
      PERM.INVENTORY_VIEW,
      PERM.PROCUREMENT_VIEW, PERM.PROCUREMENT_MANAGE, PERM.PO_APPROVE, PERM.REQUISITION_CREATE, PERM.REQUISITION_APPROVE,
      PERM.QUOTATION_VIEW, PERM.QUOTATION_MANAGE,
      PERM.ASSETS_VIEW, PERM.ASSETS_MANAGE, PERM.RENTALS_VIEW, PERM.RENTALS_MANAGE,
      PERM.BOQ_VIEW, PERM.BOQ_MANAGE, PERM.WBS_VIEW, PERM.WBS_MANAGE,
      PERM.MB_VIEW, PERM.MB_VERIFY, PERM.MB_APPROVE,
      PERM.PROJECT_CONTROL_VIEW,
      PERM.FINANCE_VIEW, PERM.CLAIM_CREATE,
      PERM.HR_VIEW, PERM.DPR_VIEW, PERM.DPR_APPROVE_SUB_ADMIN, PERM.DPR_APPROVE_ADMIN,
      PERM.WO_MANAGE, PERM.RA_APPROVE,
      PERM.VEHICLE_VIEW,
      PERM.USERS_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_APPROVE, PERM.GATE_PASS_MANAGE,
      PERM.LEGAL_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_VIEW_ALL, PERM.CALL_VIEW_CHILD, PERM.CALL_VIEW_FULL_NUMBER,
      PERM.CALL_CREATE, PERM.CALL_EDIT, PERM.CALL_ANALYTICS,
      PERM.TELEPHONY_VIEW,
      PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE,
      PERM.QC_VIEW, PERM.QC_MANAGE,
      PERM.AUDIT_VIEW,
    ],
    canManageUsers: false,
    canAssignTasks: true,
    canManageWorkflows: false,
    tier: 2,
    category: "Senior Management",
  },
  FINANCE_HEAD: {
    key: "FINANCE_HEAD",
    label: "Finance Head / CFO",
    description: "Manages all finance — payments, payroll, GL, approvals, cost control.",
    permissions: [
      PERM.FINANCE_VIEW, PERM.FINANCE_MANAGE, PERM.EXPENSE_CREATE, PERM.EXPENSE_APPROVE, PERM.CLAIM_CREATE,
      PERM.PROJECTS_VIEW,
      PERM.PROCUREMENT_VIEW,
      PERM.QUOTATION_VIEW,
      PERM.SALES_VIEW,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.PROJECT_CONTROL_VIEW,
      PERM.HR_VIEW, PERM.HR_SENSITIVE, PERM.PAYROLL_VIEW, PERM.PAYROLL_MANAGE, PERM.DPR_VIEW,
      PERM.RA_APPROVE, PERM.RA_PAY,
      PERM.VEHICLE_VIEW,
      PERM.USERS_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_APPROVE,
      PERM.LEGAL_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_ANALYTICS,
      PERM.AUDIT_VIEW,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 2,
    category: "Senior Management",
  },

  // ── Tier 3: Middle Management ──
  PROJECT_MANAGER: {
    key: "PROJECT_MANAGER",
    label: "Project Manager",
    description: "Manages a project — procurement, inventory, tasks, DPR sub-admin approval.",
    permissions: [
      PERM.CANVAS_VIEW, PERM.CANVAS_EDIT, PERM.CANVAS_CREATE,
      PERM.TASKS_VIEW, PERM.TASKS_ASSIGN, PERM.TASKS_MANAGE_ALL,
      PERM.WORKFLOWS_VIEW, PERM.WORKFLOWS_RUN,
      PERM.PROJECTS_VIEW, PERM.PROJECTS_MANAGE,
      PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE, PERM.STOCK_TRANSFER, PERM.STOCK_ISSUE,
      PERM.PROCUREMENT_VIEW, PERM.PROCUREMENT_MANAGE, PERM.PO_APPROVE, PERM.REQUISITION_CREATE, PERM.REQUISITION_APPROVE,
      PERM.QUOTATION_VIEW, PERM.QUOTATION_MANAGE,
      PERM.ASSETS_VIEW, PERM.ASSETS_MANAGE, PERM.RENTALS_VIEW, PERM.RENTALS_MANAGE,
      PERM.BOQ_VIEW, PERM.BOQ_MANAGE, PERM.WBS_VIEW, PERM.WBS_MANAGE,
      PERM.MB_VIEW, PERM.MB_VERIFY, PERM.MB_APPROVE, PERM.PROJECT_CONTROL_VIEW,
      PERM.FINANCE_VIEW, PERM.EXPENSE_CREATE, PERM.CLAIM_CREATE,
      PERM.HR_VIEW, PERM.HR_MANAGE, PERM.DPR_VIEW, PERM.DPR_SUBMIT, PERM.DPR_APPROVE_SUB_ADMIN,
      PERM.WO_MANAGE, PERM.RA_SUBMIT,
      PERM.VEHICLE_VIEW, PERM.VEHICLE_MANAGE,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_APPROVE, PERM.GATE_PASS_MANAGE,
      PERM.LEGAL_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_VIEW_ALL, PERM.CALL_VIEW_FULL_NUMBER,
      PERM.CALL_CREATE, PERM.CALL_EDIT, PERM.CALL_ANALYTICS,
      PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE,
      PERM.QC_VIEW, PERM.QC_MANAGE,
    ],
    canManageUsers: false,
    canAssignTasks: true,
    canManageWorkflows: true,
    tier: 3,
    category: "Middle Management",
  },
  PROCUREMENT_MANAGER: {
    key: "PROCUREMENT_MANAGER",
    label: "Procurement Manager",
    description: "Manages purchasing — suppliers, quotes, POs, requisitions.",
    permissions: [
      PERM.PROJECTS_VIEW,
      PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE,
      PERM.PROCUREMENT_VIEW, PERM.PROCUREMENT_MANAGE, PERM.PO_APPROVE, PERM.REQUISITION_CREATE, PERM.REQUISITION_APPROVE,
      PERM.QUOTATION_VIEW, PERM.QUOTATION_MANAGE,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.PROJECT_CONTROL_VIEW,
      PERM.FINANCE_VIEW, PERM.CLAIM_CREATE,
      PERM.VEHICLE_VIEW, PERM.VEHICLE_MANAGE,
      PERM.TASKS_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_APPROVE, PERM.GATE_PASS_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_CREATE, PERM.CALL_EDIT,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 3,
    category: "Middle Management",
  },
  HR_MANAGER: {
    key: "HR_MANAGER",
    label: "HR Manager",
    description: "Manages workforce — employees, attendance, payroll, DPRs.",
    permissions: [
      PERM.HR_VIEW, PERM.HR_MANAGE, PERM.HR_SENSITIVE, PERM.HR_SIGNING, PERM.CLAIM_CREATE,
      PERM.PAYROLL_VIEW, PERM.PAYROLL_MANAGE,
      PERM.DPR_VIEW, PERM.DPR_SUBMIT, PERM.DPR_APPROVE_SUB_ADMIN,
      PERM.PROJECTS_VIEW,
      PERM.INVENTORY_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.PROJECT_CONTROL_VIEW,
      PERM.USERS_VIEW, PERM.USERS_MANAGE,
      PERM.TASKS_VIEW,
      PERM.GATE_PASS_VIEW,
      PERM.CALL_VIEW, PERM.CALL_CREATE, PERM.CALL_EDIT,
    ],
    canManageUsers: true,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 3,
    category: "Middle Management",
  },

  // ── Tier 4: Execution ──
  SITE_ENGINEER: {
    key: "SITE_ENGINEER",
    label: "Site Engineer",
    description: "Site supervision — DPR submission, material issue, stock view, tasks.",
    permissions: [
      PERM.PROJECTS_VIEW,
      PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE, PERM.STOCK_ISSUE,
      PERM.PROCUREMENT_VIEW, PERM.REQUISITION_CREATE,
      PERM.QUOTATION_VIEW,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.MB_VERIFY, PERM.PROJECT_CONTROL_VIEW,
      PERM.HR_VIEW, PERM.ATTENDANCE_LOG, PERM.DPR_VIEW, PERM.DPR_SUBMIT,
      PERM.TASKS_VIEW, PERM.CLAIM_CREATE,
      PERM.VEHICLE_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_CREATE, PERM.CALL_EDIT,
      PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE,
      PERM.QC_VIEW,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 4,
    category: "Execution",
  },
  STORE_KEEPER: {
    key: "STORE_KEEPER",
    label: "Store Keeper",
    description: "Warehouse management — stock receipt, transfers, issues, inventory.",
    permissions: [
      PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE, PERM.STOCK_TRANSFER, PERM.STOCK_ISSUE,
      PERM.PROCUREMENT_VIEW, PERM.REQUISITION_CREATE,
      PERM.QUOTATION_VIEW,
      PERM.PROJECTS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.PROJECT_CONTROL_VIEW,
      PERM.VEHICLE_VIEW, PERM.VEHICLE_MANAGE,
      PERM.TASKS_VIEW, PERM.CLAIM_CREATE,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_EXIT, PERM.GATE_PASS_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_CREATE, PERM.CALL_EDIT,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 4,
    category: "Execution",
  },
  ACCOUNTANT: {
    key: "ACCOUNTANT",
    label: "Accountant",
    description: "Bookkeeping — payments, invoices, expenses, bank reconciliation.",
    permissions: [
      PERM.FINANCE_VIEW, PERM.FINANCE_MANAGE, PERM.EXPENSE_CREATE, PERM.CLAIM_CREATE,
      PERM.PROJECTS_VIEW,
      PERM.PROCUREMENT_VIEW,
      PERM.QUOTATION_VIEW,
      PERM.SALES_VIEW,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.PROJECT_CONTROL_VIEW,
      PERM.HR_VIEW, PERM.PAYROLL_VIEW, PERM.DPR_VIEW,
      PERM.RA_PAY,
      PERM.VEHICLE_VIEW,
      PERM.GATE_PASS_VIEW,
      PERM.AUDIT_VIEW,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 4,
    category: "Execution",
  },
  SALES_MANAGER: {
    key: "SALES_MANAGER",
    label: "Sales Manager",
    description: "Manages sales — customers, asset sales, quotations, portal listings.",
    permissions: [
      PERM.SALES_VIEW, PERM.SALES_MANAGE, PERM.SALE_CREATE, PERM.CLAIM_CREATE,
      PERM.ASSETS_VIEW, PERM.ASSETS_MANAGE, PERM.ASSET_SELL, PERM.RENTALS_VIEW, PERM.RENTALS_MANAGE,
      PERM.PROJECTS_VIEW,
      PERM.QUOTATION_VIEW, PERM.QUOTATION_MANAGE,
      PERM.TASKS_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_MANAGE,
      PERM.CALL_VIEW, PERM.CALL_VIEW_FULL_NUMBER, PERM.CALL_CREATE, PERM.CALL_EDIT,
      PERM.CALL_RECORDING_LISTEN, PERM.CALL_ANALYTICS,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 4,
    category: "Execution",
  },

  // ── Tier 5: Field ──
  SUPERVISOR: {
    key: "SUPERVISOR",
    label: "Supervisor",
    description: "Site supervision — views data, submits DPRs, basic stock updates.",
    permissions: [
      PERM.CANVAS_VIEW,
      PERM.TASKS_VIEW,
      PERM.PROJECTS_VIEW,
      PERM.INVENTORY_VIEW, PERM.INVENTORY_MANAGE, PERM.STOCK_TRANSFER, PERM.STOCK_ISSUE,
      PERM.PROCUREMENT_VIEW, PERM.REQUISITION_CREATE,
      PERM.QUOTATION_VIEW,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.MB_VERIFY, PERM.PROJECT_CONTROL_VIEW,
      PERM.HR_VIEW, PERM.ATTENDANCE_LOG, PERM.DPR_VIEW, PERM.DPR_SUBMIT,
      PERM.CLAIM_CREATE,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_CREATE, PERM.GATE_PASS_EXIT,
      PERM.CALL_VIEW, PERM.CALL_CREATE, PERM.CALL_EDIT,
      PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 5,
    category: "Field",
  },
  QAQC_ENGINEER: {
    key: "QAQC_ENGINEER",
    label: "QA/QC Engineer",
    description: "Quality assurance — inspections, DPR review, material verification.",
    permissions: [
      PERM.PROJECTS_VIEW,
      PERM.INVENTORY_VIEW,
      PERM.PROCUREMENT_VIEW, PERM.REQUISITION_CREATE,
      PERM.QUOTATION_VIEW,
      PERM.ASSETS_VIEW, PERM.RENTALS_VIEW,
      PERM.BOQ_VIEW, PERM.WBS_VIEW, PERM.MB_VIEW, PERM.MB_VERIFY, PERM.PROJECT_CONTROL_VIEW,
      PERM.HR_VIEW, PERM.DPR_VIEW, PERM.DPR_SUBMIT,
      PERM.TASKS_VIEW, PERM.CLAIM_CREATE,
      PERM.GATE_PASS_VIEW,
      PERM.CALL_VIEW, PERM.CALL_CREATE,
      PERM.SAFETY_VIEW, PERM.SAFETY_MANAGE,
      PERM.QC_VIEW, PERM.QC_MANAGE,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 5,
    category: "Field",
  },
  SECURITY_GUARD: {
    key: "SECURITY_GUARD",
    label: "Security Guard",
    description: "Gate security — verifies vehicles against approved gate passes and confirms exits.",
    permissions: [
      PERM.PROJECTS_VIEW,
      PERM.TASKS_VIEW,
      PERM.GATE_PASS_VIEW, PERM.GATE_PASS_EXIT,
      PERM.VEHICLE_VIEW,
      PERM.SAFETY_VIEW,
      PERM.CALL_VIEW, PERM.CALL_CREATE,
      PERM.CLAIM_CREATE,
    ],
    canManageUsers: false,
    canAssignTasks: false,
    canManageWorkflows: false,
    tier: 5,
    category: "Field",
  },
};

export const ROLE_LIST: RoleDef[] = ALL_ROLES.map((r) => ROLES[r]);

/** Roles grouped by category for UI display. */
export const ROLES_BY_CATEGORY: Record<RoleDef["category"], RoleDef[]> = {
  Executive: ROLE_LIST.filter((r) => r.category === "Executive"),
  "Senior Management": ROLE_LIST.filter((r) => r.category === "Senior Management"),
  "Middle Management": ROLE_LIST.filter((r) => r.category === "Middle Management"),
  Execution: ROLE_LIST.filter((r) => r.category === "Execution"),
  Field: ROLE_LIST.filter((r) => r.category === "Field"),
};

/**
 * Normalize an arbitrary string to a valid Role.
 * Falls back to the LEAST-privileged role (SUPERVISOR),
 * so a corrupted role string never grants broad access.
 *
 * For custom roles (key starts with "CUSTOM_"), the caller should
 * resolve the base role via `resolveCustomRoleBase()` and pass the
 * custom role's permissions as overrides to `hasPermission`.
 */
export function normalizeRole(raw: string | undefined | null): Role {
  if (raw && raw in ROLES) return raw as Role;
  // Custom roles are not in the ROLES map — fall back to SUPERVISOR.
  // The actual permission resolution happens in getUserPermissions()
  // which looks up the custom role's base role + permissions from the DB.
  return "SUPERVISOR";
}

/** Check if a role string is a custom role (starts with "CUSTOM_"). */
export function isCustomRole(role: string | undefined | null): boolean {
  return !!role && role.startsWith("CUSTOM_");
}

/**
 * Check if a role has a specific permission. Honors the default role
 * matrix plus any additive `RolePermission` overrides passed in.
 */
export function hasPermission(
  role: string | undefined | null,
  permission: string,
  overrides?: string[],
): boolean {
  const r = normalizeRole(role);
  const def = ROLES[r];
  if (def.permissions === "*") return true;
  if (def.permissions.includes(permission)) return true;
  if (overrides && overrides.includes(permission)) return true;
  return false;
}

export function holdsPermission(
  role: string | undefined | null,
  permission: string,
  overrides?: string[],
): boolean {
  if (isCustomRole(role)) return !!overrides?.includes(permission);
  return hasPermission(role, permission, overrides);
}

/** Check if a role is at least a manager-level role (tier 3 or above). */
export function isManagerOrAbove(role: string | undefined | null): boolean {
  const r = normalizeRole(role);
  return roleTier(r) <= 3;
}

/** Check if a role can manage users. */
export function canManageUsers(role: string | undefined | null): boolean {
  return ROLES[normalizeRole(role)].canManageUsers;
}

/** Check if a role can assign tasks. */
export function canAssignTasks(role: string | undefined | null): boolean {
  return ROLES[normalizeRole(role)].canAssignTasks;
}

/** Check if a role can manage workflows. */
export function canManageWorkflows(role: string | undefined | null): boolean {
  return ROLES[normalizeRole(role)].canManageWorkflows;
}

/**
 * Return the full effective permission list for a role, merged with
 * any additive overrides.
 */
export function effectivePermissions(
  role: string | undefined | null,
  overrides?: string[],
): string[] {
  const r = normalizeRole(role);
  const def = ROLES[r];
  if (def.permissions === "*") return ALL_PERMISSIONS;
  const set = new Set<string>(def.permissions);
  if (overrides) for (const p of overrides) set.add(p);
  return Array.from(set);
}

/**
 * Roles allowed to approve purchase orders / requisitions.
 */
export const APPROVER_ROLES: Role[] = ["OWNER", "ADMIN", "PROJECT_DIRECTOR", "PROJECT_MANAGER", "PROCUREMENT_MANAGER"];

/** Can a role approve procurement (POs + requisitions)? */
export function canApproveProcurement(role: string | undefined | null): boolean {
  return hasPermission(role, PERM.PO_APPROVE) || hasPermission(role, PERM.REQUISITION_APPROVE);
}

export function canDoOwnerOnly(ownRole: string | undefined | null): boolean {
  return ownRole === "OWNER";
}

export function canManageDelegationOf(
  actorOwnRole: string | undefined | null,
  targetRole: string | undefined | null,
): boolean {
  if (targetRole === "OWNER") return actorOwnRole === "OWNER";
  return actorOwnRole === "OWNER" || actorOwnRole === "ADMIN";
}

export function delegatedAuthorityRole(role: string | undefined | null): string {
  if (role === "OWNER" || role === "DEVELOPER") return "ADMIN";
  return role ?? "SUPERVISOR";
}

/**
 * Approval rank for purchase orders: an owner's delegate approves at ADMIN
 * rank, otherwise the highest rank of the own role and each delegator's role.
 * A rank input only, never a permission source: ADMIN holds every permission,
 * so it must not stand in for a delegate's own role.
 */
export function poApprovalRoleFor(ownRole: string | undefined | null, delegatorRoles: string[]): Role {
  let best = normalizeRole(ownRole);
  for (const d of delegatorRoles) {
    const dr = normalizeRole(delegatedAuthorityRole(d));
    if (roleTier(dr) < roleTier(best)) best = dr;
  }
  return best;
}

const DELEGABLE_PERMISSIONS: string[] = [
  PERM.PO_APPROVE,
  PERM.REQUISITION_APPROVE,
  PERM.EXPENSE_APPROVE,
  PERM.DPR_APPROVE_SUB_ADMIN,
  PERM.DPR_APPROVE_ADMIN,
  PERM.RA_APPROVE,
  PERM.MB_APPROVE,
  PERM.GATE_PASS_APPROVE,
  PERM.PROCUREMENT_VIEW,
  PERM.QUOTATION_VIEW,
  PERM.PROJECTS_VIEW,
  PERM.FINANCE_VIEW,
  PERM.DPR_VIEW,
  PERM.MB_VIEW,
  PERM.GATE_PASS_VIEW,
];

export function delegableApprovalPermissions(): string[] {
  return [...DELEGABLE_PERMISSIONS];
}

/**
 * Permissions on one project: the global list plus the built-in role of a
 * project assignment there. Never a stand-in for a custom role.
 */
export function permissionsWithScopedRole(globalPerms: string[], scopedRole: string | null | undefined): string[] {
  if (!scopedRole) return [...globalPerms];
  return [...new Set([...globalPerms, ...effectivePermissions(normalizeRole(scopedRole))])];
}

/** Permissions only the OWNER may put on a role: company settings, payroll, user management and land subdivision. */
export const OWNER_LEVEL_PERMISSIONS: string[] = [PERM.COMPANY_MANAGE, PERM.PAYROLL_MANAGE, PERM.USERS_MANAGE, PERM.LAND_PARTITION];

export function grantsOwnerLevel(permissions: string[]): boolean {
  return permissions.some((p) => OWNER_LEVEL_PERMISSIONS.includes(p));
}

export function canManageOwnerLevelRole(ownRole: string | undefined | null, permissions: string[]): boolean {
  return ownRole === "OWNER" || !grantsOwnerLevel(permissions);
}

/** Approval rank for a custom role's purchase orders: the manager limit if it holds PO approval, else none. */
export function customPoApprovalRole(permissions: string[]): Role {
  return permissions.includes(PERM.PO_APPROVE) ? "PROJECT_MANAGER" : "SUPERVISOR";
}

/** Everything a custom role grants: its base role's matrix plus its own list (scratch roles: the list alone). */
export function customRoleGrantedPermissions(role: { baseRole: string | null; permissions: string[] }): string[] {
  return role.baseRole ? effectivePermissions(role.baseRole, role.permissions) : role.permissions;
}

export type ScopeChoice = "COMPANY" | "DEPARTMENT" | "PROJECT";

/** Built-in roles that may hold company-wide access by explicit choice. Owner and admin are always company-wide. */
export const COMPANY_SCOPE_ROLES: string[] = ["PROJECT_DIRECTOR", "FINANCE_HEAD", "ACCOUNTANT"];

/**
 * Scope types a membership may hold. `scopeRole` is the built-in role, or a
 * custom role's base role (null for a scratch role, which never gets
 * company-wide access).
 */
export function allowedScopeTypes(scopeRole: string | null | undefined): ScopeChoice[] {
  if (scopeRole === "OWNER" || scopeRole === "ADMIN") return ["COMPANY"];
  if (scopeRole && COMPANY_SCOPE_ROLES.includes(scopeRole)) return ["COMPANY", "PROJECT", "DEPARTMENT"];
  return ["PROJECT", "DEPARTMENT"];
}

/** Scope pre-selected in the add-member form. Null means the person chooses, which is how company-wide stays explicit. */
export function suggestedScopeType(scopeRole: string | null | undefined): ScopeChoice | null {
  if (scopeRole === "OWNER" || scopeRole === "ADMIN") return "COMPANY";
  if (scopeRole && COMPANY_SCOPE_ROLES.includes(scopeRole)) return null;
  return "PROJECT";
}

/** Map legacy roles to new roles for backward compatibility. */
const LEGACY_ROLE_MAP: Record<string, Role> = {
  MANAGER: "PROJECT_MANAGER",
  SALES: "SALES_MANAGER",
};

/** Migrate a legacy role string to the new role system. */
export function migrateRole(raw: string | undefined | null): Role | null {
  if (!raw) return null;
  if (raw in ROLES) return raw as Role;
  if (raw in LEGACY_ROLE_MAP) return LEGACY_ROLE_MAP[raw] ?? null;
  return null;
}

/** Visual metadata for each built-in role (color, label, icon name). */
export const ROLE_META: Record<Role, { color: string; label: string; icon: string }> = {
  OWNER: { color: "var(--color-ink-500)", label: "Owner", icon: "Crown" },
  ADMIN: { color: "var(--color-ink-500)", label: "Admin", icon: "Shield" },
  DEVELOPER: { color: "var(--color-ink-500)", label: "Developer", icon: "Code" },
  PROJECT_DIRECTOR: { color: "var(--color-go)", label: "Project Director", icon: "UserCog" },
  FINANCE_HEAD: { color: "var(--color-go)", label: "Finance Head", icon: "UserCog" },
  PROJECT_MANAGER: { color: "var(--color-go)", label: "Project Manager", icon: "UserCog" },
  PROCUREMENT_MANAGER: { color: "var(--color-signal)", label: "Procurement Manager", icon: "CircleDot" },
  HR_MANAGER: { color: "var(--color-signal)", label: "HR Manager", icon: "CircleDot" },
  SITE_ENGINEER: { color: "var(--color-signal)", label: "Site Engineer", icon: "CircleDot" },
  STORE_KEEPER: { color: "var(--color-signal)", label: "Store Keeper", icon: "CircleDot" },
  ACCOUNTANT: { color: "var(--color-signal)", label: "Accountant", icon: "CircleDot" },
  SALES_MANAGER: { color: "var(--color-signal)", label: "Sales Manager", icon: "CircleDot" },
  SUPERVISOR: { color: "var(--color-signal)", label: "Supervisor", icon: "CircleDot" },
  QAQC_ENGINEER: { color: "var(--color-signal)", label: "QA/QC Engineer", icon: "CircleDot" },
  SECURITY_GUARD: { color: "var(--color-signal)", label: "Security Guard", icon: "ShieldCheck" },
};
