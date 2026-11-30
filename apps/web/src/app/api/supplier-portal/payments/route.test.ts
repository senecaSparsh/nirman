import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, clearSession, makeRequest, getJson, mockPrisma } from "@/test/mock-auth";

const mocks = vi.hoisted(() => ({ requirePortalSupplier: vi.fn() }));
vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/supplier-portal-auth", () => ({
  requirePortalSupplier: mocks.requirePortalSupplier,
}));

import { GET } from "./route";

describe("GET /api/supplier-portal/payments", () => {
  beforeEach(() => {
    mocks.requirePortalSupplier.mockReset();
    mockPrisma().supplierPayment!.findMany.mockReset().mockResolvedValue([
      { id: "pay-1", amount: "10000", paymentDate: new Date("2026-01-10") },
    ]);
  });

  it("returns only the authenticated supplier's payments", async () => {
    mocks.requirePortalSupplier.mockResolvedValue({ id: "sup-1", name: "ABC Traders" });
    const res = await GET(makeRequest("/api/supplier-portal/payments"), {});
    expect(res.status).toBe(200);
    expect(mockPrisma().supplierPayment!.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { supplierId: "sup-1" } }),
    );
    const body = await getJson<unknown>(res);
    expect(JSON.stringify(body)).toContain("pay-1");
  });

  it("rejects when there is no portal session", async () => {
    mocks.requirePortalSupplier.mockRejectedValue(new Error("no session"));
    const res = await GET(makeRequest("/api/supplier-portal/payments"), {});
    expect(res.status).toBe(401);
    expect(mockPrisma().supplierPayment!.findMany).not.toHaveBeenCalled();
  });
});
