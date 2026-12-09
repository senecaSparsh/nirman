import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findFirst, update, ingestSmsBatch } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  ingestSmsBatch: vi.fn(),
}));

vi.mock("@nirman/db", () => ({ prisma: { smsIngestToken: { findFirst, update } } }));
vi.mock("@nirman/services", () => ({ ingestSmsBatch }));
vi.mock("@/lib/server", () => ({
  apiHandler: (fn: unknown) => fn,
  json: (body: unknown, init?: ResponseInit) => Response.json(body, init),
  jsonBody: async (req: Request) => req.json(),
}));

import { POST as routePost } from "./route";

const POST = routePost as unknown as (req: NextRequest) => Promise<Response>;

const sha = (key: string) => createHash("sha256").update(key).digest("hex");
const request = (key?: string) =>
  new NextRequest("https://nirman.test/api/sms/intake", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-sms-key": key } : {}) },
    body: JSON.stringify({ sender: "HDFCBK", message: "Rs 100 debited" }),
  });

describe("POST /api/sms/intake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    update.mockResolvedValue({});
    ingestSmsBatch.mockResolvedValue([]);
  });

  it("finds the device by the hash of the key and never queries the key itself", async () => {
    findFirst.mockResolvedValue({ id: "t1", companyId: "c1" });
    const res = await POST(request("device-key"));
    expect(res.status).toBe(201);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: sha("device-key"), revokedAt: null } }),
    );
    expect(JSON.stringify(findFirst.mock.calls)).not.toContain("device-key");
  });

  it("rejects a missing, unknown or revoked key", async () => {
    expect((await POST(request())).status).toBe(401);
    findFirst.mockResolvedValue(null);
    expect((await POST(request("unknown-key"))).status).toBe(401);
  });
});
