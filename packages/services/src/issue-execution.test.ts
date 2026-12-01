import { beforeEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import type { Prisma } from "@nirman/db";
import { executeMaterialIssue, cancelMaterialIssue } from "./issue";
import { recordMovement, withStockTransaction } from "./stock-ledger";

vi.mock("./stock-ledger", async importOriginal => ({
  ...await importOriginal<typeof import("./stock-ledger")>(),
  withStockTransaction: vi.fn(),
  recordMovement: vi.fn(),
}));
vi.mock("./valuation", () => ({ reallocateProjectCosts: vi.fn() }));
vi.mock("./audit", () => ({ logAction: vi.fn() }));
vi.mock("./gate-pass", () => ({ assertGatePassApproved: vi.fn().mockResolvedValue(undefined), autoCreateGatePassFromRef: vi.fn() }));
vi.mock("./gl-posting", async importOriginal => ({
  ...await importOriginal<typeof import("./gl-posting")>(),
  postMaterialIssue: vi.fn(),
}));

const tx = {
  materialIssue: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  gatePass: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
  journalEntry: { findMany: vi.fn().mockResolvedValue([]) },
  materialRequisitionLine: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn() },
  stockLocationItem: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
  material: { update: vi.fn() },
};
const pending = {
  id: "qa-issue", status: "PENDING", projectId: "qa-project", project: { companyId: "qa-company" },
  fromLocationId: "qa-store", issuedById: null, roundOff: new Decimal(0),
  lines: [{ id: "qa-line", materialId: "qa-cement", qty: new Decimal(2), lotNumber: null }],
};

beforeEach(() => {
  vi.clearAllMocks();
  tx.materialIssue.findUnique.mockResolvedValue(pending);
  tx.materialIssue.update.mockImplementation(async ({ data }) => ({ ...pending, ...data }));
  vi.mocked(recordMovement).mockResolvedValue({ newMAC: new Decimal("367.01") } as never);
  vi.mocked(withStockTransaction).mockImplementation(async fn => fn(tx as unknown as Prisma.TransactionClient));
});

describe("gate-pass material issue execution", () => {
  it.each([0, 0.98, -0.02])("sets document total from actual cost plus round-off %s", async roundOff => {
    tx.materialIssue.findUnique.mockResolvedValue({ ...pending, roundOff: new Decimal(roundOff) });
    await executeMaterialIssue(pending.id);
    expect(tx.materialIssue.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ totalCost: new Decimal("734.02"), totalAmount: new Decimal("734.02").plus(roundOff) }),
    }));
    expect(recordMovement).toHaveBeenCalledOnce();
  });

  it("does not deduct stock twice when an issue is already completed", async () => {
    tx.materialIssue.findUnique.mockResolvedValue({ ...pending, status: "COMPLETED" });
    await expect(executeMaterialIssue(pending.id)).rejects.toThrow("Cannot execute issue");
    expect(recordMovement).not.toHaveBeenCalled();
  });
});

describe("cancelMaterialIssue gate-pass guards", () => {
  const completed = {
    ...pending,
    status: "COMPLETED",
    issueNumber: "MI-TEST-1",
    requisitionId: null,
    department: null,
  };

  beforeEach(() => {
    tx.materialIssue.findFirst.mockResolvedValue(completed);
  });

  it("blocks cancellation when goods have physically exited the gate", async () => {
    tx.gatePass.findMany.mockResolvedValue([{ id: "gp1", status: "EXITED", gatePassNumber: "GP-1" }]);
    await expect(cancelMaterialIssue(completed.id, "user-1", "mistake")).rejects.toThrow(/physically left/i);
    expect(recordMovement).not.toHaveBeenCalled();
    expect(tx.materialIssue.update).not.toHaveBeenCalled();
  });

  it("blocks cancellation while an approved pass is mid-exit at the gate", async () => {
    tx.gatePass.findMany.mockResolvedValue([{ id: "gp2", status: "APPROVED", gatePassNumber: "GP-2" }]);
    await expect(cancelMaterialIssue(completed.id, "user-1", "mistake")).rejects.toThrow(/gate pass/i);
    expect(recordMovement).not.toHaveBeenCalled();
  });

  it("cancels cleanly when only pending/draft passes exist", async () => {
    tx.gatePass.findMany.mockResolvedValue([]);
    await cancelMaterialIssue(completed.id, "user-1", "mistake");
    expect(tx.gatePass.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ["PENDING", "DRAFT"] } }),
    }));
    expect(tx.materialIssue.update).toHaveBeenCalled();
  });
});
