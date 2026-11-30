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
  };
});
vi.spyOn(console, "error").mockImplementation(() => {});

import { POST } from "./route";

const OWNER = { role: "OWNER" as const };
const SITE_ENGINEER = { role: "SITE_ENGINEER" as const };

function prismaLead(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "lead-1",
    stage: "NEW",
    convertedCustomerId: null,
    activities: [],
    email: null,
    interestedUnitId: null,
    interestedUnitType: null,
    budgetMin: null,
    budgetMax: null,
    notes: null,
    nextFollowUpAt: null,
    lastContactAt: null,
    assignedToId: null,
    priority: "MEDIUM",
    score: 0,
    lostReason: null,
    ...overrides,
  };
}

describe("POST /api/leads/dedup", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mockPrisma().lead!.findMany.mockReset();
    mockPrisma().lead!.update.mockReset().mockResolvedValue({});
    mockPrisma().leadActivity!.updateMany.mockReset().mockResolvedValue({ count: 0 });
  });

  it("keeps the furthest stage / highest priority and backfills empty keeper fields", async () => {
    const keeper = prismaLead({ id: "keep-1" });
    const dup = prismaLead({
      id: "dup-1",
      stage: "NEGOTIATION",
      priority: "HOT",
      notes: "Wants corner unit",
      budgetMin: 4500000,
      budgetMax: 6000000,
      assignedToId: "user-9",
    });
    mockPrisma().lead!.findMany.mockResolvedValue([keeper, dup]);

    const res = await POST(
      makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }),
      {},
    );
    expect(res.status).toBe(200);

    const keeperUpdate = mockPrisma().lead!.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "keep-1",
    )?.[0] as { data: Record<string, unknown> };
    expect(keeperUpdate.data).toMatchObject({
      stage: "NEGOTIATION",
      priority: "HOT",
      notes: "Wants corner unit",
      budgetMin: 4500000,
      budgetMax: 6000000,
      assignedToId: "user-9",
    });

    const dupDelete = mockPrisma().lead!.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "dup-1",
    )?.[0] as { data: { deletedAt: unknown } };
    expect(dupDelete.data.deletedAt).toBeInstanceOf(Date);
  });

  it("never downgrades the keeper's stage — BOOKED keeper absorbs a NEW dup unchanged", async () => {
    const keeper = prismaLead({ id: "keep-1", stage: "BOOKED", notes: "keeper note" });
    const dup = prismaLead({ id: "dup-1", stage: "NEW", notes: "dup note" });
    mockPrisma().lead!.findMany.mockResolvedValue([keeper, dup]);

    const res = await POST(
      makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }),
      {},
    );
    expect(res.status).toBe(200);

    const keeperUpdate = mockPrisma().lead!.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "keep-1",
    )?.[0] as { data: Record<string, unknown> };
    expect(keeperUpdate.data.stage).toBe("BOOKED");
    // Both notes survive — the dup's memory isn't silently dropped.
    expect(keeperUpdate.data.notes).toBe("keeper note\ndup note");
  });

  it("takes the earliest follow-up and the latest contact", async () => {
    const keeper = prismaLead({ id: "keep-1", nextFollowUpAt: new Date("2026-12-01"), lastContactAt: new Date("2026-10-01") });
    const dup = prismaLead({ id: "dup-1", nextFollowUpAt: new Date("2026-11-05"), lastContactAt: new Date("2026-10-20") });
    mockPrisma().lead!.findMany.mockResolvedValue([keeper, dup]);

    await POST(makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }), {});

    const keeperUpdate = mockPrisma().lead!.update.mock.calls.find(
      (c) => (c[0] as { where: { id: string } }).where.id === "keep-1",
    )?.[0] as { data: { nextFollowUpAt: Date; lastContactAt: Date } };
    expect(keeperUpdate.data.nextFollowUpAt.toISOString()).toContain("2026-11-05");
    expect(keeperUpdate.data.lastContactAt.toISOString()).toContain("2026-10-20");
  });

  it("refuses to delete a BOOKED or converted lead", async () => {
    const keeper = prismaLead({ id: "keep-1" });
    const dup = prismaLead({ id: "dup-1", stage: "BOOKED" });
    mockPrisma().lead!.findMany.mockResolvedValue([keeper, dup]);

    const res = await POST(
      makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }),
      {},
    );
    expect(res.status).toBe(409);
    const body = await getJson<{ error: string }>(res);
    expect(body.error).toMatch(/booked|converted/i);
  });

  it("rejects callers without SALES_MANAGE", async () => {
    setSessionUser(SITE_ENGINEER);
    const res = await POST(
      makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }),
      {},
    );
    expect(res.status).toBe(403);
  });

  it("returns 401 when not authenticated", async () => {
    clearSession();
    const res = await POST(
      makeRequest("/api/leads/dedup", { method: "POST", body: { keepId: "keep-1", deleteIds: ["dup-1"] } }),
      {},
    );
    expect(res.status).toBe(401);
  });
});
