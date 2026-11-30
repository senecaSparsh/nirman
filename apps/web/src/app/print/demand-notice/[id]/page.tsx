import { connection } from "next/server";
import { notFound } from "next/navigation";
import { prisma } from "@nirman/db";
import { getCompany, getCurrentUser, toNum, getUserPermissions, scopeWhere } from "@/lib/server";
import { getPortalCustomer } from "@/lib/portal-auth";
import { PERM } from "@/lib/roles";
import { PrintToolbar } from "@/components/print/print-button";
import { PrintHeader } from "@/components/print/print-header";
import { buildUpiLink, upiQrDataUrl } from "@/lib/upi";
import { formatCurrency, formatDate } from "@/lib/utils";
import { amountInWords, computeLateInterest, LATE_INTEREST_RATE } from "@nirman/services";

/**
 * Demand Notice — sent to the buyer when a payment installment is due.
 *
 * P0 gap from competitor analysis. For CLP (Construction-Linked Payment),
 * the demand is triggered by a WBS milestone completion. For TLP/DPP,
 * it's triggered by the due date on the payment schedule item.
 *
 * The URL takes the PaymentScheduleItem ID — the specific installment being demanded.
 */
/** English ordinal for installment numbering on a legal document — 1st, 2nd, 3rd, 4th… */
function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  const suffix = n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

export default async function DemandNoticePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  const itemInclude = {
    paymentSchedule: {
      include: {
        assetSale: {
          include: {
            customer: { select: { name: true, phone: true, email: true, address: true } },
            project: { select: { name: true } },
          },
        },
      },
    },
    wbsNode: { select: { name: true, code: true } },
  } as const;

  let company: { id: string; name: string; address: string | null; gstin: string | null; phone: string | null; email: string | null; upiId?: string | null; bankName?: string | null; bankAccountNumber?: string | null; bankIfsc?: string | null } | null = null;
  let item = null;

  const user = await getCurrentUser();
  if (user) {
    const __effPerms = await getUserPermissions();
    company = await getCompany();
    if (!__effPerms.includes(PERM.SALES_VIEW)) {
      return <div className="p-8 text-center text-muted-foreground">No access</div>;
    }
    item = await prisma.paymentScheduleItem.findFirst({
      // Company + scope ride the sale relation — same rule the sale list API
      // applies. (The post-fetch company check below stays as a backstop.)
      where: {
        id,
        paymentSchedule: {
          assetSale: { companyId: company.id, ...(await scopeWhere("AssetSale")) },
        },
      },
      include: itemInclude,
    });
  } else {
    // Customer portal: the demanded installment must belong to the
    // logged-in customer's sale.
    const customer = await getPortalCustomer();
    if (customer) {
      item = await prisma.paymentScheduleItem.findFirst({
        where: { id, paymentSchedule: { assetSale: { customerId: customer.id } } },
        include: itemInclude,
      });
      const saleCompanyId = item?.paymentSchedule?.assetSale?.companyId;
      if (saleCompanyId) {
        company = await prisma.company.findUnique({
          where: { id: saleCompanyId },
          select: { id: true, name: true, address: true, gstin: true, phone: true, email: true, upiId: true, bankName: true, bankAccountNumber: true, bankIfsc: true },
        });
      }
    }
  }

  if (!item || !item.paymentSchedule?.assetSale || !company) notFound();
  // A settled or not-yet-triggered installment is not demandable — printing
  // one would hand the customer (or a tribunal) a demand for money already
  // collected, waived, or not yet owed. Mirrors sendDemandNotice's gate:
  // only DUE/PARTIAL items are demandable.
  if (item.status === "PAID" || item.status === "WAIVED" || item.status === "PENDING") notFound();

  const sale = item.paymentSchedule.assetSale;
  if (user && sale.companyId !== company.id) notFound();

  const [landParcel, builtUnit] = await Promise.all([
    sale.landParcelId
      ? prisma.landParcel.findUnique({
          where: { id: sale.landParcelId },
          select: { number: true, area: true, areaUnit: true },
        })
      : null,
    sale.builtUnitId
      ? prisma.builtUnit.findUnique({
          where: { id: sale.builtUnitId },
          select: { unitNumber: true, unitType: true, area: true, areaUnit: true, floor: true, wing: true },
        })
      : null,
  ]);

  const amount = toNum(item.amount);
  const gstAmount = toNum(item.gstAmount);
  const totalAmount = toNum(item.totalAmount);
  const percentage = toNum(item.percentage);
  const alreadyPaid = toNum(item.paidAmount);
  const balanceDue = totalAmount - alreadyPaid;
  const late = computeLateInterest({ totalAmount: item.totalAmount, paidAmount: item.paidAmount, dueDate: item.dueDate });

  const assetLabel = sale.assetType === "LAND"
    ? `Plot ${landParcel?.number ?? "—"}`
    : sale.assetType === "PROJECT"
      ? `Project ${sale.project?.name ?? "—"}`
      : `Unit ${builtUnit?.unitNumber ?? "—"}`;
  const projectName = sale.project?.name ?? "—";

  const demandNo = `DMN-${sale.saleNumber}-${String(item.installmentNo).padStart(2, "0")}`;
  const demandDate = new Date();
  // eslint-disable-next-line react-hooks/purity -- server component, Date.now() is fine
  const dueDate = item.dueDate ?? new Date(Date.now() + 15 * 24 * 60 * 60 * 1000); // 15-day default

  return (<>
    <PrintToolbar />
    <main><div className="mx-auto max-w-[800px] bg-white p-8 text-black print:p-0">

      <PrintHeader
        company={{
          name: company.name,
          address: company.address,
          gstin: company.gstin,
          phone: company.phone,
          email: company.email,
        }}
        title="Demand Notice"
        docNumber={demandNo}
        date={demandDate}
        extra={
          <div className="mt-1 text-xs text-gray-500">
            Installment #{item.installmentNo} · Due: {formatDate(dueDate)}
          </div>
        }
      />

      {/* Addressee */}
      <section className="mt-6">
        <div className="rounded border border-gray-300 p-3 text-sm">
          <p className="mb-1 text-xs font-semibold uppercase text-gray-500">To</p>
          <p className="font-bold">{sale.customer.name}</p>
          {sale.customer.address && <p className="text-gray-600">{sale.customer.address}</p>}
          {sale.customer.phone && <p className="text-gray-600">Ph: {sale.customer.phone}</p>}
          {sale.customer.email && <p className="text-gray-600">Email: {sale.customer.email}</p>}
        </div>
      </section>

      {/* Subject */}
      <section className="mt-4">
        <p className="text-sm font-bold">
          Subject: Demand for Payment — Installment {item.installmentNo} ({item.description})
          {" "}for {assetLabel}, {projectName}
        </p>
      </section>

      {/* Body */}
      <section className="mt-4 space-y-3 text-sm leading-relaxed text-gray-800">
        <p>Dear {sale.customer.name},</p>
        <p>
          Pursuant to the allotment letter and the payment schedule agreed upon for {assetLabel}
          {" "}in {projectName}, you are hereby requested to remit the{" "}
          <strong>{ordinal(item.installmentNo)} installment</strong>{" "}
          towards the sale consideration as per the details below:
        </p>
      </section>

      {/* Demand details */}
      <section className="mt-4">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">
          Demand Details
        </h2>
        <table className="w-full text-sm">
          <tbody>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Sale Reference</td>
              <td className="py-1.5 font-mono">{sale.saleNumber}</td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Project</td>
              <td className="py-1.5">{projectName}</td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Unit / Plot</td>
              <td className="py-1.5">{assetLabel}</td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Installment No.</td>
              <td className="py-1.5">{item.installmentNo}</td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Description</td>
              <td className="py-1.5">{item.description}</td>
            </tr>
            {item.wbsNode && (
              <tr className="border-b border-gray-200">
                <td className="py-1.5 pr-4 font-semibold text-gray-600">Milestone Trigger</td>
                <td className="py-1.5">{item.wbsNode.name} ({item.wbsNode.code})</td>
              </tr>
            )}
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">% of Total</td>
              <td className="py-1.5">{percentage.toFixed(2)}%</td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Base Amount</td>
              <td className="py-1.5 font-bold">{formatCurrency(amount)}</td>
            </tr>
            {gstAmount > 0 && (
              <tr className="border-b border-gray-200">
                <td className="py-1.5 pr-4 font-semibold text-gray-600">GST</td>
                <td className="py-1.5">{formatCurrency(gstAmount)}</td>
              </tr>
            )}
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Total Installment</td>
              <td className="py-1.5 font-bold">{formatCurrency(totalAmount)}</td>
            </tr>
            {alreadyPaid > 0 && (
              <tr className="border-b border-gray-200">
                <td className="py-1.5 pr-4 font-semibold text-gray-600">Already Paid</td>
                <td className="py-1.5 text-gray-600">−{formatCurrency(alreadyPaid)}</td>
              </tr>
            )}
            <tr className="border-b-2 border-gray-400 bg-gray-50">
              <td className="py-2 pr-4 font-bold text-gray-700">Balance Due</td>
              <td className="py-2 text-base font-bold">
                {formatCurrency(balanceDue)}
                <span className="ml-2 text-xs font-normal text-gray-500">
                  ({amountInWords(balanceDue)})
                </span>
              </td>
            </tr>
            <tr className="border-b border-gray-200">
              <td className="py-1.5 pr-4 font-semibold text-gray-600">Due Date</td>
              <td className="py-1.5 font-bold text-red-700">{formatDate(dueDate)}</td>
            </tr>
            {late && (
              <>
                <tr className="border-b border-gray-200">
                  <td className="py-1.5 pr-4 font-semibold text-gray-600">
                    Late Interest ({late.daysOverdue} day(s) @ {late.ratePercent}% p.a.)
                  </td>
                  <td className="py-1.5 font-bold text-red-700">{formatCurrency(Number(late.interest))}</td>
                </tr>
                <tr className="border-b-2 border-gray-400 bg-red-50">
                  <td className="py-2 pr-4 font-bold text-red-700">Total Payable incl. Interest</td>
                  <td className="py-2 text-base font-bold text-red-700">{formatCurrency(Number(late.totalPayable))}</td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </section>

      {/* Payment instructions */}
      <section className="mt-6">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-700">
          Payment Instructions
        </h2>
        <div className="rounded border border-gray-300 p-3 text-sm text-gray-800">
          <p className="mb-2">
            Please remit the balance due on or before the due date{company.bankAccountNumber ? " to the following bank account" : ""}:
          </p>
          <table className="w-full text-sm">
            <tbody>
              <tr>
                <td className="py-1 pr-4 font-semibold text-gray-600">Beneficiary</td>
                <td className="py-1">{company.name}</td>
              </tr>
              {company.gstin && (
                <tr>
                  <td className="py-1 pr-4 font-semibold text-gray-600">GSTIN</td>
                  <td className="py-1">{company.gstin}</td>
                </tr>
              )}
              {company.bankName && company.bankAccountNumber && company.bankIfsc ? (
                <>
                  <tr>
                    <td className="py-1 pr-4 font-semibold text-gray-600">Bank</td>
                    <td className="py-1">{company.bankName}</td>
                  </tr>
                  <tr>
                    <td className="py-1 pr-4 font-semibold text-gray-600">Account No.</td>
                    <td className="py-1 font-mono">{company.bankAccountNumber}</td>
                  </tr>
                  <tr>
                    <td className="py-1 pr-4 font-semibold text-gray-600">IFSC</td>
                    <td className="py-1 font-mono">{company.bankIfsc}</td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td className="py-1 pr-4 font-semibold text-gray-600">Bank</td>
                  <td className="py-1 text-gray-500">Contact our office for bank details{company.upiId ? ", or pay instantly by UPI below" : ""}.</td>
                </tr>
              )}
              <tr>
                <td className="py-1 pr-4 font-semibold text-gray-600">Reference</td>
                <td className="py-1 font-mono">{demandNo} · {sale.saleNumber}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* How to pay — UPI VPA + scannable QR when configured */}
      {company.upiId && (
        <section className="mt-4 flex items-center gap-4 rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={await upiQrDataUrl(buildUpiLink({ vpa: company.upiId, name: company.name, amount: Number(late?.totalPayable ?? balanceDue), note: `${sale.saleNumber} inst ${item.installmentNo}` }))}
            alt="UPI payment QR"
            width={110}
            height={110}
            className="shrink-0"
          />
          <div>
            <p className="font-semibold">Pay instantly via UPI</p>
            <p className="mt-1">
              Scan with any UPI app (GPay, PhonePe, Paytm) or pay to UPI ID: <span className="font-mono font-bold">{company.upiId}</span> —
              pay {formatCurrency(Number(late?.totalPayable ?? balanceDue))} with
              remark <span className="font-mono">{sale.saleNumber} inst {item.installmentNo}</span>
            </p>
          </div>
        </section>
      )}

      {/* Late payment warning */}
      <section className="mt-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-semibold">Important — Late Payment Interest</p>
        <p className="mt-1">
          Delay in payment beyond the due date attracts interest at {LATE_INTEREST_RATE.toFixed(2)}% per
          annum (SBI MCLR + 2%, per the agreement and applicable RERA rules), computed daily from the
          due date until receipt.{late && ` ${late.daysOverdue} day(s) have already accrued ${formatCurrency(Number(late.interest))} — the amount grows each day this remains unpaid.`}
        </p>
      </section>

      {/* Escalation clause — ≥30 days overdue: the default remedy under the
          agreement (cancellation + forfeiture as permitted by law). */}
      {late && late.daysOverdue >= 30 && (
        <section className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          <p className="font-semibold">Final Notice Before Default</p>
          <p className="mt-1">
            This installment is {late.daysOverdue} days overdue. Continued default may entitle us to
            initiate cancellation of the allotment as per the agreement terms, forfeit amounts as
            permitted by applicable law, and pursue recovery of the balance with interest. Kindly
            remit the total payable amount immediately to avoid escalation.
          </p>
        </section>
      )}

      {/* Signature */}
      <section className="mt-12">
        <div className="border-t border-gray-400 pt-2">
          <p className="text-sm font-bold">For {company.name}</p>
          <p className="text-xs text-gray-500">Accounts Department</p>
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-8 border-t border-gray-200 pt-2 text-center text-xs text-gray-500">
        This is a computer-generated demand notice · {company.name} · {formatDate(new Date())}
      </footer>
    </div></main>
  </>
  );
}
