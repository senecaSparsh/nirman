import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./transaction", () => ({
  withSerializableTransaction: vi.fn(),
}));

vi.mock("./audit", () => ({
  logAction: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./notification-event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notification-event-bus")>()),
  emitNotificationEvent: vi.fn().mockResolvedValue(undefined),
}));

import { withSerializableTransaction } from "./transaction";
import { adminApproveDpr } from "./hr";

function makeTx(models: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> {
  const tx: Record<string, Record<string, unknown>> = {};
  for (const [model, fns] of Object.entries(models)) {
    tx[model] = {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({ id: "dpr-1", approvalStatus: "APPROVED" }),
      create: vi.fn().mockResolvedValue({ id: "mock-id" }),
      ...fns,
    };
  }
  tx.auditLog = { create: vi.fn().mockResolvedValue(undefined) };
  return tx;
}

function runWithTx(tx: Record<string, Record<string, unknown>>) {
  vi.mocked(withSerializableTransaction).mockImplementation(
    async (fn: (tx: never) => Promise<unknown>) => fn(tx as never),
  );
}

function subAdminApprovedDpr(materialLines: number) {
  return {
    id: "dpr-1",
    approvalStatus: "SUB_ADMIN_APPROVED",
    submittedById: "user-2",
    companyId: "c1",
    projectId: "proj-1",
    _count: { materialLines },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("adminApproveDpr — the stock issue must be able to post", () => {
  it("refuses final approval when the DPR consumes materials but the project has no site store", async () => {
    const tx = makeTx({
      dailyProgressReport: { findUnique: vi.fn().mockResolvedValue(subAdminApprovedDpr(2)) },
      stockLocation: { findFirst: vi.fn().mockResolvedValue(null) },
    });
    runWithTx(tx);

    await expect(adminApproveDpr("dpr-1", "user-1")).rejects.toThrow("no site store");
    expect(tx.dailyProgressReport?.update).not.toHaveBeenCalled();
  });

  it("approves a DPR with no material lines even when the project has no site store", async () => {
    const tx = makeTx({
      dailyProgressReport: { findUnique: vi.fn().mockResolvedValue(subAdminApprovedDpr(0)) },
      stockLocation: { findFirst: vi.fn().mockResolvedValue(null) },
    });
    runWithTx(tx);

    await expect(adminApproveDpr("dpr-1", "user-1")).resolves.toBeDefined();
    expect(tx.dailyProgressReport?.update).toHaveBeenCalled();
  });

  it("approves a DPR that consumes materials when the project has a site store", async () => {
    const tx = makeTx({
      dailyProgressReport: { findUnique: vi.fn().mockResolvedValue(subAdminApprovedDpr(2)) },
      stockLocation: { findFirst: vi.fn().mockResolvedValue({ id: "loc-1" }) },
    });
    runWithTx(tx);

    await expect(adminApproveDpr("dpr-1", "user-1")).resolves.toBeDefined();
    expect(tx.dailyProgressReport?.update).toHaveBeenCalled();
  });
});
