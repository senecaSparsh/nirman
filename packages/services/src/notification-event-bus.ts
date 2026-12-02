/**
 * Notification Event Bus — centralized event-driven notification system.
 *
 * Event types span procurement, sales, inventory, HR/DPR, finance,
 * equipment, quality, petty cash, gate pass, land, and legal workflows.
 * Events are emitted by service functions and dispatched to notification
 * handlers that send WhatsApp/email/in-app messages based on user
 * preferences.
 *
 * In-app bell entries are created immediately per event. External-channel
 * sends go through PENDING NotificationLog rows, where a 5-minute window
 * batches bursts for the same user+event type into a single summarized
 * send. Urgency levels (IMMEDIATE/DAILY/WEEKLY) control whether the
 * quiet-hours gate (10 PM – 7 AM IST) applies at flush time.
 */

import { prisma, type Prisma } from "@nirman/db";
import { resolveScopeType } from "./rbac";
import { sendPushToUser } from "./push";

/**
 * Compute the IST hour (0-23.999...) from a UTC date.
 * Pure function — no DB access, no `new Date()` side effect.
 *
 * IST = UTC + 5:30. The result is wrapped to [0, 24).
 */
export function getIstHour(date: Date): number {
  return (date.getUTCHours() + 5 + 30 / 60) % 24;
}

/**
 * Check if an IST hour falls within quiet hours (10 PM - 7 AM IST).
 * Pure function — no DB access.
 */
export function isQuietHour(istHour: number): boolean {
  return istHour >= 22 || istHour < 7;
}

/** Check if current time is within quiet hours (10 PM - 7 AM IST) */
export function isWithinQuietHours(): boolean {
  return isQuietHour(getIstHour(new Date()));
}

/** 30+ event types across the app's workflows */
export enum NotificationEventType {
  // Procurement (10)
  REQUISITION_SUBMITTED = "REQUISITION_SUBMITTED",
  REQUISITION_APPROVED = "REQUISITION_APPROVED",
  REQUISITION_REJECTED = "REQUISITION_REJECTED",
  REQUISITION_CONVERTED_TO_PO = "REQUISITION_CONVERTED_TO_PO",
  PO_CREATED = "PO_CREATED",
  PO_APPROVED = "PO_APPROVED",
  PO_REJECTED = "PO_REJECTED",
  PO_ORDERED = "PO_ORDERED",
  GOODS_RECEIVED = "GOODS_RECEIVED",
  SUPPLIER_PAYMENT_DUE = "SUPPLIER_PAYMENT_DUE",
  MSME_CLIFF_WARNING = "MSME_CLIFF_WARNING",
  STATUTORY_DUE = "STATUTORY_DUE",
  LOW_STOCK_ALERT = "LOW_STOCK_ALERT",

  // Sales (6)
  SALE_CREATED = "SALE_CREATED",
  LEAD_CREATED = "LEAD_CREATED",
  SALE_PAYMENT_RECEIVED = "SALE_PAYMENT_RECEIVED",
  SALE_PAYMENT_DUE = "SALE_PAYMENT_DUE",
  SALE_CANCELLED = "SALE_CANCELLED",
  CUSTOMER_DEPOSIT_RECEIVED = "CUSTOMER_DEPOSIT_RECEIVED",
  UNIT_LISTING_SYNCED = "UNIT_LISTING_SYNCED",

  // Platform — instant feedback from any user (screenshot + voice + text)
  FEEDBACK_SUBMITTED = "FEEDBACK_SUBMITTED",

  // Inventory (5)
  STOCK_TRANSFER_CREATED = "STOCK_TRANSFER_CREATED",
  APPROVAL_BACKLOG = "APPROVAL_BACKLOG",
  BOOKS_RECON_FAILED = "BOOKS_RECON_FAILED",
  RERA_VALIDITY_EXPIRING = "RERA_VALIDITY_EXPIRING",
  RATE_CONTRACT_EXPIRING = "RATE_CONTRACT_EXPIRING",
  STOCK_TRANSFER_STALE = "STOCK_TRANSFER_STALE",
  STOCK_ISSUE_CREATED = "STOCK_ISSUE_CREATED",
  // Just-crossed signal: cumulative issues of a material to a project pushed
  // past its BOQ estimate on this transaction. Soft warn — never blocks.
  MATERIAL_OVER_ISSUE = "MATERIAL_OVER_ISSUE",
  STOCK_COUNT_DUE = "STOCK_COUNT_DUE",
  SCRAP_GENERATED = "SCRAP_GENERATED",
  MATERIAL_PRICE_CHANGE = "MATERIAL_PRICE_CHANGE",

  // HR/DPR (5)
  DPR_SUBMITTED = "DPR_SUBMITTED",
  DPR_SUB_ADMIN_APPROVED = "DPR_SUB_ADMIN_APPROVED",
  DPR_APPROVED = "DPR_APPROVED",
  DPR_REJECTED = "DPR_REJECTED",
  PAYROLL_PROCESSED = "PAYROLL_PROCESSED",
  PAYROLL_ZERO_GROSS = "PAYROLL_ZERO_GROSS",
  LEAVE_SUBMITTED = "LEAVE_SUBMITTED",
  LEAVE_APPROVED = "LEAVE_APPROVED",
  LEAVE_REJECTED = "LEAVE_REJECTED",
  ATTENDANCE_CORRECTION_DECIDED = "ATTENDANCE_CORRECTION_DECIDED",
  ATTENDANCE_CORRECTION_REQUESTED = "ATTENDANCE_CORRECTION_REQUESTED",
  ADVANCE_REQUESTED = "ADVANCE_REQUESTED",
  CLAIM_SUBMITTED = "CLAIM_SUBMITTED",
  CLAIM_APPROVED = "CLAIM_APPROVED",
  CLAIM_REJECTED = "CLAIM_REJECTED",
  CLAIM_PAID = "CLAIM_PAID",
  CO_SUBMITTED = "CO_SUBMITTED",
  CO_APPROVED = "CO_APPROVED",
  CO_REJECTED = "CO_REJECTED",
  QUOTE_APPROVED = "QUOTE_APPROVED",
  CONTRACT_EXPIRING = "CONTRACT_EXPIRING",
  PROBATION_ENDING = "PROBATION_ENDING",
  EMPLOYEE_DOC_EXPIRING = "EMPLOYEE_DOC_EXPIRING",

  // Finance (3)
  EXPENSE_CREATED = "EXPENSE_CREATED",
  EXPENSE_APPROVED = "EXPENSE_APPROVED",
  EXPENSE_REJECTED = "EXPENSE_REJECTED",
  PROJECT_COST_ADDED = "PROJECT_COST_ADDED",
  GL_ENTRY_POSTED = "GL_ENTRY_POSTED",
  SUPPLIER_INVOICE_SUBMITTED = "SUPPLIER_INVOICE_SUBMITTED",

  // Equipment (4)
  EQUIPMENT_MAINTENANCE_DUE = "EQUIPMENT_MAINTENANCE_DUE",
  EQUIPMENT_ASSIGNED = "EQUIPMENT_ASSIGNED",
  EQUIPMENT_SOLD = "EQUIPMENT_SOLD",
  EQUIPMENT_RETIRED = "EQUIPMENT_RETIRED",

  // Quality — NCR/CAPA (3)
  NCR_RAISED = "NCR_RAISED",
  CAPA_DUE = "CAPA_DUE",
  CAPA_OVERDUE = "CAPA_OVERDUE",

  // Petty Cash (2)
  PETTY_CASH_LOW_BALANCE = "PETTY_CASH_LOW_BALANCE",
  PETTY_CASH_TOPUP = "PETTY_CASH_TOPUP",

  // Gate Pass (4)
  GATE_PASS_SUBMITTED = "GATE_PASS_SUBMITTED",
  GATE_PASS_APPROVED = "GATE_PASS_APPROVED",
  GATE_PASS_REJECTED = "GATE_PASS_REJECTED",
  GATE_PASS_EXITED = "GATE_PASS_EXITED",

  // Land (6)
  LAND_PURCHASE_CREATED = "LAND_PURCHASE_CREATED",
  LAND_PARTITIONED = "LAND_PARTITIONED",
  TENANCY_CREATED = "TENANCY_CREATED",
  TENANCY_TERMINATED = "TENANCY_TERMINATED",
  RENOVATION_COMPLETED = "RENOVATION_COMPLETED",
  LEASE_EXPIRY_WARNING = "LEASE_EXPIRY_WARNING",
  RENT_DUE_REMINDER = "RENT_DUE_REMINDER",
  RENT_ESCALATION_APPLIED = "RENT_ESCALATION_APPLIED",
  LAND_PAYMENT_DUE = "LAND_PAYMENT_DUE",

  // Legal / Compliance (1)
  LEGAL_DOC_EXPIRING = "LEGAL_DOC_EXPIRING",
  VEHICLE_COMPLIANCE_EXPIRING = "VEHICLE_COMPLIANCE_EXPIRING",
  FUEL_VARIANCE_FLAGGED = "FUEL_VARIANCE_FLAGGED",

  // Tasks (3)
  TASK_ASSIGNED = "TASK_ASSIGNED",
  TASK_COMPLETED = "TASK_COMPLETED",
  TASK_BLOCKED = "TASK_BLOCKED",
}

export const ALL_EVENT_TYPES = Object.values(NotificationEventType);

export type NotificationUrgency = "IMMEDIATE" | "DAILY" | "WEEKLY";
export type NotificationChannel = "WHATSAPP" | "EMAIL" | "IN_APP" | "SMS";

/** Default urgency per event type */
export const EVENT_URGENCY: Record<NotificationEventType, NotificationUrgency> = {
  // Procurement — approvals are immediate, rest are daily
  [NotificationEventType.REQUISITION_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.REQUISITION_APPROVED]: "IMMEDIATE",
  [NotificationEventType.REQUISITION_REJECTED]: "IMMEDIATE",
  [NotificationEventType.REQUISITION_CONVERTED_TO_PO]: "DAILY",
  [NotificationEventType.PO_CREATED]: "IMMEDIATE",
  [NotificationEventType.PO_APPROVED]: "IMMEDIATE",
  [NotificationEventType.PO_REJECTED]: "IMMEDIATE",
  [NotificationEventType.PO_ORDERED]: "DAILY",
  [NotificationEventType.GOODS_RECEIVED]: "DAILY",
  [NotificationEventType.SUPPLIER_PAYMENT_DUE]: "IMMEDIATE",
  [NotificationEventType.MSME_CLIFF_WARNING]: "IMMEDIATE",
  [NotificationEventType.STATUTORY_DUE]: "IMMEDIATE",
  [NotificationEventType.LOW_STOCK_ALERT]: "DAILY",

  // Sales
  [NotificationEventType.SALE_CREATED]: "IMMEDIATE",
  [NotificationEventType.LEAD_CREATED]: "IMMEDIATE",
  [NotificationEventType.SALE_PAYMENT_RECEIVED]: "IMMEDIATE",
  [NotificationEventType.SALE_PAYMENT_DUE]: "IMMEDIATE",
  [NotificationEventType.SALE_CANCELLED]: "DAILY",
  [NotificationEventType.CUSTOMER_DEPOSIT_RECEIVED]: "IMMEDIATE",
  [NotificationEventType.UNIT_LISTING_SYNCED]: "WEEKLY",
  [NotificationEventType.FEEDBACK_SUBMITTED]: "IMMEDIATE",

  // Inventory
  [NotificationEventType.STOCK_TRANSFER_CREATED]: "DAILY",
  [NotificationEventType.STOCK_TRANSFER_STALE]: "DAILY",
  [NotificationEventType.APPROVAL_BACKLOG]: "DAILY",
  [NotificationEventType.BOOKS_RECON_FAILED]: "DAILY",
  [NotificationEventType.RERA_VALIDITY_EXPIRING]: "WEEKLY",
  [NotificationEventType.RATE_CONTRACT_EXPIRING]: "WEEKLY",
  [NotificationEventType.STOCK_ISSUE_CREATED]: "DAILY",
  [NotificationEventType.MATERIAL_OVER_ISSUE]: "IMMEDIATE",
  [NotificationEventType.STOCK_COUNT_DUE]: "DAILY",
  [NotificationEventType.SCRAP_GENERATED]: "DAILY",
  [NotificationEventType.MATERIAL_PRICE_CHANGE]: "WEEKLY",

  // HR/DPR
  [NotificationEventType.DPR_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.DPR_SUB_ADMIN_APPROVED]: "IMMEDIATE",
  [NotificationEventType.DPR_APPROVED]: "IMMEDIATE",
  [NotificationEventType.DPR_REJECTED]: "IMMEDIATE",
  [NotificationEventType.PAYROLL_PROCESSED]: "DAILY",
  [NotificationEventType.PAYROLL_ZERO_GROSS]: "IMMEDIATE",
  [NotificationEventType.LEAVE_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.LEAVE_APPROVED]: "IMMEDIATE",
  [NotificationEventType.LEAVE_REJECTED]: "IMMEDIATE",
  [NotificationEventType.ATTENDANCE_CORRECTION_DECIDED]: "IMMEDIATE",
  [NotificationEventType.ATTENDANCE_CORRECTION_REQUESTED]: "IMMEDIATE",
  [NotificationEventType.ADVANCE_REQUESTED]: "IMMEDIATE",
  [NotificationEventType.CLAIM_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.CLAIM_APPROVED]: "IMMEDIATE",
  [NotificationEventType.CLAIM_REJECTED]: "IMMEDIATE",
  [NotificationEventType.CLAIM_PAID]: "IMMEDIATE",
  [NotificationEventType.CO_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.CO_APPROVED]: "IMMEDIATE",
  [NotificationEventType.CO_REJECTED]: "IMMEDIATE",
  [NotificationEventType.QUOTE_APPROVED]: "IMMEDIATE",
  [NotificationEventType.CONTRACT_EXPIRING]: "DAILY",
  [NotificationEventType.PROBATION_ENDING]: "DAILY",
  [NotificationEventType.EMPLOYEE_DOC_EXPIRING]: "DAILY",
  [NotificationEventType.EXPENSE_APPROVED]: "IMMEDIATE",
  [NotificationEventType.EXPENSE_REJECTED]: "IMMEDIATE",

  // Finance
  [NotificationEventType.EXPENSE_CREATED]: "DAILY",
  // A supplier bill landing for approval — routine finance queue, not
  // urgent enough to interrupt (the /approvals digest surfaces it).
  [NotificationEventType.SUPPLIER_INVOICE_SUBMITTED]: "DAILY",
  [NotificationEventType.PROJECT_COST_ADDED]: "DAILY",
  [NotificationEventType.GL_ENTRY_POSTED]: "WEEKLY",

  // Equipment
  [NotificationEventType.EQUIPMENT_MAINTENANCE_DUE]: "IMMEDIATE",
  [NotificationEventType.EQUIPMENT_ASSIGNED]: "DAILY",
  [NotificationEventType.EQUIPMENT_SOLD]: "DAILY",
  [NotificationEventType.EQUIPMENT_RETIRED]: "DAILY",

  // Quality — NCR/CAPA
  [NotificationEventType.NCR_RAISED]: "IMMEDIATE",
  [NotificationEventType.CAPA_DUE]: "IMMEDIATE",
  [NotificationEventType.CAPA_OVERDUE]: "IMMEDIATE",

  // Petty Cash
  [NotificationEventType.PETTY_CASH_LOW_BALANCE]: "DAILY",
  [NotificationEventType.PETTY_CASH_TOPUP]: "DAILY",

  // Gate Pass — all immediate (approvals + exit confirmation)
  [NotificationEventType.GATE_PASS_SUBMITTED]: "IMMEDIATE",
  [NotificationEventType.GATE_PASS_APPROVED]: "IMMEDIATE",
  [NotificationEventType.GATE_PASS_REJECTED]: "IMMEDIATE",
  [NotificationEventType.GATE_PASS_EXITED]: "IMMEDIATE",

  // Land
  [NotificationEventType.LAND_PURCHASE_CREATED]: "DAILY",
  [NotificationEventType.LAND_PARTITIONED]: "DAILY",
  [NotificationEventType.TENANCY_CREATED]: "IMMEDIATE",
  [NotificationEventType.TENANCY_TERMINATED]: "DAILY",
  [NotificationEventType.RENOVATION_COMPLETED]: "DAILY",
  [NotificationEventType.LEASE_EXPIRY_WARNING]: "IMMEDIATE",
  [NotificationEventType.RENT_DUE_REMINDER]: "IMMEDIATE",
  [NotificationEventType.RENT_ESCALATION_APPLIED]: "DAILY",
  [NotificationEventType.LAND_PAYMENT_DUE]: "IMMEDIATE",

  // Legal / Compliance
  [NotificationEventType.LEGAL_DOC_EXPIRING]: "IMMEDIATE",
  [NotificationEventType.VEHICLE_COMPLIANCE_EXPIRING]: "IMMEDIATE",
  [NotificationEventType.FUEL_VARIANCE_FLAGGED]: "IMMEDIATE",

  // Tasks — a personal assignment ping; the assignee should hear now, not
  // in a digest (the work may be due today). Completion/blocked close the
  // loop for the assigner — blocked especially needs unblocking now.
  [NotificationEventType.TASK_ASSIGNED]: "IMMEDIATE",
  [NotificationEventType.TASK_COMPLETED]: "IMMEDIATE",
  [NotificationEventType.TASK_BLOCKED]: "IMMEDIATE",
};

export interface NotificationEvent {
  eventType: NotificationEventType;
  companyId: string;
  /** Explicit recipients. When non-empty, REPLACES role resolution entirely —
   *  use for personal/sensitive notices that must not broadcast by role. */
  recipientIds?: (string | null | undefined)[];
  /** Additional recipients UNIONED with role-resolved recipients — e.g. the
   *  submitter of an entity being approved, whose role may not subscribe to
   *  this event type. */
  extraRecipientIds?: (string | null | undefined)[];
  /** Users to exclude from the final set — typically the actor who triggered
   *  the event (they don't need a "you did X" ping). */
  excludeIds?: (string | null | undefined)[];
  /** Entity context for the notification */
  entityType?: string;
  entityId?: string;
  /** Template variables for rendering */
  variables: Record<string, string>;
  /** When the event occurred */
  timestamp: Date;
  /** Optional: suppress repeats of an identical alert (same user, eventType,
   *  link and rendered message) emitted within this many minutes. Use for
   *  warning-state events that re-fire while a condition persists (e.g. a
   *  payroll draft regenerated daily) — a changed message still re-alerts. */
  dedupeWindowMinutes?: number;
}

/**
 * Map an entity type to the app's MOBILE route path (`/m/...`).
 *
 * Notifications link straight to the mobile route — the dominant surface for
 * field staff. On desktop the notification bell resolves each link through
 * `resolveLinkForSurface` at render time (`desktopPath` in the route
 * manifest), so a desktop click lands on the desktop page. A `/m/...` URL
 * opened directly on a wide screen still renders the mobile UI — the
 * SurfaceAdapter never reverse-redirects — which keeps stored push links
 * safe on every device.
 *
 * Entities without a mobile detail page point at their mobile LIST route and
 * appear in MOBILE_LIST_ONLY below (the ID is not appended).
 */
const ENTITY_ROUTE_MAP: Record<string, string> = {
  PurchaseOrder: "/m/procurement",
  MaterialRequisition: "/m/requisitions",
  GatePass: "/m/gate-pass",
  DailyProgressReport: "/m/dprs",
  RaBill: "/m/work-orders",
  ExpenseClaim: "/m/expense-claims",
  Expense: "/m/expenses",
  SupplierInvoice: "/m/accounts",
  // Desktop-only inbox — office roles are the recipients; mobile falls
  // back to rendering the desktop page, which is correct for them.
  Feedback: "/feedback",
  SupplierPayment: "/m/supplier-payments",
  GoodsReceipt: "/m/procurement",
  MeasurementBookEntry: "/m/measurement-book",
  SubcontractorWorkOrder: "/m/work-orders",
  VendorQuote: "/m/quotations",
  QuotationRequest: "/m/quotations",
  Sale: "/m/sales",
  Lead: "/m/leads",
  StockMovement: "/m/stock",
  MaterialIssue: "/m/material-issues",
  StockTransfer: "/m/transfers",
  ChangeOrder: "/m/change-orders",
  NonConformanceReport: "/m/quality-control/ncr",
  SafetyIncident: "/m/safety/incidents",
  PayrollPeriod: "/m/books/payroll",
  LeaveRequest: "/m/hr/leaves",
  AttendanceCorrectionRequest: "/m/me",
  LandPurchase: "/m/land",
  LandParcel: "/m/land",
  BuiltUnit: "/m/units",
  Project: "/m/projects",
  ProjectCost: "/m/accounts",
  AssetSale: "/m/sales",
  MaterialSale: "/m/material-sales",
  Tenancy: "/m/rentals",
  Equipment: "/m/equipment",
  EquipmentAssignment: "/m/equipment",
  Capa: "/m/quality-control",
  PettyCashFloat: "/m/petty-cash",
  PettyCashTopUp: "/m/petty-cash",
  RenovationProject: "/m/projects",
  Task: "/m/site/tasks",
  StockCount: "/m/stock-counts",
  ApprovalQueue: "/m/pulse/approvals",
  BooksHealth: "/health-books",
  Employee: "/m/hr/employees",
};

/**
 * Entity types that only have a list page on mobile (no detail page).
 * For these, entityLink returns the list page without appending the ID.
 */
const LIST_ONLY_ENTITIES = new Set([
  "GatePass",
  "Capa",
  "PettyCashFloat",
  "PettyCashTopUp",
  "RenovationProject",
  "SupplierInvoice",
  "Feedback",
  "SupplierPayment",
  "ProjectCost",
  "StockMovement",
  "PayrollPeriod",
  // entityId is the bill's own id, but the mobile detail route expects the
  // parent work-order id — link to the list instead of a 404 detail.
  "RaBill",
  "GoodsReceipt",
  // Leave requests have no mobile detail page — link to the leave list.
  "LeaveRequest",
  // The land detail route is keyed on LandPurchase id, not LandParcel id —
  // linking a parcel id would 404. Send to the land list instead.
  "LandParcel",
  // The equipment detail route is keyed on Equipment id, not
  // EquipmentAssignment id — linking an assignment id would 404.
  "EquipmentAssignment",
  // Tasks are expandable cards inside /m/site/tasks — no detail route.
  "Task",
]);

function entityLink(entityType?: string, entityId?: string): string | null {
  if (!entityType || !entityId) return null;
  const base = ENTITY_ROUTE_MAP[entityType];
  if (base) {
    // List-only entities: return the list page without appending the ID
    if (LIST_ONLY_ENTITIES.has(entityType)) return base;
    return `${base}/${entityId}`;
  }
  // Unknown entity type → no link (a guessed route would 404)
  return null;
}

/**
 * Metadata on NotificationLog rows is stored as a stringified JSON value
 * (double-encoded) for historical reasons; rows written elsewhere may hold a
 * plain object. This reader tolerates both.
 */
export function parseNotificationMetadata(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/**
 * Emit a notification event. This is the main entry point called by
 * service functions after a mutation.
 *
 * Delivery model:
 * - InAppNotification (the bell) is created immediately for every recipient
 *   with IN_APP enabled — one row per event, always. The bell is a passive
 *   list, so quiet hours and batching do NOT apply to it.
 * - Each external channel still owed gets a PENDING NotificationLog, which
 *   `processPendingNotifications` flushes (respecting quiet hours via the
 *   `urgency` stored in metadata). Batching merges bursts of the same
 *   user+eventType within 5 minutes into that pending log — the log's message
 *   is updated to summarize ("latest message (+N more)") so no event is lost.
 * - A recipient with only IN_APP gets a SENT audit row — delivered already,
 *   nothing left for the flush to do.
 */
export async function emitNotificationEvent(event: NotificationEvent): Promise<void> {
  try {
    // Resolve recipients: explicit list replaces role resolution entirely;
    // otherwise role-resolved ∪ extraRecipientIds, minus excludeIds.
    const explicit = (event.recipientIds ?? []).filter((id): id is string => Boolean(id));
    const extra = (event.extraRecipientIds ?? []).filter((id): id is string => Boolean(id));
    const excluded = new Set((event.excludeIds ?? []).filter((id): id is string => Boolean(id)));

    let resolved: string[];
    if (explicit.length > 0) {
      resolved = [...explicit, ...extra];
    } else {
      resolved = [...(await resolveRecipients(event)), ...extra];
    }
    const recipientIds = [...new Set(resolved)].filter((id) => !excluded.has(id));
    if (recipientIds.length === 0) return;

    const urgency = EVENT_URGENCY[event.eventType] ?? "DAILY";
    const title = humanize(event.eventType);
    const message = renderEventMessage(event);
    const link = entityLink(event.entityType, event.entityId);
    const baseMetadata = {
      ...event.variables,
      entityType: event.entityType,
      entityId: event.entityId,
      urgency,
      title,
    };

    // One batched prefs query for all recipients (avoids N+1 per user)
    const allPrefs = await prisma.notificationPreference.findMany({
      where: {
        companyId: event.companyId,
        eventType: event.eventType,
        userId: { in: recipientIds },
      },
    });
    const prefsByUser = new Map<string, typeof allPrefs>();
    for (const p of allPrefs) {
      const list = prefsByUser.get(p.userId) ?? [];
      list.push(p);
      prefsByUser.set(p.userId, list);
    }

    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);

    // Optional content dedupe — one query resolves which recipients already
    // got this identical alert inside the window (warning-state events that
    // re-emit while a condition persists).
    let dedupedUsers: Set<string> | null = null;
    if (event.dedupeWindowMinutes) {
      const recent = await prisma.inAppNotification.findMany({
        where: {
          companyId: event.companyId,
          userId: { in: recipientIds },
          eventType: event.eventType,
          message,
          link,
          createdAt: { gte: new Date(Date.now() - event.dedupeWindowMinutes * 60_000) },
        },
        select: { userId: true },
      });
      dedupedUsers = new Set(recent.map((r) => r.userId));
    }

    for (const userId of recipientIds) {
      if (dedupedUsers?.has(userId)) continue;
      const userPrefs = prefsByUser.get(userId) ?? [];
      // No preference rows → default is IN_APP only (external is opt-in).
      const channels: NotificationChannel[] = userPrefs.length > 0
        ? userPrefs.filter((p) => p.enabled).map((p) => p.channel as NotificationChannel)
        : ["IN_APP"];
      if (channels.length === 0) continue; // user disabled everything

      // Bell entry — immediate, one per event, never batched or deferred.
      if (channels.includes("IN_APP")) {
        await prisma.inAppNotification.create({
          data: {
            companyId: event.companyId,
            userId,
            eventType: event.eventType,
            title,
            message,
            link,
            metadata: baseMetadata as Prisma.InputJsonValue,
          },
        }).catch(() => {
          // Best-effort — don't fail the event bus if InAppNotification creation fails
        });

        // Web push mirrors the bell — an active PushSubscription is itself the
        // opt-in (the user explicitly granted permission + subscribed via the
        // settings toggle), so no separate channel pref is needed. Push buzzes
        // the device, so unlike the passive bell it respects quiet hours for
        // non-IMMEDIATE events; the bell entry above still records everything.
        // `tag` = eventType so a burst of same-type pushes collapses into one
        // shade entry instead of stacking.
        if (urgency === "IMMEDIATE" || !isWithinQuietHours()) {
          void sendPushToUser(userId, {
            title,
            body: message,
            href: link ?? "/m/home",
            tag: event.eventType,
          }).catch(() => {});
        }
      }

      const external = channels.filter((c) => c !== "IN_APP");

      if (external.length === 0) {
        // Fully delivered in-app — SENT audit row keeps stats honest and
        // stays out of the pending-flush queue.
        await prisma.notificationLog.create({
          data: {
            companyId: event.companyId,
            userId,
            eventType: event.eventType,
            channel: "IN_APP",
            status: "SENT",
            sentAt: new Date(),
            recipient: userId,
            message,
            metadata: { ...baseMetadata, channels } as Prisma.InputJsonValue,
          },
        });
        continue;
      }

      // External channels still owed. Merge into an existing pending log for
      // the same user+eventType within 5 min — the burst becomes ONE send
      // carrying the latest message plus a count, instead of N sends (or
      // silently dropped events).
      const recentBatch = await prisma.notificationLog.findFirst({
        where: {
          companyId: event.companyId,
          userId,
          eventType: event.eventType,
          status: "PENDING",
          createdAt: { gte: fiveMinAgo },
        },
        orderBy: { createdAt: "desc" },
      });

      if (recentBatch) {
        const existingMeta = parseNotificationMetadata(recentBatch.metadata);
        const batchCount = Number(existingMeta._batchCount ?? 1) + 1;
        await prisma.notificationLog.update({
          where: { id: recentBatch.id },
          data: {
            message: `${message} (+${batchCount - 1} more)`,
            metadata: JSON.stringify({
              ...existingMeta,
              ...event.variables,
              _batchCount: batchCount,
            }),
          },
        });
        continue;
      }

      await prisma.notificationLog.create({
        data: {
          companyId: event.companyId,
          userId,
          eventType: event.eventType,
          channel: external[0] as string,
          status: "PENDING",
          recipient: userId,
          message,
          metadata: { ...baseMetadata, channels: external } as Prisma.InputJsonValue,
        },
      });
    }
  } catch (err) {
    // Notifications are best-effort — never fail the parent transaction
    console.error("[notification-event-bus] Failed to emit event:", err);
  }
}

/**
 * Resolve which users should receive a notification for a given event.
 * Based on role: OWNER/ADMIN get all, MANAGER gets procurement+DPR+finance,
 * SUPERVISOR gets inventory+DPR, SALES gets sales, ACCOUNTANT gets finance.
 */
async function resolveRecipients(event: NotificationEvent): Promise<string[]> {
  const memberships = await prisma.userCompany.findMany({
    // Live members only — a terminated membership (or a soft-deleted
    // company) must not keep receiving this company's events on a device
    // that still works.
    where: { companyId: event.companyId, active: true, company: { deletedAt: null } },
    include: { user: { select: { id: true, active: true } }, scopes: true },
  });

  // Events tied to a project should only reach project-scoped members whose
  // scope covers it — otherwise a site engineer at Tower A gets pings for
  // every other site's transfers, POs and scrap.
  const eventProjectId = await resolveEventProjectId(event);

  // ── H1 subject wall ── events about an H1 employee (leave, claims,
  // payroll, contract milestones) must not broadcast that person's name or
  // details to below-top recipients — the roster wall in scopeWhere is
  // meaningless if the bell channel leaks "Vardaan Kumar filed 3 days of
  // leave" to every hr.manage holder. Mirrors isTopLevelViewer: a member
  // qualifies via a worn tier-1 hat or by holding an H1 record themselves.
  const subjectLevel = await resolveProtectedEmployeeLevel(event);
  let topLevelUserIds: Set<string> | null = null;
  if (subjectLevel === 1) {
    const h1Employees = await prisma.employee.findMany({
      where: {
        companyId: event.companyId,
        hierarchyLevel: 1,
        deletedAt: null,
        userId: { in: memberships.map((m) => m.userId) },
      },
      select: { userId: true },
    });
    const h1UserIds = new Set(h1Employees.map((e) => e.userId));
    topLevelUserIds = new Set(
      memberships
        .filter((m) => {
          const worn = m.activeRole && [m.role, ...(m.secondaryRoles ?? [])].includes(m.activeRole)
            ? m.activeRole
            : m.role;
          return ["OWNER", "ADMIN", "DEVELOPER"].includes(worn) || (m.userId ? h1UserIds.has(m.userId) : false);
        })
        .map((m) => m.user.id),
    );
  }

  return memberships
    .filter((m) => m.user.active)
    .filter((m) => shouldRoleReceiveEvent(m.role, event.eventType))
    .filter((m) => {
      if (!eventProjectId) return true;
      if (resolveScopeType(m) !== "PROJECT") return true;
      return m.scopes.some((s) => s.scopeKind === "PROJECT" && s.projectId === eventProjectId);
    })
    .filter((m) => (topLevelUserIds ? topLevelUserIds.has(m.user.id) : true))
    .map((m) => m.user.id);
}

/**
 * Resolve the hierarchy level of the employee an event is ABOUT, when the
 * entity carries a subject employee. Returns null when the entity has no
 * employee subject (POs, stock, projects…) — no wall applies.
 */
async function resolveProtectedEmployeeLevel(event: NotificationEvent): Promise<number | null> {
  const { entityType, entityId, companyId } = event;
  if (!entityType || !entityId) return null;
  const level = (e: { hierarchyLevel: number | null } | null | undefined) => e?.hierarchyLevel ?? null;
  try {
    switch (entityType) {
      case "LeaveRequest": {
        const r = await prisma.leaveRequest.findUnique({
          where: { id: entityId },
          select: { employee: { select: { hierarchyLevel: true } } },
        });
        return level(r?.employee);
      }
      case "EmployeeAdvance": {
        const r = await prisma.employeeAdvance.findUnique({
          where: { id: entityId },
          select: { employee: { select: { hierarchyLevel: true } } },
        });
        return level(r?.employee);
      }
      case "AttendanceCorrectionRequest": {
        const r = await prisma.attendanceCorrectionRequest.findUnique({
          where: { id: entityId },
          select: { employee: { select: { hierarchyLevel: true } } },
        });
        return level(r?.employee);
      }
      case "ExpenseClaim": {
        const r = await prisma.expenseClaim.findUnique({
          where: { id: entityId },
          select: {
            claimant: {
              select: { employees: { where: { companyId }, select: { hierarchyLevel: true }, take: 1 } },
            },
          },
        });
        return level(r?.claimant.employees[0]);
      }
      case "PayrollLine": {
        const r = await prisma.payrollLine.findUnique({
          where: { id: entityId },
          select: { employee: { select: { hierarchyLevel: true } } },
        });
        return level(r?.employee);
      }
      case "WorkerAttendance": {
        const r = await prisma.workerAttendance.findUnique({
          where: { id: entityId },
          select: { employee: { select: { hierarchyLevel: true } } },
        });
        return level(r?.employee);
      }
      case "Employee": {
        const r = await prisma.employee.findUnique({
          where: { id: entityId },
          select: { hierarchyLevel: true },
        });
        return level(r);
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Resolve the project an event belongs to, if any. Entities without a project
 * (or unresolvable ones) return null → role-based delivery unchanged.
 */
async function resolveEventProjectId(event: NotificationEvent): Promise<string | null> {
  const { entityType, entityId } = event;
  if (!entityType || !entityId) return null;
  try {
    switch (entityType) {
      case "VendorQuote": {
        const q = await prisma.vendorQuote.findUnique({
          where: { id: entityId },
          select: { requisition: { select: { projectId: true } } },
        });
        return q?.requisition?.projectId ?? null;
      }
      case "StockTransfer": {
        const t = await prisma.stockTransfer.findUnique({
          where: { id: entityId },
          select: { fromLocation: { select: { projectId: true } }, toLocation: { select: { projectId: true } } },
        });
        return t?.fromLocation?.projectId ?? t?.toLocation?.projectId ?? null;
      }
      case "StockMovement": {
        const mv = await prisma.stockMovement.findUnique({
          where: { id: entityId },
          select: { fromLocation: { select: { projectId: true } }, toLocation: { select: { projectId: true } } },
        });
        return mv?.fromLocation?.projectId ?? mv?.toLocation?.projectId ?? null;
      }
      default: {
        const model = EVENT_PROJECT_MODELS[entityType];
        if (!model) return null;
        const delegate = (prisma as unknown as Record<string, { findUnique: (a: unknown) => Promise<{ projectId: string | null } | null> } | undefined>)[model];
        if (!delegate) return null;
        const row = await delegate.findUnique({ where: { id: entityId }, select: { projectId: true } });
        return row?.projectId ?? null;
      }
    }
  } catch {
    return null;
  }
}

/** entityType → Prisma delegate for entities carrying a direct projectId. */
const EVENT_PROJECT_MODELS: Record<string, string> = {
  MaterialRequisition: "materialRequisition",
  PurchaseOrder: "purchaseOrder",
  DailyProgressReport: "dailyProgressReport",
  MaterialIssue: "materialIssue",
  ExpenseClaim: "expenseClaim",
  MeasurementBookEntry: "measurementBookEntry",
  GatePass: "gatePass",
  SubcontractorWorkOrder: "subcontractorWorkOrder",
  NonConformanceReport: "nonConformanceReport",
  SafetyIncident: "safetyIncident",
  ChangeOrder: "changeOrder",
  RaBill: "raBill",
  MaterialSale: "materialSale",
  Sale: "materialSale",
  Lead: "lead",
};

const PROCUREMENT_EVENTS = new Set([
  NotificationEventType.REQUISITION_SUBMITTED,
  NotificationEventType.REQUISITION_APPROVED,
  NotificationEventType.REQUISITION_REJECTED,
  NotificationEventType.REQUISITION_CONVERTED_TO_PO,
  NotificationEventType.PO_CREATED,
  NotificationEventType.PO_APPROVED,
  NotificationEventType.PO_REJECTED,
  NotificationEventType.PO_ORDERED,
  NotificationEventType.GOODS_RECEIVED,
  NotificationEventType.SUPPLIER_PAYMENT_DUE,
  NotificationEventType.LOW_STOCK_ALERT,
]);
const SALES_EVENTS = new Set([
  NotificationEventType.SALE_CREATED,
  NotificationEventType.LEAD_CREATED,
  NotificationEventType.SALE_PAYMENT_RECEIVED,
  NotificationEventType.SALE_PAYMENT_DUE,
  NotificationEventType.SALE_CANCELLED,
  NotificationEventType.CUSTOMER_DEPOSIT_RECEIVED,
  NotificationEventType.UNIT_LISTING_SYNCED,
]);
const DPR_EVENTS = new Set([
  NotificationEventType.DPR_SUBMITTED,
  NotificationEventType.DPR_SUB_ADMIN_APPROVED,
  NotificationEventType.DPR_APPROVED,
  NotificationEventType.DPR_REJECTED,
]);
const FINANCE_EVENTS = new Set([
  NotificationEventType.EXPENSE_CREATED,
  NotificationEventType.PROJECT_COST_ADDED,
  NotificationEventType.GL_ENTRY_POSTED,
  NotificationEventType.PAYROLL_PROCESSED,
  NotificationEventType.PAYROLL_ZERO_GROSS,
  NotificationEventType.SUPPLIER_PAYMENT_DUE,
  NotificationEventType.SUPPLIER_INVOICE_SUBMITTED,
  NotificationEventType.MSME_CLIFF_WARNING,
  NotificationEventType.STATUTORY_DUE,
  NotificationEventType.PETTY_CASH_LOW_BALANCE,
  NotificationEventType.PETTY_CASH_TOPUP,
]);
const LAND_EVENTS = new Set([
  NotificationEventType.LAND_PURCHASE_CREATED,
  NotificationEventType.LAND_PARTITIONED,
  NotificationEventType.TENANCY_CREATED,
  NotificationEventType.TENANCY_TERMINATED,
  NotificationEventType.RENOVATION_COMPLETED,
  NotificationEventType.LEASE_EXPIRY_WARNING,
  NotificationEventType.RENT_DUE_REMINDER,
  NotificationEventType.RENT_ESCALATION_APPLIED,
  NotificationEventType.LAND_PAYMENT_DUE,
  NotificationEventType.LEGAL_DOC_EXPIRING,
]);
const EQUIPMENT_EVENTS = new Set([
  NotificationEventType.EQUIPMENT_MAINTENANCE_DUE,
  NotificationEventType.EQUIPMENT_ASSIGNED,
  NotificationEventType.EQUIPMENT_SOLD,
  NotificationEventType.EQUIPMENT_RETIRED,
]);
const QUALITY_EVENTS = new Set([
  NotificationEventType.NCR_RAISED,
  NotificationEventType.CAPA_DUE,
  NotificationEventType.CAPA_OVERDUE,
]);
const INVENTORY_EVENTS = new Set([
  NotificationEventType.STOCK_TRANSFER_CREATED,
  NotificationEventType.STOCK_TRANSFER_STALE,
  NotificationEventType.APPROVAL_BACKLOG,
  NotificationEventType.BOOKS_RECON_FAILED,
  NotificationEventType.RERA_VALIDITY_EXPIRING,
  NotificationEventType.RATE_CONTRACT_EXPIRING,
  NotificationEventType.STOCK_ISSUE_CREATED,
  NotificationEventType.MATERIAL_OVER_ISSUE,
  NotificationEventType.STOCK_COUNT_DUE,
  NotificationEventType.SCRAP_GENERATED,
  NotificationEventType.MATERIAL_PRICE_CHANGE,
]);
const GATE_PASS_EVENTS = new Set([
  NotificationEventType.GATE_PASS_SUBMITTED,
  NotificationEventType.GATE_PASS_APPROVED,
  NotificationEventType.GATE_PASS_REJECTED,
  NotificationEventType.GATE_PASS_EXITED,
]);
// The guard's actionable subset — APPROVED means a truck may exit now,
// EXITED closes the loop. SUBMITTED/REJECTED are approver/submitter
// concerns; pinging the gate about them is noise the guard can't act on.
const GATE_PASS_GUARD_EVENTS = new Set([
  NotificationEventType.GATE_PASS_APPROVED,
  NotificationEventType.GATE_PASS_EXITED,
]);
// Leave submissions go to the roles that can approve them (hr.manage lives
// in tier-2/tier-3). Approval outcomes are always targeted directly at the
// requesting employee via recipientIds, so they need no role-set entry.
const LEAVE_EVENTS = new Set([
  NotificationEventType.LEAVE_SUBMITTED,
  // Self-service asks share the leave deciders — hr.manage holders
  // act on all three from the same queue, so they hear all three.
  NotificationEventType.ADVANCE_REQUESTED,
  NotificationEventType.ATTENDANCE_CORRECTION_REQUESTED,
]);
// Claim submissions go to expense.approve holders (tier-2/3). Outcomes
// are targeted at the claimant via recipientIds — never broadcast.
const CLAIM_EVENTS = new Set([NotificationEventType.CLAIM_SUBMITTED]);
// Change-order submissions go to the tiers that approve them.
// Outcomes target the submitter via recipientIds.
const CO_EVENTS = new Set([NotificationEventType.CO_SUBMITTED]);
// Employment-term milestones (contract end, probation end) are an
// HR_MANAGER + leadership concern — site roles can't act on them.
const HR_CONTRACT_EVENTS = new Set([
  NotificationEventType.CONTRACT_EXPIRING,
  NotificationEventType.PROBATION_ENDING,
  NotificationEventType.EMPLOYEE_DOC_EXPIRING,
]);

export function shouldRoleReceiveEvent(role: string, eventType: NotificationEventType): boolean {
  if (role === "OWNER" || role === "ADMIN" || role === "DEVELOPER") return true;
  if (role === "PROJECT_DIRECTOR" || role === "FINANCE_HEAD") {
    return PROCUREMENT_EVENTS.has(eventType) || DPR_EVENTS.has(eventType) || FINANCE_EVENTS.has(eventType) || LAND_EVENTS.has(eventType) || EQUIPMENT_EVENTS.has(eventType) || QUALITY_EVENTS.has(eventType) || INVENTORY_EVENTS.has(eventType) || GATE_PASS_EVENTS.has(eventType) || LEAVE_EVENTS.has(eventType) || CLAIM_EVENTS.has(eventType) || CO_EVENTS.has(eventType);
  }
  if (role === "PROJECT_MANAGER" || role === "PROCUREMENT_MANAGER" || role === "HR_MANAGER") {
    return PROCUREMENT_EVENTS.has(eventType) || DPR_EVENTS.has(eventType) || FINANCE_EVENTS.has(eventType) || LAND_EVENTS.has(eventType) || EQUIPMENT_EVENTS.has(eventType) || INVENTORY_EVENTS.has(eventType) || GATE_PASS_EVENTS.has(eventType) || LEAVE_EVENTS.has(eventType) || CLAIM_EVENTS.has(eventType) || CO_EVENTS.has(eventType) || (role === "HR_MANAGER" && HR_CONTRACT_EVENTS.has(eventType));
  }
  if (role === "SUPERVISOR" || role === "QAQC_ENGINEER" || role === "SITE_ENGINEER") {
    return PROCUREMENT_EVENTS.has(eventType) || DPR_EVENTS.has(eventType) || EQUIPMENT_EVENTS.has(eventType) || QUALITY_EVENTS.has(eventType) || INVENTORY_EVENTS.has(eventType) || GATE_PASS_EVENTS.has(eventType);
  }
  if (role === "SALES_MANAGER") return SALES_EVENTS.has(eventType) || LAND_EVENTS.has(eventType);
  if (role === "ACCOUNTANT") return FINANCE_EVENTS.has(eventType) || SALES_EVENTS.has(eventType) || LAND_EVENTS.has(eventType) || EQUIPMENT_EVENTS.has(eventType) || INVENTORY_EVENTS.has(eventType);
  if (role === "STORE_KEEPER") return PROCUREMENT_EVENTS.has(eventType) || EQUIPMENT_EVENTS.has(eventType) || INVENTORY_EVENTS.has(eventType) || GATE_PASS_EVENTS.has(eventType);
  if (role === "SECURITY_GUARD") return GATE_PASS_GUARD_EVENTS.has(eventType);
  return false;
}

/** Render a basic message for the event */
export function renderEventMessage(event: NotificationEvent): string {
  const v = event.variables as Record<string, unknown>;
  const s = (key: string): string => (v[key] == null ? "" : String(v[key]));
  // Money vars arrive as decimal strings — ₹ + Indian digit grouping.
  const money = (key: string): string => {
    const raw = s(key);
    if (!raw) return "";
    const n = Number(raw);
    if (Number.isNaN(n)) return `₹${raw}`;
    return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  };

  const msg = EVENT_MESSAGES[event.eventType]?.({ s, money });
  if (msg) return msg;

  // Fallback — humanize the type + list any provided vars readably
  const varStr = Object.entries(v)
    .map(([k, val]) => `${k}=${val}`)
    .join(", ");
  return `${humanize(event.eventType)}${varStr ? ` — ${varStr}` : ""}`;
}

const EVENT_ACRONYMS = new Set(["DPR", "GRN", "PO", "WO", "CO", "RA", "QR", "ATS", "BBA", "KYC", "PAN", "PF", "ESI", "UAN", "TDS", "GST", "RERA", "OTP", "SMS", "GPS", "NOC", "HSN", "BHK", "UPI", "NEFT", "RTGS", "IVR", "QC", "QA", "MB", "BOQ", "HR", "IT", "EMI"]);

function humanize(eventType: string): string {
  return eventType
    .split(/[_\s]+/)
    .map((w) => (EVENT_ACRONYMS.has(w.toUpperCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

/** Plain-language message per event type — what the user actually sees in the
 * in-app bell / WhatsApp when no company template overrides it. */
const EVENT_MESSAGES: Partial<
  Record<NotificationEventType, (ctx: { s: (k: string) => string; money: (k: string) => string }) => string>
> = {
  // Procurement
  [NotificationEventType.REQUISITION_SUBMITTED]: ({ s }) =>
    `Indent ${s("reqNumber") || s("requisitionNumber")} submitted for approval.`,
  [NotificationEventType.REQUISITION_APPROVED]: ({ s }) =>
    `Indent ${s("reqNumber") || s("requisitionNumber")} approved${s("approverName") ? ` by ${s("approverName")}` : ""}.`,
  [NotificationEventType.REQUISITION_REJECTED]: ({ s }) =>
    `Indent ${s("reqNumber") || s("requisitionNumber")} rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.REQUISITION_CONVERTED_TO_PO]: ({ s }) =>
    `Indent ${s("reqNumber") || s("requisitionNumber")} converted to PO ${s("poNumber")}.`,
  [NotificationEventType.PO_CREATED]: ({ s, money }) =>
    `PO ${s("poNumber")} created${money("total") ? ` for ${money("total")}` : ""} — needs approval.`,
  [NotificationEventType.PO_APPROVED]: ({ s, money }) =>
    `PO ${s("poNumber")} approved${money("total") ? ` (${money("total")})` : ""}.`,
  [NotificationEventType.PO_REJECTED]: ({ s }) =>
    `PO ${s("poNumber")} rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.PO_ORDERED]: ({ s }) =>
    `PO ${s("poNumber")} marked as ordered.`,
  [NotificationEventType.GOODS_RECEIVED]: ({ s }) =>
    `Goods received${s("poNumber") ? ` against PO ${s("poNumber")}` : ""}${s("grnNumber") ? ` (GRN ${s("grnNumber")})` : ""}.`,
  [NotificationEventType.SUPPLIER_PAYMENT_DUE]: ({ s, money }) =>
    `Payment due to ${s("supplierName") || "supplier"}${money("amount") ? ` — ${money("amount")}` : ""}.`,
  [NotificationEventType.MSME_CLIFF_WARNING]: ({ s }) =>
    s("message") || `MSME invoice ${s("invoiceNumber")} approaching the 45-day Sec 43B(h) cliff.`,
  [NotificationEventType.STATUTORY_DUE]: ({ s, money }) =>
    s("message") || `${s("kind") || "Statutory"} ${money("amount") ? `payment of ${money("amount")}` : "liability"} due${s("deadline") ? ` by ${s("deadline")}` : " soon"}.`,
  [NotificationEventType.LOW_STOCK_ALERT]: ({ s }) =>
    `Low stock: ${s("materialName") || s("material")}${s("currentQty") ? ` — ${s("currentQty")} left` : ""}.`,
  [NotificationEventType.FEEDBACK_SUBMITTED]: ({ s }) => {
    const kinds: Record<string, string> = { BUG: "Bug report", FEATURE: "Feature request", UX: "UX feedback", PRAISE: "Praise", QUESTION: "Question" };
    const kind = kinds[s("category")] ?? "Feedback";
    return `${kind} from ${s("userName") || "a user"}: ${s("preview")}${s("currentUrl") ? ` (on ${s("currentUrl")})` : ""}`;
  },

  // Sales
  [NotificationEventType.LEAD_CREATED]: ({ s }) =>
    `New lead ${s("leadName")}${s("source") ? ` via ${s("source")}` : ""} — follow up while the enquiry is hot.`,
  [NotificationEventType.SALE_CREATED]: ({ s, money }) =>
    `Sale ${s("saleNumber")} created${money("salePrice") ? ` for ${money("salePrice")}` : ""}.`,
  [NotificationEventType.SALE_PAYMENT_RECEIVED]: ({ s, money }) =>
    `Payment of ${money("amount")} received${s("mode") ? ` via ${s("mode")}` : ""}.`,
  [NotificationEventType.SALE_PAYMENT_DUE]: ({ s, money }) =>
    `Payment due on sale ${s("saleNumber")}${money("amount") ? ` — ${money("amount")}` : ""}.`,
  [NotificationEventType.SALE_CANCELLED]: ({ s }) =>
    `Sale ${s("saleNumber")} cancelled.`,
  [NotificationEventType.CUSTOMER_DEPOSIT_RECEIVED]: ({ s, money }) =>
    `Deposit ${money("amount")} received from ${s("customerName") || "customer"}.`,
  [NotificationEventType.UNIT_LISTING_SYNCED]: ({ s }) =>
    `Unit listing ${s("unitNumber") || s("listingTitle")} synced to portal.`,

  // Inventory
  [NotificationEventType.RATE_CONTRACT_EXPIRING]: ({ s }) =>
    `Rate contract ${s("contractNumber")} (${s("supplierName")} — ${s("materialName")}) expires ${s("expiryDate")} — ${s("daysLeft")} days left. Renegotiate or POs buy at market rate.`,
  [NotificationEventType.RERA_VALIDITY_EXPIRING]: ({ s }) =>
    `RERA validity on ${s("projectName")} expires ${s("expiryDate")} — ${s("daysLeft")} days left. Renew before selling further.`,
  [NotificationEventType.BOOKS_RECON_FAILED]: ({ s }) =>
    `Books reconciliation: ${s("count")} check(s) off (${s("breakdown")}). Open Books Health.`,
  [NotificationEventType.APPROVAL_BACKLOG]: ({ s, money }) =>
    `${s("count")} approval(s) pending over 48h (${s("breakdown")})${money("amount") ? ` — ${money("amount")} stuck` : ""}. Open approvals.`,
  [NotificationEventType.STOCK_TRANSFER_STALE]: ({ s, money }) =>
    `${s("entityName") || "Transfer"} of ${money("amount")} has been in transit over 48h — stock unaccounted. Confirm receipt or return.`,
  [NotificationEventType.STOCK_TRANSFER_CREATED]: ({ s }) =>
    `Stock transfer${s("transferNumber") ? ` ${s("transferNumber")}` : ""} created${s("fromName") && s("toName") ? ` — ${s("fromName")} → ${s("toName")}` : ""}.`,
  [NotificationEventType.STOCK_ISSUE_CREATED]: ({ s }) =>
    `Material issue ${s("issueNumber")}${s("projectName") ? ` to ${s("projectName")}` : ""} — stock went out.`,
  [NotificationEventType.MATERIAL_OVER_ISSUE]: ({ s }) =>
    `Over-issue: ${s("materialName")} on ${s("projectName")} just crossed its BOQ — ${s("issuedQty")} issued vs ${s("boqQty")} planned.`,
  [NotificationEventType.ATTENDANCE_CORRECTION_REQUESTED]: ({ s }) =>
    `${s("employeeName")} asked to fix ${s("date")} (${s("status")}) — ${s("reason")}`,
  [NotificationEventType.ADVANCE_REQUESTED]: ({ s, money }) =>
    `${s("employeeName")} asked for a ${money("amount")} advance${s("notes") ? ` — ${s("notes")}` : ""}`,
  [NotificationEventType.ATTENDANCE_CORRECTION_DECIDED]: ({ s }) =>
    `${s("decision") === "APPROVED" ? `Your ${s("date")} attendance was corrected to ${s("status")}` : `Your attendance correction for ${s("date")} was declined`}${s("note") ? ` — ${s("note")}` : ""}`,
  [NotificationEventType.STOCK_COUNT_DUE]: ({ s }) =>
    `Stock count due${s("locationName") ? ` at ${s("locationName")}` : ""}.`,
  [NotificationEventType.SCRAP_GENERATED]: ({ s }) =>
    `Scrap generation ${s("scrapNumber")} recorded.`,
  [NotificationEventType.MATERIAL_PRICE_CHANGE]: ({ s }) =>
    `Price change: ${s("materialName")}${s("newPrice") ? ` → ${s("newPrice")}` : ""}.`,

  // HR / DPR
  [NotificationEventType.DPR_SUBMITTED]: ({ s }) =>
    `Daily report for ${s("date")} submitted — needs review.`,
  [NotificationEventType.DPR_SUB_ADMIN_APPROVED]: () =>
    `Daily report approved by site supervisor — pending admin approval.`,
  [NotificationEventType.DPR_APPROVED]: () =>
    `Daily report approved.`,
  [NotificationEventType.DPR_REJECTED]: ({ s }) =>
    `Daily report rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.PAYROLL_PROCESSED]: ({ s, money }) =>
    `Payroll processed${s("month") ? ` for ${s("month")}` : ""}${money("totalAmount") ? ` — ${money("totalAmount")}` : ""}.`,
  [NotificationEventType.PAYROLL_ZERO_GROSS]: ({ s }) =>
    `Payroll draft${s("month") ? ` for ${s("month")}` : ""} has workers earning ₹0 — ${s("zeroGross") || "set their daily rate"}.`,
  [NotificationEventType.LEAVE_SUBMITTED]: ({ s }) =>
    `${s("employeeName") || "An employee"} requested ${s("leaveType") ? s("leaveType").toLowerCase() : "leave"} leave (${s("days") || "?"} day${s("days") === "1" ? "" : "s"}${s("startDate") ? ` from ${s("startDate")}` : ""}) — needs approval.`,
  [NotificationEventType.LEAVE_APPROVED]: ({ s }) =>
    `Your ${s("leaveType") ? s("leaveType").toLowerCase() : ""} leave (${s("days") || "?"} day${s("days") === "1" ? "" : "s"}${s("startDate") ? ` from ${s("startDate")}` : ""}) was approved${s("approverName") ? ` by ${s("approverName")}` : ""}${Number(s("lockedDays")) > 0 ? ` — ${s("lockedDays")} day(s) fell in a processed payroll month (${s("lockedDates")}); those are handled as next-period adjustments` : ""}.`,
  [NotificationEventType.LEAVE_REJECTED]: ({ s }) =>
    `Your ${s("leaveType") ? s("leaveType").toLowerCase() : ""} leave request was rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.CLAIM_SUBMITTED]: ({ s, money }) =>
    `Expense claim submitted by ${s("claimantName") || "an employee"}${money("total") ? ` — ${money("total")}` : ""} — needs approval.`,
  [NotificationEventType.CLAIM_APPROVED]: ({ s, money }) =>
    `Your expense claim${money("total") ? ` of ${money("total")}` : ""} was approved${s("approverName") ? ` by ${s("approverName")}` : ""}.`,
  [NotificationEventType.CLAIM_REJECTED]: ({ s }) =>
    `Your expense claim was rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.CLAIM_PAID]: ({ s, money }) =>
    `Expense claim paid${money("total") ? ` — ${money("total")}` : ""}${s("paymentMode") ? ` via ${s("paymentMode")}` : ""}.`,
  [NotificationEventType.EXPENSE_APPROVED]: ({ s, money }) =>
    `Your expense${money("amount") ? ` of ${money("amount")}` : ""}${s("category") ? ` (${s("category")})` : ""} was approved${s("approverName") ? ` by ${s("approverName")}` : ""}.`,
  [NotificationEventType.EXPENSE_REJECTED]: ({ s, money }) =>
    `Your expense${money("amount") ? ` of ${money("amount")}` : ""} was rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.CO_SUBMITTED]: ({ s, money }) =>
    `Change order ${s("changeOrderNo") || ""} submitted${s("title") ? ` — ${s("title")}` : ""}${money("costDelta") ? ` (${money("costDelta")})` : ""} — needs approval.`,
  [NotificationEventType.CO_APPROVED]: ({ s }) =>
    `Change order ${s("changeOrderNo") || ""} was approved${s("approverName") ? ` by ${s("approverName")}` : ""} — scope updated automatically.`,
  [NotificationEventType.CO_REJECTED]: ({ s }) =>
    `Change order ${s("changeOrderNo") || ""} was rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.QUOTE_APPROVED]: ({ s }) =>
    `Quote ${s("requestNumber") || ""} approved${s("supplierName") ? ` — ${s("supplierName")} selected` : ""}${s("poNumber") ? `. PO ${s("poNumber")} created` : ""}.`,
  [NotificationEventType.CONTRACT_EXPIRING]: ({ s }) =>
    `${s("employeeName") || "An employee"}'s contract ends in ${s("daysLeft") || "a few"} day(s) (${s("endDate")}). Renew or close out.`,
  [NotificationEventType.PROBATION_ENDING]: ({ s }) =>
    `${s("employeeName") || "An employee"}'s probation ends in ${s("daysLeft") || "a few"} day(s) (${s("endDate")}). Confirm or extend.`,

  // Tasks — the assignee hears who assigned what, plus the due date if set.
  [NotificationEventType.TASK_ASSIGNED]: ({ s }) =>
    `${s("assignerName") || "Your manager"} assigned you a task: ${s("title")}${s("dueDate") ? ` — due ${s("dueDate")}` : ""}.`,
  [NotificationEventType.TASK_COMPLETED]: ({ s }) =>
    `${s("assigneeName") || "Your assignee"} completed the task: ${s("title")}.`,
  [NotificationEventType.TASK_BLOCKED]: ({ s }) =>
    `${s("assigneeName") || "Your assignee"} marked a task blocked: ${s("title")}${s("note") ? ` — ${s("note")}` : ""}.`,
  [NotificationEventType.EMPLOYEE_DOC_EXPIRING]: ({ s }) =>
    `${s("employeeName") || "An employee"}'s ${s("docLabel") || "document"} expires in ${s("daysLeft") || "a few"} day(s) (${s("endDate")}). Collect a renewal.`,

  // Finance
  [NotificationEventType.EXPENSE_CREATED]: ({ s, money }) =>
    `Expense ${s("claimNumber") || "recorded"}${money("amount") ? ` — ${money("amount")}` : ""}.`,
  [NotificationEventType.PROJECT_COST_ADDED]: ({ s, money }) =>
    `Project cost added${money("amount") ? ` — ${money("amount")}` : ""}${s("projectName") ? ` on ${s("projectName")}` : ""}.`,
  [NotificationEventType.GL_ENTRY_POSTED]: ({ s, money }) =>
    `Journal entry ${s("entryNumber") || "posted"}${money("amount") ? ` — ${money("amount")}` : ""}.`,
  [NotificationEventType.SUPPLIER_INVOICE_SUBMITTED]: ({ s, money }) =>
    `Supplier invoice ${s("invoiceNumber") || "recorded"}${s("supplierName") ? ` from ${s("supplierName")}` : ""}${money("totalAmount") ? ` — ${money("totalAmount")}` : ""} — awaiting approval.`,

  // Equipment
  [NotificationEventType.EQUIPMENT_MAINTENANCE_DUE]: ({ s }) =>
    `Maintenance due: ${s("equipmentName") || s("name")}.`,
  [NotificationEventType.EQUIPMENT_ASSIGNED]: ({ s }) =>
    `Equipment ${s("equipmentName") || s("name")} assigned${s("projectName") ? ` to ${s("projectName")}` : ""}.`,
  [NotificationEventType.EQUIPMENT_SOLD]: ({ s, money }) =>
    `Equipment ${s("equipmentName") || s("name")} sold${money("salePrice") ? ` for ${money("salePrice")}` : ""}.`,
  [NotificationEventType.EQUIPMENT_RETIRED]: ({ s }) =>
    `Equipment ${s("equipmentName") || s("name")} retired.`,

  // Quality
  [NotificationEventType.NCR_RAISED]: ({ s }) =>
    `NCR ${s("ncrNumber")} raised: ${s("title")}${s("severity") ? ` (${s("severity")})` : ""}.`,
  [NotificationEventType.CAPA_DUE]: ({ s }) =>
    `CAPA ${s("capaNumber")} due${s("dueDate") ? ` on ${s("dueDate")}` : ""}.`,
  [NotificationEventType.CAPA_OVERDUE]: ({ s }) =>
    `CAPA ${s("capaNumber")} is overdue.`,

  // Petty cash
  [NotificationEventType.PETTY_CASH_LOW_BALANCE]: ({ s, money }) =>
    `Petty cash low${s("floatName") ? ` (${s("floatName")})` : ""}${money("balance") ? ` — ${money("balance")} left` : ""}.`,
  [NotificationEventType.PETTY_CASH_TOPUP]: ({ s, money }) =>
    `Petty cash topped up${s("floatName") ? ` (${s("floatName")})` : ""}${money("amount") ? ` by ${money("amount")}` : ""}.`,

  // Gate pass
  [NotificationEventType.GATE_PASS_SUBMITTED]: ({ s }) =>
    `Gate pass ${s("gatePassNumber")} submitted — needs approval.`,
  [NotificationEventType.GATE_PASS_APPROVED]: ({ s }) =>
    `Gate pass ${s("gatePassNumber")} approved.`,
  [NotificationEventType.GATE_PASS_REJECTED]: ({ s }) =>
    `Gate pass ${s("gatePassNumber")} rejected${s("reason") ? `: ${s("reason")}` : ""}.`,
  [NotificationEventType.GATE_PASS_EXITED]: ({ s }) =>
    `Gate pass ${s("gatePassNumber")} — vehicle exited.`,

  // Land / tenancy
  [NotificationEventType.LAND_PURCHASE_CREATED]: ({ s }) =>
    `Land purchase ${s("landName") || s("sellerName")} recorded.`,
  [NotificationEventType.LAND_PARTITIONED]: ({ s }) =>
    `Land ${s("landName")} partitioned into ${s("parcelCount") || "plots"}.`,
  [NotificationEventType.TENANCY_CREATED]: ({ s }) =>
    `Tenancy created for ${s("tenantName")}${s("monthlyRent") ? ` at ₹${s("monthlyRent")}/mo` : ""}.`,
  [NotificationEventType.TENANCY_TERMINATED]: ({ s }) =>
    `Tenancy for ${s("tenantName")} terminated.`,
  [NotificationEventType.RENOVATION_COMPLETED]: ({ s }) =>
    `Renovation completed${s("unitNumber") ? ` on ${s("unitNumber")}` : ""}.`,
  [NotificationEventType.LEASE_EXPIRY_WARNING]: ({ s }) =>
    `Lease expiring: ${s("sellerName") || s("tenantName")}${s("daysUntilExpiry") ? ` in ${s("daysUntilExpiry")} days` : ""}.`,
  [NotificationEventType.RENT_DUE_REMINDER]: ({ s, money }) =>
    `Rent due: ${s("tenantName")}${money("amount") ? ` — ${money("amount")}` : ""}.`,
  [NotificationEventType.RENT_ESCALATION_APPLIED]: ({ s, money }) =>
    `Rent escalated for ${s("tenantName")}${money("newRent") ? ` — now ${money("newRent")}` : ""}.`,
  [NotificationEventType.LAND_PAYMENT_DUE]: ({ s, money }) =>
    `Land payment due${s("sellerName") ? ` to ${s("sellerName")}` : ""}${money("amount") ? ` — ${money("amount")}` : ""}.`,

  // Legal
  [NotificationEventType.LEGAL_DOC_EXPIRING]: ({ s }) =>
    `Document expiring: ${s("docName") || s("documentType")}${s("daysUntilExpiry") ? ` in ${s("daysUntilExpiry")} days` : ""}.`,
};
