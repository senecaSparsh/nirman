import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@nirman/db";
import { getPortalCustomer } from "@/lib/portal-auth";
import { apiHandler, toNum } from "@/lib/server";

/**
 * GET /api/portal/sales — list the customer's asset sales (bookings).
 * Portal-cookie auth, not staff session — skipSession, token is the auth.
 */
export const GET = apiHandler(async (_req: NextRequest) => {
    const customer = await getPortalCustomer();
    if (!customer) {
      return NextResponse.json({ error: "Not logged in" }, { status: 401 });
    }

    const company = await prisma.company.findUnique({
      where: { id: customer.companyId },
      select: { name: true, upiId: true },
    });

    const sales = await prisma.assetSale.findMany({
      // Cancelled sales stay visible: the customer paid real money into
      // them and was refunded — that trail is theirs, and a portal that
      // hides it invites exactly the "where is proof of my payment and
      // refund" dispute it exists to prevent. Active first, then cancelled
      // history, both badged by the status field below.
      where: { customerId: customer.id, status: { in: ["ACTIVE", "CANCELLED"] } },
      take: 200,
      include: {
        project: { select: { id: true, name: true } },
        landParcel: { select: { id: true, number: true, area: true, areaUnit: true } },
        builtUnit: { select: { id: true, unitNumber: true, unitType: true, area: true, areaUnit: true, floor: true, wing: true } },
        payments: { orderBy: { paymentDate: "asc" } },
        paymentSchedule: { include: { items: { orderBy: { installmentNo: "asc" } } } },
      },
      orderBy: { saleDate: "desc" },
    });

    return NextResponse.json({
      companyUpiId: company?.upiId ?? null,
      companyName: company?.name ?? customer.companyName,
      sales: sales.map((s) => {
        const totalPaid = s.payments.reduce((sum, p) => sum + (p.status === "VOID" || p.chequeStatus === "BOUNCED" ? 0 : toNum(p.amount) - toNum(p.interestAmount)), 0);
        const totalAmount = toNum(s.salePrice) + toNum(s.gstAmount);
        // Buyer-withheld TDS u/s 194-IA is payment too (credited to the seller
        // in Form 26AS) — every office document nets it, and the portal must
        // agree or the buyer sees a larger due here than on their receipts.
        const tds = toNum(s.tdsAmount);
        return {
          id: s.id,
          saleNumber: s.saleNumber,
          saleDate: s.saleDate.toISOString(),
          saleStage: s.saleStage,
          status: s.status,
          assetType: s.assetType,
          projectName: s.project?.name ?? "—",
          unitLabel: s.assetType === "LAND"
            ? `Plot ${s.landParcel?.number ?? "—"}`
            : `Unit ${s.builtUnit?.unitNumber ?? "—"}`,
          unitArea: s.landParcel?.area ?? s.builtUnit?.area ?? null,
          unitAreaUnit: s.landParcel?.areaUnit ?? s.builtUnit?.areaUnit ?? "sqft",
          salePrice: toNum(s.salePrice),
          gstAmount: toNum(s.gstAmount),
          totalAmount,
          totalPaid,
          tdsAmount: tds,
          balanceDue: totalAmount - totalPaid - tds,
          paymentProgress: totalAmount > 0 ? Math.round(((totalPaid + tds) / totalAmount) * 100) : 0,
          // Documents
          atsDocumentUrl: s.atsDocumentUrl,
          bbaDocumentUrl: s.bbaDocumentUrl,
          registryDocumentUrl: s.registryDocumentUrl,
          allotmentDocumentUrl: s.allotmentDocumentUrl,
          draftDocumentUrl: s.draftDocumentUrl,
          // Compliance
          allotmentLetterNo: s.allotmentLetterNo,
          bbaNo: s.bbaNo,
          saleDeedNo: s.saleDeedNo,
          atsNo: s.atsNo,
          // Payments
          payments: s.payments.map((p) => ({
            id: p.id,
            amount: toNum(p.amount),
            paymentDate: p.paymentDate.toISOString(),
            mode: p.mode,
            reference: p.reference,
            status: p.status,
          })),
          // Payment schedule
          paymentSchedule: s.paymentSchedule
            ? {
                type: s.paymentSchedule.type,
                items: s.paymentSchedule.items.map((item) => ({
                  id: item.id,
                  installmentNo: item.installmentNo,
                  description: item.description,
                  percentage: toNum(item.percentage),
                  amount: toNum(item.amount),
                  dueDate: item.dueDate?.toISOString() ?? null,
                  status: item.status,
                  paidAmount: toNum(item.paidAmount),
                  wbsNodeId: item.wbsNodeId,
                })),
              }
            : null,
        };
      }),
    });
}, { skipSession: true });
