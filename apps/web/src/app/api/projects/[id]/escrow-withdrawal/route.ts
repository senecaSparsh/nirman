import { type NextRequest } from "next/server";
import { z } from "zod";
import { apiHandler, getCompany, json, requireEffectivePermission } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { recordEscrowWithdrawal, voidEscrowWithdrawal } from "@nirman/services";

const postSchema = z.object({
  amount: z.coerce.number().finite().positive(),
  purpose: z.string().trim().min(1),
  engineerName: z.string().trim().min(1),
  architectName: z.string().trim().min(1),
  caName: z.string().trim().min(1),
  certificateUrl: z.string().trim().url().refine((value) => value.toLowerCase().startsWith("https://"), "Certificate link must use HTTPS"),
  certifiedCumulativeLimit: z.coerce.number().finite().positive().max(999_999_999_999.99),
});

/** POST — record a certified RERA escrow withdrawal (posts Dr Cash/Cr 1060). */
export const POST = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireEffectivePermission(PERM.FINANCE_MANAGE);
  const { id } = await params;
  const company = await getCompany();
  const body = await req.json();
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const w = await recordEscrowWithdrawal({ companyId: company.id, projectId: id, postedById: user.id, ...parsed.data });
  return json(w, { status: 201 });
});

const deleteSchema = z.object({ withdrawalId: z.string(), voidReason: z.string().min(1) });

/** DELETE — void a wrongly-recorded withdrawal (JE reverses, row stays). */
export const DELETE = apiHandler(async (req: NextRequest) => {
  const user = await requireEffectivePermission(PERM.FINANCE_MANAGE);
  const company = await getCompany();
  const body = await req.json();
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const w = await voidEscrowWithdrawal({ withdrawalId: parsed.data.withdrawalId, voidReason: parsed.data.voidReason, companyId: company.id, postedById: user.id });
  return json(w);
});
