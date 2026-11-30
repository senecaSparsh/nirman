import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, setCompany, makeRequest, mockPrisma } from "@/test/mock-auth";

vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());

import { apiHandler } from "@/lib/server";

describe("apiHandler idempotency placeholder", () => {
  beforeEach(() => {
    setSessionUser({ role: "OWNER" });
    setCompany({ id: "co-1" });
    mockPrisma().idempotencyKey!.create.mockResolvedValue({ id: "idem-1" });
    mockPrisma().idempotencyKey!.delete.mockClear();
  });

  it("releases the idempotency key when the handler throws, so a retry is not held as in-flight", async () => {
    const handler = apiHandler(async () => {
      throw new Error("boom");
    }, { rateLimit: false });

    const res = await handler(
      makeRequest("/api/dprs", { method: "POST", body: { a: 1 }, headers: { "X-Idempotency-Key": "k-1" } }),
      {},
    );

    expect(res.status).toBe(500);
    expect(mockPrisma().idempotencyKey!.delete).toHaveBeenCalledWith({ where: { id: "idem-1" } });
  });

  it("does not re-run a request whose earlier attempt never resolved; it reports the outcome as unknown", async () => {
    const handler = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
    const idem = mockPrisma().idempotencyKey!;
    idem.create.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
    idem.findUnique.mockResolvedValueOnce({ id: "idem-old", status: 0, requestHash: null, createdAt: new Date(Date.now() - 61_000) });

    const res = await apiHandler(handler, { rateLimit: false })(
      makeRequest("/api/dprs", { method: "POST", body: { a: 1 }, headers: { "X-Idempotency-Key": "k-stale" } }),
      {},
    );
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.outcomeUnknown).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    expect(idem.delete).not.toHaveBeenCalled();
  });

  it("holds a fresh in-flight request with Retry-After and does not run it a second time", async () => {
    const handler = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
    const idem = mockPrisma().idempotencyKey!;
    idem.create.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
    idem.findUnique.mockResolvedValueOnce({ id: "idem-live", status: 0, requestHash: null, createdAt: new Date() });

    const res = await apiHandler(handler, { rateLimit: false })(
      makeRequest("/api/dprs", { method: "POST", body: { a: 1 }, headers: { "X-Idempotency-Key": "k-live" } }),
      {},
    );

    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBe("1");
    expect(handler).not.toHaveBeenCalled();
  });
});
