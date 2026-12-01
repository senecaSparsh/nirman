import { connection } from "next/server";
import { runBookReconciliation } from "@nirman/services";
import { getCompany, toNum, getUserPermissions } from "@/lib/server";
import { PERM } from "@/lib/roles";
import { NoAccess } from "@/components/no-access";
import { MobileListPage } from "@/components/mobile/v2/list-page";
import { MobileStatusBadge, MobileEmptyState } from "@/components/mobile/v2/primitives";
import { formatCurrency } from "@/lib/utils";
import { ShieldCheck } from "lucide-react";

export const metadata = { title: "Books Health · Nirman" };

/**
 * /m/books/health — the five ledger tie-outs, mobile edition. Desktop has
 * /health-books; the same shared reconciliation report renders here as
 * field-legible cards so a finance lead away from their desk still knows
 * whether the operational ledgers agree with the GL.
 */
export default function MobileBooksHealthPage() {
  return (
    <MobileListPage what="books health" skeletonRows={5}>
      {async () => {
        await connection();
        const perms = await getUserPermissions();
        if (!perms.includes(PERM.FINANCE_VIEW)) {
          return <NoAccess what="the books health report" permission={PERM.FINANCE_VIEW} />;
        }
        const company = await getCompany();
        const report = await runBookReconciliation(company.id);

        if (!report.checks.length) {
          return (
            <MobileEmptyState
              icon={ShieldCheck}
              title="No checks configured"
              description="Ledger tie-outs appear here once operational data exists."
            />
          );
        }

        const passCount = report.checks.filter((c) => c.status === "PASS").length;

        return (
          <div className="space-y-3 px-4 pb-20 pt-4" style={{ backgroundColor: "var(--color-paper)" }}>
            <div className="rounded-xl border border-border bg-card px-4 py-3">
              <p className="text-m-body font-semibold" style={{ color: "var(--color-ink-950)" }}>
                {passCount} of {report.checks.length} tie-outs passing
              </p>
              <p className="mt-0.5 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                Operational ledgers vs the general ledger — stock, land, units.
              </p>
            </div>
            {report.checks.map((c) => {
              const delta = toNum(c.delta);
              const tolerance = toNum(c.tolerance);
              return (
                <div key={c.id} className="rounded-xl border border-border bg-card px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-m-body font-semibold" style={{ color: "var(--color-ink-950)" }}>
                      {c.name}
                    </p>
                    <MobileStatusBadge status={c.status} />
                  </div>
                  <p className="mt-0.5 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                    {c.description}
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <div>
                      <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Expected</p>
                      <p className="text-m-body font-medium" style={{ color: "var(--color-ink-950)" }}>
                        {formatCurrency(toNum(c.expected))}
                      </p>
                    </div>
                    <div>
                      <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Actual</p>
                      <p className="text-m-body font-medium" style={{ color: "var(--color-ink-950)" }}>
                        {formatCurrency(toNum(c.actual))}
                      </p>
                    </div>
                    <div>
                      <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Delta</p>
                      <p
                        className="text-m-body font-semibold"
                        style={{ color: Math.abs(delta) <= tolerance ? "var(--color-ink-950)" : "#b91c1c" }}
                      >
                        {formatCurrency(delta)}
                      </p>
                    </div>
                  </div>
                  {c.message ? (
                    <p className="mt-2 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                      {c.message}
                    </p>
                  ) : null}
                  {c.details?.length ? (
                    <div className="mt-2 space-y-1 border-t border-border pt-2">
                      {c.details.map((d) => (
                        <div key={d.id} className="flex items-center justify-between text-m-caption">
                          <span style={{ color: "var(--color-ink-500)" }}>{d.label}</span>
                          <span
                            className="font-medium"
                            style={{ color: Math.abs(toNum(d.delta)) <= tolerance ? "var(--color-ink-700)" : "#b91c1c" }}
                          >
                            {formatCurrency(toNum(d.delta))}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      }}
    </MobileListPage>
  );
}
