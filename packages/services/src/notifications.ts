import { prisma } from "@nirman/db";
import type { Prisma } from "@nirman/db";
import { logAction } from "./audit";

/**
 * Notification Service — WhatsApp / email / in-app alerts.
 *
 * Templates are per-company per-event-type with {{variable}} placeholders.
 * The WhatsApp provider is pluggable: a StubWhatsAppProvider logs messages
 * (for development); a real provider would call the WhatsApp Business API
 * (or a service like Twilio).
 *
 * Event types:
 *   LOW_STOCK        — material stock dropped to/below reorder point
 *   TASK_ASSIGNMENT  — a task was assigned to a user
 *   QUOTE_APPROVAL   — a comparative quote was selected/approved
 *   DPR_APPROVAL     — a DPR needs approval / was approved
 *   PAYMENT_RECEIVED — a payment was recorded
 *   SCRAP_GENERATED  — scrap was auto-detected from DPR variance
 */

// ── Provider Interface ─────────────────────────────────────

export interface WhatsAppProvider {
  sendMessage(to: string, message: string): Promise<NotificationSendResult>;
  sendTemplateMessage?(
    to: string,
    templateName: string,
    language: string,
    components?: WhatsAppTemplateComponent[],
  ): Promise<NotificationSendResult>;
}

export interface EmailProvider {
  sendEmail(to: string, subject: string, body: string): Promise<NotificationSendResult>;
}

export interface NotificationSendResult {
  success: boolean;
  error?: string;
}

/** WhatsApp template component structure (matches Meta Cloud API) */
export interface WhatsAppTemplateComponent {
  type: "header" | "body" | "button";
  parameters?: Array<{
    type: "text" | "currency" | "date_time" | "image" | "video" | "document" | "payload";
    text?: string;
    currency?: { fallback_value: string; code: string; amount_1000: string };
    date_time?: { fallback_value: string };
    payload?: { type: string; payload?: string; url?: string };
  }>;
}

/** Stub WhatsApp provider — logs the message and returns success. */
export class StubWhatsAppProvider implements WhatsAppProvider {
  async sendMessage(to: string, message: string): Promise<NotificationSendResult> {
    console.log(`[WhatsApp Stub] To: ${to}, Message: ${message.slice(0, 100)}...`);
    // In production a stub means WhatsApp isn't configured — report failure
    // honestly so the log doesn't claim SENT for a message nobody received.
    if (process.env.NODE_ENV === "production") {
      return { success: false, error: "WhatsApp not configured for this company" };
    }
    return { success: true };
  }

  async sendTemplateMessage(
    to: string,
    templateName: string,
    language: string,
    _components?: WhatsAppTemplateComponent[],
  ): Promise<NotificationSendResult> {
    console.log(`[WhatsApp Stub] To: ${to}, Template: ${templateName} (${language})`);
    if (process.env.NODE_ENV === "production") {
      return { success: false, error: "WhatsApp not configured for this company" };
    }
    return { success: true };
  }
}

/**
 * Cloud WhatsApp provider — uses the Meta WhatsApp Business Cloud API.
 *
 * Sends text messages and template messages via the Graph API.
 * Config: accessToken (env WHATSAPP_ACCESS_TOKEN), phoneNumberId (env
 * WHATSAPP_PHONE_NUMBER_ID), API version (default v23.0).
 *
 * Phone numbers are normalized: strip non-digits, ensure country code
 * (default +91 for India if the number has 10 digits and no prefix).
 */
export class CloudWhatsAppProvider implements WhatsAppProvider {
  private accessToken: string;
  private phoneNumberId: string;
  private apiVersion: string;
  private baseUrl: string;

  constructor(opts?: {
    accessToken?: string;
    phoneNumberId?: string;
    apiVersion?: string;
  }) {
    this.accessToken = opts?.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN ?? "";
    this.phoneNumberId = opts?.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID ?? "";
    this.apiVersion = opts?.apiVersion ?? "v23.0";
    this.baseUrl = `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`;
  }

  /**
   * Normalize a phone number for WhatsApp Cloud API.
   * Strips non-digits. If 10 digits (Indian local), prepends 91.
   * Returns digits only (no + prefix — the API expects digits).
   */
  private normalizePhone(phone: string): string {
    let digits = phone.replace(/\D/g, "");
    // If it starts with + or 00, those are already stripped by \D
    // If 10 digits and no country code, assume India (+91)
    if (digits.length === 10) {
      digits = "91" + digits;
    }
    return digits;
  }

  private async callApi(payload: Record<string, unknown>): Promise<NotificationSendResult> {
    if (!this.accessToken || !this.phoneNumberId) {
      return { success: false, error: "WhatsApp Cloud API not configured (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing)" };
    }

    try {
      const res = await fetch(this.baseUrl, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        // Handle common error codes
        const errMsg = data?.error?.message ?? `WhatsApp API error ${res.status}`;
        // Rate limit (429) — include retry info
        if (res.status === 429) {
          return { success: false, error: `WhatsApp rate limited: ${errMsg}` };
        }
        return { success: false, error: errMsg };
      }

      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : "Network error contacting WhatsApp API" };
    }
  }

  async sendMessage(to: string, message: string): Promise<NotificationSendResult> {
    const normalizedTo = this.normalizePhone(to);
    return this.callApi({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: normalizedTo,
      type: "text",
      text: { body: message },
    });
  }

  async sendTemplateMessage(
    to: string,
    templateName: string,
    language: string,
    components?: WhatsAppTemplateComponent[],
  ): Promise<NotificationSendResult> {
    const normalizedTo = this.normalizePhone(to);
    const payload: Record<string, unknown> = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: normalizedTo,
      type: "template",
      template: {
        name: templateName,
        language: { code: language },
        ...(components && components.length > 0 ? { components } : {}),
      },
    };
    return this.callApi(payload);
  }
}

/**
 * Factory: returns a CloudWhatsAppProvider if WHATSAPP_ACCESS_TOKEN env is set,
 * otherwise falls back to StubWhatsAppProvider.
 */
export function createWhatsAppProvider(): WhatsAppProvider {
  if (process.env.WHATSAPP_ACCESS_TOKEN) {
    return new CloudWhatsAppProvider();
  }
  return new StubWhatsAppProvider();
}

/** Stub email provider — logs the email and returns success in dev; honest
 *  failure in production so unconfigured email never claims SENT. */
export class StubEmailProvider implements EmailProvider {
  async sendEmail(to: string, subject: string, body: string): Promise<NotificationSendResult> {
    console.log(`[Email Stub] To: ${to}, Subject: ${subject}, Body: ${body.slice(0, 100)}...`);
    if (process.env.NODE_ENV === "production") {
      return { success: false, error: "Email not configured for this company" };
    }
    return { success: true };
  }
}

// ── Template Rendering ─────────────────────────────────────

/** Replace {{variables}} in a template string with values from the context */
export function renderTemplate(template: string, context: Record<string, string | number | undefined>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const val = context[key];
    return val !== undefined ? String(val) : `{{${key}}}`;
  });
}

// ── Core Send Function ─────────────────────────────────────

export interface SendNotificationInput {
  companyId: string;
  eventType: string;
  channel: "WHATSAPP" | "EMAIL" | "IN_APP" | "SMS";
  recipient: string;
  recipientName?: string;
  subject?: string;
  message: string;
  metadata?: Record<string, unknown>;
  userId?: string;
  /** Existing NotificationLog row to update instead of creating a new one —
   *  the pending-flush passes its claimed row so a flush doesn't write a
   *  second log entry per send. */
  logId?: string;
}

/**
 * Send a notification via the appropriate channel and log it.
 */
export async function sendNotification(
  input: SendNotificationInput,
  providers?: { whatsapp?: WhatsAppProvider; email?: EmailProvider },
) {
  // Use provided providers, or try DB-stored config, or fall back to env/stub
  let whatsappProvider = providers?.whatsapp;
  let emailProvider = providers?.email;
  if (!whatsappProvider || !emailProvider) {
    try {
      const { createWhatsAppProviderFromConfig, createEmailProviderFromConfig } = await import("./integration-config");
      if (!whatsappProvider) whatsappProvider = await createWhatsAppProviderFromConfig(input.companyId);
      if (!emailProvider) emailProvider = await createEmailProviderFromConfig(input.companyId);
    } catch {
      if (!whatsappProvider) whatsappProvider = createWhatsAppProvider();
      if (!emailProvider) emailProvider = new StubEmailProvider();
    }
  }

  // Find the active template for this event type + channel — skipped when the
  // caller reuses a row (logId): the flush already rendered the message with
  // the full variable set, and re-rendering here with only {recipient} would
  // clobber it back to raw {{placeholders}}.
  const template = input.logId
    ? null
    : await prisma.notificationTemplate.findFirst({
        where: {
          companyId: input.companyId,
          eventType: input.eventType,
          channel: input.channel,
          isActive: true,
        },
      });

  // Use the template if found, otherwise use the provided message
  const message = template ? renderTemplate(template.template, { recipient: input.recipientName ?? "" }) : input.message;

  // Create the log entry — or reuse the caller's claimed row (pending-flush
  // passes logId so a flush doesn't write a duplicate log per send).
  const log = input.logId
    ? { id: input.logId }
    : await prisma.notificationLog.create({
    data: {
      companyId: input.companyId,
      templateId: template?.id ?? null,
      eventType: input.eventType,
      channel: input.channel,
      recipient: input.recipient,
      recipientName: input.recipientName ?? null,
      subject: input.subject ?? null,
      message,
      status: "PENDING",
      metadata: (input.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
    },
  });

  // Send via the appropriate provider
  let result: NotificationSendResult;
  try {
    if (input.channel === "WHATSAPP") {
      result = await whatsappProvider.sendMessage(input.recipient, message);
    } else if (input.channel === "SMS") {
      // Self-hosted path: URL gateway → device outbox → provider fallback.
      // sent=true may mean "queued for the company phone" — the log tracks
      // acceptance; the outbox row carries delivery.
      const { sendGatewaySms } = await import("./gateway-sms");
      const r = await sendGatewaySms(input.companyId, input.recipient, message);
      result = { success: r.sent, error: r.error };
    } else if (input.channel === "EMAIL") {
      result = await emailProvider.sendEmail(input.recipient, input.subject ?? "", message);
    } else {
      // IN_APP — create an InAppNotification record so the notification bell
      // dropdown can surface it via /api/notifications/in-app
      const userId = input.userId ?? input.recipient;
      if (userId) {
        await createInAppNotification({
          companyId: input.companyId,
          userId,
          eventType: input.eventType,
          title: input.subject ?? input.eventType.replace(/_/g, " ").toLowerCase(),
          message,
          metadata: input.metadata,
        });
      }
      result = { success: true };
    }
  } catch (err: unknown) {
    result = { success: false, error: err instanceof Error ? err.message : "Unknown error" };
  }

  // Update the log with the result
  const updated = await prisma.notificationLog.update({
    where: { id: log.id },
    data: {
      status: result.success ? "SENT" : "FAILED",
      sentAt: result.success ? new Date() : null,
      errorMessage: result.error ?? null,
    },
  });

  return updated;
}

// ── Trigger Functions ──────────────────────────────────────

/**
 * Notify relevant users about low stock for a material.
 */
export async function notifyLowStock(
  companyId: string,
  material: { id: string; code: string; name: string; unit: string; totalQty: number; reorderPoint: number | null },
  recipients: Array<{ phone: string; name: string }>,
) {
  const message = `⚠️ Low Stock Alert: ${material.name} (${material.code}) — current stock: ${material.totalQty} ${material.unit}${material.reorderPoint ? `, reorder point: ${material.reorderPoint}` : ""}. Please raise a requisition.`;

  const results = [];
  for (const r of recipients) {
    const result = await sendNotification({
      companyId,
      eventType: "LOW_STOCK",
      channel: "WHATSAPP",
      recipient: r.phone,
      recipientName: r.name,
      message,
      metadata: { materialId: material.id, totalQty: material.totalQty, reorderPoint: material.reorderPoint },
    });
    results.push(result);
  }
  return results;
}

/**
 * Notify a user about a task assignment.
 */
export async function notifyTaskAssignment(
  companyId: string,
  task: { id: string; title: string; projectName?: string },
  assignee: { phone: string; name: string },
  assignedBy: string,
) {
  const message = `📋 New Task Assigned: "${task.title}"${task.projectName ? ` for ${task.projectName}` : ""}. Assigned by ${assignedBy}. Please check your task list.`;

  return sendNotification({
    companyId,
    eventType: "TASK_ASSIGNMENT",
    channel: "WHATSAPP",
    recipient: assignee.phone,
    recipientName: assignee.name,
    message,
    metadata: { taskId: task.id },
  });
}

/**
 * Notify about a quote selection/approval.
 */
export async function notifyQuoteApproval(
  companyId: string,
  quote: { id: string; vendorName: string; totalAmount: number; isCheapest: boolean },
  requisition: { id: string; number: string },
  recipients: Array<{ phone: string; name: string }>,
) {
  const message = `✅ Quote Selected for ${requisition.number}: ${quote.vendorName} — ₹${quote.totalAmount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}${quote.isCheapest ? " (cheapest)" : " (override — not cheapest)"}`;

  const results = [];
  for (const r of recipients) {
    const result = await sendNotification({
      companyId,
      eventType: "QUOTE_APPROVAL",
      channel: "WHATSAPP",
      recipient: r.phone,
      recipientName: r.name,
      message,
      metadata: { quoteId: quote.id, requisitionId: requisition.id },
    });
    results.push(result);
  }
  return results;
}

/**
 * Notify recipients about a pending payment due (sale, land, rent, or supplier).
 * Sends via WhatsApp + email if the recipient has a phone/email.
 * Used by the payment reminder cron / manual trigger.
 */
export async function notifyPaymentDue(
  companyId: string,
  payment: {
    type: "SALE" | "LAND" | "RENT" | "SUPPLIER";
    entityName: string;
    amount: number;
    dueDate?: string | null;
    balanceDue?: number | null;
  },
  recipients: Array<{ phone?: string | null; email?: string | null; name: string }>,
) {
  const fmt = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const dueStr = payment.dueDate ? ` falls due on ${payment.dueDate}` : "";
  const balanceStr = payment.balanceDue != null ? ` Total balance: ${fmt(payment.balanceDue)}.` : "";
  // Human labels — raw enum names ("SALE", "LAND") read like internal
  // system output in a customer's WhatsApp.
  const TYPE_LABEL: Record<string, string> = {
    SALE: "installment payment",
    LAND: "land payment",
    RENT: "rent payment",
    SUPPLIER: "supplier payment",
  };
  const label = TYPE_LABEL[payment.type] ?? "payment";
  // Recipient-appropriate phrasing: customers don't "process" payments,
  // they pay them — and "please ignore if already paid" prevents angry
  // replies when a payment is already in transit.
  const message = `Payment reminder: your ${label} of ${fmt(payment.amount)} for ${payment.entityName}${dueStr}. Kindly remit at your earliest convenience.${balanceStr} Please ignore if already paid.`;

  const results = [];
  for (const r of recipients) {
    if (r.phone) {
      const result = await sendNotification({
        companyId,
        eventType: "PAYMENT_DUE",
        channel: "WHATSAPP",
        recipient: r.phone,
        recipientName: r.name,
        message,
        metadata: { type: payment.type, entityName: payment.entityName, amount: payment.amount },
      });
      results.push(result);
      // SMS rides the same number — reaches parties without WhatsApp
      // Business on their accounts line (suppliers, tenants, customers).
      const smsResult = await sendNotification({
        companyId,
        eventType: "PAYMENT_DUE",
        channel: "SMS",
        recipient: r.phone,
        recipientName: r.name,
        message,
        metadata: { type: payment.type, entityName: payment.entityName, amount: payment.amount },
      });
      results.push(smsResult);
    }
    if (r.email) {
      const result = await sendNotification({
        companyId,
        eventType: "PAYMENT_DUE",
        channel: "EMAIL",
        recipient: r.email,
        recipientName: r.name,
        message,
        metadata: { type: payment.type, entityName: payment.entityName, amount: payment.amount },
      });
      results.push(result);
    }
  }
  return results;
}

// ── Template Management ────────────────────────────────────

export async function listNotificationTemplates(companyId: string) {
  return prisma.notificationTemplate.findMany({
    where: { companyId },
    orderBy: [{ eventType: "asc" }, { channel: "asc" }],
  });
}

export async function upsertNotificationTemplate(
  companyId: string,
  eventType: string,
  channel: string,
  template: string,
  isActive: boolean = true,
  userId?: string,
) {
  const t = await prisma.notificationTemplate.upsert({
    where: {
      companyId_eventType_channel: { companyId, eventType, channel },
    },
    create: { companyId, eventType, channel, template, isActive },
    update: { template, isActive },
  });

  if (userId) {
    await logAction(prisma, {
      userId,
      action: "NOTIFICATION_TEMPLATE_UPSERT",
      entityType: "NotificationTemplate",
      entityId: t.id,
      after: { eventType, channel, template },
    });
  }

  return t;
}

// ── Log Querying ───────────────────────────────────────────

export async function listNotificationLogs(
  companyId: string,
  filters?: { eventType?: string; status?: "PENDING" | "SENT" | "FAILED"; limit?: number },
) {
  return prisma.notificationLog.findMany({
    where: {
      companyId,
      ...(filters?.eventType ? { eventType: filters.eventType } : {}),
      ...(filters?.status ? { status: filters.status } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: filters?.limit ?? 100,
  });
}

export async function getNotificationStats(companyId: string) {
  const [total, sent, failed, pending] = await Promise.all([
    prisma.notificationLog.count({ where: { companyId } }),
    prisma.notificationLog.count({ where: { companyId, status: "SENT" } }),
    prisma.notificationLog.count({ where: { companyId, status: "FAILED" } }),
    prisma.notificationLog.count({ where: { companyId, status: "PENDING" } }),
  ]);

  return { total, sent, failed, pending };
}

// ── In-App Notifications ──────────────────────────────────

/**
 * Create an in-app notification for a specific user.
 * Shown in the notification bell dropdown in the UI.
 */
export async function createInAppNotification(input: {
  companyId: string;
  userId: string;
  eventType: string;
  title: string;
  message: string;
  link?: string;
  metadata?: Record<string, unknown>;
}) {
  return prisma.inAppNotification.create({
    data: {
      companyId: input.companyId,
      userId: input.userId,
      eventType: input.eventType,
      title: input.title,
      message: input.message,
      link: input.link ?? null,
      metadata: (input.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
    },
  });
}

/**
 * Get unread in-app notifications for a user.
 */
export async function getUnreadNotifications(userId: string, limit = 20) {
  return prisma.inAppNotification.findMany({
    where: { userId, isRead: false },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

/**
 * Get all in-app notifications for a user (read + unread).
 */
export async function getUserNotifications(userId: string, limit = 50) {
  return prisma.inAppNotification.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

/**
 * Mark an in-app notification as read.
 */
export async function markNotificationRead(id: string, userId?: string) {
  // updateMany + userId filter — a user can only mark their own
  // notifications; a forged id is a silent no-op, not an error.
  return prisma.inAppNotification.updateMany({
    where: { id, ...(userId ? { userId } : {}) },
    data: { isRead: true, readAt: new Date() },
  });
}

/**
 * Mark all in-app notifications as read for a user.
 */
export async function markAllNotificationsRead(userId: string) {
  await prisma.inAppNotification.updateMany({
    where: { userId, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });
  return { ok: true };
}

/**
 * Get unread notification count for a user (for the bell badge).
 */
export async function getUnreadCount(userId: string) {
  return prisma.inAppNotification.count({
    where: { userId, isRead: false },
  });
}

// ── Notification Preferences ──────────────────────────────

/**
 * Get a user's notification preferences.
 */
export async function getUserPreferences(userId: string) {
  return prisma.notificationPreference.findMany({
    where: { userId },
    orderBy: [{ eventType: "asc" }, { channel: "asc" }],
  });
}

/**
 * Upsert a user's notification preference for a specific event type + channel.
 */
export async function upsertNotificationPreference(input: {
  companyId: string;
  userId: string;
  eventType: string;
  channel: string;
  enabled: boolean;
}) {
  return prisma.notificationPreference.upsert({
    where: {
      userId_eventType_channel: {
        userId: input.userId,
        eventType: input.eventType,
        channel: input.channel,
      },
    },
    create: {
      companyId: input.companyId,
      userId: input.userId,
      eventType: input.eventType,
      channel: input.channel,
      enabled: input.enabled,
    },
    update: { enabled: input.enabled },
  });
}

/**
 * Check if a user has a specific notification preference enabled.
 * Returns true if no preference is set (default: enabled).
 */
export async function isNotificationEnabled(userId: string, eventType: string, channel: string): Promise<boolean> {
  const pref = await prisma.notificationPreference.findUnique({
    where: {
      userId_eventType_channel: { userId, eventType, channel },
    },
  });
  // Default: enabled if no preference set
  return pref?.enabled ?? true;
}

/**
 * Welcome message for a newly onboarded user — delivers their login
 * details so no admin has to relay a password manually. EMAIL when they
 * have an address, SMS for phone-only logins. Returns true when at
 * least one channel accepted the message. Best-effort: never throws.
 */
export async function sendUserWelcome(input: {
  companyId: string;
  companyName: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  tempPassword: string;
  appUrl: string;
}): Promise<boolean> {
  const loginId = input.email ?? input.phone ?? "";
  const message =
    `Welcome to ${input.companyName} on Nirman Inventory OS.\n\n` +
    `Sign in at ${input.appUrl}\n` +
    `Login: ${loginId}\n` +
    `Temporary password: ${input.tempPassword}\n\n` +
    `You will be asked to set your own password on first login.`;
  const channels: Array<{ channel: "EMAIL" | "SMS"; recipient: string }> = [];
  if (input.email) channels.push({ channel: "EMAIL", recipient: input.email });
  if (input.phone) channels.push({ channel: "SMS", recipient: input.phone });
  let sent = false;
  for (const c of channels) {
    try {
      const r = await sendNotification({
        companyId: input.companyId,
        eventType: "USER_WELCOME",
        channel: c.channel,
        recipient: c.recipient,
        recipientName: input.name,
        subject: `Welcome to ${input.companyName} on Nirman`,
        message,
      });
      if (r.status === "SENT") sent = true;
    } catch {
      // Best-effort — onboarding never blocks on a send failure.
    }
  }
  return sent;
}

/**
 * Deliver a private accept/sign link to an employee — offer letters,
 * employment agreements, any /accept/<kind>/[token] document.
 *
 * EMAIL when the employee has a real address; SMS to their phone
 * otherwise — phone-first workers carry synthetic @nirman.internal
 * emails no mail server can deliver to, so routing there would
 * bounce silently. Returns true when the channel accepted the send.
 * Best-effort: never throws.
 */
export async function sendEmployeeDocLink(input: {
  companyId: string;
  companyName: string;
  employee: { name: string; email?: string | null; phone?: string | null };
  token: string;
  kind: "offer" | "agreement";
  appUrl: string;
}): Promise<boolean> {
  const { employee } = input;
  const realEmail = employee.email && !employee.email.endsWith("@nirman.internal") ? employee.email : null;
  const target = realEmail
    ? { channel: "EMAIL" as const, recipient: realEmail }
    : employee.phone
      ? { channel: "SMS" as const, recipient: employee.phone }
      : null;
  if (!target) return false;

  const docName = input.kind === "offer" ? "offer letter" : "employment agreement";
  const acceptUrl = `${input.appUrl}/accept/${input.kind}/${input.token}`;
  try {
    const r = await sendNotification({
      companyId: input.companyId,
      eventType: input.kind === "offer" ? "OFFER_LETTER" : "EMPLOYMENT_AGREEMENT",
      channel: target.channel,
      recipient: target.recipient,
      recipientName: employee.name,
      subject: `Your ${docName} from ${input.companyName}`,
      message:
        `Dear ${employee.name},\n\n` +
        `${input.companyName} has issued your ${docName}. Review and accept it securely here:\n` +
        `${acceptUrl}\n\n` +
        `This link is unique to you — please do not forward it.`,
    });
    return r.status === "SENT";
  } catch {
    return false;
  }
}
