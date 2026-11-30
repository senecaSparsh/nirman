import { prisma, type Prisma } from "@nirman/db";
import { withSerializableTransaction } from "./transaction";
import { logAction } from "./audit";
import { ServiceError } from "./errors";

/**
 * Soft period lock — the override half.
 *
 * The lock itself is `Company.glLockedUntil` (a date threshold): journal
 * entries dated on/before it are rejected inside `postJournalEntry`, and it
 * is set/cleared by an OWNER via the company settings route — already built.
 * What this module adds per the board decision ("blocked by default, owner
 * override with a logged reason"):
 *
 *   grantPeriodOverride — an OWNER grants one user permission to post ONE
 *   entry into one closed month, with a mandatory reason (audited).
 *
 *   consumePeriodOverride — called by postJournalEntry inside the posting tx
 *   when an entry lands in a locked period. A grant covers one business
 *   operation (one transaction), not one journal line: the first entry consumes
 *   it and writes a PERIOD_LOCK_OVERRIDE audit row; later entries in the same
 *   transaction ride along. No grant → the entry throws.
 */

export function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/**
 * True when `entryDate` falls inside the locked period — its UTC calendar
 * date is on or before the locked-through date. `glLockedUntil` is a date
 * threshold ("books locked through Oct 31"), not an instant: an entry
 * stamped mid-day on the locked day is still inside the closed period, so
 * the comparison must be by calendar day, not timestamp.
 */
export function isWithinLockedPeriod(entryDate: Date, glLockedUntil: Date): boolean {
  const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return day(entryDate) <= day(glLockedUntil);
}

const monthLabel = (month: Date) => month.toISOString().slice(0, 7);

/** Operation (keyed by its tx object) → the user whose grant it already consumed. A rolled-back operation takes its consumption with it. */
const operationGrants = new WeakMap<object, string>();

/**
 * Returns true when a usable override grant existed (and is now consumed +
 * audited). Returns false when none exists — the caller throws.
 */
export async function consumePeriodOverride(
  tx: Prisma.TransactionClient,
  input: { companyId: string; entryDate: Date; actorId?: string },
): Promise<boolean> {
  if (!input.actorId) return false;
  const month = monthStart(input.entryDate);
  if (operationGrants.get(tx) === input.actorId) return true;
  const grant = await tx.closedPeriodOverride.findFirst({
    where: { companyId: input.companyId, month, userId: input.actorId, usedAt: null },
    select: { id: true, reason: true, grantedById: true },
  });
  if (!grant) return false;
  await tx.closedPeriodOverride.update({ where: { id: grant.id }, data: { usedAt: new Date() } });
  await logAction(tx, {
    userId: input.actorId,
    companyId: input.companyId,
    action: "PERIOD_LOCK_OVERRIDE",
    entityType: "ClosedPeriodOverride",
    entityId: grant.id,
    after: { month: monthLabel(month), reason: grant.reason, grantedById: grant.grantedById },
  });
  operationGrants.set(tx, input.actorId);
  return true;
}

export async function grantPeriodOverride(input: {
  companyId: string;
  month: Date;
  userId: string;
  grantedById?: string;
  reason: string;
}) {
  if (!input.reason?.trim()) throw new ServiceError("A reason is required for a period override", 400);
  const month = monthStart(input.month);
  return withSerializableTransaction(async (tx) => {
    const company = await tx.company.findUnique({ where: { id: input.companyId }, select: { glLockedUntil: true } });
    if (!company?.glLockedUntil || month > monthStart(company.glLockedUntil)) {
      throw new ServiceError("That month is not inside a locked period", 404);
    }
    const grant = await tx.closedPeriodOverride.upsert({
      where: { companyId_month_userId: { companyId: input.companyId, month, userId: input.userId } },
      create: { companyId: input.companyId, month, userId: input.userId, reason: input.reason, grantedById: input.grantedById ?? null },
      // Re-granting refreshes an unused grant or revives a consumed one.
      update: { usedAt: null, reason: input.reason, grantedById: input.grantedById ?? null },
    });
    await logAction(tx, {
      userId: input.grantedById,
      companyId: input.companyId,
      action: "PERIOD_OVERRIDE_GRANT",
      entityType: "ClosedPeriodOverride",
      entityId: grant.id,
      after: { month: monthLabel(month), userId: input.userId, reason: input.reason },
    });
    return grant;
  });
}

export async function revokePeriodOverride(input: { companyId: string; overrideId: string; revokedById?: string }) {
  return withSerializableTransaction(async (tx) => {
    const grant = await tx.closedPeriodOverride.findFirst({ where: { id: input.overrideId, companyId: input.companyId } });
    if (!grant) throw new ServiceError("Override not found", 404);
    if (grant.usedAt) throw new ServiceError("A used override cannot be revoked", 409);
    await tx.closedPeriodOverride.delete({ where: { id: grant.id } });
    await logAction(tx, {
      userId: input.revokedById,
      companyId: input.companyId,
      action: "PERIOD_OVERRIDE_REVOKE",
      entityType: "ClosedPeriodOverride",
      entityId: grant.id,
      after: { month: monthLabel(grant.month), userId: grant.userId },
    });
  });
}

export async function listPeriodOverrides(companyId: string) {
  return prisma.closedPeriodOverride.findMany({
    where: { companyId },
    orderBy: [{ usedAt: "asc" }, { createdAt: "desc" }],
    take: 200,
  });
}
