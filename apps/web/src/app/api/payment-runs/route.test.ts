import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, clearSession, makeRequest, getJson } from "@/test/mock-auth";

const mocks = vi.hoisted(() => ({ createPaymentRun: vi.fn() }));
vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@nirman/services", async () => {
  const actual = await vi.importActual("@nirman/services");
  return { ...actual, createPaymentRun: mocks.createPaymentRun };
});

import { POST } from "./route";

const OWNER = { role: "OWNER" as const };
const SITE_ENGINEER = { role: "SITE_ENGINEER" as const };

const validBody = {
  paymentMode: "NEFT",
  items: [{ supplierId: "sup-1", amount: 25000, invoiceId: "inv-1" }],
};

describe("POST /api/payment-runs", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mocks.createPaymentRun.mockReset();
  });

  it("creates a run and returns ok when nothing failed", async () => {
    mocks.createPaymentRun.mockResolvedValue({ failed: 0, succeeded: 1, payments: [{ id: "pay-1" }], bankFile: "csv" });
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: validBody }), {});
    expect(res.status).toBe(200);
    const body = await getJson<{ ok: boolean }>(res);
    expect(body.ok).toBe(true);
    expect(mocks.createPaymentRun).toHaveBeenCalledOnce();
    expect(mocks.createPaymentRun.mock.calls[0]![0].items).toHaveLength(1);
  });

  it("reports ok:false when the run has failures", async () => {
    mocks.createPaymentRun.mockResolvedValue({ failed: 1, succeeded: 0, payments: [], bankFile: "" });
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: validBody }), {});
    const body = await getJson<{ ok: boolean }>(res);
    expect(body.ok).toBe(false);
  });

  it("rejects an invalid body", async () => {
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: { paymentMode: "CASH", items: [] } }), {});
    expect(res.status).toBe(400);
    expect(mocks.createPaymentRun).not.toHaveBeenCalled();
  });

  it("rejects an empty items array", async () => {
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: { paymentMode: "NEFT", items: [] } }), {});
    expect(res.status).toBe(400);
  });

  it("returns 401 when not authenticated", async () => {
    clearSession();
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: validBody }), {});
    expect(res.status).toBe(401);
  });

  it("returns 403 for a role without finance.manage", async () => {
    setSessionUser(SITE_ENGINEER);
    const res = await POST(makeRequest("/api/payment-runs", { method: "POST", body: validBody }), {});
    expect(res.status).toBe(403);
    expect(mocks.createPaymentRun).not.toHaveBeenCalled();
  });
});
