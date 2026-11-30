import { NextRequest } from "next/server";
import { z } from "zod";
import { apiHandler, getActingRole, getCompany, getUserPermissions, json, requireUser } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { ServiceError, grantPeriodOverride, listPeriodOverrides, revokePeriodOverride } from "@nirman/services";

/**
 * Soft period lock — one-shot overrides (LAUNCH-BOARD: blocked by default,
 * owner override with a logged reason).
 *
 * GET  /api/period-overrides        — list grants (finance.view)
 * POST {action:"grant",  month:"YYYY-MM", userId?, reason} — OWNER only
 * POST {action:"revoke", overrideId}                        — OWNER only
 */

const grantSchema = z.object({
  action: z.literal("grant"),
  month: z.string().regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM"),
  userId: z.string().optional(),
  reason: z.string().min(1, "A reason is required"),
});
const revokeSchema = z.object({
  action: z.literal("revoke"),
  overrideId: z.string().min(1),
});

async function requireOwner(userId: string) {
  const role = await getActingRole();
  if (role !== "OWNER") throw new ServiceError("Only the company owner can manage period overrides", 403);
  return userId;
}

export const GET = apiHandler(async (_req: NextRequest) => {
  const perms = await getUserPermissions();
  if (!perms.includes("*") && !perms.includes(PERM.FINANCE_VIEW)) {
    throw new ServiceError("You need finance.view to see period overrides", 403);
  }
  const company = await getCompany();
  return json(await listPeriodOverrides(company.id));
});

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await requireUser();
  await requireOwner(user.id);
  const company = await getCompany();
  const body = await req.json();

  const grant = grantSchema.safeParse(body);
  if (grant.success) {
    const [y = 0, m = 0] = grant.data.month.split("-").map(Number);
    const row = await grantPeriodOverride({
      companyId: company.id,
      month: new Date(Date.UTC(y, m - 1, 1)),
      userId: grant.data.userId ?? user.id,
      grantedById: user.id,
      reason: grant.data.reason,
    });
    return json(row, { status: 201 });
  }

  const revoke = revokeSchema.safeParse(body);
  if (revoke.success) {
    await revokePeriodOverride({ companyId: company.id, overrideId: revoke.data.overrideId, revokedById: user.id });
    return json({ ok: true });
  }

  return json({ error: grant.error.issues[0]?.message ?? revoke.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
});

