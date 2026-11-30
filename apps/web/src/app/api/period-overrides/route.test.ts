import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, makeRequest } from "@/test/mock-auth";

const mocks = vi.hoisted(() => ({
  grantPeriodOverride: vi.fn(),
  revokePeriodOverride: vi.fn(),
  listPeriodOverrides: vi.fn(),
}));
vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@nirman/services", async () => {
  const actual = await vi.importActual("@nirman/services");
  return {
    ...actual,
    grantPeriodOverride: mocks.grantPeriodOverride,
    revokePeriodOverride: mocks.revokePeriodOverride,
    listPeriodOverrides: mocks.listPeriodOverrides,
  };
});

import { POST } from "./route";

const OWNER = { role: "OWNER" as const };
const ADMIN = { role: "ADMIN" as const };
const grant = { action: "grant", month: "2026-09", reason: "fix Sep invoice" };

describe("POST /api/period-overrides", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mocks.grantPeriodOverride.mockReset().mockResolvedValue({ id: "o1" });
    mocks.revokePeriodOverride.mockReset().mockResolvedValue(undefined);
  });

  it("lets the owner grant a one-time override for a month", async () => {
    const res = await POST(makeRequest("/api/period-overrides", { method: "POST", body: grant }), {});
    expect(res.status).toBe(201);
    expect(mocks.grantPeriodOverride).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "fix Sep invoice", month: new Date(Date.UTC(2026, 8, 1)) }),
    );
  });

  it("refuses a non-owner even with a valid body", async () => {
    setSessionUser(ADMIN);
    const res = await POST(makeRequest("/api/period-overrides", { method: "POST", body: grant }), {});
    expect(res.status).toBe(403);
    expect(mocks.grantPeriodOverride).not.toHaveBeenCalled();
  });

  it("requires a reason", async () => {
    const res = await POST(makeRequest("/api/period-overrides", { method: "POST", body: { ...grant, reason: "" } }), {});
    expect(res.status).toBe(400);
    expect(mocks.grantPeriodOverride).not.toHaveBeenCalled();
  });

  it("revokes an unused grant by id", async () => {
    const res = await POST(makeRequest("/api/period-overrides", { method: "POST", body: { action: "revoke", overrideId: "o1" } }), {});
    expect(res.status).toBe(200);
    expect(mocks.revokePeriodOverride).toHaveBeenCalledWith(expect.objectContaining({ overrideId: "o1" }));
  });
});
