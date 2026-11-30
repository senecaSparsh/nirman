import { describe, it, expect, beforeEach, vi } from "vitest";
import { authMocks, setSessionUser, setCompany, makeRequest, mockPrisma } from "@/test/mock-auth";

vi.mock("@/lib/auth", () => authMocks.authFactory());
vi.mock("@nirman/db", () => authMocks.dbFactory());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@nirman/services", async () => {
  const actual = await vi.importActual("@nirman/services");
  return {
    ...actual,
    createExpenseClaim: vi.fn().mockResolvedValue({ id: "claim-1" }),
    submitExpenseClaim: vi.fn().mockResolvedValue({}),
    approveExpenseClaim: vi.fn().mockResolvedValue({}),
    canWaiveSelfApproval: vi.fn().mockReturnValue(false),
  };
});

import { POST } from "./route";
import { submitExpenseClaim, approveExpenseClaim, canWaiveSelfApproval } from "@nirman/services";

const OWNER = { role: "OWNER" as const, id: "user-owner-1" };

function post(submit: boolean) {
  return makeRequest("/api/expense-claims", {
    method: "POST",
    body: { claimantId: OWNER.id, description: "Site fuel", lines: [{ category: "Fuel", amount: 500 }], submit },
  });
}

describe("POST /api/expense-claims auto-submit", () => {
  beforeEach(() => {
    setSessionUser(OWNER);
    setCompany({ id: "co-1" });
    mockPrisma().userCompany!.findUnique.mockImplementation(async (args: any) =>
      args?.where?.userId_companyId?.userId === OWNER.id
        ? { id: "m-owner", userId: OWNER.id, companyId: "co-1", role: "OWNER", active: true, userPermissions: [] }
        : null,
    );
    mockPrisma().userCompany!.findFirst.mockResolvedValue(null);
    mockPrisma().projectAssignment!.findMany.mockResolvedValue([]);
    vi.mocked(submitExpenseClaim).mockReset();
    vi.mocked(approveExpenseClaim).mockReset();
    vi.mocked(canWaiveSelfApproval).mockReset().mockReturnValue(false);
  });

  it("returns the saved claim with submitError instead of an error when the auto-submit fails", async () => {
    vi.mocked(submitExpenseClaim).mockRejectedValueOnce(new Error("Claim could not be submitted right now"));
    const res = await POST(post(true), {});
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ id: "claim-1", submitted: false, approved: false, submitError: "Claim could not be submitted right now" });
  });

  it("reports submitted true and submitError null when the submit succeeds", async () => {
    const res = await POST(post(true), {});
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ submitted: true, approved: false, submitError: null });
  });

  it("keeps the submitted claim and reports the approve failure for a tier-1 creator", async () => {
    vi.mocked(canWaiveSelfApproval).mockReturnValue(true);
    vi.mocked(approveExpenseClaim).mockRejectedValueOnce(new Error("Approval step failed"));
    const res = await POST(post(true), {});
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body).toMatchObject({ submitted: true, approved: false, submitError: "Approval step failed" });
  });
});
