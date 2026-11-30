import { beforeEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import { prisma, type Prisma } from "@nirman/db";
import { withSerializableTransaction } from "./transaction";
import { bocwCessStatus, recordBocwCessPayment, voidBocwCessPayment } from "./bocw-cess";
import { postJournalEntry, reverseJournalEntry, ACCT } from "./gl-posting";

vi.mock("./transaction", async (importOriginal) => ({
  ...await importOriginal<typeof import("./transaction")>(),
  withSerializableTransaction: vi.fn(),
}));
vi.mock("./gl-posting", async (importOriginal) => ({
  ...await importOriginal<typeof import("./gl-posting")>(),
  postJournalEntry: vi.fn(),
  reverseJournalEntry: vi.fn(),
}));

const project = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  name: "Tower A",
  bocwCessRate: new Decimal(1),
  bocwCessRegNo: "BOCW/PB/1234",
  totalProjectCost: new Decimal(10_000_000),
  ...over,
});

const tx = {
  project: { findFirst: vi.fn() },
  bocwCessPayment: { aggregate: vi.fn(), findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  journalEntry: { findFirst: vi.fn() },
  auditLog: { create: vi.fn() },
  user: { findUnique: vi.fn().mockResolvedValue({ id: "u1" }) },
};

beforeEach(() => {
  vi.clearAllMocks();
  tx.project.findFirst.mockResolvedValue(project());
  tx.bocwCessPayment.aggregate.mockResolvedValue({ _sum: { amount: null } });
  tx.bocwCessPayment.findFirst.mockResolvedValue(null);
  tx.bocwCessPayment.create.mockResolvedValue({ id: "pay-1" });
  tx.bocwCessPayment.findUnique.mockResolvedValue({ id: "pay-1", companyId: "co-1", status: "POSTED" });
  tx.bocwCessPayment.update.mockResolvedValue({ id: "pay-1", status: "VOID" });
  tx.journalEntry.findFirst.mockResolvedValue({ id: "je-1" });
  vi.mocked(withSerializableTransaction).mockImplementation(async (fn) => fn(tx as unknown as Prisma.TransactionClient));
});

describe("bocwCessStatus", () => {
  it("computes due = rate% × totalProjectCost and nets paid", async () => {
    tx.bocwCessPayment.aggregate.mockResolvedValue({ _sum: { amount: new Decimal(40_000) } });
    const s = await bocwCessStatus("co-1", "p1", tx as unknown as Prisma.TransactionClient);
    // 1% of ₹1,00,00,000 = ₹1,00,000; paid 40,000 → outstanding 60,000
    expect(s.assessedDue?.toString()).toBe("100000");
    expect(s.paid.toString()).toBe("40000");
    expect(s.outstanding?.toString()).toBe("60000");
  });

  it("returns null due/outstanding when the rate is unset", async () => {
    tx.project.findFirst.mockResolvedValue(project({ bocwCessRate: null }));
    const s = await bocwCessStatus("co-1", "p1", tx as unknown as Prisma.TransactionClient);
    expect(s.assessedDue).toBeNull();
    expect(s.outstanding).toBeNull();
    expect(s.paid.toString()).toBe("0");
  });

  it("returns null due when project cost is not computed yet", async () => {
    tx.project.findFirst.mockResolvedValue(project({ totalProjectCost: null }));
    const s = await bocwCessStatus("co-1", "p1", tx as unknown as Prisma.TransactionClient);
    expect(s.assessedDue).toBeNull();
  });

  it("floors outstanding at zero when overpaid", async () => {
    tx.bocwCessPayment.aggregate.mockResolvedValue({ _sum: { amount: new Decimal(150_000) } });
    const s = await bocwCessStatus("co-1", "p1", tx as unknown as Prisma.TransactionClient);
    expect(s.outstanding?.toString()).toBe("0");
  });

  it("throws 404 for a project outside the company", async () => {
    tx.project.findFirst.mockResolvedValue(null);
    await expect(bocwCessStatus("co-1", "p1", tx as unknown as Prisma.TransactionClient)).rejects.toThrow("Project not found");
  });
});

describe("recordBocwCessPayment", () => {
  it("posts Dr 6500 BOCW cess expense / Cr 1000 cash", async () => {
    await recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: 50_000, challanNo: "CH-9", userId: "u1" });
    expect(postJournalEntry).toHaveBeenCalledOnce();
    const call = vi.mocked(postJournalEntry).mock.calls[0]![1];
    expect(call.sourceType).toBe("BOCW_CESS_PAYMENT");
    const dr = call.lines.find((l) => Number(l.debit) > 0);
    const cr = call.lines.find((l) => Number(l.credit) > 0);
    expect(dr?.accountCode).toBe(ACCT.BOCW_CESS_EXPENSE);
    expect(cr?.accountCode).toBe(ACCT.CASH);
    expect(dr?.debit.toString()).toBe("50000");
    expect(cr?.credit.toString()).toBe("50000");
  });

  it("rejects a payment when the cess rate is not configured", async () => {
    tx.project.findFirst.mockResolvedValue(project({ bocwCessRate: null }));
    await expect(recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: 1000 }))
      .rejects.toThrow("cess rate is not set");
    expect(postJournalEntry).not.toHaveBeenCalled();
  });

  it("caps the payment at the outstanding assessment", async () => {
    tx.bocwCessPayment.aggregate.mockResolvedValue({ _sum: { amount: new Decimal(90_000) } });
    await expect(recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: 20_000 }))
      .rejects.toThrow("exceeds the outstanding cess");
    expect(postJournalEntry).not.toHaveBeenCalled();
  });

  it("rejects zero and negative amounts", async () => {
    await expect(recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: 0 })).rejects.toThrow("greater than zero");
    await expect(recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: -5 })).rejects.toThrow("greater than zero");
  });

  it("records a self-assessed amount when due is not computable (no cost)", async () => {
    tx.project.findFirst.mockResolvedValue(project({ totalProjectCost: null }));
    await recordBocwCessPayment({ companyId: "co-1", projectId: "p1", amount: 10_000 });
    expect(postJournalEntry).toHaveBeenCalledOnce();
  });
});

describe("voidBocwCessPayment", () => {
  it("reverses the JE and marks the row VOID", async () => {
    await voidBocwCessPayment({ paymentId: "pay-1", companyId: "co-1", userId: "u1", reason: "wrong amount" });
    expect(reverseJournalEntry).toHaveBeenCalledWith(tx, "je-1", expect.objectContaining({ postedById: "u1" }));
    expect(tx.bocwCessPayment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "VOID", voidReason: "wrong amount" }),
    }));
  });

  it("refuses to void twice", async () => {
    tx.bocwCessPayment.findUnique.mockResolvedValue({ id: "pay-1", companyId: "co-1", status: "VOID" });
    await expect(voidBocwCessPayment({ paymentId: "pay-1", companyId: "co-1" })).rejects.toThrow("Already voided");
    expect(reverseJournalEntry).not.toHaveBeenCalled();
  });

  it("404s on a payment from another company", async () => {
    tx.bocwCessPayment.findUnique.mockResolvedValue({ id: "pay-1", companyId: "other-co", status: "POSTED" });
    await expect(voidBocwCessPayment({ paymentId: "pay-1", companyId: "co-1" })).rejects.toThrow("not found");
  });
});
