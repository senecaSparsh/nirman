import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, clearSession, makeRequest, getJson, mockPrisma } from "@/test/mock-auth";

vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@nirman/services", async () => {
  const actual = await vi.importActual("@nirman/services");
  return {
    ...actual,
    withSerializableTransaction: vi.fn(async (fn: (tx: any) => Promise<any>) => fn(mockPrisma())),
    logAction: vi.fn(async () => {}),
  };
});

import { GET, POST } from "./route";

const OWNER = { role: "OWNER" as const };
const HR_MANAGER = { role: "HR_MANAGER" as const }; // lacks ASSETS_VIEW/ASSETS_MANAGE

function seller(overrides: Record<string, unknown> = {}) {
  return {
    id: "ls-1",
    name: "Ramesh Patel",
    phone: "9876543210",
    email: null,
    gstin: null,
    address: null,
    notes: null,
    deletedAt: null,
    _count: { landPurchases: 2 },
    ...overrides,
  };
}

describe("GET /api/land-sellers", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().landSeller!.findMany.mockReset().mockResolvedValue([seller()]);
  });

  it("lists sellers with purchase counts", async () => {
    const res = await GET(makeRequest("/api/land-sellers"), {});
    expect(res.status).toBe(200);
    const body = await getJson<{ id: string; purchaseCount: number }[]>(res);
    expect(body[0]!.purchaseCount).toBe(2);
  });

  it("applies the name filter when q is present", async () => {
    await GET(makeRequest("/api/land-sellers?q=ramesh"), {});
    expect(mockPrisma().landSeller!.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ name: { contains: "ramesh", mode: "insensitive" } }),
      }),
    );
  });

  it("returns 403 for a role without assets.view", async () => {
    setSessionUser(HR_MANAGER);
    const res = await GET(makeRequest("/api/land-sellers"), {});
    expect(res.status).toBe(403);
  });
});

describe("POST /api/land-sellers", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().landSeller!.findFirst.mockReset().mockResolvedValue(null);
    mockPrisma().landSeller!.create.mockReset().mockResolvedValue(seller());
    mockPrisma().landSeller!.update.mockReset();
  });

  it("creates a seller", async () => {
    const res = await POST(makeRequest("/api/land-sellers", {
      method: "POST",
      body: { name: "Ramesh Patel", phone: "9876543210" },
    }), {});
    expect(res.status).toBe(201);
    expect(mockPrisma().landSeller!.create).toHaveBeenCalledOnce();
  });

  it("rejects a duplicate name+phone with 409", async () => {
    mockPrisma().landSeller!.findFirst.mockResolvedValue(seller());
    const res = await POST(makeRequest("/api/land-sellers", {
      method: "POST",
      body: { name: "Ramesh Patel", phone: "9876543210" },
    }), {});
    expect(res.status).toBe(409);
    expect(mockPrisma().landSeller!.create).not.toHaveBeenCalled();
  });

  it("restores a soft-deleted duplicate instead of creating", async () => {
    mockPrisma().landSeller!.findFirst.mockResolvedValue(seller({ deletedAt: new Date() }));
    mockPrisma().landSeller!.update.mockResolvedValue(seller());
    const res = await POST(makeRequest("/api/land-sellers", {
      method: "POST",
      body: { name: "Ramesh Patel", phone: "9876543210" },
    }), {});
    expect(res.status).toBe(201);
    expect(mockPrisma().landSeller!.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ deletedAt: null }) }),
    );
    expect(mockPrisma().landSeller!.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid body", async () => {
    const res = await POST(makeRequest("/api/land-sellers", { method: "POST", body: { phone: "123" } }), {});
    expect(res.status).toBe(400);
  });

  it("returns 403 for a role without assets.manage", async () => {
    setSessionUser(HR_MANAGER);
    const res = await POST(makeRequest("/api/land-sellers", {
      method: "POST",
      body: { name: "Ramesh Patel" },
    }), {});
    expect(res.status).toBe(403);
  });
});
