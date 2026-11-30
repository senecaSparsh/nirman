import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, clearSession, makeRequest, getJson } from "@/test/mock-auth";

const mocks = vi.hoisted(() => ({ generateMaterialTakeOff: vi.fn() }));
vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@nirman/services", async () => {
  const actual = await vi.importActual("@nirman/services");
  return { ...actual, generateMaterialTakeOff: mocks.generateMaterialTakeOff };
});

import { GET } from "./route";

const OWNER = { role: "OWNER" as const };

describe("GET /api/material-take-off", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    mocks.generateMaterialTakeOff.mockReset().mockResolvedValue([
      {
        materialId: "m1",
        materialName: "TMT Steel",
        boqQty: "100",
        consumedQty: "40",
        remainingQty: "60",
        currentStock: "15",
        openRequisitionQty: "10",
        procurementGap: "35",
      },
    ]);
  });

  it("returns take-off rows with numbers mapped from Decimals", async () => {
    const res = await GET(makeRequest("/api/material-take-off?projectId=p1"), {});
    expect(res.status).toBe(200);
    const body = await getJson<{ procurementGap: number; boqQty: number }[]>(res);
    expect(body[0]!.procurementGap).toBe(35);
    expect(body[0]!.boqQty).toBe(100);
    expect(mocks.generateMaterialTakeOff).toHaveBeenCalledWith("p1");
  });

  it("requires projectId", async () => {
    const res = await GET(makeRequest("/api/material-take-off"), {});
    expect(res.status).toBe(400);
    expect(mocks.generateMaterialTakeOff).not.toHaveBeenCalled();
  });

  it("returns 401 when not authenticated", async () => {
    clearSession();
    const res = await GET(makeRequest("/api/material-take-off?projectId=p1"), {});
    expect(res.status).toBe(401);
  });
});
