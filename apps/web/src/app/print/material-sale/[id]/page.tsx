import { connection } from "next/server";
import { PrintToolbar } from "@/components/print/print-button";
import { PrintHeader } from "@/components/print/print-header";
import { prisma } from "@nirman/db";
import { toNum, getCompany, scopeWhere, getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { amountInWords, splitGst, getStateCodeFromGstin } from "@nirman/services";
import Decimal from "decimal.js";
import { INDIAN_STATES } from "@/lib/indian-states";
import {formatCurrency, formatNumber} from "@/lib/print-utils";
import { notFound } from "next/navigation";

/**
 * Print-friendly Material Sale Invoice — for selling raw materials to customers.
 * Shows customer info, line items with GST, totals, amount in words, signatures.
 * Opened in a new tab from the Material Sales page.
 */
export default async function MaterialSaleInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;


  const __effPerms = await getUserPermissions();
  if (!__effPerms.includes(PERM.SALES_VIEW)) {
    notFound();
  }
  const company = await getCompany();

  const sale = await prisma.materialSale.findFirst({
    where: await scopeWhere("MaterialSale", { id, companyId: company.id }),
    include: {
      customer: { select: { name: true, phone: true, address: true, gstin: true } },
      project: { select: { name: true } },
      lines: {
        include: {
          material: { select: { code: true, name: true, unit: true, hsnCode: true } },
          location: { select: { name: true } },
        },
        orderBy: { material: { name: "asc" } },
      },
      createdBy: { select: { name: true } },
    },
  });

  if (!sale) notFound();

  const subtotal = toNum(sale.subtotal);
  const gstTotal = toNum(sale.gstTotal);
  const total = toNum(sale.totalAmount);
  const words = amountInWords(total);

  // GST tax-type breakup (CGST+SGST intra-state, IGST inter-state) — same
  // derivation the GSTR-1 report uses, so the document and the return agree.
  // Place of supply is derivable only from the buyer's GSTIN state code; an
  // unregistered buyer's delivery state is not captured today, so the line
  // appears only when it can be stated truthfully.
  // Counter-sale default: an unregistered walk-in buyer takes delivery at
  // the seller's premises — supply terminates in the company's own state
  // (IGST Act s10(1)(a)). Without this every B2C invoice mis-printed IGST.
  const posOverride = sale.customer.gstin ? null : getStateCodeFromGstin(company.gstin);
  const gstSplit = splitGst(new Decimal(gstTotal), company.gstin, sale.customer.gstin, posOverride);
  const posCode = getStateCodeFromGstin(sale.customer.gstin) ?? posOverride;
  const posState = posCode ? INDIAN_STATES.find((st) => st.code === posCode)?.name ?? null : null;

  return (<>
          <PrintToolbar title="Material Sale Invoice" />
    <main><div className="print-page mx-auto max-w-3xl bg-white p-8 text-black print:p-4">
      <PrintHeader
        company={company}
        title={gstTotal > 0 ? "Tax Invoice" : "Bill of Supply"}
        docNumber={sale.saleNumber}
        date={sale.saleDate}
      />

      {/* Customer info */}
      <div className="mt-4 grid grid-cols-2 gap-4 text-sm">
        <div className="rounded-md border border-gray-300 p-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wide text-gray-500">From</div>
          <div className="font-semibold">{company.name}</div>
          {company.gstin && <div className="text-xs text-gray-500">GSTIN: {company.gstin}</div>}
          {company.phone && <div className="text-xs text-gray-500">Ph: {company.phone}</div>}
        </div>
        <div className="rounded-md border border-gray-300 p-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wide text-gray-500">Bill To</div>
          <div className="font-semibold">{sale.customer.name}</div>
          {sale.customer.address && <div className="text-xs text-gray-500">{sale.customer.address}</div>}
          {sale.customer.phone && <div className="text-xs text-gray-500">Ph: {sale.customer.phone}</div>}
          {sale.customer.gstin && <div className="text-xs text-gray-500">GSTIN: {sale.customer.gstin}</div>}
          {posState && posCode && <div className="text-xs text-gray-500">Place of Supply: {posState} ({posCode})</div>}
        </div>
      </div>

      {/* Vehicle / dispatch info */}
      {(sale.vehicleNumber || sale.driverName || sale.ewayBillNo) && (
        <div className="mt-3 rounded-md border border-gray-300 p-2.5 text-sm">
          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-gray-500">Dispatch Details</div>
          <div className="grid grid-cols-3 gap-2">
            {sale.vehicleNumber && (
              <div>
                <span className="text-gray-600">Vehicle: </span>
                <span className="font-medium">{sale.vehicleNumber}</span>
                {sale.vehicleType && <span className="ml-1 text-xs text-gray-500">({sale.vehicleType})</span>}
              </div>
            )}
            {sale.driverName && (
              <div>
                <span className="text-gray-600">Driver: </span>
                <span className="font-medium">{sale.driverName}</span>
                {sale.driverPhone && <span className="ml-1 text-xs text-gray-500">({sale.driverPhone})</span>}
              </div>
            )}
            {sale.ewayBillNo && (
              <div>
                <span className="text-gray-600">E-way bill: </span>
                <span className="font-mono font-medium">{sale.ewayBillNo}</span>
              </div>
            )}
            {sale.project && (
              <div>
                <span className="text-gray-600">Project: </span>
                <span className="font-medium">{sale.project.name}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Line items table */}
      <table className="mt-4 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-black">
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Sr.</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Description</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">HSN</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-right font-semibold">Qty</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-left font-semibold">Per</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-right font-semibold">Rate</th>
            <th className="border-r border-gray-300 px-2 py-1.5 text-right font-semibold">GST</th>
            <th className="px-2 py-1.5 text-right font-semibold">Total</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((line, i) => {
            const lineBase = toNum(line.qty) * toNum(line.unitPrice);
            const lineGst = toNum(line.gstAmount);
            return (
              <tr key={line.id} className="border-b border-gray-200">
                <td className="border-r border-gray-300 px-2 py-1.5 text-center">{i + 1}</td>
                <td className="border-r border-gray-300 px-2 py-1.5">
                  {line.material.name}
                  <span className="ml-1 text-xs text-gray-500">({line.material.code})</span>
                </td>
                <td className="border-r border-gray-300 px-2 py-1.5 text-center text-gray-600">
                  {line.material.hsnCode ?? "—"}
                </td>
                <td className="border-r border-gray-300 px-2 py-1.5 text-right tnum">
                  {formatNumber(toNum(line.qty))}
                </td>
                <td className="border-r border-gray-300 px-2 py-1.5 text-center text-gray-600">
                  {line.material.unit}
                </td>
                <td className="border-r border-gray-300 px-2 py-1.5 text-right tnum">
                  {formatCurrency(toNum(line.unitPrice))}
                </td>
                <td className="border-r border-gray-300 px-2 py-1.5 text-right tnum">
                  {lineGst > 0 ? formatCurrency(lineGst) : "—"}
                </td>
                <td className="px-2 py-1.5 text-right tnum">{formatCurrency(lineBase + lineGst)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-gray-300">
            <td colSpan={5} className="px-2 py-1.5 text-right font-semibold">Subtotal:</td>
            <td colSpan={2} className="px-2 py-1.5 text-right font-semibold tnum">{formatCurrency(subtotal)}</td>
            <td className="px-2 py-1.5 text-right tnum">{formatCurrency(subtotal)}</td>
          </tr>
          {gstTotal > 0 && gstSplit.igst.gt(0) && (
            <tr>
              <td colSpan={5} className="px-2 py-1.5 text-right font-semibold">IGST:</td>
              <td colSpan={2} className="px-2 py-1.5 text-right font-semibold tnum">{formatCurrency(gstSplit.igst.toNumber())}</td>
              <td className="px-2 py-1.5 text-right tnum">{formatCurrency(gstSplit.igst.toNumber())}</td>
            </tr>
          )}
          {gstTotal > 0 && gstSplit.cgst.gt(0) && (
            <>
              <tr>
                <td colSpan={5} className="px-2 py-1.5 text-right font-semibold">CGST:</td>
                <td colSpan={2} className="px-2 py-1.5 text-right font-semibold tnum">{formatCurrency(gstSplit.cgst.toNumber())}</td>
                <td className="px-2 py-1.5 text-right tnum">{formatCurrency(gstSplit.cgst.toNumber())}</td>
              </tr>
              <tr>
                <td colSpan={5} className="px-2 py-1.5 text-right font-semibold">SGST:</td>
                <td colSpan={2} className="px-2 py-1.5 text-right font-semibold tnum">{formatCurrency(gstSplit.sgst.toNumber())}</td>
                <td className="px-2 py-1.5 text-right tnum">{formatCurrency(gstSplit.sgst.toNumber())}</td>
              </tr>
            </>
          )}
          <tr className="border-t-2 border-black">
            <td colSpan={7} className="px-2 py-2 text-right font-bold">Grand Total:</td>
            <td className="px-2 py-2 text-right font-bold tnum">{formatCurrency(total)}</td>
          </tr>
        </tfoot>
      </table>

      {/* Amount in words */}
      <div className="mt-3 text-sm">
        <span className="font-semibold">Amount in Words: </span>
        <span className="italic">{words}</span>
      </div>

      {sale.notes && (
        <div className="mt-2 text-sm">
          <span className="font-semibold">Notes: </span>
          <span>{sale.notes}</span>
        </div>
      )}

      {/* Terms & Conditions */}
      <div className="mt-4 border-t border-gray-300 pt-2 text-xs text-gray-600">
        <div className="font-semibold text-gray-700">Terms &amp; Conditions:</div>
        <ol className="ml-4 list-decimal space-y-0.5">
          <li>Payment is due as per the agreed terms.</li>
          <li>Goods once sold are not returnable unless defective.</li>
          <li>Prices are exclusive of GST; tax is charged additionally as shown.</li>
          <li>This is a computer-generated invoice.</li>
        </ol>
      </div>

      {/* Signature blocks */}
      <div className="mt-10 grid grid-cols-2 gap-12 text-center text-sm">
        <div className="border-t border-black pt-1">Customer Signature</div>
        <div className="border-t border-black pt-1">For {company.name}</div>
      </div>

    </div></main>
    </>
  );
}
