"use client";

import { useState, useEffect } from "react";
import { useFetch } from "@/lib/use-fetch";
import { toast } from "sonner";
import { formatCurrency } from "@/lib/utils";
import { MobileEmptyState, MobileStatusBadge } from "@/components/mobile/v2/primitives";
import { CheckCircle2, FileText } from "lucide-react";

type ReconciliationRow = {
  dprId: string;
  projectName: string;
  date: string;
  workSummary: string;
  approvalStatus: string;
  dprMaterialCost: string;
  dprLaborCost: string;
  dprTotalCost: string;
  postedMaterialIssueCost: string;
  postedProjectCost: string;
  postedTotal: string;
  variance: string;
  isPosted: boolean;
  costPostedDate: string | null;
};

export function MobileDprReconciliationView() {
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const params = new URLSearchParams();
  if (startDate) params.set("startDate", startDate);
  if (endDate) params.set("endDate", endDate);
  const { data, loading, error, retry: fetchReconciliation } = useFetch<ReconciliationRow[]>(
    `/api/dprs/finance-reconciliation?${params}`,
  );

  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  async function markPosted(dprId: string) {
    try {
      const res = await fetch(`/api/dprs/${dprId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markCostPosted" }),
      });
      if (!res.ok) throw new Error("Failed to mark as posted");
      toast.success("DPR marked as cost-posted");
      fetchReconciliation();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    }
  }

  const rows = data ?? [];
  const totals = rows.reduce(
    (acc, r) => {
      acc.dprTotal += Number(r.dprTotalCost);
      acc.postedTotal += Number(r.postedTotal);
      acc.variance += Number(r.variance);
      acc.unposted += r.isPosted ? 0 : 1;
      return acc;
    },
    { dprTotal: 0, postedTotal: 0, variance: 0, unposted: 0 },
  );

  return (
    <div className="min-h-screen space-y-3 px-4 pb-20 pt-4" style={{ backgroundColor: "var(--color-paper)" }}>
      <div className="rounded-xl border border-border bg-card px-4 py-3">
        <p className="text-m-body font-semibold" style={{ color: "var(--color-ink-950)" }}>
          DPR costs vs the general ledger
        </p>
        <p className="mt-0.5 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
          {totals.unposted > 0 ? `${totals.unposted} awaiting cost-posting · ` : ""}
          DPR {formatCurrency(totals.dprTotal)} · posted {formatCurrency(totals.postedTotal)} · variance{" "}
          {formatCurrency(totals.variance)}
        </p>
      </div>

      <div className="flex gap-2">
        <input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-m-caption"
          aria-label="Start date"
        />
        <input
          type="date"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-m-caption"
          aria-label="End date"
        />
      </div>

      {loading ? (
        <p className="py-10 text-center text-m-caption" style={{ color: "var(--color-ink-400)" }}>
          Loading reconciliation…
        </p>
      ) : rows.length === 0 ? (
        <MobileEmptyState
          icon={FileText}
          title="Nothing to reconcile"
          description="Approved DPRs with costs appear here for finance review."
        />
      ) : (
        rows.map((r) => {
          const variance = Number(r.variance);
          return (
            <div key={r.dprId} className="rounded-xl border border-border bg-card px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-m-body font-semibold" style={{ color: "var(--color-ink-950)" }}>
                  {r.projectName}
                </p>
                <MobileStatusBadge status={r.isPosted ? "POSTED" : "UNPOSTED"} label={r.isPosted ? "Posted" : "Unposted"} />
              </div>
              <p className="mt-0.5 text-m-caption" style={{ color: "var(--color-ink-500)" }}>
                {r.date} · {r.workSummary}
              </p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                <div>
                  <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>DPR cost</p>
                  <p className="text-m-body font-medium" style={{ color: "var(--color-ink-950)" }}>
                    {formatCurrency(r.dprTotalCost)}
                  </p>
                </div>
                <div>
                  <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Posted</p>
                  <p className="text-m-body font-medium" style={{ color: "#15803d" }}>
                    {formatCurrency(r.postedTotal)}
                  </p>
                </div>
                <div>
                  <p className="text-m-caption" style={{ color: "var(--color-ink-400)" }}>Variance</p>
                  <p
                    className="text-m-body font-semibold"
                    style={{ color: variance > 0 ? "#b45309" : "#15803d" }}
                  >
                    {variance >= 0 ? "+" : ""}
                    {formatCurrency(r.variance)}
                  </p>
                </div>
              </div>
              {!r.isPosted && (
                <button
                  type="button"
                  onClick={() => markPosted(r.dprId)}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-m-caption font-semibold"
                  style={{ backgroundColor: "var(--color-ink-950)", color: "var(--color-paper)" }}
                >
                  <CheckCircle2 className="size-4" />
                  Mark cost posted
                </button>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
