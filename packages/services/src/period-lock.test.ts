import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./transaction", () => ({
  withSerializableTransaction: vi.fn(async (fn: (tx: any) => Promise<any>) => fn(sharedTx)),
}));
vi.mock("./audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@nirman/db", () => ({ prisma: { closedPeriodOverride: { findMany: vi.fn(async () => []) } } }));

import { consumePeriodOverride, grantPeriodOverride, revokePeriodOverride, monthStart, isWithinLockedPeriod } from "./period-lock";
import { ServiceError } from "./errors";

/** A fresh transaction client per operation — the override is scoped to the tx object. */
const makeTx = (): any => ({
  closedPeriodOverride: {
    findFirst: vi.fn(async () => null),
    update: vi.fn(async () => ({})),
    upsert: vi.fn(async () => ({ id: "o1" })),
    delete: vi.fn(async () => ({})),
  },
  company: { findUnique: vi.fn() },
});
const sharedTx = makeTx();

const month = new Date(Date.UTC(2026, 8, 1)); // Sep 2026
const entry = { companyId: "c1", entryDate: month };

describe("monthStart", () => {
  it("returns the first of the month in UTC", () => {
    expect(monthStart(new Date("2026-10-31T15:00:00Z")).toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });
});

describe("isWithinLockedPeriod — the lock covers the whole locked day", () => {
  const lock = new Date("2026-10-31"); // stored as UTC midnight, as the route writes it

  it("blocks an entry stamped mid-day on the locked date", () => {
    // The bug this fixes: d <= glLockedUntil compared timestamps, so an
    // entry dated Oct 31 10:00Z slipped past a lock "through Oct 31".
    expect(isWithinLockedPeriod(new Date("2026-10-31T10:30:00Z"), lock)).toBe(true);
    expect(isWithinLockedPeriod(new Date("2026-10-31T23:59:59Z"), lock)).toBe(true);
  });

  it("blocks entries at and before the locked date", () => {
    expect(isWithinLockedPeriod(new Date("2026-10-31T00:00:00Z"), lock)).toBe(true);
    expect(isWithinLockedPeriod(new Date("2026-10-30T12:00:00Z"), lock)).toBe(true);
  });

  it("allows entries from the next day onward", () => {
    expect(isWithinLockedPeriod(new Date("2026-11-01T00:00:00Z"), lock)).toBe(false);
    expect(isWithinLockedPeriod(new Date("2026-11-15T09:00:00Z"), lock)).toBe(false);
  });

  it("treats a non-midnight lock value as the whole calendar day", () => {
    const midDayLock = new Date("2026-10-31T17:00:00Z");
    expect(isWithinLockedPeriod(new Date("2026-10-31T23:00:00Z"), midDayLock)).toBe(true);
    expect(isWithinLockedPeriod(new Date("2026-11-01T00:00:00Z"), midDayLock)).toBe(false);
  });
});

describe("consumePeriodOverride", () => {
  it("returns false without an actor", async () => {
    expect(await consumePeriodOverride(makeTx() as never, entry)).toBe(false);
  });

  it("returns false when no grant exists", async () => {
    expect(await consumePeriodOverride(makeTx() as never, { ...entry, actorId: "u1" })).toBe(false);
  });

  it("consumes a grant and returns true", async () => {
    const tx = makeTx();
    tx.closedPeriodOverride.findFirst.mockResolvedValueOnce({ id: "o1", reason: "fix Sep invoice", grantedById: "owner" });
    expect(await consumePeriodOverride(tx as never, { ...entry, actorId: "u1" })).toBe(true);
    expect(tx.closedPeriodOverride.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "o1" }, data: expect.objectContaining({ usedAt: expect.any(Date) }) }),
    );
  });

  it("one grant covers every entry posted in the same operation", async () => {
    const tx = makeTx();
    tx.closedPeriodOverride.findFirst.mockResolvedValueOnce({ id: "o1", reason: "fix", grantedById: "owner" });
    expect(await consumePeriodOverride(tx as never, { ...entry, actorId: "u1" })).toBe(true);
    expect(await consumePeriodOverride(tx as never, { ...entry, actorId: "u1" })).toBe(true);
    expect(tx.closedPeriodOverride.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.closedPeriodOverride.update).toHaveBeenCalledTimes(1);
  });

  it("a different user in the same operation does not ride on the grant", async () => {
    const tx = makeTx();
    tx.closedPeriodOverride.findFirst.mockResolvedValueOnce({ id: "o1", reason: "fix", grantedById: "owner" });
    await consumePeriodOverride(tx as never, { ...entry, actorId: "u1" });
    expect(await consumePeriodOverride(tx as never, { ...entry, actorId: "u2" })).toBe(false);
  });

  it("a new operation needs a new grant", async () => {
    const first = makeTx();
    first.closedPeriodOverride.findFirst.mockResolvedValueOnce({ id: "o1", reason: "fix", grantedById: "owner" });
    await consumePeriodOverride(first as never, { ...entry, actorId: "u1" });
    expect(await consumePeriodOverride(makeTx() as never, { ...entry, actorId: "u1" })).toBe(false);
  });
});

describe("grantPeriodOverride", () => {
  beforeEach(() => {
    sharedTx.company.findUnique.mockReset();
    sharedTx.closedPeriodOverride.upsert.mockClear();
  });

  it("rejects a blank reason", async () => {
    await expect(grantPeriodOverride({ companyId: "c1", month, userId: "u1", reason: " " })).rejects.toThrow(ServiceError);
  });

  it("rejects when the month is not inside a locked period", async () => {
    sharedTx.company.findUnique.mockResolvedValue({ glLockedUntil: new Date("2026-06-30") });
    await expect(grantPeriodOverride({ companyId: "c1", month, userId: "u1", reason: "fix" })).rejects.toThrow("not inside a locked period");
  });

  it("rejects when no lock is set", async () => {
    sharedTx.company.findUnique.mockResolvedValue({ glLockedUntil: null });
    await expect(grantPeriodOverride({ companyId: "c1", month, userId: "u1", reason: "fix" })).rejects.toThrow("not inside a locked period");
  });

  it("grants when the month is locked", async () => {
    sharedTx.company.findUnique.mockResolvedValue({ glLockedUntil: new Date("2026-09-30") });
    const row = await grantPeriodOverride({ companyId: "c1", month, userId: "u1", grantedById: "owner", reason: "fix Sep invoice" });
    expect(row.id).toBe("o1");
    expect(sharedTx.closedPeriodOverride.upsert).toHaveBeenCalledOnce();
  });
});

describe("revokePeriodOverride", () => {
  beforeEach(() => {
    sharedTx.closedPeriodOverride.findFirst.mockReset();
    sharedTx.closedPeriodOverride.delete.mockClear();
  });

  it("deletes an unused grant", async () => {
    sharedTx.closedPeriodOverride.findFirst.mockResolvedValue({ id: "o1", usedAt: null, month, userId: "u1" });
    await revokePeriodOverride({ companyId: "c1", overrideId: "o1", revokedById: "owner" });
    expect(sharedTx.closedPeriodOverride.delete).toHaveBeenCalledOnce();
  });

  it("refuses to revoke a consumed grant", async () => {
    sharedTx.closedPeriodOverride.findFirst.mockResolvedValue({ id: "o1", usedAt: new Date(), month, userId: "u1" });
    await expect(revokePeriodOverride({ companyId: "c1", overrideId: "o1" })).rejects.toThrow("cannot be revoked");
  });
});
