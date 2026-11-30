import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { authMocks, setSessionUser, clearSession, getJson, mockPrisma } from "@/test/mock-auth";

vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

import { GET } from "./route";

const OWNER = { role: "OWNER" as const };

function req(q: string) {
  return new NextRequest(`http://localhost/api/search?q=${encodeURIComponent(q)}`);
}

interface SearchResponse {
  materials: unknown[];
  projects: unknown[];
  suppliers: unknown[];
  purchaseOrders: unknown[];
  results: { type: string; id: string; label: string; href: string }[];
}

describe("GET /api/search", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
  });

  it("short-circuits on queries under 2 chars without touching the DB", async () => {
    const res = await GET(req("a"), {});
    expect(res.status).toBe(200);
    const body = await getJson<SearchResponse>(res);
    expect(body.materials).toEqual([]);
    expect(body.projects).toEqual([]);
    expect(body.results).toEqual([]);
    expect(mockPrisma().material!.findMany).not.toHaveBeenCalled();
  });

  it("returns the dual response shape (named arrays + flat results)", async () => {
    mockPrisma().material!.findMany.mockResolvedValue([
      { id: "m1", name: "Cement", code: "CEM-001", unit: "bag" },
    ] as never);
    const res = await GET(req("cem"), {});
    expect(res.status).toBe(200);
    const body = await getJson<SearchResponse>(res);
    expect(Array.isArray(body.materials)).toBe(true);
    expect(Array.isArray(body.results)).toBe(true);
    const materialHit = body.results.find((r) => r.type === "material" || r.href?.includes("m1"));
    expect(materialHit).toBeTruthy();
  });

  it("scopes queries to the user's entities (tenant filter applied)", async () => {
    await GET(req("steel"), {});
    // Every entity query must carry the company filter — search must never
    // leak cross-tenant rows.
    expect(mockPrisma().material!.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ companyId: expect.anything() }) }),
    );
  });

  it("returns 401 when not authenticated", async () => {
    clearSession();
    const res = await GET(req("cement"), {});
    expect(res.status).toBe(401);
  });
});
