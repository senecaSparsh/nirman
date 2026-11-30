import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, clearSession, makeRequest, getJson, mockPrisma } from "@/test/mock-auth";

vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.spyOn(console, "error").mockImplementation(() => {});

import { GET, PATCH, DELETE } from "./route";

const OWNER = { role: "OWNER" as const };
const ACCOUNTANT = { role: "ACCOUNTANT" as const };

function makeCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe("GET /api/companies/[id]", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().company!.findFirst.mockResolvedValue({ id: "co-1" });
    mockPrisma().company!.findUnique.mockResolvedValue({
      id: "co-1",
      name: "Test Co",
      deletedAt: null,
      parent: null,
      _count: { children: 0, projects: 3, stockLocations: 2 },
    });
  });

  it("returns the company when it is the current company", async () => {
    const res = await GET(makeRequest("/api/companies/company-1"), makeCtx("company-1"));
    expect(res.status).toBe(200);
    const body = await getJson<{ id: string; name: string }>(res);
    expect(body.id).toBe("co-1");
  });

  it("returns 404 when company is not found and not a child", async () => {
    // getCompany() uses findFirst with userMemberships in the where clause;
    // the route's own findFirst doesn't. Return the company for getCompany()
    // but null for the route's lookup.
    mockPrisma().company!.findFirst.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      if (args?.where?.userMemberships) return { id: "company-1", name: "Test Co", currency: "INR", parentCompanyId: null, deletedAt: null };
      return null;
    });
    const res = await GET(makeRequest("/api/companies/nope"), makeCtx("nope"));
    expect(res.status).toBe(404);
  });

  it("returns 403 when the user lacks COMPANY_MANAGE", async () => {
    setSessionUser(ACCOUNTANT);
    const res = await GET(makeRequest("/api/companies/company-1"), makeCtx("company-1"));
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/companies/[id]", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().company!.findFirst.mockResolvedValue({ id: "co-1" });
    mockPrisma().company!.update.mockResolvedValue({ id: "co-1", name: "Updated Co" });
  });

  it("updates the company name and returns 200", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/company-1", { method: "PATCH", body: { name: "Updated Co" } }),
      makeCtx("company-1"),
    );
    expect(res.status).toBe(200);
    const body = await getJson<{ id: string; name: string }>(res);
    expect(body.name).toBe("Updated Co");
  });

  it("returns 400 when a company is set as its own parent", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { parentCompanyId: "co-1" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid email", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { email: "not-an-email" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 404 when company is not found", async () => {
    mockPrisma().company!.findFirst.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      if (args?.where?.userMemberships) return { id: "company-1", name: "Test Co", currency: "INR", parentCompanyId: null, deletedAt: null };
      return null;
    });
    const res = await PATCH(
      makeRequest("/api/companies/nope", { method: "PATCH", body: { name: "X" } }),
      makeCtx("nope"),
    );
    expect(res.status).toBe(404);
  });

  it("returns 403 when re-parenting onto a company outside the caller's tree", async () => {
    mockPrisma().company!.findFirst.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      const where = args?.where;
      if (where?.userMemberships) return { id: "company-1", name: "Test Co", currency: "INR", parentCompanyId: null, deletedAt: null };
      if (where?.id === "co-victim") return { id: "co-victim" };
      return null;
    });
    const res = await PATCH(
      makeRequest("/api/companies/company-1", { method: "PATCH", body: { parentCompanyId: "co-victim" } }),
      makeCtx("company-1"),
    );
    expect(res.status).toBe(403);
  });

  it("returns 400 when re-parenting under its own descendant (cycle)", async () => {
    mockPrisma().company!.findFirst.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      const where = args?.where;
      if (where?.userMemberships) return { id: "company-1", name: "Test Co", currency: "INR", parentCompanyId: null, deletedAt: null };
      if (where?.id === "co-child") return { id: "co-child" };
      return null;
    });
    mockPrisma().userCompany!.findMany.mockImplementation(async (args?: { where?: Record<string, unknown> }) =>
      args?.where?.userId ? [{ companyId: "company-1" }] : []);
    mockPrisma().company!.findMany.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      if (args?.where?.parentCompanyId) return [{ id: "co-child" }]; // company-1's descendants
      return [];
    });
    const res = await PATCH(
      makeRequest("/api/companies/company-1", { method: "PATCH", body: { parentCompanyId: "co-child" } }),
      makeCtx("company-1"),
    );
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/companies/[id] tax identity", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().company!.findFirst.mockResolvedValue({ id: "co-1" });
    mockPrisma().company!.update.mockClear();
    mockPrisma().company!.findUnique.mockResolvedValue(null);
    mockPrisma().company!.update.mockResolvedValue({ id: "co-1", name: "Test Co", code: null });
  });

  it("lets an unchanged GSTIN already on file be re-saved, even if it fails the checksum", async () => {
    mockPrisma().company!.findUnique.mockResolvedValue({ gstin: "27AAACJ5678K1Z3" });
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { name: "Test Co", gstin: "27AAACJ5678K1Z3" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(200);
  });

  it("rejects a GSTIN whose check digit is wrong and writes nothing", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { gstin: "27AAACJ5678K1Z3" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(400);
    expect((await getJson<{ error: string }>(res)).error).toContain("GSTIN");
    expect(mockPrisma().company!.update).not.toHaveBeenCalled();
  });

  it("rejects a PAN that is not five letters, four digits, one letter", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { pan: "ABCDE12345" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(400);
    expect((await getJson<{ error: string }>(res)).error).toContain("PAN");
    expect(mockPrisma().company!.update).not.toHaveBeenCalled();
  });

  it("uppercases a lowercase GSTIN before checking and storing it", async () => {
    await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { gstin: "27aaacj5678k1z2" } }),
      makeCtx("co-1"),
    );
    expect(mockPrisma().company!.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ gstin: "27AAACJ5678K1Z2" }) }),
    );
  });

  it("accepts a GSTIN with a valid check digit", async () => {
    const res = await PATCH(
      makeRequest("/api/companies/co-1", { method: "PATCH", body: { gstin: "27AAACJ5678K1Z2" } }),
      makeCtx("co-1"),
    );
    expect(res.status).toBe(200);
  });
});

describe("DELETE /api/companies/[id]", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().company!.findFirst.mockResolvedValue({ id: "co-1" });
    mockPrisma().company!.findUnique.mockResolvedValue({
      id: "co-1",
      deletedAt: null,
      _count: { children: 0 },
    });
    mockPrisma().company!.update.mockResolvedValue({ id: "co-1" });
  });

  it("soft-deletes the company and returns { ok: true }", async () => {
    const res = await DELETE(makeRequest("/api/companies/company-1", { method: "DELETE" }), makeCtx("company-1"));
    expect(res.status).toBe(200);
    const body = await getJson<{ ok: boolean }>(res);
    expect(body.ok).toBe(true);
    expect(mockPrisma().company!.update).toHaveBeenCalled();
  });

  it("returns 400 when the company still has children", async () => {
    mockPrisma().company!.findUnique.mockResolvedValue({
      id: "co-1",
      deletedAt: null,
      _count: { children: 2 },
    });
    const res = await DELETE(makeRequest("/api/companies/company-1", { method: "DELETE" }), makeCtx("company-1"));
    expect(res.status).toBe(400);
  });

  it("returns 404 when company is not found", async () => {
    mockPrisma().company!.findFirst.mockImplementation(async (args?: { where?: Record<string, unknown> }) => {
      if (args?.where?.userMemberships) return { id: "company-1", name: "Test Co", currency: "INR", parentCompanyId: null, deletedAt: null };
      return null;
    });
    mockPrisma().company!.findUnique.mockResolvedValue(null);
    const res = await DELETE(makeRequest("/api/companies/nope", { method: "DELETE" }), makeCtx("nope"));
    expect(res.status).toBe(404);
  });

  it("returns 403 when the user lacks COMPANY_MANAGE", async () => {
    setSessionUser(ACCOUNTANT);
    const res = await DELETE(makeRequest("/api/companies/company-1", { method: "DELETE" }), makeCtx("company-1"));
    expect(res.status).toBe(403);
  });
});
