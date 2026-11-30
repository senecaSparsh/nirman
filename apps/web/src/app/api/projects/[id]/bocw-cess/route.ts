import { type NextRequest } from "next/server";
import { z } from "zod";
import { apiHandler, getCompany, json, requireEffectivePermission } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { bocwCessStatus, recordBocwCessPayment, voidBocwCessPayment } from "@nirman/services";
import { prisma } from "@nirman/db";

/** GET — assessed due, paid, outstanding + payment history for the hub card. */
export const GET = apiHandler(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  await requireEffectivePermission(PERM.PROJECTS_VIEW);
  const { id } = await params;
  const company = await getCompany();
  const status = await bocwCessStatus(company.id, id);
  const payments = await prisma.bocwCessPayment.findMany({
    where: { companyId: company.id, projectId: id },
    orderBy: { paymentDate: "desc" },
    take: 50,
  });
  return json({
    rate: status.rate?.toString() ?? null,
    regNo: status.project.bocwCessRegNo,
    assessedDue: status.assessedDue?.toString() ?? null,
    paid: status.paid.toString(),
    outstanding: status.outstanding?.toString() ?? null,
    payments: payments.map((p) => ({
      id: p.id,
      amount: p.amount.toString(),
      paymentDate: p.paymentDate.toISOString(),
      challanNo: p.challanNo,
      notes: p.notes,
      status: p.status,
    })),
  });
});

const postSchema = z.object({
  amount: z.coerce.number().positive(),
  paymentDate: z.string().optional(),
  challanNo: z.string().optional(),
  notes: z.string().optional(),
});

/** POST — record a welfare-board cess payment (posts Dr 6500 / Cr Cash). */
export const POST = apiHandler(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireEffectivePermission(PERM.FINANCE_MANAGE);
  const { id } = await params;
  const company = await getCompany();
  const body = await req.json();
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const row = await recordBocwCessPayment({ companyId: company.id, projectId: id, userId: user.id, ...parsed.data });
  return json(row, { status: 201 });
});

const deleteSchema = z.object({ paymentId: z.string(), voidReason: z.string().min(1) });

/** DELETE — void a wrongly-recorded payment (JE reverses, row stays). */
export const DELETE = apiHandler(async (req: NextRequest) => {
  const user = await requireEffectivePermission(PERM.FINANCE_MANAGE);
  const company = await getCompany();
  const body = await req.json();
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const row = await voidBocwCessPayment({ paymentId: parsed.data.paymentId, reason: parsed.data.voidReason, companyId: company.id, userId: user.id });
  return json(row);
});
