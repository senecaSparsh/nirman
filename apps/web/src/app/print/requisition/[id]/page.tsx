import { connection } from "next/server";
import { PrintToolbar } from "@/components/print/print-button";
import { PrintHeader } from "@/components/print/print-header";
import { prisma } from "@nirman/db";
import { toNum, getCompany, scopeWhere, getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { formatCurrency, formatDate, formatNumber } from "@/lib/print-utils";
import { notFound } from "next/navigation";

/**
 * Print-friendly Demand Slip — matches the client's paper layout.
 * Shows the requisition with stock context (current stock, last rate, preferred supplier)
 * and three signature blocks: Purchaser / Store / MD.
 */
export default async function DemandSlipPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;

  // Gate access — demand slips show stock levels, rates, and supplier info.
  const __effPerms = await getUserPermissions();
  if (!__effPerms.includes(PERM.PROCUREMENT_VIEW)) {
    notFound();
  }
  const company = await getCompany();

  const req = await prisma.materialRequisition.findFirst({
    where: await scopeWhere("MaterialRequisition", {
      id,
      OR: [
        { project: { companyId: company.id } },
        { department: { companyId: company.id } },
      ],
    }),
    include: {
      project: { select: { name: true } },
      phase: { select: { name: true } },
      requestedBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
      lines: {
        include: {
          material: { select: { code: true, name: true, unit: true } },
          preferredSupplier: { select: { name: true, phone: true } },
        },
        orderBy: { material: { name: "asc" } },
      },
    },
  });

  if (!req) notFound();

  const statusLabel: Record<string, string> = {
    DRAFT: "Draft",
    SUBMITTED: "Submitted — Pending Approval",
    APPROVED: "Approved",
    REJECTED: "Rejected",
    CONVERTED: "Converted to PO",
  };

  return (<>
          <PrintToolbar title="Material Demand Slip" />
    <main><div className="print-page mx-auto max-w-3xl bg-white p-8 text-black print:p-4">
      <PrintHeader
        company={company}
        title="Demand Slip"
        docNumber={req.reqNumber}
        date={req.requestDate}
        extra={<div className="text-xs font-semibold text-gray-600">{statusLabel[req.status] ?? req.status}</div>}
      />

      {/* Project + Phase */}
      <div className="mt-4 grid grid-cols-2 gap-4 text-sm">
        <div>
          <span className="font-semibold">Project: </span>
          <span>{req.project?.name ?? "—"}</span>
        </div>
        <div>
          <span className="font-semibold">Phase: </span>
          <span>{req.phase?.name ?? "—"}</span>
        </div>
        <div>
          <span className="font-semibold">Requested By: </span>
          <span>{req.requestedBy?.name ?? "—"}</span>
        </div>
        <div>
          <span className="font-semibold">Needed By: </span>
          <span>{req.neededByDate ? formatDate(req.neededByDate) : "—"}</span>
        </div>
      </div>

      {/* Line items table with stock context */}
      <table className="mt-4 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-black">
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Sr.</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Material</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-right font-semibold">Qty Requested</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-right font-semibold">Current Stock</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Preferred Supplier</th>
            <th className="px-2 py-1.5 text-right font-semibold">Last Rate</th>
          </tr>
        </thead>
        <tbody>
          {req.lines.map((line, i) => (
            <tr key={line.id} className="border-b border-gray-200">
              <td className="border-r border-gray-300 px-2 py-1.5 text-center">{i + 1}</td>
              <td className="border-r border-gray-300 px-2 py-1.5">
                {line.material.name}
                <span className="ml-1 text-xs text-gray-500">({line.material.code})</span>
              </td>
              <td className="border-r border-gray-300 px-2 py-1.5 text-right tnum">
                {formatNumber(toNum(line.qtyRequested))} {line.material.unit}
              </td>
              <td className="border-r border-gray-300 px-2 py-1.5 text-right tnum">
                {line.currentStock != null ? `${formatNumber(toNum(line.currentStock))} ${line.material.unit}` : "—"}
              </td>
              <td className="border-r border-gray-300 px-2 py-1.5">
                {line.preferredSupplier ? (
                  <span>
                    {line.preferredSupplier.name}
                    {line.preferredSupplier.phone && <span className="ml-1 text-xs text-gray-500">{line.preferredSupplier.phone}</span>}
                  </span>
                ) : "—"}
              </td>
              <td className="px-2 py-1.5 text-right tnum">
                {line.lastRate != null ? (
                  <span>
                    {formatCurrency(toNum(line.lastRate))}
                    {line.lastRateDate && <div className="text-xs text-gray-500">{formatDate(line.lastRateDate)}</div>}
                  </span>
                ) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {req.notes && (
        <div className="mt-3 text-sm">
          <span className="font-semibold">Notes: </span>
          <span>{req.notes}</span>
        </div>
      )}

      {req.approvalNotes && (
        <div className="mt-2 text-sm">
          <span className="font-semibold">Approval Notes: </span>
          <span>{req.approvalNotes}</span>
        </div>
      )}

      {req.rejectReason && (
        <div className="mt-2 text-sm text-red-700">
          <span className="font-semibold">Reject Reason: </span>
          <span>{req.rejectReason}</span>
        </div>
      )}

      {/* Three signature blocks — Purchaser / Store / MD */}
      <div className="mt-16 grid grid-cols-3 gap-8 text-center text-sm">
        <div className="border-t border-black pt-1">For Purchaser</div>
        <div className="border-t border-black pt-1">For Store</div>
        <div className="border-t border-black pt-1">For MD / Authorised Signatory</div>
      </div>

    </div></main>
    </>
  );
}
